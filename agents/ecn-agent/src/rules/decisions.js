import { digest } from "../ai/knowledge.js";
import { t } from "../i18n.js";
import { canonicalDepartments } from "../learning/intent.js";
import { axes, classify, clean, dimensions, revision, topicById } from "./topics.js";
import { matchesScope } from "./analysis.js";
import { activeCoordinatorRules, coordinatorDecision } from "../routing/coordinator.js";

// The same authority order applies to AI intake, the form and the work plan.
export function publishedDecision(row,config,official,acceptance) {
  return coordinatorDecision(row,activeCoordinatorRules(config,official),acceptance) ||
    reviewedDecision(row,activeReviews(config,official));
}

export function scopeOf(value) {
  if (!value || typeof value!=="object" || Array.isArray(value) ||
    Object.keys(value).some(k=>!axes.includes(k) || typeof value[k]!=="string" || value[k].length>1000)) return null;
  return Object.fromEntries(axes.filter(k=>value[k]).map(k=>[k,value[k]]));
}
export const ruleKey=(id,scope)=>digest([id,scope]);
export const currentRules=pack=>[...new Map((pack?.events || []).map(e=>[e.key,e])).values()];

export function validateReview(pack,study) {
  if (pack?.format!==1 || pack.study!==study || !Array.isArray(pack.events)) throw new Error("Invalid rule review");
  for (const [index,event] of pack.events.entries()) {
    const scope=scopeOf(event.scope);
    if (event.version!==index+1 || !scope || ruleKey(event.id,scope)!==event.key ||
        !["approved","rejected","revoked","stale"].includes(event.status) ||
        !canonicalDepartments(event.departments) || (event.status==="approved" && !event.departments.length) ||
        !Array.isArray(event.examples) || !Number.isFinite(Date.parse(event.at))) throw new Error("Invalid decision");
  }
  return pack;
}

export function activeReviews(config,official) {
  if (!config.jarvisEnabled || config.jarvisLearningEnabled===false || !config.jarvisArchiveEnabled) return [];
  const pack=config.knowledgeSource?.routeReview?.();
  if (!pack || pack.official!==official || pack.revision!==revision ||
      pack.sheetId!==String(config.sheetId) || pack.archiveSheetId!==String(config.archiveSheetId)) return [];
  return currentRules(pack).filter(e=>e.status==="approved" && topicById(e.id)?.mode==="review");
}

function asRule(event) {
  const {title}=topicById(event.id);
  const context=Object.values(event.scope).join(" · ");
  const suffix=context ? " · "+context : "";
  const examples=event.examples.join(", ");
  const sample=event.support+"/"+event.single;
  return {id:"archive-"+event.key,departments:event.departments,examples:event.examples,
    title:{ru:title.ru+suffix,en:title.en+suffix},
    reason:{ru:"Маршрут утверждён в центре правил. "+event.reason+" · Совпадений в архиве "+sample+" · Примеры темы ECN "+examples,
      en:"Route confirmed in the Approval Rules Center. "+event.reason+" · Archive matches "+sample+" · Topic examples ECN "+examples}};
}

// Shared by live routing and historical simulations. Archive cases already
// have normalized attributes and a topic, but no initial conversation state.
export function specificRules(events,id,attrs) {
  const matching=events.filter(e=>e.id===id && matchesScope(attrs,e.scope));
  return matching.filter(e=>!matching.some(other=>other!==e &&
    Object.keys(other.scope).length>Object.keys(e.scope).length && matchesScope(other.scope,e.scope)));
}
export function additionalInstructions(description) {
  const additional=/\b(?:and|then|plus|along with|as well as)\s+(?:please\s+)?(?:change|update|replace|modify|remove|revise|discontinue|reactivate|notify|send|correct)\b/;
  return additional.test(clean(description));
}

// Suggestions never transmit a contact. Conflicting scopes and extra
// instructions require a person to reconcile the work before dispatch.
export function reviewedDecision(row,events) {
  if (!events.length || clean(row.status)!=="initial review" || !clean(row.ecnNumber)) return null;
  const {id,mixed}=classify(row), attrs=dimensions(row);
  const specific=specificRules(events,id,attrs);
  if (!specific.length) return null;
  const event=specific[0];
  const manual=mixed || specific.length!==1 || additionalInstructions(row.description) ||
    !!row.fields?.some(f=>/^comments?\s*\/\s*updates$/i.test(f.title?.trim()) && clean(f.value)) ||
    !!row.discussions?.some(d=>d.comments?.length) ||
    !!row.approvals?.some(a=>a.contacts?.length && !event.departments.includes(a.department)) ||
    row.commentsLoaded===false || row.attachmentsLoaded===false;
  return {manual,rule:asRule(event),version:event.version,hash:digest(specific),reviewed:true};
}
export function reviewedGuidance(events,row) {
  const match=row && reviewedDecision(row,events);
  if (row && (!match || match.manual)) return [];
  return events.flatMap(event=>{
    const rule=asRule(event);
    if (row && rule.id!==match.rule.id) return [];
    return [{id:"coordinator:"+rule.id,kind:"approval",category:"approval",coordinator:true,
      status:"published",version:event.version,at:event.at,title:t(rule.title.ru,rule.title.en),
      text:t(rule.reason.ru,rule.reason.en),type:topicById(event.id).type,
      departments:event.departments,sources:event.examples.map(number=>({number}))}];
  });
}
