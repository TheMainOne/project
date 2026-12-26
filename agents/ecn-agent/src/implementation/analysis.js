import { digest } from "../ai/knowledge.js";
import { t } from "../i18n.js";
import { classify, clean, dimensions, revision as topicRevision, topicById } from "../rules/topics.js";
import { decision, trackedDepartments } from "../approval-monitor/tracking.js";
import { actions, extractActions } from "./extract.js";
import { applyConversations } from "../communication/outcomes.js";
import { requiredReviews } from "../guidance/review-policy.js";

// Increment for changes to the extractor or the interpretation of evidence.
export const revision="1."+topicRevision;
const positive=state=>["completed","requested","pending"].includes(state);
// Only affects the coordinator's review order. These thresholds never enable,
// revoke or change a rule, nor form part of the archived evidence signature.
export const reliabilityCriteria=Object.freeze({minimum:10,support:90,completed:70,written:50});
export const sourceFilters=["written","discussion","note","fieldOnly","descriptionOnly"];
function supportingSources(events) {
  const sources=new Set(events.filter(e=>positive(e.state)).map(e=>e.source));
  const discussion=sources.has("discussion"), note=sources.has("note");
  return {discussion,note,written:discussion || note,
    fieldOnly:sources.size===1 && sources.has("field"),
    descriptionOnly:sources.size===1 && sources.has("description")};
}

function reliability(p,facts) {
  const counts=Object.fromEntries(sourceFilters.map(name=>[name,0]));
  for (const [,,,state,events] of facts) {
    if (!positive(state)) continue;
    const sources=supportingSources(events);
    for (const name of sourceFilters) if (sources[name]) counts[name]++;
  }
  const exceptions=p.notRequired+p.conflicts;
  const criteria=reliabilityCriteria;
  const gaps=[];
  if (p.total<criteria.minimum) gaps.push("sample");
  if (100*p.support<criteria.support*p.total) gaps.push("support");
  if (100*p.completed<criteria.completed*p.total) gaps.push("completed");
  if (100*counts.written<criteria.written*p.support) gaps.push("written");
  if (p.unclear) gaps.push("unclear");
  const level=!p.eligible ? "manual" : exceptions ? "exceptions" : gaps.length ? "limited" : "strong";
  return {level,exceptions,gaps,...counts};
}

const priority={strong:0,limited:1,exceptions:2,manual:3};
const decisionPending=p=>p.status==="pending" || p.status==="stale";
function reviewOrder(a,b) {
  return Number(b.eligible)-Number(a.eligible) || Number(decisionPending(b))-Number(decisionPending(a)) ||
    priority[a.reliability.level]-priority[b.reliability.level] ||
    b.support/b.total-a.support/a.total || b.support-a.support ||
    b.completed-a.completed || b.reliability.written-a.reliability.written ||
    Number(!!a.site)-Number(!!b.site) || a.key.localeCompare(b.key);
}
const proposalKey=(topic,mixed,site,action)=>digest([topic,mixed,site,action]);
const qualified=row=>row.closed && clean(row.number) && clean(row.description);
const safeLink=value=>/^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=\d+$/.test(value) ? value : "";

// A dated request followed by completion is normal. An explicit waiver and
// positive evidence, or reopening after completion, require a human check.
export function outcome(evidence) {
  if (!evidence.length) return "unknown";
  const states=new Set(evidence.map(e=>e.state));
  if (states.has("notRequired")) return [...states].some(positive) ? "conflict" : "notRequired";
  if (states.has("completed")) {
    const last=evidence.filter(e=>e.state==="completed" && e.at).map(e=>e.at).sort().at(-1);
    if (last && evidence.some(e=>["requested","pending"].includes(e.state) && e.at &&
        (last.length===10 || e.at.length===10 ? e.at.slice(0,10)>last.slice(0,10) : e.at>last))) return "conflict";
    return "completed";
  }
  if (states.has("pending")) return "pending";
  if (states.has("requested")) return "requested";
  return "unclear";
}

export function buildImplementationStudy({rows,counts},{version,official,sheetId,archiveSheetId,now=Date.now()}) {
  const totals={raw:rows.size,closed:0,valid:0,duplicates:0,notes:0,withActions:0,mixed:0,...counts};
  const numbers=new Map(), cases=[];
  for (const row of rows.values()) {
    const n=clean(row.number);
    numbers.set(n,(numbers.get(n) || 0)+1);
  }
  for (const row of rows.values()) {
    if (!qualified(row)) continue;
    totals.closed++;
    if (numbers.get(clean(row.number))!==1) { totals.duplicates++; continue; }
    const {id:topic,mixed}=classify(row);
    const evidence=extractActions(row);
    const states={};
    for (const action of new Set(evidence.map(e=>e.action))) {
      states[action]=outcome(evidence.filter(e=>e.action===action));
    }
    if (evidence.length) totals.withActions++;
    if (mixed) totals.mixed++;
    if (row.notes?.length) totals.notes++;
    cases.push({number:row.number,link:safeLink(row.link),topic,mixed,site:dimensions(row).site,
      description:row.description,states,evidence});
  }
  cases.sort((a,b)=>b.number.localeCompare(a.number));
  totals.valid=cases.length;
  return {format:1,revision,official,version,sheetId:String(sheetId),archiveSheetId:String(archiveSheetId),
    at:new Date(now).toISOString(),totals,cases};
}

