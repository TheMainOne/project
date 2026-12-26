import { AiError } from "../ai/attachments.js";
import { digest } from "../ai/knowledge.js";
import { t } from "../i18n.js";
import { CHECKLIST_PREFIX } from "../implementation/checklist.js";
import { conversationsFor } from "../communication/outcomes.js";
import { clean } from "../rules/topics.js";
import { actionLabels } from "./actions.js";
import { detectImpacts, impactRules, impactActionLabels, stageOf, suppressedActions } from "./impact.js";
import { actionStats } from "./similar.js";
import { timelineSources } from "./timeline.js";

export const EXECUTION_PREFIX="jarvisExecution/v1/";
const stages={
  preApproval:["Предварительное согласование","Pre-Approval"],
  implementation:["Выполнение изменений","Implementation"],
  review:["Проверки и подписи","Reviews and signatures"],
  notification:["Уведомления и согласие клиента","Notifications and customer approval"],
  closure:["Проверка и закрытие","Verification and closure"],
};
const labels={...actionLabels,...impactActionLabels,
  documents:["Сверить вложения и ревизии","Check attachments and revisions"],
  scope:["Уточнить объём работ","Clarify the scope of work"],
  implementationReview:["Сверить роли Implementation Review","Check implementation reviewers"],
  completionNotice:["Проверить внутреннее уведомление о завершении","Check internal completion notice"],
  verify:["Проверить выполнение плана","Verify the execution plan"],
  close:["Закрыть ECN в Smartsheet","Close the ECN in Smartsheet"],
};
const resolved=item=>!item.recheck && ["completed","notRequired"].includes(item.status);
const unique=list=>[...new Set(list.filter(Boolean))];
const sourceName=key=>key==="answer" ? t("Твой ответ","Your answer") : timelineSources[key] ? t(...timelineSources[key]) : key;
const stale=()=>{throw new AiError(409,t("План изменился. Обнови его и проверь отметку.","The plan changed. Reload and review the decision."));};
const invalid=()=>{throw new AiError(400,t("Проверь шаг, отметку и причину.","Check the step, decision and reason."));};

// Compare like-for-like records for each factor. Missing observations stay
// in the denominator. A combination of factors is never counted as N cases.
function archiveEvidence(items,impacts,study,row,info,blocked) {
  if (!study || !info.type) return;
  const factors=impacts.filter(i=>!i.conditional);
  if (!factors.length) return;
  const number=clean(row.ecnNumber);
  const cases=study.cases.filter(c=>c.type===info.type && clean(c.number)!==number &&
    !(info.site && c.site && info.site!==c.site));
  const pools=factors.map(f=>({label:f.label,rows:cases.filter(c=>c.impacts.includes(f.id))}));
  if (pools.length>1) pools.unshift({label:t("Сочетание изменений","Combined changes"),
    rows:pools[0].rows.filter(c=>factors.every(f=>c.impacts.includes(f.id)))});
  const candidates=new Map();
  for (const {label,rows} of pools) {
    if (rows.length<3) continue;
    for (const id of unique(rows.flatMap(c=>Object.keys(c.actions)))) {
      if (blocked.has(id) || !labels[id] || items.get(id)?.total || candidates.has(id)) continue;
      const stats=actionStats(rows,id);
      if (!stats.count && !stats.waived) continue;
      if (!items.has(id) && !stats.likely) continue;
      candidates.set(id,{label,...stats});
    }
  }
  for (const [id,stats] of candidates) {
    const item=items.get(id) || {id,label:t(...labels[id]),status:"likely",reason:"",
      departments:[],examples:[],sources:[]};
    const {label,count,completed,total,support,exception,waived,conflicts}=stats;
    if (!item.current && item.status==="check" && stats.likely && !id.startsWith("customer")) item.status="likely";
    Object.assign(item,{count,total});
    item.reason=[item.reason,t("Фактор в архиве · ","Archive factor · ")+label+". "+
      t("Выполнено ","Completed ")+completed+t(", запрошено или ожидается ",", requested or pending ")+(count-completed)+
      t(", исключено ",", waived ")+waived+t(", противоречий ",", conflicts ")+conflicts+
      t(", без ясного ответа ",", no clear evidence ")+(total-count-waived-conflicts)+"."].filter(Boolean).join(" ");
    for (const c of [...support.slice(0,2),exception].filter(Boolean)) {
      const event=c.actions[id];
      item.examples.push({archived:true,number:c.number,link:c.link,source:sourceName(event.source),excerpt:event.quote});
    }
    items.set(id,item);
  }
}

