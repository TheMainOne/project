import { clean, decision, trackedDepartments } from "../approval-monitor/tracking.js";
import { applyConversations } from "../communication/outcomes.js";
import { trackImplementation } from "../implementation/tracking.js";
import { t } from "../i18n.js";

// Resolve addressed reviews against the same discussion, author and time
// checks used by Implementation Monitoring. Never learn from this projection.
export function reviewProgress(row,signals,conversations,options={}) {
  const reviews=new Set(["planning","purchasing"]);
  const result=[...signals];
  for (const {action} of conversations) {
    if (reviews.has(action) && !result.some(s=>s.action===action))
      result.push({action,state:"requested",departments:[],evidence:[]});
  }
  return result.map(signal=>{
    if (!reviews.has(signal.action)) return signal;
    const progress=applyConversations(signal,conversations);
    if (progress.conversation) {
      const thread=progress.conversation;
      // A promise to review is neither evidence of completion nor a new
      // request. Multiple outstanding threads remain a manual check.
      if (progress.state==="requested" || (progress.state==="unclear" && thread.state==="pending" &&
          conversations.filter(c=>c.action===signal.action && c.state!=="completed").length===1))
        return {...progress,state:"pending"};
      return progress;
    }
    // Even when conversation analysis is disabled, a direct request in
    // the sheet is a dispatch, not a second instruction to send.
    if (signal.state==="requested" && signal.evidence.some(e=>e.source==="discussion")) {
      const tracking=trackImplementation(row,{...signal,evidence:signal.evidence.map(e=>({...e,action:signal.action}))},
        {now:options.now,timeZone:"UTC",ownEmail:options.ownEmail});
      if (tracking.sent) return {...signal,state:"pending",reason:t("Запрос уже отправлен. Проверь ответ в обсуждении.",
        "The request has been sent. Check the discussion for a reply.")};
    }
    return signal;
  });
}

// The sheet status describes the current round. A signature on a packaging
// specification or a customer letter is not a Pre-Approval decision.
const stages=[
  ["preparation",/^in preparation$/,"Подготовка ECN","ECN preparation"],
  ["initial",/^initial review$/,"Первичная проверка","Initial review"],
  ["approvals",/^sen[td] for (?:pre(?: - | )?)?approvals?$/,"Предварительное согласование","Pre-Approval"],
  ["implementation",/^approved(?: - awaiting further action)?$/,"Выполнение изменений","Implementation"],
  ["packagingApproval",/^sen[td] for packaging spec(?:ification)?s? approvals?$/,"Подписание спецификации упаковки","Packaging specification approval"],
  ["notificationApproval",/^sen[td] for customer notification approvals?$/,"Согласование уведомления","Notification approval"],
  ["notificationDispatch",/^customer notification - to be sent$/,"Отправка уведомления","Notification dispatch"],
  ["notificationResponse",/^customer notification - awaiting (?:customer )?response$/,"Ожидание ответа клиента","Awaiting customer response"],
  ["customerService",/^customer service - awaiting further action$/,"Ожидание Customer Service","Awaiting Customer Service"],
  ["hold",/^on hold$/,"На паузе","On hold"],
  ["declined",/^(?:declined|rejected)(?: - awaiting further action)?$/,"Отказ в согласовании","Approval declined"],
  ["cancelled",/^(?:(?:deleted\s*\/\s*)?cancelled|(?:deleted\s*\/\s*)?canceled|deleted)$/,"Отменена","Cancelled"],
  ["closed",/^(?:completed?|closed|completed?\s*(?:and|&|-|\/)\s*closed)$/,"Закрыта","Closed"],
  ["unknown",/.*/,"Проверка статуса","Check status"],
];
const downstream=new Set(["packagingApproval","notificationApproval","notificationDispatch","notificationResponse","customerService"]);
const stageOf=status=>stages.find(([,pattern])=>pattern.test(status));
const normalizedStatus=status=>clean(status).replace(/\s*[-–—]\s*/g," - ");
export const isDownstreamStatus=status=>downstream.has(stageOf(normalizedStatus(status))[0]);

function declinedSignature(row) {
  for (const field of row.fields || []) {
    if (!/^(declined|rejected)$/.test(clean(field.value))) continue;
    const round=/^.+?\s*[-–—]\s*(customer notification|packaging spec|spec) approvals?$/.exec(clean(field.title));
    if (round) return {stage:round[1]==="customer notification" ? "notification" : "review",
      reason:t("Проверь причину отказа в подписи","Check the reason for the declined signature")+" · "+field.title};
  }
}

