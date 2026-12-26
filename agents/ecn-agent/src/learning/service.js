import { t } from "../i18n.js";
import { digest } from "../ai/knowledge.js";
import { applicable, confirmedExamples, correction, evaluate, kinds, knowledgeRevision, rowInfo, ruleSupport, selectedRow } from "./model.js";
import { departments, canonicalDepartments } from "./intent.js";
import { activeCoordinatorRules, coordinatorGuidance } from "../routing/coordinator.js";
import { activeReviews, reviewedGuidance } from "../rules/decisions.js";

export const LEARNING_KEY="jarvisLearning/v1";
const limit=2*1024*1024;
const empty=()=>({revision:0,corrections:{},rules:{},history:[]});
const rowID=value=>typeof value==="string" && /^[1-9]\d{0,18}$/.test(value);
const hash=value=>typeof value==="string" && /^[0-9a-f]{64}$/.test(value);

function fail(status,ru,en) {
  throw Object.assign(new Error(t(ru,en)),{status,code:"LEARNING"});
}
const invalid=()=>fail(400,"Проверь параметры поправки или правила.","Check the correction or rule fields.");
const stale=()=>fail(409,"Данные изменились. Обнови страницу и проверь примеры.","Data changed. Refresh and review the examples.");
function validate(input,required,optional=[]) {
  if (!input || typeof input!=="object" || Array.isArray(input) ||
      !Number.isSafeInteger(input.revision) || input.revision<0 ||
      !required.every(key=>Object.hasOwn(input,key)) ||
      Object.keys(input).some(k=>k!=="revision" && !required.includes(k) && !optional.includes(k))) invalid();
}
function field(value,max,required=false) {
  if (typeof value!=="string" || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(value)) invalid();
  if (value.length>max) fail(413,"Сократи текст поправки или причины.","Shorten the correction or reason.");
  const result=value.replaceAll("\r\n","\n").trim();
  if (required && !result) fail(422,"Укажи исправленный вариант и причину.","Enter the corrected text and reason.");
  return result;
}
function caseLog(action,record) {
  const {group,evidence,...details}=record;
  return {action,...details};
}