function collectWork({row,card,study,kb,info,signals,checklist,impacts,clarification,ai}) {
  const items=new Map(), blocked=suppressedActions(row);
  const current=new Map(signals.map(s=>[s.action,s]));
  function add(id,reason,source,departments=[],status="check",stage=stageOf(id)) {
    const item=items.get(id) || {id,label:t(...labels[id]),status,stage,reason:"",departments:[],examples:[],sources:[]};
    if (status==="required" && !item.current) item.status="required";
    if (reason && !item.reason.includes(reason)) item.reason=[item.reason,reason].filter(Boolean).join(" ");
    item.sources=unique([...item.sources,source]);
    item.departments=unique([...item.departments,...departments]);
    items.set(id,item);
    return item;
  }
  for (const a of card.actions) {
    const signal=current.get(a.id);
    if (blocked.has(a.id) && !signal && !a.reviewRule) continue;
    items.set(a.id,{...a,current:!!signal,sources:a.sources || [],
      examples:a.examples.map(e=>({...e,archived:clean(e.number)!==clean(row.ecnNumber)}))});
  }
  for (const {action:id,state,evidence} of signals) {
    if (!items.has(id) && labels[id]) {
      const status=state==="requested" ? "required" : state==="completed" ? "completed" : "check";
      const item=add(id,state==="conflict" ? t("Противоречивые сведения в ECN.","Conflicting evidence in this ECN.") :
        t("Сверь запись в текущей ECN.","Check the evidence in this ECN."),null,[],status);
      item.current=true;
      item.examples=evidence.slice(-2).map(e=>({number:row.ecnNumber,excerpt:e.quote,source:sourceName(e.source)}));
    }
    const item=items.get(id);
    if (!item) continue;
    item.sources=unique([...item.sources,...evidence.map(e=>sourceName(e.source))]);
    if (id==="purchasingPlanning" && item.status==="completed") item.status="check";
    if (checklist?.facts?.[id]?.recheck && item.status==="completed") {
      item.status="check";
      item.reason=t("После выполнения появился ещё один запрос. Проверь результат.","A further request followed completion. Verify the result.");
    }
  }
  const byFactor=new Map(impacts.map(i=>[i.id,i]));
  const rules=impactRules(impacts,row,kb.sections);
  for (const rule of rules) {
    const factor=byFactor.get(rule.impactId);
    const item=items.get(rule.id);
    if (item && (resolved(item) || item.reviewRule)) continue;
    const source=factor.label+(factor.conditional ? t(" (уточнить)"," (check)") : "")+" · "+sourceName(rule.source);
    add(rule.id,rule.reason,source,rule.departments,rule.status,rule.stage);
  }
  for (const item of items.values()) {
    const relevant=rules.filter(r=>r.id===item.id);
    if (!item.reviewRule && relevant.length && relevant.every(r=>byFactor.get(r.impactId).conditional) &&
        !current.get(item.id)?.evidence.some(e=>e.source!=="description")) {
      item.status="check";
      item.reason=t("Подтверди, выполняется ли условие в описании. ","Check whether the condition in the request applies. ")+item.reason;
    }
  }
  archiveEvidence(items,impacts,study,row,info,blocked);
  // Evidence from the current row, explicit answers and manual decisions
  // outrank a model. An inferred waiver never silently cancels required work.
  for (const a of ai?.intake.actions || []) {
    if (!labels[a.id]) continue;
    const old=items.get(a.id);
    // The sheet and the coordinator's review rules outrank an old model
    // recommendation. Do not attach contradictory AI prose to a known step.
    if (old?.reviewRule || (["purchasing","planning"].includes(a.id) && current.has(a.id))) continue;
    const previous=old?.status;
    const reason="OpenAI · "+a.text;
    const item=add(a.id,reason,"OpenAI");
    const refs=ai.sources.filter(s=>a.sources.includes(s.id));
    item.sources=unique([...item.sources,...refs.map(s=>s.label)]);
    if (current.has(a.id)) continue;
    if ((previous==="required" && a.status==="notRequired") ||
        (a.status==="required" && (previous==="notRequired" || blocked.has(a.id)))) {
      item.status="check";
      item.conflict=true;
    } else if (a.status==="notRequired") {
      item.status=ai.intake.manual || old ? "check" : "notRequired";
    } else if (previous!=="required" && !(previous==="likely" && a.status==="check" &&
        ["planning","purchasing"].includes(a.id))) item.status=a.status;
  }
  // Answers describe scope, never completion. Retain observations from the
  // sheet. Opposing instructions require a review rather than a silent waiver.
  for (const effect of clarification.effects) {
    const {id,questionId,status,reason,departments}=effect;
    if (!Object.hasOwn(labels,id)) continue;
    const prior=items.get(id)?.status;
    const q=clarification.questions.find(question=>question.id===questionId);
    const source=[sourceName("answer"),q?.label,q?.options.find(o=>o.value===q.value)?.label].filter(Boolean).join(" · ");
    const item=add(id,"",source,departments,"check");
    item.reason=[reason,item.reason].filter(Boolean).join(" ");
    if (prior==="completed" || current.get(id)?.state==="conflict") continue;
    if ((prior==="notRequired" && status==="required") ||
        (["required","pending"].includes(prior) && status==="notRequired")) {
      item.conflict=true;
      item.status="check";
      item.reason=t("Ответ расходится с другими указаниями. Сверь условия. ",
        "Your answer conflicts with other instructions. Verify the conditions. ")+item.reason;
    } else if (!item.conflict && (!item.current || current.get(id)?.state==="unclear") && status!=="check") {
      item.status=status;
    }
  }
  if (!items.size && !impacts.length)
    add("scope",t("По заявке нет надёжных подсказок. Уточни, какие действия нужны до закрытия.",
      "There is insufficient evidence. Confirm which steps are needed before closure."),"JARVIS");
  for (const [kind,id,stage] of [["implementation","implementationReview","review"],["completion","completionNotice","notification"]]) {
    const matches=card.route.matrix.filter(m=>m[kind]?.length);
    if (!matches.length) continue;
    const reason=kind==="implementation" ?
      t("Сверь участников проверки результата по применимой строке матрицы.","Confirm who should review implementation under the applicable matrix row.") :
      t("При завершении проверь внутренних получателей по применимой строке матрицы.","Check internal recipients at completion under the applicable matrix row.");
    add(id,reason,"DWKID-7206 · "+matches.map(m=>m.line).join(", "),matches.length===1 && matches[0].confidence==="exact" ? matches[0][kind] : [],"check",stage);
  }
  if (row.attachments?.length || /\b(?:attached|attachments?)\b|вложен|приложен/i.test(row.description)) {
    add("documents",row.attachments?.length ?
      t("Проверь содержимое и ревизии приложенных файлов.","Review the attached files and their revisions.") :
      t("В описании упомянуто вложение. Проверь, доступно ли оно.","The request mentions an attachment. Check that it is available."),
      "Smartsheet");
  }
  if (checklist) {
    for (const id of unique(["sap",...(checklist.added || []),...Object.keys(checklist.manual || {}),...Object.keys(checklist.assignments || {})]))
      if (labels[id] && !["verify","close"].includes(id) && !items.has(id))
        add(id,t("Проверь необходимость шага и результат в сопровождении ECN.","Check applicability and outcome in the implementation checklist."),"JARVIS");
  }
  return items;
}

