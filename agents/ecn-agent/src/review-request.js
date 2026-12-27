import { attachmentIdentity } from "./ai/attachments.js";
import { digest } from "./ai/knowledge.js";
import { CommentRequestError } from "./comment-service.js";
import { commentRevision } from "./comments.js";
import { analyzeConversations } from "./communication/conversations.js";
import { actionEvidence } from "./guidance/actions.js";
import { t } from "./i18n.js";
import { trackImplementation } from "./implementation/tracking.js";

const departments={planning:"Planning",purchasing:"Purchasing"};
const fail=(status,message)=>{throw new CommentRequestError(status,message);};
const stale=()=>fail(409,t("Данные ECN или проверки изменились. Обнови план и проверь запрос ещё раз.",
  "The ECN or review changed. Refresh the plan and check your request again."));
const address=value=>typeof value==="string" ? value.trim().toLowerCase() : "";
const valid=email=>email.length<=254 && /^[\w%+-]+(?:\.[\w%+-]+)*@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}$/.test(email);

function validateTarget(rowId,action) {
  if (typeof rowId!=="string" || !/^[1-9]\d{0,18}$/.test(rowId) || typeof action!=="string" || !Object.hasOwn(departments,action))
    fail(400,t("Выбери ECN и отдел Planning или Purchasing.","Select an ECN and either Planning or Purchasing."));
}

function revision(row) {
  const byId=([a],[b])=>String(a).localeCompare(String(b));
  return digest([row.id,row.ecnNumber,row.status,row.description,row.itemNumber,row.site,row.notes,
    (row.fields || []).map(f=>[f.columnId,f.title,f.value]).sort(byId),
    (row.approvals || []).map(a=>[a.department,a.available,a.status,(a.contacts || []).map(c=>[c.email,c.name])]),
    commentRevision(row),(row.attachments || []).map(attachmentIdentity).sort(byId)]);
}

// The operation is shared across tabs, devices, recipients and draft edits.
// Only a definite rejection opens the next slot. A missing receipt never does.
function operation(comments,sheetId,row,action) {
  for (let attempt=0;;attempt++) {
    const h=digest(["implementation-review",sheetId,row.id,row.ecnNumber,action,attempt]);
    const id=[h.slice(0,8),h.slice(8,12),"4"+h.slice(13,16),"a"+h.slice(17,20),h.slice(20,32)].join("-");
    const receipt=comments.get(row.id,id);
    if (receipt?.status!=="rejected") return {id,receipt};
  }
}

function draft(row,department,email) {
  const details=[["material",row.itemNumber],["site",row.site]]
    .filter(([,value])=>/^[\w.-]{1,40}$/.test(value || "") && /\d/.test(value) && !/\b\d{8}-\d{2,}\b/.test(value))
    .map(([label,value])=>label+" "+value);
  return "Hi @"+(email || "recipient")+", please complete the "+department+" Review for ECN "+row.ecnNumber+
    (details.length ? " ("+details.join(", ")+")" : "")+". Thank you!";
}

function tracking(row,signal,now) {
  return trackImplementation(row,{...signal,evidence:signal.evidence.map(e=>({...e,action:signal.action}))},{now,timeZone:"UTC"});
}

// Reuse the same interpretation as reply tracking. "Review required" is a
// reason to send, whereas an addressed request or a dispatch log is not.
function existingRequest(row,action) {
  const now=Date.now();
  const signals=actionEvidence(row);
  const requests=analyzeConversations(row,{now});
  for (const key of [action,"purchasingPlanning"]) {
    const signal=signals.find(s=>s.action===key);
    if (requests.some(r=>r.action===key) || (signal && (
        ["completed","pending","conflict","notRequired"].includes(signal.state) ||
        signal.evidence.some(e=>e.source==="field" && e.state==="requested") ||
        tracking(row,signal,now).sent ||
        (key==="purchasingPlanning" && signal.evidence.some(e=>e.source!=="description" && e.state==="requested"))))) {
      return key==="purchasingPlanning" ?
        t("Есть общая запись Purchasing/Planning. Уточни, какой отдел уже участвовал.",
          "A combined Purchasing/Planning entry exists. Check which department was involved.") :
        t("Проверь существующее назначение, ответ или отметку в Smartsheet. Повторная отправка заблокирована.",
          "Check the existing assignment, reply or decision in Smartsheet. Resending is blocked.");
    }
  }
  return "";
}

function validateDraft(input,item,owner) {
  const email=address(input.email);
  if (!valid(email) || email===address(owner) || (item.restricted && !item.contacts.some(c=>c.email===email)))
    fail(400,t("Проверь адрес получателя для этого отдела.","Check the recipient address for this department."));
  const text=typeof input.text==="string" ? input.text.trim() : "";
  if (!text || text.length>10000 || text.split("@").length!==3 || !text.toLowerCase().includes("@"+email))
    fail(400,t("В тексте нужен ровно один адресат @","Include exactly one recipient in the text, @")+email+".");

  // A valid edit must still be a single, trackable request for this ECN.
  const now=Date.now();
  const sample={ecnNumber:item.number,discussions:[{id:"1",comments:[{id:"2",createdAt:new Date(now).toISOString(),text}]}]};
  const replies=analyzeConversations(sample,{now});
  const signal=actionEvidence(sample).find(s=>s.action===item.action);
  const numbers=new Set(text.match(/\b\d{8}-\d{2,}\b/g));
  if (numbers.size!==1 || !numbers.has(item.number) ||
      replies.length!==1 || replies[0].action!==item.action || replies[0].recipient!==email ||
      !signal || tracking(sample,signal,now).email!==email)
    fail(400,t("Сохрани обращение к получателю, номер ECN и одну просьбу о проверке ",
      "Keep the recipient, ECN number and a single direct request for ")+item.department+" Review.");
  return text;
}

