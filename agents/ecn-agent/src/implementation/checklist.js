import { randomUUID } from "node:crypto";
import { digest } from "../ai/knowledge.js";
import { rowContentHash } from "../core/task-store.js";
import { language, t } from "../i18n.js";
import { implementationCard } from "./analysis.js";
import { extractActions } from "./extract.js";

export const CHECKLIST_PREFIX="jarvisChecklist/v1/";
const approval=/^approved(?:\s*[-–—]\s*awaiting further action)?$/i;
const downstream=/^customer notification(?:\s*[-–—].*)?$/i;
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
const label=action=>t(...labels[action]);
const departments={planning:"Planning",purchasing:"Purchasing",pricing:"Pricing"};
function stepLabel(action,state) {
  const department=departments[action];
  if (department && state==="recommended")
    return t("Отправить на "+department+" Review","Send for "+department+" review");
  if (department && (state==="requested" || state==="pending"))
    return t("Проверить результат "+department+" Review","Check the "+department+" review outcome");
  return label(action);
}
const stamp=events=>digest(events.map(e=>digest(e)).sort());

// Remember changes to each step independently. No copies of comment text,
// names or attachments are needed outside the current Smartsheet snapshot.
function updateEvidence(record,row) {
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
    record.facts[action]={hash,completed,requests,recheck};
  }
}

function observeRow(row,old,commentsAvailable,at) {
  const number=String(row.ecnNumber || "").trim(), status=String(row.status || "").trim();
  if (!number) return null;
  if (old?.number!==number) old=null;
  if (!approval.test(status) && !(old && downstream.test(status))) return null;
  const source=digest([rowContentHash(row),commentsAvailable]);
  if (old?.source===source) return old;
  const scope=digest([row.ecnType,row.site,row.itemNumber,row.itemDescription,row.description,row.implementation]);
  const record=old || {id:randomUUID(),rowId:row.id,number,createdAt:at,revision:0,history:[]};
  if (record.scope!==scope) Object.assign(record,{scope,facts:{},manual:{},added:[]});
  delete record.manual.verify;
  // A partial read cannot prove that an earlier request disappeared.
  if (commentsAvailable) updateEvidence(record,row);
  return Object.assign(record,{source,commentsAvailable,updatedAt:at,revision:record.revision+1});
}

function choices(state,manual,removable) {
  const allowed=resolved(state) ? ["reopen"] : ["complete","waive"];
  if (manual) allowed.push("reset");
  if (removable) allowed.push("remove");
  return allowed;
}

function project(record,row,{proposals=[],unavailable=false}={},details=true) {
  const {id,rowId,number,createdAt,updatedAt,commentsAvailable}=record;
  const card=implementationCard(row,proposals,{commentsAvailable});
  const items=[], available=[], rules=[];
  for (const step of card.actions) {
    const {action,evidence,proposal}=step;
    let {state,reason}=step;
    const manual=record.manual[action] || null;
    const added=record.added.includes(action);
    const previous=record.facts[action];
    if (state==="unknown" && !previous && !added && !manual && action!=="sap") {
      available.push({action,label:label(action)});
      continue;
    }
    const ruleKey=state==="recommended" ? proposal.key : undefined;
    if (ruleKey) rules.push([ruleKey,proposal.reason]);
    if (previous && !evidence.length) {
      state="unclear";
      reason=t("Прежний источник недоступен. Проверь историю ECN.","Earlier evidence is unavailable. Review the ECN history.");
    } else if (action==="purchasingPlanning" && state==="completed") {
      state="unclear";
    } else if (state==="completed" && previous?.recheck) {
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
    const removable=added && !previous && !ruleKey && !evidence.length;
    items.push({action,label:stepLabel(action,state),state,reason,evidence,manual,ruleKey,allowed:choices(state,manual,removable)});
  }
  const warnings=[];
  if (!commentsAvailable) warnings.push(t("Обсуждения не загружены. Дождись полной синхронизации.",
    "Discussions are unavailable. Wait for a complete sync."));
  if (unavailable) warnings.push(t("Архивные правила недоступны. Проверь актуальность анализа архива.",
    "Archive guidance is unavailable. Check the archive analysis."));
  if (card.mixed) warnings.push(t("В заявке несколько изменений. Проверь каждое отдельно.",
    "This ECN contains several changes. Review each one separately."));
  const basis=digest([rules,unavailable]);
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
    attention:items.filter(i=>["recommended","conflict","unclear"].includes(i.state)).length + Number(!commentsAvailable || unavailable)};
  const task={id,rowId,ecnNumber:number,type:"ecn.implementation",agent:"implementation",source:"smartsheet",
    sourceVersion:digest([id,record.revision,record.source,basis]),status:"WAITING_FOR_USER",
    description:t("Сопровождение ECN ","Required actions for ECN ")+number,priority:/^urgent$/i.test(row.priority) ? 2 : 1,
    createdAt,updatedAt,progress};
  if (details) task.checklist={status:row.status,description:row.description,site:card.site,commentsAvailable,
    warning:warnings.join(" "),items,available,history:record.history.map(entry=>({...entry,label:label(entry.action)}))};
  return {task,basis};
}

export function createChecklistStore({db,transaction,getMeta,putMeta,now}) {
  const keys=CHECKLIST_PREFIX+"*";
  const all=db.prepare("SELECT key,value FROM meta WHERE key GLOB ? ORDER BY key");
  const byId=db.prepare("SELECT value FROM meta WHERE key GLOB ? AND json_extract(value,'$.id')=?");
  const exists=db.prepare("SELECT 1 FROM meta WHERE key GLOB ? LIMIT 1");
  const hasRow=db.prepare("SELECT 1 FROM meta WHERE key=?");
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
    const rows=all.all(keys);
    const key=digest([language(),rows,guide]);
    if (cache?.key!==key) {
      const tasks=rows.map(r=>view(JSON.parse(r.value),guide,false).task)
        .sort((a,b)=>b.priority-a.priority || b.updatedAt.localeCompare(a.updatedAt));
      cache={key,tasks};
    }
    return cache.tasks;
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
      if (decision==="add") record.added.push(action);
      else if (decision==="remove") {
        record.added=record.added.filter(a=>a!==action);
        delete record.manual[action];
      } else if (decision==="reset") delete record.manual[action];
      else if (action!=="verify" || decision==="complete")
        record.manual[action]={decision,at,...(action==="verify" ? {basis} : {})};
      record.history.unshift({action,decision,at});
      record.history=record.history.slice(0,60);
      record.revision++;
      record.updatedAt=at;
      putMeta(CHECKLIST_PREFIX+record.rowId,record);
      return {ok:true};
    });
  }
  return {observe,list,get:(id,guide)=>view(find(id),guide,true).task,act,
    has:id=>!!byId.get(keys,id),any:()=>!!exists.get(keys),hasRow:id=>!!hasRow.get(CHECKLIST_PREFIX+id)};
}