// Each scope has one vote per distinct ECN. Keep rows with no signal in
// the denominator. Only explicit negative evidence is a waiver.
export function indexStudy(study) {
  const groups=new Map(), index=new Map();
  for (const row of study.cases) {
    for (const site of new Set(["",row.site])) {
      const id=JSON.stringify([row.topic,row.mixed,site]);
      if (!groups.has(id)) groups.set(id,{topic:row.topic,mixed:row.mixed,site,rows:[]});
      groups.get(id).rows.push(row);
    }
  }
  for (const {topic,mixed,site,rows} of groups.values()) {
    const {title,type,mode}=topicById(topic);
    if (site && (mixed || rows.length<3)) continue;
    for (const action of actions) {
      const key=proposalKey(topic,mixed,site,action);
      const p={key,topic,mixed,title,type,site,action,total:rows.length,completed:0,requested:0,notRequired:0,
        conflicts:0,unclear:0,unknown:0};
      const facts=[];
      for (const r of rows) {
        const state=r.states[action] || "unknown";
        const bucket=state==="pending" ? "requested" : state==="conflict" ? "conflicts" : state;
        p[bucket]++;
        facts.push([r.number,r.description,r.site,state,r.evidence.filter(e=>e.action===action)]);
      }
      if (p.unknown===p.total) continue;
      p.support=p.completed+p.requested;
      p.eligible=mode!=="manual" && !mixed && action!=="purchasingPlanning" && p.support>=3;
      p.reliability=reliability(p,facts);
      const signature=digest([revision,study.official,key,facts]);
      index.set(key,{proposal:p,signature,rows});
    }
  }
  return index;
}

export function proposalsFor(index,events) {
  const last=new Map(events.map(e=>[e.key,e]));
  return [...index.values()].map(({proposal:p,signature})=>{
    const event=last.get(p.key);
    const status=!event ? "pending" : event.signature!==signature ? "stale" : event.status;
    return {...p,status,reason:status==="approved" ? event.reason : ""};
  }).sort(reviewOrder);
}

export function exampleMatches(state,filter,row,action) {
  if (sourceFilters.includes(filter)) return positive(state) &&
    supportingSources(row.evidence.filter(e=>e.action===action))[filter];
  if (filter==="exceptions") return state==="notRequired" || state==="conflict";
  if (filter==="support") return positive(state);
  if (filter==="requested") return state==="requested" || state==="pending";
  if (filter==="conflicts") return state==="conflict";
  return filter==="all" || filter===state;
}

function explanation(state,action,proposal) {
  if (state==="conflict") return t("Сведения расходятся. Проверь историю заявки.","Evidence conflicts. Review the timeline.");
  if (state==="notRequired") return t("Есть явное указание пропустить действие. Проверь его применимость.",
    "An explicit waiver was found. Check that it applies.");
  if (action==="purchasingPlanning" && state!=="unknown") return t(
    "Общая запись Purchasing/Planning не указывает, какой отдел участвовал.",
    "The combined entry does not identify the reviewing department.");
  if (state==="recommended") return t("Проверь необходимость действия по утверждённой подсказке. ",
    "Check whether the approved suggestion applies. ")+proposal.reason;
  if (state==="completed") return t("Есть отметка или сообщение о выполнении. Сверь источник.",
    "A field or message indicates completion. Check the source.");
  if (state==="pending" || state==="requested") return t("Есть запрос. Проверь результат перед закрытием.",
    "A request was found. Check the outcome before closure.");
  if (state==="unclear") return t("Есть упоминание без однозначного результата.","A mention has no clear outcome.");
  return t("Нет подтверждения. Сверь процедуру и похожие ECN.","No evidence. Check the procedure and similar ECNs.");
}

export function implementationCard(row,proposals,{sapEnabled=false,commentsAvailable=true,conversations=[]}={}) {
  const {id:topic,mixed}=classify(row), site=dimensions(row).site;
  const evidence=extractActions(row);
  const requirements=new Map(requiredReviews(row).map(review=>[review.id,review]));
  const applicable=proposals.filter(p=>p.topic===topic && p.mixed===mixed && (!p.site || p.site===site));
  const items=actions.map(action=>{
    const matches=applicable.filter(p=>p.action===action);
    const specific=matches.find(p=>p.site), broad=matches.find(p=>!p.site);
    // Never bypass a site decision, including a revoked or stale exception.
    const proposal=specific && specific.status!=="pending" ? specific :
      broad?.status==="approved" ? broad : specific || broad;
    const facts=evidence.filter(e=>e.action===action);
    let state=outcome(facts);
    // A requirement is not a request sent to a person. Leave the dispatch
    // clock and archive extraction tied to real notes and conversations.
    const requirement=requirements.get(action);
    if (requirement && state==="unknown") state="required";
    if (requirement && state==="notRequired") state="conflict";
    const approved=proposal?.eligible && proposal.status==="approved";
    if (state==="unknown" && approved && !mixed && commentsAvailable) state="recommended";
    const reason=state==="required" ? requirement.reason : commentsAvailable ? explanation(state,action,proposal) :
      t("Обсуждения не загружены. Проверь данные в Smartsheet.","Discussions are unavailable. Check Smartsheet.");
    const step={action,state,reason,evidence:facts,proposal,...(requirement ? {requirement} : {})};
    if (requirement && state==="conflict") step.reason+=" "+requirement.reason;
    return commentsAvailable && conversations.length ? applyConversations(step,conversations) : step;
  });
  const tracked=trackedDepartments(row).filter(a=>a.available!==false);
  const reviewClosure=commentsAvailable && !mixed && clean(row.status)==="approved" &&
    tracked.length>0 && !row.approvals?.some(a=>a.available===false) &&
    tracked.every(a=>decision(a)==="approved") && !items.some(i=>["required","requested","pending","conflict","recommended","unclear"].includes(i.state));
  return {id:row.id,number:row.ecnNumber,status:row.status,description:row.description,site,
    title:topicById(topic).title,mixed,commentsAvailable,preApproval:tracked.map(a=>a.department),
    actions:items,closure:reviewClosure ? "check" : "pending",sapEnabled};
}
