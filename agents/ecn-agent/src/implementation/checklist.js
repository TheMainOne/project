import { randomUUID } from "node:crypto";
import { digest } from "../ai/knowledge.js";
import { rowContentHash } from "../core/task-store.js";
import { language, t } from "../i18n.js";
import { implementationCard, outcome } from "./analysis.js";
import { extractActions } from "./extract.js";
import { conversationsFor } from "../communication/outcomes.js";
import { isDownstreamStatus } from "../guidance/workflow.js";

export const CHECKLIST_PREFIX="jarvisChecklist/v1/";
const approval=/^approved(?:\s*[-–—]\s*awaiting further action)?$/i;
const resolved=state=>state==="completed" || state==="notRequired";
const fail=status=>{throw Object.assign(new Error("Checklist request rejected"),{status});};
const labels={
  planning:["Проверка Planning","Planning review"],
  purchasing:["Проверка Purchasing","Purchasing review"],
  purchasingPlanning:["Уточнить отдел для проверки Purchasing/Planning","Clarify the Purchasing/Planning review"],
  pricing:["Проверка Pricing","Pricing review"],
  customerNotification:["Уведомление клиента","Customer notification"],
  drawings:["Чертежи","Drawings"],
  costRoll:["Пересчёт себестоимости","Cost roll"],
  packagingSpec:["Спецификация упаковки","Packaging specification"],
  sap:["Обновление SAP","SAP update"],
  verify:["Проверить выполнение изменений","Verify implementation"],
  close:["Завершить и закрыть ECN в Smartsheet","Complete and close ECN in Smartsheet"],
};
export function implementationLabel(action) {
  return Object.hasOwn(labels,action) ? t(...labels[action]) : t("Другой запрос","Other request");
}
const label=implementationLabel;
const departments={planning:"Planning",purchasing:"Purchasing",pricing:"Pricing"};
function stepLabel(action,state) {
  const department=departments[action];
  if (department && (state==="required" || state==="recommended"))
    return t("Отправить на "+department+" Review","Send for "+department+" review");
  if (department && (state==="requested" || state==="pending"))
    return t("Проверить результат "+department+" Review","Check the "+department+" review outcome");
  return label(action);
}
const stamp=events=>digest(events.map(e=>digest(e)).sort());

// Remember changes to each step independently. No copies of comment text,
// names or attachments are needed outside the current Smartsheet snapshot.
function updateEvidence(record,row,at) {
  const events=extractActions(row);
  const actions=new Set([...Object.keys(record.facts),...events.map(e=>e.action)]);
  for (const action of actions) {
    const facts=events.filter(e=>e.action===action);
    const hash=stamp(facts);
    const old=record.facts[action];
    if (old?.hash===hash) continue;
    delete record.manual[action];
    const completed=stamp(facts.filter(e=>e.state==="completed"));
    const requests=facts.filter(e=>["requested","pending"].includes(e.state)).map(e=>digest(e));
    // An undated checked box must not silently clear a subsequent request.
    const recheck=!!old && old.completed===completed && requests.length>0 &&
      (old.recheck || requests.some(id=>!old.requests.includes(id)));
    // An undated request is only known to have existed since we saw it.
    // Do not backdate it to the approval or restart the clock at every poll.
    const observedAt=requests.length && old && requests.every(id=>old.requests.includes(id))
      ? old.observedAt || at : requests.length ? at : null;
    record.facts[action]={hash,completed,requests,recheck,observedAt};
    const assigned=record.assignments?.[action];
    if (assigned && (!facts.length || (!recheck && resolved(outcome(facts))))) {
      // A completion phrase from the former recipient must not erase the
      // new owner before the conversation is checked against that owner.
      const unsettled=assigned.checkReplies && conversationsFor(row,{conversationEnabled:true,now:at},record.assignments)
        .some(c=>c.action===action && c.state!=="completed");
      if (!unsettled) delete record.assignments[action];
    }
  }
}

