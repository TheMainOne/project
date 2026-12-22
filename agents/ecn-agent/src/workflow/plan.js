import { randomUUID } from "node:crypto";
import { digest } from "../ai/knowledge.js";
import { t } from "../i18n.js";
import { APPROVALS } from "../smartsheet.js";

// Only the coordinator can decide what runs. Workers cannot schedule a tool,
// grant approval or provide the identifier of their successor.
export const graph=Object.freeze({
  intake:[],
  analysis:["intake"],
  knowledge:["analysis"],
  archive:["analysis"],
  attachments:["analysis"],
  route:["knowledge","archive","attachments"],
  review:["route"],
});
const names={
  intake:["Приём и проверка номера","Intake and number check"],
  analysis:["Анализ ECN","ECN analyst"],
  knowledge:["Правила базы знаний","Knowledge agent"],
  archive:["Аналоги в архиве","Archive agent"],
  attachments:["Проверка вложений","Attachment agent"],
  route:["Подбор согласующих","Approval routing"],
  review:["Независимая проверка","Independent review"],
  workflow:["Оркестратор","Orchestrator"],
};
const label=id=>t(...names[id]);
export const passed=s=>["PASS","SKIPPED"].includes(s.state);
export const allowed=plan=>plan.steps.filter(s=>s.state==="QUEUED" &&
  graph[s.id].every(id=>passed(plan.steps.find(p=>p.id===id))));
export const selections=plan=>plan.steps.find(s=>s.id==="review")?.data?.choices ||
  plan.steps.find(s=>s.id==="route")?.data?.choices || [];
const cleanChoice=({department,email})=>({department,email:email.trim().toLowerCase()});
const pairs=choices=>choices.map(c=>c.department+" · "+c.email.toLowerCase()).sort();
const email=/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
const deps=Object.keys(graph);

export function log(plan,id,state,message,at) {
  plan.history.push({id,state,message,at});
  plan.history=plan.history.slice(-80);
}
export function newPlan(row,basis,scope,at,old) {
  const record={id:randomUUID(),rowId:row.id,number:row.ecnNumber,status:row.status,site:row.site,
    description:row.description,scope,basis,version:old?.version,state:"QUEUED",reason:"",updatedAt:at,
    steps:deps.map(id=>({id,state:"QUEUED",attempts:0,summary:"",evidence:[]})),
    history:old?.number===row.ecnNumber ? [...old.history] : []};
  if (old && record.history.length) log(record,"workflow","STALE",
    t("Основания изменились. Предыдущий маршрут снят с проверки.","Inputs changed. The previous route is no longer current."),at);
  log(record,"workflow","QUEUED",t("Запланирована проверка без отправки.","Dry run scheduled."),at);
  return record;
}
export function compact(plan) {
  const done=plan.steps.filter(passed).length;
  const active=plan.steps.filter(s=>s.state==="RUNNING");
  const focus=plan.steps.find(s=>s.state===plan.state && !passed(s)) || allowed(plan)[0];
  const current=active.length ? active.map(s=>label(s.id)).join(" · ") : label(focus?.id || "workflow");
  const {id,rowId,number,description,site,status,state,reason,updatedAt,version,comparison}=plan;
  return {id,rowId,number,description,site,status,state,current,reason,updatedAt,version,comparison,
    runPending:!!plan.manual && state==="QUEUED",
    progress:Math.round(100*done/plan.steps.length),
    choices:state==="STALE" ? [] : selections(plan).map(cleanChoice),
    steps:plan.steps.map(({id,state,summary,evidence,at,attempts,data})=>({id,label:label(id),state,summary,evidence,at,attempts,
      needsReview:!!data?.needsReview})),
    history:plan.history.map(({id,...event})=>({...event,label:label(id)}))};
}

export function stopped(state,summary) {
  return {state,summary,evidence:[],data:{}};
}
const invalid=()=>stopped("BLOCKED",t("Результат агента не прошёл проверку формата.","Agent output failed validation."));
const hold=()=>stopped("HUMAN_REVIEW",t("Нужно сверить отделы, адреса и основания маршрута.",
  "Check departments, contact addresses and supporting evidence."));