const coreAreas=["planning","purchasing","drawings","packagingSpec","packagingSpecApproval","spec",
  "customerNotification","bom","costRoll","inspection","packagingSpecRelease","specApproval","drawingApproval",
  "customerNotificationDraft","customerNotificationApproval","customerSignoff","customerImpact","stock","whereUsed",
  "pir","sourceList","routing","pricing","pricingUpdate","sap","verifySap"];

function impactAnalysis(work,signals) {
  const conflicts=new Set(signals.filter(s=>s.state==="conflict").map(s=>s.action));
  return unique([...coreAreas,...work.keys()]).map(id=>{
    const item=work.get(id);
    if (!item) return {id,label:t(...labels[id]),status:"unknown",departments:[],sources:[],
      reason:t("Нет достаточных оснований для вывода. Сверь применимость вручную.",
        "Insufficient evidence. Verify whether this area is affected.")};
    const {label,status,reason,departments,count,total,sources,stage,manual,recheck}=item;
    const conflict=recheck || (!manual && (conflicts.has(id) || item.conflict));
    const explanation=recheck ? t("Данные изменились. Перепроверь прежнюю отметку.","Evidence changed. Recheck your previous decision.") :
      manual ? t("Твоя отметка · ","Your decision · ")+manual.reason : reason;
    return {id,label,status:conflict ? "conflict" : status,reason:explanation,departments,count,total,sources,stage};
  });
}