function observeRow(row,old,commentsAvailable,at) {
  const number=String(row.ecnNumber || "").trim(), status=String(row.status || "").trim();
  if (!number) return null;
  if (old?.number!==number) old=null;
  // Retain the cycle while the sheet is on hold. Do not process evidence
  // or wake reminders until we can compare the resumed scope and snapshot.
  if (/^on\s+hold$/i.test(status)) {
    if (!old || old.suspended) return old;
    return {...old,suspended:true,updatedAt:at,revision:old.revision+1};
  }
  if (!approval.test(status)) {
    // Keep the same owner, decisions and due date through specialist rounds.
    // A sheet can also be first observed after a review has already been sent.
    if (!isDownstreamStatus(status) && !(old && /^customer notification(?:\s*[-–—].*)?$/i.test(status))) return null;
    if (!old && !(commentsAvailable && extractActions(row).some(e=>e.source==="discussion" &&
        ["purchasing","planning"].includes(e.action) && ["requested","pending"].includes(e.state)))) return null;
  }
  const source=digest([rowContentHash(row),commentsAvailable]);
  if (old?.suspended) {
    delete old.suspended;
    old.updatedAt=at;
    old.revision++;
  }
  if (old?.source===source) {
    // Older checklists recorded request IDs without observation times.
    // The previous save is a conservative lower bound for an undated note.
    let migrated=false;
    for (const fact of Object.values(old.facts)) {
      if (fact.requests.length && !fact.observedAt) {
        fact.observedAt=old.updatedAt;
        migrated=true;
      }
    }
    if (migrated) old.revision++;
    return old;
  }
  const scope=digest([row.ecnType,row.site,row.itemNumber,row.itemDescription,row.description,row.implementation]);
  const record=old || {id:randomUUID(),rowId:row.id,number,createdAt:at,revision:0,history:[]};
  if (record.scope!==scope) Object.assign(record,{scope,facts:{},manual:{},added:[],assignments:{},cutoffs:{}});
  delete record.manual.verify;
  if (record.assignments) delete record.assignments.close;
  // A partial read cannot prove that an earlier request disappeared.
  if (commentsAvailable) updateEvidence(record,row,at);
  return Object.assign(record,{source,commentsAvailable,updatedAt:at,revision:record.revision+1});
}

function choices(state,manual,removable) {
  const allowed=resolved(state) ? ["reopen"] : ["complete","waive"];
  if (manual) allowed.push("reset");
  if (removable) allowed.push("remove");
  return allowed;
}