export function createLearning({store,config={},approvals,sap,tasks=store.tasks,now=Date.now}) {
  const enabled=()=>config.jarvisLearningEnabled!==false;
  const state=()=>store.shared.get(LEARNING_KEY) || empty();
  const deps={approvals,sap,tasks};
  const observations=()=>confirmedExamples(approvals?.learningExamples?.() || []);
  const viewOf=(saved,revision=knowledgeRevision(config))=>evaluate(saved,store,revision,observations());
  const confirmed=revision=>revision ? activeCoordinatorRules(config,revision) : null;
  function rowFor(id) {
    if (!rowID(id)) invalid();
    const row=store.row(id);
    if (!row?.ecnNumber?.trim()) fail(404,"Выбери ECN с номером из текущего снимка.","Choose a numbered ECN from the current snapshot.");
    return row;
  }
  function overview(rowId) {
    const saved=state(), revision=knowledgeRevision(config);
    const row=rowId==null ? null : rowFor(rowId);
    const rows=store.readRows().filter(r=>r.ecnNumber?.trim()).map(rowInfo).sort((a,b)=>b.number.localeCompare(a.number));
    const view=viewOf(saved,revision);
    const pack=confirmed(revision);
    const reviews=activeReviews(config,revision);
    const guidance=row && enabled() ? [...applicable(row,view),...coordinatorGuidance(pack,row,store.intakeState?.(row.id)?.result),...reviewedGuidance(reviews,row)] : [];
    return {enabled:enabled(),revision:saved.revision,rows,departments,
      ...(config.jarvisArchiveEnabled && config.knowledgeSource?.ruleSnapshot && {rulesEnabled:true}),
      ...(config.jarvisArchiveEnabled && config.knowledgeSource?.implementationSnapshot && {implementationEnabled:true}),
      ...(approvals?.shadow && {shadowEnabled:true}),
      selected:row ? selectedRow(deps,row,revision) : null,...view,history:saved.history,
      rules:[...coordinatorGuidance(pack),...reviewedGuidance(reviews),...view.rules],guidance};
  }
  function summary() {
    const revision=knowledgeRevision(config);
    const view=viewOf(state(),revision);
    return {corrections:view.corrections.length,proposals:view.rules.filter(r=>r.status==="candidate").length,
      active:enabled() ? view.rules.filter(r=>r.status==="published").length +
        (confirmed(revision)?.rules.length || 0) + activeReviews(config,revision).length : 0};
  }
  function guidance(row) {
    if (!enabled() || !row) return [];
    const saved=state();
    const revision=knowledgeRevision(config);
    if (revision===null) return [];
    const existing=Object.keys(saved.rules).length ? applicable(row,viewOf(saved,revision)) : [];
    return [...existing,...coordinatorGuidance(confirmed(revision),row,store.intakeState?.(row.id)?.result),...reviewedGuidance(activeReviews(config,revision),row)];
  }
  function update(input,apply) {
    if (!enabled()) fail(409,"Обучение отключено в панели управления.","Learning is disabled in the control panel.");
    store.shared.update(LEARNING_KEY,previous=>{
      const next=previous ? structuredClone(previous) : empty();
      if (next.revision!==input.revision) stale();
      const metadata={at:new Date(now()).toISOString(),author:"coordinator"};
      const event=apply(next,metadata);
      next.revision++;
      next.history=[{...event,revision:next.revision},...next.history].slice(0,200);
      let size=Buffer.byteLength(JSON.stringify(next));
      // Keep space for withdrawal and revocation even at the history limit.
      while (size>limit && next.history.length>1) size-=1+Buffer.byteLength(JSON.stringify(next.history.pop()));
      if (size>limit)
        fail(429,"Хранилище обучения заполнено. Отзови устаревшие поправки.","Learning storage is full. Withdraw outdated corrections.");
      return next;
    });
    return {ok:true};
  }
  function correct(input) {
    validate(input,["rowId","kind","basis","text","reason"],["original","caseOnly","departments"]);
    if (!rowID(input.rowId) || !kinds.includes(input.kind) || !hash(input.basis) ||
        (Object.hasOwn(input,"caseOnly") && typeof input.caseOnly!=="boolean")) invalid();
    const structured=Object.hasOwn(input,"departments");
    const route=structured ? canonicalDepartments(input.departments) : null;
    if (structured && (!route || input.kind!=="approval")) invalid();
    const original=field(input.original===undefined ? "" : input.original,1800);
    const text=field(input.text,1800,true), reason=field(input.reason,800,true);
    return update(input,(next,metadata)=>{
      const row=rowFor(input.rowId),revision=knowledgeRevision(config);
      if (revision===null) fail(409,"Дождись подключения базы знаний.","Wait for the knowledge base to reconnect.");
      if (selectedRow(deps,row,revision).basis!==input.basis) stale();
      const entry=correction(row,input.kind,{original,text,reason,caseOnly:input.caseOnly===true,
        ...(structured && {departments:route}),revision:next.revision+1,...metadata},revision);
      if (!entry.scope.material && !entry.scope.description && !entry.caseOnly)
        fail(422,"Нет номера материала и описания. Выбери «Только эта ECN».","No item or description. Select “Only this ECN”.");
      const old=next.corrections[entry.id];
      entry.version=(old?.version || next.history.find(h=>h.id===entry.id)?.version || 0)+1;
      next.corrections[entry.id]=entry;
      if (next.withdrawn) delete next.withdrawn[entry.id];
      return caseLog("correct",entry);
    });
  }
  function withdraw(input) {
    validate(input,["id"]);
    if (!hash(input.id)) invalid();
    return update(input,(next,metadata)=>{
      const old=next.corrections[input.id] || viewOf(next).corrections.find(c=>c.automatic && c.id===input.id);
      if (!old) stale();
      // Preserve the exclusion even when the history ring rolls over and
      // when a verified submission arrives after a manual withdrawal.
      if (old.kind==="approval") (next.withdrawn ??= {})[old.id]=true;
      delete next.corrections[input.id];
      return caseLog("withdraw",{...old,...metadata,version:old.version+1});
    });
  }
  function decide(action,input) {
    validate(input,["id","basis",...(action==="publish" ? ["text"] : [])],["reason",...(action==="publish" ? ["departments"] : [])]);
    if (!hash(input.id) || !hash(input.basis)) invalid();
    const structured=Object.hasOwn(input,"departments");
    const route=structured ? canonicalDepartments(input.departments) : null;
    if (structured && !route) invalid();
    const text=action==="publish" ? field(input.text,1800,true) : "";
    const reason=field(input.reason===undefined ? "" : input.reason,800);
    return update(input,(next,metadata)=>{
      const view=viewOf(next);
      const item=view.rules.find(rule=>rule.id===input.id);
      // Revision guards the actual decision on both laptops. Losing a live
      // source must never prevent withdrawal of that very same publication.
      if (!item || (action!=="revoke" && item.basis!==input.basis)) stale();
      const allowed=action==="publish" ? ["candidate","rejected","revoked"].includes(item.status) :
        action==="reject" ? item.status==="candidate" : item.active;
      if (!allowed) fail(409,"Сверь действующие поправки и статус правила.","Review current corrections and the rule status.");
      if (structured && (!item.semantic || item.kind!=="approval")) invalid();
      if (route?.length && JSON.stringify(route)!==JSON.stringify(item.departments))
        fail(422,"Подтвердить можно только отделы из проверенных примеров.","Only the departments supported by the reviewed examples can be confirmed.");
      const status={publish:"published",reject:"rejected",revoke:"revoked"}[action];
      // A suspended publication can outlive its corrections. Revoke exactly
      // what was published, without deciding on any new evidence in its place.
      const prior=action==="revoke" ? next.rules[item.id] : null;
      const sources=prior?.sources || item.sources.map(({rowId,number,version})=>({rowId,number,version}));
      const details={id:item.id,scope:item.scope,kind:item.kind,text:prior?.text || text || item.text,
        ...(structured && {departments:route}),...(prior?.departments && {departments:prior.departments}),
        reason,...metadata,version:item.version+1};
      next.rules[item.id]={...details,support:prior?.support || ruleSupport(item),status,
        ...(action==="publish" && {sources})};
      return {action,...details,sources};
    });
  }
  // An approval receipt or a rule change can affect an open row even when
  // the current Smartsheet snapshot has not changed.
  const stamp=()=>{
    const revision=knowledgeRevision(config);
    return [store.shared.revision(LEARNING_KEY),revision,confirmed(revision)?.hash || "",digest(activeReviews(config,revision)),
      approvals?.learningStamp?.() ?? digest(observations().map(s=>s.revision).sort())].join("/");
  };
  return {overview,summary,guidance,stamp,correct,withdraw,
    publish:input=>decide("publish",input),reject:input=>decide("reject",input),revoke:input=>decide("revoke",input)};
}
