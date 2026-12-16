import { digest, officialKnowledgeVersion } from "../ai/knowledge.js";
import { attachmentIdentity } from "../ai/attachments.js";
import { commentRevision } from "../comments.js";

export const kinds = ["approval","sap","notification","closure","comment"];
const normalized = value => String(value ?? "").normalize("NFC").trim().replace(/\s+/gu," ");
const field = (row, title) => row.fields?.find(f => title.test(f.title))?.value || "";
const customer = row => normalized(row.customer || field(row,/^customer$/i));
const caseKey = (rowId,kind) => digest(["learning-case/v1",rowId,kind]);
const scopeKey = (scope,kind) => digest(["learning-scope/v1",scope,kind]);

export function rowInfo(row) {
  return {id:row.id,number:normalized(row.ecnNumber),site:normalized(row.site),type:normalized(row.ecnType),
    material:normalized(row.itemNumber),description:normalized(row.description).slice(0,500),
    status:normalized(row.status),customer:customer(row)};
}

// An empty site is a literal value, never a wildcard. Without a material the
// full change description must match, not the clipped label shown in a list.
function scopeOf(row,kind) {
  const {site,type,material}=rowInfo(row);
  return {site,type,material,...(!material ? {description:normalized(row.description)} : {}),
    ...(kind==="notification" ? {customer:customer(row)} : {})};
}

export function knowledgeRevision(config) {
  const source=config.knowledgeSource || config.knowledgeDirectory;
  try {
    const version=source ? officialKnowledgeVersion(source) : "";
    // The explicit empty string denotes a workspace with no published KB.
    // An unavailable or malformed provider cannot certify any examples.
    return typeof version==="string" ? version : null;
  }
  catch {return null;}
}

function sourceEvidence(row,revision) {
  // Comments, routing and workflow statuses normally progress after the
  // correction. Keep these in the form guard, not in the long-lived proof.
  const files=(row.attachments || []).map(file=>[...attachmentIdentity(file),file.version,file.modifiedAt])
    .sort(([a],[b])=>String(a).localeCompare(String(b)));
  return digest(["learning-source/v1",row.id,row.ecnNumber,row.site,row.ecnType,row.itemNumber,
    row.itemDescription,row.description,row.implementation,customer(row),files,revision]);
}

function submissionEvidence(row,revision) {
  const fields=(row.fields || []).filter(f=>!/^days to complete$|^duration$|^modified( at| by| date)?$/i.test(f.title))
    .map(f=>[f.columnId,f.title,f.value]).sort(([a],[b])=>String(a).localeCompare(String(b)));
  return digest(["learning-form/v1",sourceEvidence(row,revision),row.priority,row.status,fields,
    row.approvals,commentRevision(row)]);
}

function contacts(entries) {
  return (entries || []).filter(c=>c.email || c.department && !Object.hasOwn(c,"email"))
    .map(c=>[c.department,c.email].filter(Boolean).join(" · ")).join("\n");
}
function text(value) {return String(value || "").trim().slice(0,1800);}

// Only read already available results. In particular, openDetail records
// approval memory usage and generate/analyze would start new work.
export function selectedRow({approvals,sap,tasks},row,revision) {
  const suggestions={}, reasons={};
  const originals={
    closure:text(row.status),notification:text(field(row,/^customer notification(?: required)?\??$/i)),
    comment:"",sap:"",approval:"",
  };
  const references=[];
  if (approvals && row.status==="Initial Review") {
    try {
      const detail=approvals.detail(row.id);
      const memory=detail.memory;
      originals.approval=text(contacts(memory?.record?.proposal || detail.plan?.choices));
      if (["case","rule"].includes(memory?.status) && memory.record) {
        suggestions.approval=text(contacts(memory.record.contacts));
        reasons.approval=text(memory.record.reason).slice(0,800);
      }
      references.push(detail.basis || "");
    } catch { /* A manual baseline is available when the plan cannot be read. */ }
  }
  if (sap) {
    try {
      const result=sap.status(row.id);
      if (!result.stale && result.latest?.plan) {
        const {steps,questions}=result.latest.plan;
        originals.sap=text((steps?.length ? steps.map(step=>step.instruction) : questions || []).join("\n"));
        references.push(result.basis || "");
      }
    } catch { /* SAP may not have a current plan. */ }
  }
  if (tasks) {
    // Use the read-only task store. The dashboard's listTasks also reconciles
    // pending actions and would open a second writer inside correct().
    const current=tasks.list().find(task=>task.rowId===row.id && task.status==="COMPLETED");
    if (current) {
      originals.comment=text(tasks.get(current.id)?.result?.analysis?.draftComment);
      references.push(current.id);
    }
  }
  const basis=digest([submissionEvidence(row,revision),references,originals,suggestions,reasons]);
  return {...rowInfo(row),originals,suggestions,reasons,basis};
}

