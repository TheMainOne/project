import { actionEvidence, actionLabels } from "./actions.js";
import { commentEntries } from "../comments.js";
import { outcome } from "../implementation/analysis.js";

// Keep observed work separate from actions predicted from the change type.
// A noun ("BOM", "PIR") on its own is never proof that a task took place.
const documents=[
  ["bom",/\b(?:boms?|bill of materials?)\b/i],
  ["whereUsed",/\bwhere[- ]used(?: report| analysis)?\b/i],
  ["pir",/\b(?:pir|purchasing info(?:rmation)? record)s?\b/i],
  ["sourceList",/\bsource lists?\b/i],
  ["routing",/\broutings?\b/i],
  ["drawingApproval",/\b(?:drawings?|csds?|mfds?)\b/i],
  ["stock",/\b(?:inventory|stock|open orders|md04)\b/i],
  ["verifySap",/\b(?:MM03|SAP records?|SAP data)\b/i],
];
const request=/\b(?:please|must|need(?:s|ed)? to|request(?:ing|ed)?|kindly|will|to be|should)\b|прошу|необходимо|требуется/i;
const done=/\b(?:completed|done|created|updated|verified|changed|maintained|added|removed|checked|confirmed|revised|ran|reviewed|provided|executed|replaced|performed)\b/i;
const task=/\b(?:create|update|verify|change|maintain|add|remove|check|confirm|revise|run|review|provide|execute|replace|perform)\b/i;
const verification=/\b(?:check(?:ed)?|review(?:ed)?|verif(?:ied|y)|confirm(?:ed)?|look(?:ed)? up)\b/i;
const signed=/\b(?:signed(?: off)?|approved|approval received)\b/i;
const sign=/\b(?:sign(?: off)?|approve|for approval|signature)\b/i;
const ignore=/\b(?:not|never|cancel\w*|without|if|would|could|unless|pending|before|awaiting|once|after|example)\b|n['’]t\b|\?/i;
const otherECN=/\b20\d{6}-\d{2,}\b/g;
const own=(raw,number)=>!Array.from(raw.matchAll(otherECN)).some(([n])=>n!==number);

export function recordedWork(row) {
  const signals=actionEvidence(row);
  const group=new Map();
  function read(value,at,source) {
    for (const line of String(value || "").split(/\r?\n/)) {
      if (/^\s*(?:>|from:|от:|[- ]+(?:original message|forwarded))/i.test(line)) break;
      if (!own(line,row.number || row.ecnNumber)) continue;
      for (const raw of line.split(/(?<=[.!?])\s+|[;]/)) {
        const quote=raw.replace(/@?[\w.+-]+@[\w.-]+\.[a-z]+/gi,"[…] ").trim();
        if (!quote || ignore.test(quote) || quote.length>360) continue;
        const subjects=documents.filter(([,re])=>re.test(quote));
        if (subjects.length!==1) continue;
        const [action,re]=subjects[0];
        const index=quote.search(re);
        const scoped=quote.slice(Math.max(0,index-48),index+56);
        const drawing=action==="drawingApproval";
        if (["stock","verifySap"].includes(action) && !verification.test(scoped)) continue;
        const completed=(drawing ? signed : done).test(scoped) && !request.test(quote);
        if (!completed && (!(drawing ? sign : task).test(scoped) || (!request.test(quote) && !/^\s*(?:check|verify|update|create|approve|sign|run|review)\b/i.test(quote)))) continue;
        if (!group.has(action)) group.set(action,[]);
        group.get(action).push({state:completed ? "completed" : "requested",at:at || "",source,quote:quote.slice(0,200)});
      }
    }
  }
  for (const note of new Set([...(row.notes || []),...(row.fields || []).filter(f=>/^comments?\s*\/\s*updates$/i.test(f.title)).map(f=>f.value)]))
    read(note,"","note");
  for (const c of commentEntries(row)) read(c.text,c.createdAt,"discussion");
  for (const [action,evidence] of group)
    signals.push({action,state:outcome(evidence),departments:[],evidence});
  return signals;
}

export const observedActions=[...Object.keys(actionLabels),...documents.map(([id])=>id)];
const isPositive=s=>["completed","pending","requested"].includes(s);
const total=(list,key)=>list.reduce((n,c)=>n+Number(isPositive(c.actions[key]?.state)),0);

// A contrast identifies a question worth asking. It does not establish a
// causal rule. Compare disjoint subgroups and keep unknowns in the denominator.
function contrast(rows,action,positive,factors) {
  if (rows.length<12 || positive<4 || rows.length-positive<4) return;
  let best;
  for (const [id,subset] of factors) {
    const n=subset.length,m=rows.length-n;
    if (Math.min(n,m)<6) continue;
    const a=total(subset,action),b=positive-a,gap=Math.abs(a/n-b/m);
    if (gap<.25 || best && gap<=best.gap) continue;
    best={id,n,m,a,b,gap};
  }
  return best;
}

export function buildActionMatrix(cases) {
  const byFactor=new Map();
  for (const row of cases) for (const id of row.impacts) {
    if (!byFactor.has(id)) byFactor.set(id,[]);
    byFactor.get(id).push(row);
  }
  return [...byFactor].map(([id,rows])=>{
    const factors=new Map(),routes=new Map();
    for (const r of rows) {
      for (const extra of r.impacts) if (extra!==id) {
        if (!factors.has(extra)) factors.set(extra,[]);
        factors.get(extra).push(r);
      }
      if (r.route.length) {
        const key=r.route.join("|");
        if (!routes.has(key)) routes.set(key,{departments:r.route,n:0,example:r.number});
        routes.get(key).n++;
      }
    }
    const cells={};
    for (const action of observedActions) {
      const supporting=rows.filter(c=>isPositive(c.actions[action]?.state));
      const waived=rows.filter(c=>c.actions[action]?.state==="notRequired");
      const conflicts=rows.filter(c=>c.actions[action]?.state==="conflict");
      const unclear=rows.filter(c=>c.actions[action]?.state==="unclear");
      const done=supporting.filter(c=>c.actions[action].state==="completed");
      const count=supporting.length;
      if (!count && !waived.length && !conflicts.length && !unclear.length) continue;
      const missing=rows.filter(c=>!c.actions[action]);
      const sample=list=>list.slice(0,3).map(c=>c.number);
      cells[action]={count,completed:done.length,waived:waived.length,conflicts:conflicts.length,unclear:unclear.length,
        missing:missing.length,examples:sample(supporting),exceptions:sample([...waived,...conflicts]),unrecorded:sample(missing),
        contrast:contrast(rows,action,count,factors)};
    }
    return {id,total:rows.length,solo:rows.filter(c=>c.impacts.length===1).length,cells,
      routes:[...routes.values()].sort((a,b)=>b.n-a.n).slice(0,3),routeTotal:rows.filter(r=>r.route.length).length};
  }).sort((a,b)=>b.total-a.total || a.id.localeCompare(b.id));
}