function preApproval(row,closed) {
  const approved=closed || /^(?:approved(?:\s*[-–—]\s*awaiting further action)?|customer notification(?:\s*[-–—].*)?)$/i.test(clean(row.status));
  const pending=/^sen[td] for approvals?$/i.test(clean(row.status));
  return {id:"preApproval",stage:"preApproval",editable:false,departments:[],examples:[],sources:["Smartsheet"],
    label:approved ? t("Предварительное согласование пройдено","Pre-Approval complete") :
      pending ? t("Проверить ответы согласующих","Check approver replies") : t("Проверить маршрут согласования","Review the approval route"),
    status:approved ? "completed" : pending ? "pending" : "check",
    reason:approved || pending ? String(row.status) : t("Сверь отделы и контакты в форме согласования.","Verify departments and contacts in Approvals.")};
}

function project(context,record) {
  const {row,card,kb,study,enabled,signals,checklist}=context;
  const cancelled=/^(?:(?:deleted\s*\/\s*)?cancelled|(?:deleted\s*\/\s*)?canceled|deleted|rejected|declined)$/i.test(clean(row.status));
  const closed=cancelled || /^(?:completed?|closed|completed?\s*(?:and|&|[-/])\s*closed)$/i.test(clean(row.status));
  const editable=enabled && !closed;
  const {clarification}=context;
  const detected=detectImpacts(row,context.info.id==="inspection-release");
  const impacts=[...new Map([...detected,...clarification.impacts].map(i=>[i.id,i])).values()];
  const answers=clarification.questions.filter(q=>q.value).map(q=>[q.id,q.value]);
  const work=collectWork({...context,impacts});
  // When a comment is removed the old manual decision still needs a visible
  // way to be reviewed or reset. Its previous basis must no longer match.
  for (const id of Object.keys(record.manual)) {
    if (id==="verify" || work.has(id) || !Object.hasOwn(labels,id)) continue;
    work.set(id,{id,label:t(...labels[id]),status:"check",sources:["JARVIS"],departments:[],examples:[],
      missing:true,reason:t("Раньше этот шаг был в плане. Его основание больше не найдено.",
        "This step was in the previous plan. Its original evidence is no longer available.")});
  }
  const approval=preApproval(row,closed && !cancelled);
  const files=(row.attachments || []).map(f=>[f.id,f.name,f.sizeInKb,f.createdAt,f.modifiedAt]);
  const scope=digest([row.id,row.ecnNumber,row.ecnType,row.site,row.customer,row.itemNumber,row.itemDescription,row.description,row.implementation]);
  const snapshot=digest([scope,row.status,row.fields,row.approvals,row.discussions,row.notes,files,row.commentsLoaded,
    row.attachmentsLoaded,kb.version,study?.signature,card.route.departments,card.route.matrixRows,checklist?.revision,answers,
    ...(context.ai ? [context.ai.id] : [])]);
  const bases=new Map();
  function apply(item,basis) {
    const {id}=item;
    bases.set(id,basis);
    item.editable=editable && item.status!=="blocked";
    const manual=record.manual[id],previous=id!=="verify" && checklist?.manual?.[id];
    if (previous && (!manual || previous.at>manual.at) && !context.conversations.some(c=>c.action===id && c.since>previous.at) &&
        !facts.get(id)?.some(e=>e.at>previous.at && ["requested","pending"].includes(e.state))) {
      item.sources.push(t("Отметка в сопровождении ECN","Implementation checklist decision"));
      item.status={complete:"completed",waive:"notRequired",reopen:"check"}[previous.decision] || "check";
    } else if (manual) {
      item.manual={decision:manual.decision,reason:manual.reason,at:manual.at};
      item.recheck=manual.basis!==basis;
      if (item.status!=="blocked") item.status=item.recheck ? "check" : manual.decision==="complete" ? "completed" : "notRequired";
    }
    return item;
  }
  const facts=new Map(signals.map(s=>[s.action,s.evidence]));
  const items=[approval];
  for (const item of work.values()) {
    const {id}=item;
    item.stage ??= stageOf(id);
    const fileSensitive=/drawing|^spec|packagingSpec|^documents|^customer|^verifySap/.test(id);
    const threads=context.conversations.filter(c=>c.action===id).map(c=>[c.sourceId,c.state,c.since,c.at,c.replyId]);
    const basis=digest([scope,facts.get(id),threads,fileSensitive ? files : null,item.status,item.missing,
      checklist?.facts?.[id]?.recheck,checklist?.manual?.[id]?.at,
      ...clarification.effects.filter(e=>e.id===id).map(e=>[e.questionId,e.status])]);
    items.push(apply(item,basis));
    delete item.current;
  }
  const completeSnapshot=row.commentsLoaded!==false && row.attachmentsLoaded!==false && checklist?.commentsAvailable!==false;
  const ready=!closed && completeSnapshot && items.every(resolved);
  const verify={id:"verify",label:t(...labels.verify),stage:"closure",sources:["JARVIS"],departments:[],examples:[],
    status:ready ? "required" : "blocked",reason:!completeSnapshot ?
      t("Дождись полной загрузки обсуждений и вложений.","Wait for discussions and attachments to finish syncing.") :
      ready ? t("Проверь результаты и документы перед закрытием.","Verify the results and documents before closure.") :
        t("Сначала разбери открытые шаги.","Resolve the remaining steps first.")};
  const verification=digest([snapshot,items.map(i=>[i.id,i.status,i.manual?.at])]);
  if (!closed) items.push(apply(verify,verification));
  const done=closed || resolved(verify);
  items.push({id:"close",label:t(...labels.close),stage:"closure",sources:["Smartsheet"],editable:false,departments:[],examples:[],
    status:cancelled ? "notRequired" : closed ? "completed" : done ? "required" : "blocked",reason:closed ? String(row.status) :
      done ? t("Закрой ECN вручную в Smartsheet после финальной сверки.","Close the ECN manually in Smartsheet after final review.") :
        t("Нужна финальная проверка выполнения.","Final verification is required.")});
  const priority=["required","check","likely","pending","blocked","completed","notRequired"];
  const sections=Object.entries(stages).map(([id,pair])=>({id,label:t(...pair),items:items.filter(i=>i.stage===id)
    .sort((a,b)=>priority.indexOf(a.status)-priority.indexOf(b.status))}));
  const outstanding=sections.flatMap(s=>s.items).filter(i=>!resolved(i) && i.status!=="blocked");
  const priorConsent=impacts.some(i=>i.id==="customerApproval" && i.source==="Effective When") &&
    outstanding.find(i=>i.id==="customerSignoff");
  const next=!closed && (!resolved(approval) ? approval : priorConsent || outstanding[0]);
  const plan={version:digest([snapshot,record.revision]),editable,impacts:impacts.map(i=>({...i,source:sourceName(i.source)})),
    questions:clarification.questions,impactAnalysis:context.simulation ? [] : impactAnalysis(work,signals),
    next:next ? {stage:next.stage,id:next.id,label:next.label,reason:next.reason.split(". ")[0]} : null,
    stages:sections,completed:items.filter(resolved).length,total:items.length,
    history:record.history.map(e=>({...e,label:t(...labels[e.id])}))};
  return {plan,bases};
}