export function workflowFor(row,{commentsAvailable=true}={}) {
  const status=normalizedStatus(row.status);
  const [stage,,ru,en]=stageOf(status);
  const cancelled=stage==="cancelled" || /^(declined|rejected)$/.test(status);
  const closed=cancelled || stage==="closed";
  const synced=commentsAvailable!==false && row.commentsLoaded!==false && row.attachmentsLoaded!==false;
  const tracked=trackedDepartments(row);
  const unresolved=tracked.filter(a=>decision(a)!=="approved");
  const declined=unresolved.filter(a=>decision(a)==="declined");
  const departments=(declined.length ? declined : unresolved).map(a=>a.department).filter(Boolean);
  const names=departments.length ? " · "+departments.join(", ") : "";
  const allSigned=tracked.length>0 && !unresolved.length;
  // Trust an explicit Approved status when no assignments contradict it.
  // Later specialist rounds need their own evidence of prior approval.
  const approved=(stage==="implementation" && !unresolved.length) ||
    (allSigned && (downstream.has(stage) || stage==="closed" || stage==="hold"));
  let preApproval="check";
  let stepLabel,reason;
  if (declined.length || stage==="declined") {
    stepLabel=t("Разобрать отказ согласующего","Resolve the declined approval");
    reason=t("Проверь причину отказа и согласуй исправления.","Check the rejection reason and agree on corrections.")+names;
  } else if (approved) {
    preApproval="completed";
    stepLabel=t("Предварительное согласование пройдено","Pre-Approval complete");
    reason=String(row.status);
  } else if (stage==="preparation") {
    stepLabel=t("Завершить подготовку ECN","Finish preparing the ECN");
    reason=t("Уточни описание и документы перед первичной проверкой.","Check the scope and documents before initial review.");
  } else if (stage==="initial") {
    stepLabel=t("Проверить маршрут согласования","Review the approval route");
    reason=t("Сверь отделы и контакты в форме согласования.","Verify departments and contacts in Approvals.");
  } else if (stage==="unknown") {
    stepLabel=t("Сверить статус ECN","Verify the ECN status");
    reason=t("Уточни текущий этап в Smartsheet.","Confirm the current stage in Smartsheet.");
  } else if (stage==="approvals" && allSigned) {
    stepLabel=t("Проверить переход в Approved","Check the transition to Approved");
    reason=t("Все ответы получены. Дождись смены статуса в Smartsheet.","All decisions are in. Wait for Smartsheet to update the status.");
  } else if (stage==="approvals" || unresolved.length) {
    preApproval="pending";
    stepLabel=t("Проверить ответы согласующих","Check approver replies");
    reason=t("Не все решения подтверждены в Smartsheet.","Some decisions are still unconfirmed in Smartsheet.")+names;
  } else {
    stepLabel=t("Сверить результат Pre-Approval","Verify the Pre-Approval result");
    reason=t("В Smartsheet нет подтверждения предварительного согласования.","No Pre-Approval confirmation is available in Smartsheet.");
  }
  const label=t(ru,en);
  const numbered=!!String(row.ecnNumber ?? "").trim();
  const signature=(stage==="implementation" || downstream.has(stage)) && declinedSignature(row);
  const canRequestReview=approved && !signature && !closed && stage!=="hold" && synced && numbered;
  const gateReason=closed ? label : stage==="hold" ? t("Уточни причину паузы и условия возобновления ECN.","Check the reason for the hold and the conditions to resume.") :
    !synced ? t("Дождись полной загрузки обсуждений и вложений.","Wait for discussions and attachments to finish syncing.") :
    !numbered ? t("Дождись присвоения номера ECN.","Wait for the ECN number.") : signature?.reason || reason;
  return {stage,label,reason:gateReason,canRequestReview,preApproval,closed,cancelled,synced,
    ...(signature ? {declinedSignature:signature} : {}),
    approval:{id:"preApproval",stage:"preApproval",editable:false,departments,examples:[],sources:["Smartsheet"],
      label:stepLabel,status:preApproval,reason}};
}

// Only explicit sheet stages produce these prompts. A waiting stage never
// marks the document issued, the letter sent, or the customer in agreement.
function stagePrompt(stage) {
  switch (stage) {
    case "packagingApproval": return ["packagingSpecApproval","review","pending",
      t("Проверить подписи под спецификацией упаковки","Check packaging specification signatures")];
    case "notificationApproval": return ["customerNotificationApproval","notification","pending",
      t("Проверить подписи под уведомлением клиента","Check customer notification signatures")];
    case "notificationDispatch": return ["customerNotification","notification","required",
      t("Сверить подписи и отправку уведомления клиенту","Check signatures and customer notification dispatch")];
    case "notificationResponse": return ["customerResponse","notification","pending",
      t("Проверить ответ клиента на уведомление","Check the customer's response to the notification")];
    case "customerService": return ["customerService","notification","pending",
      t("Проверить дальнейшие действия Customer Service","Check next steps with Customer Service")];
    case "hold": return ["hold","preApproval","check",t("Проверить причину паузы","Check the hold reason")];
  }
}