function project(record,row,guide={},details=true) {
  const {proposals=[],unavailable=false}=guide;
  const {id,rowId,number,createdAt,updatedAt,commentsAvailable}=record;
  const conversations=commentsAvailable ? conversationsFor(row,guide,record.assignments) : [];
  const card=implementationCard(row,proposals,{commentsAvailable,conversations});
  const items=[], available=[], rules=[];
  for (const step of card.actions) {
    const {action,evidence,proposal,requirement}=step;
    let {state,reason}=step;
    const decision=record.manual[action];
    const manual=decision && !conversations.some(c=>c.action===action && c.since>decision.at) ? decision : null;
    const added=record.added.includes(action);
    const previous=record.facts[action];
    const assigned=record.assignments?.[action];
    if (state==="unknown" && !previous && !added && !manual && !assigned && action!=="sap") {
      available.push({action,label:label(action)});
      continue;
    }
    const ruleKey=state==="recommended" ? proposal.key : undefined;
    if (ruleKey) rules.push([ruleKey,proposal.reason]);
    if (requirement) rules.push([action,requirement.rule]);
    if (previous && !evidence.length) {
      state="unclear";
      reason=t("Прежний источник недоступен. Проверь историю ECN.","Earlier evidence is unavailable. Review the ECN history.");
    } else if (action==="purchasingPlanning" && state==="completed") {
      state="unclear";
    } else if (state==="completed" && previous?.recheck && step.conversation?.state!=="completed") {
      state="conflict";
      reason=t("После отметки о выполнении появился новый запрос. Проверь результат.",
        "A new request appeared after completion. Check the outcome.");
    } else if (state==="unknown") {
      state="open";
      reason=action==="sap" ? t("Проверь, нужны ли изменения в SAP. Если они не нужны, отметь это.",
        "Check whether SAP needs an update. Mark this step as not required if it does not.") :
        t("Проверь необходимость действия и результат.","Check whether this action is needed and verify the outcome.");
    }
    if (manual) state={complete:"completed",waive:"notRequired",reopen:"open"}[manual.decision];
    const removable=(added || !!assigned) && !previous && !ruleKey && !requirement && !evidence.length && action!=="sap";
    items.push({action,label:stepLabel(action,state),state,reason,evidence,manual,ruleKey,allowed:choices(state,manual,removable),
      ...(step.conversation ? {conversation:step.conversation} : {})});
  }
  const warnings=[];
  if (!commentsAvailable) warnings.push(t("Обсуждения не загружены. Дождись полной синхронизации.",
    "Discussions are unavailable. Wait for a complete sync."));
  if (unavailable) warnings.push(t("Архивные правила недоступны. Проверь актуальность анализа архива.",
    "Archive guidance is unavailable. Check the archive analysis."));
  if (card.mixed) warnings.push(t("В заявке несколько изменений. Проверь каждое отдельно.",
    "This ECN contains several changes. Review each one separately."));
  // Verification is tied to these specific threads, independent of UI language.
  const basis=digest([rules,unavailable,...conversations.map(c=>[c.action,c.sourceId,c.replyId,c.state])]);
  const ready=commentsAvailable && !unavailable && items.every(i=>resolved(i.state));
  const verified=ready && record.manual.verify?.basis===basis;
  items.push({action:"verify",label:label("verify"),state:verified ? "completed" : ready ? "open" : "blocked",
    reason:ready ? t("Сверь результат с запросом и подтверждениями в ECN.","Check the result against the request and ECN evidence.") :
      t("Сначала проверь данные и заверши открытые пункты.","Check the data and resolve open steps first."),
    evidence:[],manual:verified ? record.manual.verify : null,allowed:verified ? ["reopen"] : ready ? ["complete"] : []});
  items.push({action:"close",label:label("close"),state:verified ? "open" : "blocked",manual:null,allowed:[],evidence:[],
    reason:verified ? t("Закрой ECN в Smartsheet. После синхронизации задача исчезнет из очереди.",
      "Close the ECN in Smartsheet. The task leaves the queue after sync.") :
      t("Сначала подтверди выполнение изменений.","Verify implementation first.")});
  const progress={done:items.filter(i=>resolved(i.state)).length,total:items.length,
    attention:items.filter(i=>["required","recommended","conflict","unclear"].includes(i.state)).length + Number(!commentsAvailable || unavailable)};
  const task={id,rowId,ecnNumber:number,type:"ecn.implementation",agent:"implementation",source:"smartsheet",
    sourceVersion:digest([id,record.revision,record.source,basis]),status:"WAITING_FOR_USER",
    description:t("Сопровождение ECN ","Required actions for ECN ")+number,priority:/^urgent$/i.test(row.priority) ? 2 : 1,
    createdAt,updatedAt,progress};
  if (details) task.checklist={status:row.status,description:row.description,site:card.site,commentsAvailable,
    warning:warnings.join(" "),items,available,history:record.history.map(entry=>({...entry,label:label(entry.action)}))};
  return {task,basis,conversations};
}