// Decisions and clarifications share the same revision. No record is
// created on GET. A change to the underlying request invalidates answers.
export function executionState(row,store) {
  const key=EXECUTION_PREFIX+row.id;
  const old=store?.shared?.get(key);
  const number=String(row.ecnNumber).trim();
  const record=old?.number===number ? old : {number,revision:old?.revision || 0,manual:{},history:[]};
  const scope=digest([row.id,number,row.ecnType,row.description,row.site,row.customer,row.itemNumber,row.itemDescription,
    row.implementation,row.productType,row.fields?.filter(f=>["effective when","customer dependent?","customer depenant?","customer"].includes(clean(f.title))).map(f=>f.value)]);
  const outdated=!!record.answers && Object.keys(record.answers).length>0 && record.answerScope!==scope;
  return {key,number,record,scope,outdated,answers:outdated ? {} : record.answers || {}};
}

export function saveAnswers(state,store,plan,input) {
  if (!plan.editable) throw new AiError(403,t("План доступен только для чтения.","This plan is read-only."));
  if (!input || typeof input.version!=="string" || !input.answers || typeof input.answers!=="object" ||
      Array.isArray(input.answers) || !Object.keys(input.answers).length ||
      Object.keys(input).some(k=>!["answers","version"].includes(k))) invalid();
  if (plan.version!==input.version) stale();
  const {key,record,scope}=state;
  const questions=new Map(plan.questions.map(q=>[q.id,q]));
  const answers=Object.fromEntries(plan.questions.filter(q=>q.value).map(q=>[q.id,q.value]));
  for (const [id,value] of Object.entries(input.answers)) {
    const q=questions.get(id);
    if (!q || (value!=="" && !q.options.some(o=>o.value===value))) invalid();
    if (value==="") delete answers[id];
    else answers[id]=value;
  }
  store.shared.update(key,latest=>{
    if ((latest?.revision || 0)!==record.revision) stale();
    return {...record,revision:record.revision+1,answers,answerScope:scope};
  });
}