const known=new Set(APPROVALS.map(([name])=>name));

// Independent of the worker's verdict. Bind a final PASS to the exact route
// and actual ECF directory. Do not pass arbitrary agent output to a writer.
export function validateStep(id,result,prior,row,columns) {
  if (!result || !["PASS","SKIPPED","WAITING","HUMAN_REVIEW","BLOCKED"].includes(result.state) ||
      typeof result.summary!=="string" || !result.summary.trim() ||
      !Array.isArray(result.evidence) || !result.evidence.every(e=>typeof e==="string") ||
      (result.state==="SKIPPED" && !["archive","attachments"].includes(id))) return invalid();
  const {state,summary,evidence}=result;
  const data=result.data || {};
  const history=result.history || [];
  if (!Array.isArray(history) || !history.every(h=>["REVISE","PASS","HUMAN_REVIEW","BLOCKED","WAITING"].includes(h.state) &&
      typeof h.message==="string") || typeof data!=="object" || Array.isArray(data) ||
      Buffer.byteLength(JSON.stringify(data))>204800) return invalid();
  if (data.choices!==undefined) {
    if (!["route","review"].includes(id) || !Array.isArray(data.choices) || data.choices.length>APPROVALS.length ||
      !data.choices.every(c=>known.has(c?.department) && typeof c.email==="string" && c.email.length<=254 &&
        (!c.email || email.test(c.email))) ||
      new Set(data.choices.map(c=>c.department)).size!==data.choices.length) return invalid();
    data.choices=data.choices.map(cleanChoice);
  }
  if (state==="PASS" && ["route","review"].includes(id)) {
    if (!data.choices?.length || !evidence.some(e=>e.trim()) || !data.basis) return hold();
    if (id==="review") {
      const draft=prior.route.data;
      const rounds=data.rounds ?? 0;
      const revised=rounds>0 && history.filter(h=>h.state==="REVISE").length===rounds;
      const files=prior.attachments.data;
      if (files.needsReview || (files.required && (!files.total || files.unread?.length)) ||
        prior.analysis.data.mixed || prior.analysis.data.questions?.length || prior.knowledge.data.needsReview ||
        !Number.isInteger(rounds) || rounds<0 || rounds>2 || data.basis!==draft.basis ||
        (!revised && digest(pairs(data.choices))!==digest(pairs(draft.choices)))) return hold();
      if (row.approvals?.some(a=>a.contacts?.some(p=>!data.choices.some(c=>c.department===a.department &&
          c.email===p.email?.toLowerCase())))) return hold();
      for (const c of data.choices) {
        const contactId=APPROVALS.find(([name])=>name===c.department)[1];
        const col=columns.find(f=>f.columnId===contactId);
        const slot=row.approvals?.find(a=>a.department===c.department);
        if (!c.email || !slot?.available || col?.type!=="CONTACT_LIST" ||
          (!col.contactOptions?.some(o=>o.email?.toLowerCase()===c.email) &&
           !slot.contacts?.some(o=>o.email?.toLowerCase()===c.email))) return hold();
      }
    }
  }
  return {state,summary:summary.slice(0,2000),evidence:evidence.slice(0,40).map(s=>s.slice(0,800)),
    data,history:history.slice(0,10).map(h=>({state:h.state,message:h.message.slice(0,1000)}))};
}

// Compare predictions only after Smartsheet has actually changed stage.
export function compareAssignments(plan,row) {
  if (!row || plan.state!=="READY" || row.status!=="Sent for Approvals" ||
      !row.approvals?.length || row.approvals.some(a=>!a.available)) return;
  const actual=row.approvals.flatMap(a=>a.contacts.map(c=>({department:a.department,email:c.email})));
  if (!actual.length || actual.some(c=>!email.test(c.email))) return;
  const expected=pairs(selections(plan)), seen=pairs(actual);
  const added=seen.filter(x=>!expected.includes(x)), removed=expected.filter(x=>!seen.includes(x));
  return {matched:!added.length && !removed.length,added,removed};
}