export function correction(row,kind,data,revision) {
  const scope=scopeOf(row,kind);
  return {id:caseKey(row.id,kind),kind,rowId:row.id,number:normalized(row.ecnNumber),scope,
    group:scopeKey(scope,kind),snapshot:rowInfo(row),evidence:sourceEvidence(row,revision),knowledgeVersion:revision,...data};
}

function proposal(group,examples,record) {
  const sources=examples.sort((a,b)=>a.id.localeCompare(b.id));
  const first=sources[0] || record;
  const support=ruleSupport({sources});
  const version=record?.version || 0;
  const basis=digest([group,version,support,sources.map(s=>[s.stale,s.missing])]);
  const distinct=new Set(sources.map(s=>s.number)).size;
  if (record?.status!=="published" && distinct<2) return null;
  const live=new Set(sources.filter(s=>!s.missing).map(s=>s.number)).size;
  const identical=new Set(sources.map(s=>s.text)).size===1;
  let status;
  if (sources.some(s=>s.stale) || distinct<2) status="stale";
  else if (!identical) status="conflict";
  // Previously reviewed evidence survives a move off the live sheet. A new
  // publication (including after revocation) still needs two verifiable ECNs.
  else if (record?.support===support && record.status==="published") status="published";
  else if (live<2) status="stale";
  else if (record?.support===support) status=record.status;
  else status="candidate";
  return {id:group,kind:first.kind,scope:first.scope,basis,status,version,active:record?.status==="published",
    ...(record?.status==="published" && {publication:{text:record.text,sources:record.sources || sources}}),
    text:status==="candidate" ? sources[0].text : record?.text || sources[0]?.text || "",
    reason:record?.reason || "",at:record?.at || sources.map(s=>s.at).sort().at(-1),sources};
}

export function ruleSupport(rule) {
  return digest(rule.sources.map(s=>[s.id,s.version,s.revision]));
}

// Recompute from the shared snapshot on every read. Replacing/withdrawing
// any contributing example suspends a publication until it is reviewed.
export function evaluate(state,store,revision) {
  const groups=new Map(), proofs=new Map(), corrections=[];
  let liveNumbers;
  for (const source of Object.values(state.corrections)) {
    if (!proofs.has(source.rowId)) {
      const row=store.row(source.rowId);
      proofs.set(source.rowId,row ? sourceEvidence(row,revision) : null);
    }
    const {evidence:expected,group,...fields}=source;
    const proof=proofs.get(source.rowId), missing=proof===null;
    if (missing) liveNumbers ??= new Set(store.readRows().map(r=>normalized(r.ecnNumber)));
    const stale=revision===null || source.knowledgeVersion!==revision ||
      (missing ? liveNumbers.has(source.number) : proof!==expected);
    const current={...fields,missing,stale};
    corrections.push(current);
    if (source.caseOnly) continue;
    if (!groups.has(group)) groups.set(group,[]);
    groups.get(group).push(current);
  }
  const rules=[];
  for (const group of new Set([...groups.keys(),...Object.keys(state.rules)])) {
    const item=proposal(group,groups.get(group) || [],state.rules[group]);
    if (item) rules.push(item);
  }
  const byDate=(a,b)=>b.at.localeCompare(a.at);
  return {corrections:corrections.sort(byDate),rules:rules.sort(byDate)};
}

export function applicable(row,view) {
  if (!row?.id || !normalized(row.ecnNumber)) return [];
  const blocked=new Set(view.corrections.filter(c=>c.rowId===row.id && (c.caseOnly || c.stale)).map(c=>c.kind));
  return view.rules.filter(rule=>rule.status==="published" && !blocked.has(rule.kind) &&
    scopeKey(scopeOf(row,rule.kind),rule.kind)===rule.id)
    .map(({id,kind,text,version,sources})=>({id,kind,category:kind,text,version,
      sources:sources.map(({rowId,number,missing})=>({rowId,number,missing}))}));
}