export function executionPlan({row,store,input,state,...rest}) {
  const {key,record,number}=state;
  const list=store?.getMeta(CHECKLIST_PREFIX+row.id);
  const checklist=list?.number===number ? list : null;
  const conversations=conversationsFor(row,rest.conversationOptions,checklist?.assignments);
  const context={...rest,row,enabled:!!(rest.enabled && store?.shared?.update),checklist,conversations};
  const {plan,bases}=project(context,record);
  if (input===undefined) return plan;
  if (!plan.editable) throw new AiError(403,t("План доступен только для чтения.","This plan is read-only."));
  const {version,action,decision,reason=""}=input;
  if (typeof version!=="string" || typeof action!=="string" || !["complete","waive","reset"].includes(decision) ||
      typeof reason!=="string" || reason.length>500 || (decision!=="reset" && !reason.trim()) ||
      Object.keys(input).some(k=>!["version","action","decision","reason"].includes(k))) invalid();
  if (version!==plan.version) stale();
  const item=plan.stages.flatMap(s=>s.items).find(i=>i.id===action);
  if (!item?.editable || (decision==="reset" && !item.manual) || (action==="verify" && decision==="waive")) invalid();
  const saved=store.shared.update(key,latest=>{
    if ((latest?.revision || 0)!==record.revision) stale();
    const at=new Date().toISOString();
    const manual={...record.manual};
    const entry={id:action,decision,reason:reason.trim(),at};
    if (decision==="reset") delete manual[action];
    else manual[action]={...entry,basis:bases.get(action)};
    return {...record,revision:record.revision+1,manual,history:[entry,...record.history].slice(0,100)};
  });
  return project(context,saved).plan;
}