export function createReviewRequests({config,store,comments,reader,monitor,getContext}) {
  function unavailable(row,plan,action,step) {
    const sync=store.getMeta("lastSyncAt");
    if (!config.token) return t("Нужен токен Smartsheet.","A Smartsheet token is required.");
    if (!sync || store.getMeta("paused") || monitor.status().error || !store.getMeta("workflowSnapshotComplete") ||
        store.getMeta("commentsSyncAt")!==sync || store.getMeta("attachmentsSyncAt")!==sync ||
        row.commentsLoaded===false || row.attachmentsLoaded===false)
      return t("Дождись полной синхронизации со Smartsheet.","Wait for a complete Smartsheet sync.");
    if (!/^\d{8}-\d{2,}$/.test(row.ecnNumber) || plan?.workflow?.canRequestReview!==true)
      return plan?.workflow?.reason || t("Сначала проверь предварительное согласование.","Check Pre-Approval first.");
    if (!plan.version || !["required","likely","check"].includes(step?.status) || step.recheck || step.conflict ||
        step.missing || step.waitingFor?.length)
      return t("Проверь условия шага, предыдущие решения и зависимости в плане.",
        "Check the prerequisites, prior decisions and dependencies in the plan.");
    return existingRequest(row,action);
  }

  async function inspect(rowId,action,ownId,live) {
    validateTarget(rowId,action);
    const {row,plan,contacts:options=[],restricted=false}=await getContext(rowId,action,live) || {};
    if (!row || row.id!==rowId) fail(404,t("ECN не найден.","ECN not found."));
    const {id,receipt}=operation(comments,config.sheetId,row,action);
    if (ownId && (id!==ownId || receipt?.status!=="pending")) stale();
    const contacts=options.map(c=>({...c,email:address(c.email)})).filter(c=>valid(c.email) && c.email!==address(config.followupEmail));
    const suggested=contacts.filter(c=>c.suggested===true);
    const email=suggested.length===1 ? suggested[0].email : "";
    const department=departments[action];
    const step=plan?.stages?.flatMap(stage=>stage.items).find(i=>i.id===action);
    const stepStatus=step?.status || "";
    const needsConfirmation=["likely","check"].includes(stepStatus);
    const basis=digest([id,revision(row),plan?.version,stepStatus,restricted,
      contacts.map(c=>[c.email,c.name,c.suggested]).sort(([a],[b])=>a.localeCompare(b))]);
    const canVerify=receipt?.status==="uncertain" && !!receipt.discussionId;
    let blocked="";
    if (!ownId && receipt) {
      blocked=receipt.status==="sent" ? t("Запрос уже отправлен.","Request already sent.") :
        receipt.status==="pending" ? t("Запрос отправляется.","Sending your request.") :
        t("Отправка не подтверждена. Проверь обсуждение в Smartsheet. Повтор заблокирован.",
          "Delivery is unconfirmed. Check Smartsheet discussions. Resending is blocked.");
    } else if (restricted && !contacts.length) blocked=t("Нет доступных адресатов отдела.","No eligible department recipients.");
    else blocked=unavailable(row,plan,action,step);
    return {row,item:{rowId,number:row.ecnNumber,action,department,basis,contacts,restricted,email,text:draft(row,department,email),
      blocked,operationId:id,status:receipt?.status || "",canVerify,stepStatus,needsConfirmation}};
  }

  async function prepare(rowId,action) {
    return (await inspect(rowId,action)).item;
  }

  async function confirm(input) {
    if (input?.confirmed!==true) fail(400,t("Подтверди адресата и текст запроса.","Confirm the recipient and request text."));
    const {rowId,action,basis}=input;
    const {item}=await inspect(rowId,action);
    if (item.blocked || basis!==item.basis) stale();
    if (item.needsConfirmation && input.needConfirmed!==true)
      fail(400,t("Подтверди, что эта проверка нужна для ECN.","Confirm this review is needed for the ECN."));
    const text=validateDraft(input,item,config.followupEmail);
    const {operationId}=item;
    return comments.submit({rowId,operationId,text},async()=>{
      try {
        const live=await reader.readActionContext(rowId);
        if (!live?.row || !Array.isArray(live.columns)) stale();
        await config.operations?.refresh();
        const current=await inspect(rowId,action,operationId,live);
        if (current.item.blocked || basis!==current.item.basis || revision(live.row)!==revision(current.row)) stale();
        validateDraft(input,current.item,config.followupEmail);
      } catch (error) {
        if (error instanceof CommentRequestError) throw error;
        fail(409,t("Не удалось сверить ECN со Smartsheet. Запрос не отправлен.",
          "Could not verify the ECN in Smartsheet. The request was not sent."));
      }
    });
  }

  async function verify({rowId,action,operationId}) {
    validateTarget(rowId,action);
    const row=store.row(rowId);
    if (!row || operation(comments,config.sheetId,row,action).receipt?.id!==operationId || !operationId)
      fail(404,t("Запрос для этого отдела и ECN не найден.","No matching request for this department and ECN."));
    return comments.verify(rowId,operationId);
  }

  function statuses(row) {
    const results={};
    for (const action of Object.keys(departments)) {
      const {receipt}=operation(comments,config.sheetId,row,action);
      if (receipt) results[action]=receipt.status;
    }
    return results;
  }
  return {prepare,confirm,verify,statuses};
}
