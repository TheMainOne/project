import { t } from "../i18n.js";
import { grounded, safeAiDraft } from "./ai-safety.js";

export { safeAiDraft };

function index(list,key) {
  const byId=new Map();
  for (const item of list || []) {
    const id=item?.[key];
    if (!id || byId.has(id)) return new Map();
    byId.set(id,item);
  }
  return byId;
}

// Wording, citation order and the language of an explanation can differ.
// Routing, actual responsibility, timing and the reviewed question cannot.
function disposition(d) {
  if (d.outcome==="duplicate") return "duplicate/"+d.primaryId;
  if (d.outcome!=="open") return d.outcome;
  const roles=d.roles.map(r=>r.email+"/"+r.role).sort();
  return JSON.stringify([d.outcome,d.recipient,d.promiseDay,d.topic,roles]);
}

function validate(phase,d,request,packet,records) {
  if (!d || !Array.isArray(d.evidence) || !Array.isArray(d.roles) ||
      d.evidence.some(e=>!e?.id || typeof e.quote!=="string") ||
      d.roles.some(r=>!r?.email || !request.recipients.includes(r.email)) ||
      new Set(d.roles.map(r=>r.email)).size!==d.roles.length ||
      typeof d.reason!=="string" || !d.reason.trim() || typeof d.topic!=="string" ||
      typeof d.promiseDay!=="string" || (d.outcome!=="duplicate" && d.primaryId!=="")) return false;
  const source=records.get(d.sourceId);
  if (!grounded(packet,request,source,d,records)) return false;
  if (d.outcome!=="open") return d.draft==="" && d.recipient==="" && d.promiseDay==="";
  return phase==="investigate" ? d.draft==="" : safeAiDraft(d.draft,d.recipient,source.text);
}

function choose(packet,request,records,phases) {
  const decisions=phases.map(([role,map])=>{
    const d=map.get(request.sourceId);
    return {d,valid:validate(role,d,request,packet,records)};
  });
  const votes=decisions.slice(0,3), [,writer,reviewer,arbiter]=decisions;
  const agrees=({d,valid},other)=>valid && disposition(d)===disposition(other);
  if (reviewer.valid && votes.every(v=>agrees(v,reviewer.d)) && writer.d.draft===reviewer.d.draft) {
    // The arbiter also sees adjacent requests on a contested ECN. A newly
    // detected completion there must still veto an otherwise agreed send.
    if (reviewer.d.outcome==="open" && arbiter.d && !agrees(arbiter,reviewer.d)) return null;
    return reviewer.d;
  }
  if (!arbiter.valid) return null;

  const final=arbiter.d, supporting=votes.filter(v=>agrees(v,final));
  if (final.outcome==="management") return final;
  if (final.outcome!=="open") return supporting.length ? final : null;
  // A fourth role may resolve a wording dispute or a single abstention. It
  // cannot outvote a reported completion, a withdrawal, or a different owner.
  if (supporting.length<2 || !supporting.some(v=>v.d.draft===final.draft)) return null;
  if (votes.some(v=>!agrees(v,final) && v.d?.outcome!=="uncertain")) return null;
  return final;
}

function unclear(request,last,records) {
  const cited=last?.outcome==="uncertain" && Array.isArray(last.evidence) &&
    last.evidence.some(e=>e?.id===request.sourceId) &&
    last.evidence.every(e=>typeof e?.quote==="string" && e.quote.trim() && records.get(e.id)?.text.includes(e.quote));
  return {sourceId:request.sourceId,outcome:"uncertain",primaryId:"",recipient:"",roles:[],
    topic:request.topic,reason:cited && last.reason || t("Не удалось подтвердить решение по исходной переписке.",
      "The original records do not support a consistent decision."),evidence:cited ? last.evidence : [],promiseDay:"",draft:""};
}

export function reconcile(packet,previous) {
  const records=index(packet.records,"id");
  const requests=index(packet.requests,"sourceId");
  const phases=["investigate","draft","review","arbitrate"].map(phase=>
    [phase,index(previous[phase]?.decisions,"sourceId")]);
  const chosen=new Map();
  for (const [sourceId,request] of requests) chosen.set(sourceId,choose(packet,request,records,phases));

  const decisions=[], disputed=[];
  for (const request of packet.requests) {
    const id=request.sourceId;
    let decision=chosen.get(id);
    if (decision?.outcome==="duplicate") {
      const primary=chosen.get(decision.primaryId);
      if (!primary || ["duplicate","informational"].includes(primary.outcome) ||
          (primary.recipient && !request.recipients.includes(primary.recipient))) decision=null;
    }
    if (!decision) {
      if (!previous.arbitrate) disputed.push(id);
      const last=phases[3][1].get(id);
      decision=unclear(request,last,records);
    }
    decisions.push(decision);
  }
  return {decisions,disputed};
}
