import { digest } from "../ai/knowledge.js";
import { t } from "../i18n.js";
import { classify, clean, dimensions, revision as topicRevision, topicById } from "../rules/topics.js";
import { decision, trackedDepartments } from "../approval-monitor/tracking.js";
import { actions, extractActions } from "./extract.js";

// Increment for changes to the extractor or the interpretation of evidence.
export const revision="1."+topicRevision;
const positive=state=>["completed","requested","pending"].includes(state);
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
  }).sort((a,b)=>Number(b.eligible)-Number(a.eligible) || Number(!!a.site)-Number(!!b.site) ||
    b.support-a.support || a.key.localeCompare(b.key));
}

export function exampleMatches(state,filter) {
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

export function implementationCard(row,proposals,{sapEnabled=false,commentsAvailable=true}={}) {
  const {id:topic,mixed}=classify(row), site=dimensions(row).site;
  const evidence=extractActions(row);
  const applicable=proposals.filter(p=>p.topic===topic && p.mixed===mixed && (!p.site || p.site===site));
  const items=actions.map(action=>{
    const matches=applicable.filter(p=>p.action===action);
    const specific=matches.find(p=>p.site), broad=matches.find(p=>!p.site);
    // Never bypass a site decision, including a revoked or stale exception.
    const proposal=specific && specific.status!=="pending" ? specific :
      broad?.status==="approved" ? broad : specific || broad;
    const facts=evidence.filter(e=>e.action===action);
    let state=outcome(facts);
    const approved=proposal?.eligible && proposal.status==="approved";
    if (state==="unknown" && approved && !mixed && commentsAvailable) state="recommended";
    const reason=commentsAvailable ? explanation(state,action,proposal) :
      t("Обсуждения не загружены. Проверь данные в Smartsheet.","Discussions are unavailable. Check Smartsheet.");
    return {action,state,reason,evidence:facts,proposal};
  });
  const tracked=trackedDepartments(row).filter(a=>a.available!==false);
  const reviewClosure=commentsAvailable && !mixed && clean(row.status)==="approved" &&
    tracked.length>0 && !row.approvals?.some(a=>a.available===false) &&
    tracked.every(a=>decision(a)==="approved") && !items.some(i=>["requested","pending","conflict","recommended","unclear"].includes(i.state));
  return {id:row.id,number:row.ecnNumber,status:row.status,description:row.description,site,
    title:topicById(topic).title,mixed,commentsAvailable,preApproval:tracked.map(a=>a.department),
    actions:items,closure:reviewClosure ? "check" : "pending",sapEnabled};
}