export function createChecklistStore({db,transaction,getMeta,putMeta,now}) {
  const keys=CHECKLIST_PREFIX+"*";
  const all=db.prepare("SELECT key,value FROM meta WHERE key GLOB ? ORDER BY key");
  const active=" AND json_extract(value,'$.suspended') IS NOT 1";
  const visible=db.prepare("SELECT key,value FROM meta WHERE key GLOB ?"+active+" ORDER BY key");
  const byId=db.prepare("SELECT value FROM meta WHERE key GLOB ? AND json_extract(value,'$.id')=?"+active);
  const exists=db.prepare("SELECT 1 FROM meta WHERE key GLOB ?"+active+" LIMIT 1");
  const hasRow=db.prepare("SELECT 1 FROM meta WHERE key=?"+active);
  const remove=db.prepare("DELETE FROM meta WHERE key=?");
  const snapshot=db.prepare("SELECT snapshot FROM rows WHERE id=?");
  const find=id=>{
    const row=byId.get(keys,id);
    return row && JSON.parse(row.value);
  };
  const timestamp=()=>new Date(now()).toISOString();

  // Runs inside saveSheet's transaction, also once on upgrade for rows
  // that were already approved before this feature was installed.
  function observe(rows,commentsAvailable) {
    const pending=new Map(all.all(keys).map(({key,value})=>[key,JSON.parse(value)])), at=timestamp();
    for (const row of rows) {
      const key=CHECKLIST_PREFIX+row.id;
      const old=pending.get(key), revision=old?.revision;
      const next=observeRow(row,old,commentsAvailable,at);
      if (!next) continue;
      if (next.revision!==revision || next.id!==old?.id) putMeta(key,next);
      pending.delete(key);
    }
    for (const key of pending.keys()) remove.run(key);
  }
  function view(record,guide,details) {
    const data=record && snapshot.get(record.rowId);
    if (!data) fail(404);
    const result=project(record,JSON.parse(data.snapshot),guide,details);
    if (details) {
      const url=getMeta("sheet")?.permalink?.split(/[?#]/)[0];
      if (/^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+$/.test(url) && /^\d+$/.test(record.rowId))
        result.task.checklist.link=url+"?rowId="+record.rowId;
    }
    return result;
  }
  // Polling the queue should not parse every discussion on every refresh.
  // Details and decisions always read the current row and its evidence.
  let cache;
  function list(guide) {
    const rows=visible.all(keys);
    const key=digest([language(),rows,guide]);
    if (cache?.key!==key) {
      const tasks=rows.map(r=>view(JSON.parse(r.value),guide,false).task)
        .sort((a,b)=>b.priority-a.priority || b.updatedAt.localeCompare(a.updatedAt));
      cache={key,tasks};
    }
    return cache.tasks;
  }
  function saveDecision(record,action,decision,at) {
    record.history.unshift({action,decision,at});
    record.history=record.history.slice(0,60);
    record.revision++;
    record.updatedAt=at;
    putMeta(CHECKLIST_PREFIX+record.rowId,record);
    return {ok:true};
  }
  function act(id,{version,action,decision},guide) {
    return transaction(()=>{
      const record=find(id);
      const {task,basis}=view(record,guide,true);
      if (task.sourceVersion!==version) fail(409);
      const {items,available}=task.checklist;
      const item=items.find(i=>i.action===action);
      if (decision==="add" ? !available.some(i=>i.action===action) : !item?.allowed.includes(decision)) fail(400);
      const at=timestamp();
      delete record.manual.verify;
      // New evidence may clear a manual state. Do not let an earlier
      // dispatch start a new wait or supply a recipient in the next cycle.
      record.cutoffs ??= {};
      if (["complete","waive","reopen"].includes(decision)) record.cutoffs[action]=at;
      else if (["remove","reset"].includes(decision)) delete record.cutoffs[action];
      if (record.assignments) {
        delete record.assignments.close;
        if (["remove","complete","waive","reopen"].includes(decision)) delete record.assignments[action];
      }
      if (decision==="add") record.added.push(action);
      else if (decision==="remove") {
        record.added=record.added.filter(a=>a!==action);
        delete record.manual[action];
      } else if (decision==="reset") delete record.manual[action];
      else if (action!=="verify" || decision==="complete")
        record.manual[action]={decision,at,...(action==="verify" ? {basis} : {})};
      return saveDecision(record,action,decision,at);
    });
  }
  function assign({id,version,action,owner,dueDate},guide) {
    return transaction(()=>{
      const record=find(id);
      const {task}=view(record,guide,true);
      if (task.sourceVersion!==version) fail(409);
      const step=task.checklist.items.find(i=>i.action===action);
      if (!step || resolved(step.state) || step.state==="blocked") fail(400);
      const at=timestamp();
      record.assignments ??= {};
      if (owner || dueDate) record.assignments[action]={owner,dueDate,at,
        ...(owner && guide?.conversationEnabled ? {checkReplies:true} : {})};
      else delete record.assignments[action];
      return saveDecision(record,action,owner || dueDate ? "assign" : "unassign",at);
    });
  }
  function monitoringRows(guide) {
    return visible.all(keys).map(({value})=>{
      const record=JSON.parse(value);
      const row=JSON.parse(snapshot.get(record.rowId).snapshot);
      const {task,conversations}=project(record,row,guide);
      return {row,task,conversations,assignments:record.assignments || {},
        facts:record.facts,cutoffs:record.cutoffs || {}};
    });
  }
  return {observe,list,get:(id,guide)=>view(find(id),guide,true).task,act,
    assign,monitoringRows,stamp:()=>digest(all.all(keys)),
    assignmentsFor:rowId=>{
      const record=getMeta(CHECKLIST_PREFIX+rowId);
      return record && !record.suspended ? record.assignments || {} : {};
    },
    has:id=>!!byId.get(keys,id),any:()=>!!exists.get(keys),hasRow:id=>!!hasRow.get(CHECKLIST_PREFIX+id)};
}
