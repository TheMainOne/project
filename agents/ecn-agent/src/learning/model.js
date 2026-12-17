import { digest, officialKnowledgeVersion } from "../ai/knowledge.js";
import { attachmentIdentity } from "../ai/attachments.js";
import { commentRevision } from "../comments.js";
import { t } from "../i18n.js";
import { canonicalDepartments, intentLabel, learningIntent, parseDepartments, targetAllowsRoute } from "./intent.js";
import { sameDecision, statistics } from "./statistics.js";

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

function contacts(entries,proposal=false) {
  return (entries || []).filter(c=>c.email || c.department && (proposal || !Object.hasOwn(c,"email")))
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
      // The proposal may identify a department while leaving the person
      // undecided. The full editable directory, by contrast, has empty slots.
      originals.approval=text(contacts(memory?.record?.proposal || detail.plan?.choices,true));
      if (!originals.approval && detail.learnedRoute && !detail.learnedRoute.conflicts)
        originals.approval=text(detail.learnedRoute.departments.join(", "));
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
  const info=rowInfo(row), id=learningIntent(info);
  return {...info,originals,suggestions,reasons,basis,
    ...(id && {intent:{id,label:intentLabel(id)}}),
    originalDepartments:parseDepartments(originals.approval),suggestedDepartments:parseDepartments(suggestions.approval)};
}

export function correction(row,kind,data,revision) {
  const scope=scopeOf(row,kind);
  return {id:caseKey(row.id,kind),kind,rowId:row.id,number:normalized(row.ecnNumber),scope,
    group:scopeKey(scope,kind),snapshot:rowInfo(row),evidence:sourceEvidence(row,revision),knowledgeVersion:revision,...data};
}

// The approval ledger remains authoritative. Derive examples on read, so
// opening Learning never stores copies of addresses or creates a decision.
export function confirmedExamples(records) {
  const examples=new Map();
  for (const input of records) {
    const {rowId,number,at,row,knowledgeVersion}=input || {};
    const departments=canonicalDepartments(input?.departments);
    if (!departments?.length || !row || row.id!==rowId || !/^[1-9]\d{0,18}$/.test(rowId) ||
        !number || row.ecnNumber!==number || typeof at!=="string" || !Number.isFinite(Date.parse(at)) ||
        typeof knowledgeVersion!=="string") continue;
    const suggested=input.suggestionKnown===true ? canonicalDepartments(input.suggested) : null;
    const decision=correction(row,"approval",{departments,suggested:suggested || [],suggestionKnown:Boolean(suggested),
      text:departments.join(", "),original:suggested?.join(", ") || "",version:1,at,caseOnly:false,
      reason:t("Список отделов подтверждён отправкой в Smartsheet.","Departments confirmed by submission to Smartsheet."),
      author:"dispatch",automatic:true},knowledgeVersion);
    decision.revision=digest(["verified-dispatch/v1",at,departments,suggested,decision.evidence]);
    const previous=examples.get(decision.id);
    if (!previous || Date.parse(previous.at)<Date.parse(at)) examples.set(decision.id,decision);
  }
  return [...examples.values()];
}

// Only an unambiguous individual item can teach a cross-item pattern.
// Unlike a strict v1 rule, each application must also match the full intent.
function patternScope(info,kind) {
  const intent=learningIntent(info);
  if (!intent || (kind==="notification" && !info.customer)) return null;
  return {site:info.site,type:info.type,intent,...(kind==="notification" && {customer:info.customer})};
}

function semanticKey(source) {
  if (source.kind==="approval") return source.departments.length ? JSON.stringify(source.departments) : null;
  // An item-specific message is not an appropriate template for another ECN.
  const text=normalized(source.text);
  if (text.includes("@") || text.includes(source.number) ||
      (source.scope.material.length>2 && text.toLowerCase().includes(source.scope.material.toLowerCase()))) return null;
  return text.replace(/[.!]$/u,"");
}

function enoughExamples(sources,semantic) {
  const unique=new Set(sources.map(s=>s.number));
  if (unique.size<2) return false;
  if (!semantic) return true;
  return unique.size===sources.length && new Set(sources.map(s=>s.scope.material.toLowerCase())).size>=2;
}

function publicationSupported(record,sources,semantic) {
  if (!record) return false;
  if (record.support===ruleSupport({sources})) return true;
  if (!semantic || record.status!=="published" || !record.sources) return false;
  // A new, agreeing submission corroborates the decision. Keep the original
  // evidence signed, so any replacement or withdrawal still forces review.
  const reviewed=new Set(record.sources.map(s=>s.rowId));
  return sources.every(s=>reviewed.has(s.rowId) || s.automatic) &&
    ruleSupport({sources:sources.filter(s=>reviewed.has(s.rowId))})===record.support;
}