export function addWorkflowSteps(items,workflow,row) {
  if (workflow.closed) return;
  const add=(id,stage,status,label,reason)=>items.push({id,stage,status,label,reason,
    editable:false,departments:[],examples:[],sources:["Smartsheet"]});
  if (!workflow.synced) add("refresh","preApproval","check",t("Обновить данные ECN","Refresh ECN data"),workflow.reason);
  if (workflow.declinedSignature) {
    add("statusReview",workflow.declinedSignature.stage,"check",t("Разобрать отказ в подписи","Resolve the declined signature"),
      workflow.declinedSignature.reason);
    return "statusReview";
  }
  const prompt=stagePrompt(workflow.stage);
  if (!prompt) return;
  const [id,stage,status,label]=prompt;
  const existing=items.find(i=>i.id===id);
  const reason=id==="hold" ? workflow.reason : String(row.status);
  if (id!=="hold" && workflow.preApproval!=="completed") {
    // The sheet has advanced, but previous approvals are absent or disputed.
    // Reconcile the specialist round without asking for a new Pre-Approval.
    add("statusReview",stage,"check",label,
      reason+" · "+workflow.approval.reason);
    return "statusReview";
  }
  if (!existing) add(id,stage,status,label,reason);
  else if (["completed","notRequired"].includes(existing.status)) {
    // An explicit outcome and a stale waiting status must be reconciled,
    // never translate this into a recommendation to send a second time.
    add("statusReview",stage,"check",t("Сверить этап с результатом в Smartsheet","Reconcile the sheet stage with the recorded outcome"),reason);
    return "statusReview";
  } else if (!existing.recheck && !existing.conflict) {
    existing.label=label;
    existing.reason=[reason,existing.reason].filter(Boolean).join(" · ");
    existing.status=status;
  }
  return id;
}

const prerequisites={
  packagingSpecApproval:["packagingSpec"],packagingSpecRelease:["packagingSpec","packagingSpecApproval"],
  packagingSpecArchive:["packagingSpecRelease"],drawingApproval:["drawings"],specApproval:["spec"],
  customerNotificationApproval:["customerNotificationDraft"],
  customerNotification:["customerNotificationDraft","customerNotificationApproval"],
  verifySap:["sap"],close:["verify"],
};

export function nextWorkflowStep(workflow,sections,prompt,requiresConsent,resolved) {
  const items=sections.flatMap(s=>s.items);
  const byId=new Map(items.map(i=>[i.id,i]));
  const hasConsentGate=requiresConsent && byId.has("customerSignoff");
  for (const item of items) {
    let ids=[];
    if (item.id==="verify") ids=items.filter(i=>i.id!=="close" && i.id!=="verify").map(i=>i.id);
    else if (item.stage!=="preApproval") {
      // A round already in progress can be inspected immediately. This
      // neither signs the document nor unblocks its subsequent release.
      const monitoring=item.id===prompt && item.status==="pending";
      ids=["hold","refresh"];
      if (item.id!=="statusReview") ids.push("preApproval");
      if (workflow.declinedSignature && ["planning","purchasing"].includes(item.id)) ids.push("statusReview");
      if (!monitoring) ids.push(...(prerequisites[item.id] || []));
      if (hasConsentGate && item.stage==="implementation") ids.push("customerSignoff");
    }
    item.dependsOn=ids.filter(id=>byId.has(id));
    item.waitingFor=resolved(item) ? [] : item.dependsOn.filter(id=>!resolved(byId.get(id)));
  }
  workflow.dependencies=Object.fromEntries(items.map(i=>[i.id,i.dependsOn]));
  if (workflow.closed) return;
  const open=items.filter(i=>!resolved(i) && i.status!=="blocked");
  const available=open.filter(i=>!i.waitingFor.length);
  const step=id=>available.find(i=>i.id===id);
  const target=byId.get(prompt);
  return step("hold") || step("refresh") || step("statusReview") || step("preApproval") || step(prompt) ||
    available.find(i=>target?.waitingFor.includes(i.id)) ||
    (hasConsentGate && step("customerSignoff")) ||
    available.find(i=>i.recheck || i.conflict) ||
    available.find(i=>i.status==="required" && ["planning","purchasing"].includes(i.id)) ||
    available.find(i=>i.status==="required") || available.find(i=>i.status==="pending") || available[0];
}