function proposal(group,examples,record,pattern) {
  const sources=examples.sort((a,b)=>a.id.localeCompare(b.id));
  const first=sources[0] || record;
  const scope=pattern || first.scope, semantic=Boolean(scope.intent);
  const support=ruleSupport({sources});
  const version=record?.version || 0;
  const basis=digest([group,version,support,sources.map(s=>[s.stale,s.missing])]);
  const enough=enoughExamples(sources,semantic);
  const structured=semantic && first.kind==="approval";
  const relevant=!structured || sources.some(s=>!sameDecision(s));
  if (record?.status!=="published" && (!enough || !relevant)) return null;
  const live=enoughExamples(sources.filter(s=>!s.missing),semantic);
  const decisions=new Set(sources.map(s=>semantic ? semanticKey(s) : s.text));
  const identical=decisions.size===1 && !decisions.has(null);
  const supported=publicationSupported(record,sources,semantic);
  let status;
  if (sources.some(s=>s.stale) || !enough || !relevant) status="stale";
  else if (!identical) status="conflict";
  // Previously reviewed evidence survives a move off the live sheet. A new
  // publication (including after revocation) still needs two verifiable ECNs.
  else if (supported && record.status==="published") status="published";
  else if (!live) status="stale";
  else if (supported) status=record.status;
  else status="candidate";
  const departments=structured && identical ? sources[0].departments : null;
  const proposalText=departments ? departments.join(", ") : sources[0]?.text;
  return {id:group,kind:first.kind,scope,basis,status,version,active:record?.status==="published",
    ...(semantic && {semantic:{label:intentLabel(scope.intent),examples:sources.length,
      materials:new Set(sources.map(s=>s.scope.material.toLowerCase())).size}}),
    ...(departments && {departments:status==="published" ? record.departments || [] : departments}),
    ...(record?.status==="published" && {publication:{text:record.text,sources:record.sources || sources}}),
    text:status==="candidate" ? proposalText : record?.text || proposalText || "",
    reason:record?.reason || "",at:record?.at || sources.map(s=>s.at).sort().at(-1),sources};
}

export function ruleSupport(rule) {
  return digest(rule.sources.map(s=>[s.id,s.version,s.revision]));
}

// Recompute from the shared snapshot on every read. Replacing/withdrawing
// any contributing example suspends a publication until it is reviewed.
export function evaluate(state,store,revision,confirmed=[]) {
  const groups=new Map(), patterns=new Map(), proofs=new Map(), corrections=[];
  let liveNumbers;
  const withdrawn=new Set(Object.keys(state.withdrawn || {}));
  for (const event of state.history) if (event.action==="withdraw") withdrawn.add(event.id);
  const observations=confirmed.filter(s=>!withdrawn.has(s.id) || state.corrections[s.id]);
  const automatic=observations.filter(s=>!state.corrections[s.id]);
  for (const source of [...Object.values(state.corrections),...automatic]) {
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
    if (current.kind==="approval" && !current.automatic) {
      current.departments ??= parseDepartments(current.text);
      current.suggested=parseDepartments(current.original);
      current.suggestionKnown=current.suggested.length>0;
    }
    corrections.push(current);
    if (source.caseOnly) continue;
    // Automatic evidence cannot affect the strict, explicitly authored v1
    // rules. It can corroborate or contradict a reviewed semantic pattern.
    if (!source.automatic) {
      if (!groups.has(group)) groups.set(group,[]);
      groups.get(group).push(current);
    }
    const pattern=patternScope(source.snapshot,source.kind);
    if (pattern) {
      const id=scopeKey(pattern,source.kind);
      patterns.set(id,pattern);
      if (!groups.has(id)) groups.set(id,[]);
      groups.get(id).push(current);
    }
  }
  const rules=[];
  for (const group of new Set([...groups.keys(),...Object.keys(state.rules)])) {
    const item=proposal(group,groups.get(group) || [],state.rules[group],patterns.get(group));
    if (item) rules.push(item);
  }
  const byDate=(a,b)=>b.at.localeCompare(a.at);
  return {corrections:corrections.sort(byDate),rules:rules.sort(byDate),stats:statistics(corrections,observations,kinds)};
}

export function applicable(row,view) {
  if (!row?.id || !normalized(row.ecnNumber)) return [];
  const blocked=new Set(view.corrections.filter(c=>c.rowId===row.id && (c.caseOnly || c.stale)).map(c=>c.kind));
  const exact=view.rules.filter(r=>!r.semantic && scopeKey(scopeOf(row,r.kind),r.kind)===r.id);
  const info=rowInfo(row);
  const patterns=view.rules.filter(r=>{
    if (!r.semantic || exact.some(e=>e.kind===r.kind)) return false;
    const scope=patternScope(info,r.kind);
    return scope && scopeKey(scope,r.kind)===r.id;
  });
  return [...exact,...patterns].filter(rule=>rule.status==="published" && !blocked.has(rule.kind))
    .map(({id,kind,text,version,sources,scope,semantic,departments})=>({id,kind,category:kind,text,version,
      ...(semantic && {semantic,scope}),
      ...(departments?.length && targetAllowsRoute(row,departments) && {departments}),
      sources:sources.map(({rowId,number,missing})=>({rowId,number,missing}))}));
}
