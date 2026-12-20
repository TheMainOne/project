import { t, language } from "../i18n.js";
import { messageText } from "../locales/presentation.js";
import { commentEntries } from "../comments.js";
import { attachmentIdentity } from "../ai/attachments.js";
import { localDay } from "../approval-monitor/clock.js";
import { clean, decision, trackedDepartments } from "../approval-monitor/tracking.js";

const brief=(value,limit=260)=>{
  const text=String(value || "").replace(/\s+/gu," ").trim();
  return text.length>limit ? text.slice(0,limit-1)+"…" : text;
};
const proof=(label,detail)=>({label,detail:brief(detail)});
const rowLink=row=>"/?row="+encodeURIComponent(row.id);
const stamp=value=>Number.isFinite(Date.parse(value)) ? value : null;
const labelFile=()=>t("Вложение","Attachment");
const labelStatus=()=>t("Статус","Status");
const labelDiscussion=()=>t("Открыть обсуждение","Open conversation");
const quote=c=>proof(brief(c.author?.name || c.author?.email || t("Комментарий","Comment"),80),c.text);
const fileInfo=f=>proof(labelFile(),f.name+" · "+f.createdAt);
const filesIdentity=files=>files.map(attachmentIdentity).sort(([a],[b])=>String(a).localeCompare(String(b)));
const commentKey=c=>[c.id,c.text,c.author?.email,c.createdAt,c.modifiedAt];
const request=/\b(?:please|can you|could you|would you|need|require|awaiting|waiting for|requested)\b|нуж(?:ен|на|ны|но)|пришлите|приложи|запросил|прошу|уточни|пожалуйста|можешь|можете/iu;
const document=/\b(?:drawings?|spec(?:ification)?s?|prints?|artwork|attachments?|documents?|files?|pdfs?|BOM|CSD)\b|черт[её]ж|документ|файл|вложени|спецификаци/iu;
const documentRequest=/\b(?:send|share|provide|supply|attach|upload|resend|request(?:ing|ed)?|need(?:ed)?|require[d]?|awaiting|waiting for|missing|where is|where are)\b|нуж(?:ен|на|ны|но)|пришли|пришл[её]те|приложи|запросил|запрашива|предостав|отправ|не хватает/iu;
const notNeeded=/\b(?:do not|don't|no longer|not (?:needed|required)|disregard|ignore (?:the|my) request)\b|не нуж|не требуется|отменяю/iu;
const referencedFile=/\b(?:attach(?:ed|ment[s]?)|enclosed)\b|приложенн|прикрепл[её]н|во вложении/iu;
const addresses=text=>(text.match(/(?<![\w.%+@-])@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi) || [])
  .map(m=>clean(m.replace(/^@/,"")));
const belongs=(c,row)=>{
  const numbers=c.text.match(/\b\d{8}-\d{2,}\b/g);
  return !numbers || numbers.every(n=>n===row.ecnNumber);
};

// Relate only events with known chronological order on this row. A filename
// does not prove the file satisfies the request or clears a reviewer's block.
function documentContext(row,{comments,files,now}) {
  if (!comments || !files || !row.attachments?.length) return;
  const when=c=>Date.parse(c.modifiedAt || c.createdAt);
  const latest=commentEntries(row).filter(c=>c.text && belongs(c,row) &&
    document.test(c.text) && !notNeeded.test(c.text) && documentRequest.test(c.text) &&
    when(c)<=now).sort((a,b)=>when(b)-when(a))[0];
  if (!latest) return;
  const file=row.attachments.filter(f=>f.parentId!==latest.id && Date.parse(f.createdAt)>when(latest) &&
    Date.parse(f.createdAt)<=now).sort((a,b)=>Date.parse(b.createdAt)-Date.parse(a.createdAt))[0];
  if (!file) return;
  return {latest,file,identity:[commentKey(latest),filesIdentity([file])]};
}

function approvalSignals(row,items,ctx,documents,emit) {
  const approved=items.filter(i=>i.status==="approved").map(i=>i.department).sort();
  const declined=items.filter(i=>i.status==="declined");
  const unknown=items.filter(i=>i.status==="unknown");
  const stuck=items.find(i=>i.status==="stuck");
  const group=declined.length ? declined : unknown.length ? unknown : null;
  const actionLabel=t("Проверить согласования","Review approvals");
  const url="/jarvis/approval-monitor?row="+encodeURIComponent(row.id);
  if (group || stuck) {
    const names=(group || []).map(i=>i.department).filter(Boolean).join(", ");
    emit("approval","status",items.map(i=>[i.department,i.status,i.email,i.since,i.rawStatus]),{
      title:stuck ? t("Все согласовали, статус не обновился","All approved, status unchanged") :
        declined.length ? t("Заявка отклонена","Approval declined") : t("Нужно сверить маршрут","Check approval routing"),
      reason:stuck ? t("В листе ещё стоит Sent for Approvals.","The sheet still shows Sent for Approvals.") :
        declined.length ? t("Проверь причину отказа перед продолжением.","Review the reason for the decline before proceeding.") :
          t("Не удалось определить статус или контакт согласующего.","Approval status or reviewer details are unclear."),
      evidence:[proof(labelStatus(),row.status),...(names ? [proof(t("Отделы","Departments"),names)] : []),
        ...(stuck ? [proof(t("Согласовали","Approved by"),approved.join(", "))] : [])],
      suggestion:stuck ? t("Сверь автоматизацию Smartsheet и статус заявки.","Check the Smartsheet workflow and row status.") : actionLabel,
      priority:declined.length ? "high" : "medium",url,actionLabel,
    });
    return;
  }
  for (const item of items) {
    if (item.status!=="pending" || (!item.level && !item.operationId)) continue;
    const file=documents && Date.parse(documents.latest.modifiedAt || documents.latest.createdAt)>=Date.parse(item.since)
      ? documents.file : null;
    const concern=ctx.comments && item.comments?.find(c=>c.reason);
    // The monitor owns reminder thresholds, address resolution and delivery
    // receipts. Do not suggest a repeat just because another poll ran.
    if (item.lastReminderAt && !item.draft && !item.operationId && !concern &&
        !(file && Date.parse(file.createdAt)>Date.parse(item.lastReminderAt))) continue;
    const evidence=[proof(t("Согласующий","Reviewer"),item.email || item.name || item.department)];
    if (approved.length) evidence.push(proof(t("Согласовали","Approved by"),approved.join(", ")));
    if (file) evidence.push(quote(documents.latest),fileInfo(file));
    else if (concern) evidence.push(proof(concern.author,concern.text));
    const blocked=ctx.warning || item.blocked || "";
    let draft=!blocked && item.basis && item.draft ? item.draft : "";
    if (draft && file) draft=draft.replace(/ Thank you!$/,"")+
      " A file was added to this ECN after a document request. Could you check whether it addresses the request? Thank you!";
    const age=item.sinceSource==="observed" ? t("не менее ","at least ") : "";
    const waiting=Number.isInteger(item.days) ?
      t("Ожидание — "+age+item.days+" раб. дн.","Pending for "+age+item.days+" business day"+(item.days===1 ? "." : "s.")) : "";
    const reason=[waiting,file && t("После запроса документа добавлен файл.","A file was added after a document request.")].filter(Boolean).join(" ");
    emit("approval",item.department,[item.email,item.since,item.level,item.lastReminderAt,item.operationId,approved,
      concern && [concern.at,concern.text],file && documents.identity],{
      title:item.department+" · "+(item.operationId ? t("Проверь отправку","Check delivery") : t("Ожидается согласование","Approval pending")),
      reason:reason || blocked,department:item.department,evidence,at:stamp(file?.createdAt || item.since),
      priority:item.level>=2 || item.operationId ? "high" : "medium",
      suggestion:file ? t("Проверь файл и обсуждение перед ответом.","Check the file and discussion before replying.") :
        draft ? t("Сверь адресата и текст напоминания.","Review the recipient and reminder text.") : actionLabel,
      actionLabel:draft ? t("Проверить напоминание","Review reminder") : actionLabel,
      url:url+"&department="+encodeURIComponent(item.department),blocked,draft,reminderBasis:draft ? item.basis : "",
      verifyAttachments:Boolean(file && draft),
    });
  }
}

function conversationSignals(row,ctx,documents,emit) {
  if (!ctx.comments || !ctx.owner) return false;
  let needsReply=false;
  for (const thread of row.discussions || []) {
    // Only signal an outstanding direct question if the latest author isn't
    // the coordinator. Do not interpret a reply as proof of resolution.
    const comments=thread.comments.filter(c=>c.text?.trim() && Date.parse(c.createdAt)<=ctx.now)
      .sort((a,b)=>Date.parse(a.createdAt)-Date.parse(b.createdAt));
    const latest=comments.at(-1);
    if (!latest || clean(latest.author?.email)===ctx.owner || !belongs(latest,row)) continue;
    const directed=addresses(latest.text).includes(ctx.owner) && (latest.text.includes("?") || request.test(latest.text));
    if (directed) needsReply=true;
    const previous=comments.slice(0,-1).findLast(c=>clean(c.author?.email)===ctx.owner);
    if (!directed && (!previous || !(previous.text.includes("?") || request.test(previous.text)) || !belongs(previous,row))) continue;
    const file=documents && [latest.id,previous?.id].includes(documents.latest.id) ? documents.file : null;
    emit("reply",thread.id,[commentKey(latest),previous && commentKey(previous),file && documents.identity],{
      title:directed ? t("Вопрос вам в обсуждении","A question for you") : t("Есть ответ в обсуждении","A reply in your conversation"),
      reason:directed ? t("В последнем сообщении есть обращение к вам.","The latest message mentions you.") :
        t("После вашей просьбы появился новый комментарий.","Someone commented after your request."),
      evidence:[...(!directed ? [quote(previous)] : []),quote(latest),...(file ? [fileInfo(file)] : [])],
      suggestion:directed ? t("Проверь контекст и подготовь ответ.","Review the context and prepare a reply.") :
        t("Проверь, закрывает ли ответ ваш вопрос.","Check whether the reply resolves your question."),
      at:stamp(latest.createdAt),priority:directed ? "high" : "medium",url:rowLink(row),actionLabel:labelDiscussion(),
    });
  }
  return needsReply;
}

function workflowSignals(row,ctx,busy,emit) {
  const status=clean(row.status);
  if (status==="initial review") {
    const missing=ctx.files && !row.attachments?.length && referencedFile.test(row.description);
    const numbered=Boolean(row.ecnNumber?.trim());
    if (!numbered && !missing) return;
    emit("intake","review",[row.description,row.itemNumber,row.site,ctx.files && filesIdentity(row.attachments || [])],{
      title:missing ? t("Нужна проверка вложений","Check attachments") : t("Новая заявка на рассмотрении","Initial review"),
      reason:missing ? t("В описании упомянуто вложение, но в снимке файлов нет.","The description mentions an attachment, but the snapshot has no files.") :
        t("У ECN есть номер и статус Initial Review.","The numbered ECN is in Initial Review."),
      suggestion:missing ? t("Проверь обсуждение и уточни у автора, какой файл нужен.","Check the discussion and ask the requester which file is needed.") :
        t("Проверь маршрут и состав согласующих.","Check the proposed route and reviewers."),
      evidence:[proof(labelStatus(),row.status),...(row.description ? [proof(t("Описание","Description"),row.description)] : [])],
      at:stamp(row.createdAt),priority:missing ? "medium" : "low",url:missing ? rowLink(row) : "/approvals?row="+encodeURIComponent(row.id),
      actionLabel:missing ? labelDiscussion() : t("Проверить маршрут","Check routing"),
    });
  }
  if (status==="approved" && !busy && ctx.comments && ctx.files) {
    const tracked=trackedDepartments(row);
    if (tracked.some(a=>decision(a)!=="approved")) return;
    const names=tracked.map(a=>a.department).sort();
    emit("closure","check",[names,row.description,filesIdentity(row.attachments || []),
      commentEntries(row).map(commentKey)],{
      title:t("Проверка перед закрытием","Review before closure"),
      reason:t("В листе стоит Approved. Выполнение изменений ещё нужно проверить.",
        "The sheet shows Approved. Implementation still needs verification."),
      suggestion:t("Сверь выполнение изменений, действия в SAP и уведомление клиента.",
        "Check implementation, SAP work and customer notification."),
      evidence:[proof(labelStatus(),row.status),...(names.length ? [proof(t("Согласовали","Approved by"),names.join(", "))] : [])],
      priority:"low",url:rowLink(row),actionLabel:t("Открыть ECN","Open ECN"),
    });
  }
}

function implementationSignals(row,steps,followups,emit) {
  for (const item of steps) {
    if (item.commentId && followups.some(f=>f.sourceId===item.commentId)) continue;
    const ready=item.action==="verify" || item.action==="close";
    if (!ready && !item.overdue && item.phase!=="review" && item.state!=="recommended") continue;
    const title=item.overdue ? t("Наступил срок действия по ECN","Implementation step due") :
      item.phase==="review" ? t("Нужно уточнить результат","Review the outcome") : item.label;
    const evidence=[proof(labelStatus(),row.status)];
    if (item.owner) evidence.push(proof(t("Исполнитель","Owner"),item.owner));
    if (item.dueDate) evidence.push(proof(t("Срок","Due"),item.dueDate));
    if (item.evidence.length) evidence.push(proof(t("Источник","Evidence"),item.evidence.at(-1).quote));
    emit("implementation",item.action,[item.id,item.phase,item.state,item.owner,item.dueDate,item.level,
      item.overdue,item.ruleKey,item.evidence],{
      title,reason:title===item.label ? item.reason : item.label,suggestion:item.next,evidence,
      priority:item.overdue ? "high" : ready ? "low" : "medium",
      url:"/jarvis/implementation-monitor?rowId="+encodeURIComponent(row.id)+"&action="+encodeURIComponent(item.action),
      actionLabel:t("К контролю исполнения","Open Implementation Monitor"),
    });
  }
}

export function collectSignals(row,ctx,{approvals,followups,tasks,steps=[]},emit) {
  const documents=documentContext(row,ctx);
  if (approvals.length) approvalSignals(row,approvals,ctx,documents,emit);
  const needsReply=conversationSignals(row,ctx,documents,emit);
  for (const f of followups) {
    emit("followup",f.sourceId,[f.basis,f.operationId,f.blocked],{
      title:t("Пора проверить ответ","Follow-up due"),
      reason:t("В очереди Follow-up осталась открытая просьба.","An open request is due for follow-up."),
      suggestion:t("Проверь новые ответы и черновик напоминания.","Check for new replies and review the draft."),
      evidence:[proof(t("Запрос","Request"),f.original),proof(t("Срок","Due"),f.due)],
      priority:"medium",at:stamp(f.due),url:"/followups?row="+encodeURIComponent(row.id),actionLabel:t("Открыть Follow-up","Open Follow-up"),
      blocked:f.blocked ? t("Проверь результат предыдущей отправки.","Check the previous delivery.") : "",
    });
  }
  let unresolvedTask=false;
  for (const task of tasks) {
    if (["CANCELLED","STALE","COMPLETED"].includes(task.status)) continue;
    const overdue=task.dueDate && task.dueDate<ctx.day;
    const failed=["BLOCKED","FAILED"].includes(task.status);
    if (!overdue && !failed) continue;
    unresolvedTask=true;
    emit("task",task.id,[task.status,task.reason,task.dueDate,overdue,task.attempts],{
      title:overdue ? t("Срок задачи прошёл","Task overdue") : t("Задача требует проверки","Task needs attention"),
      reason:failed ? t("Разбор не завершился.","The analysis did not finish.") :
        t("Задача не завершена к назначенной дате.","The task is past its due date."),
      evidence:[proof(labelStatus(),task.status),...(task.dueDate ? [proof(t("Срок","Due"),task.dueDate)] : []),
        ...(task.reason ? [proof(t("Причина","Reason"),messageText(task.reason,language()))] : [])],
      suggestion:t("Открой задачу и проверь журнал.","Open the task and review its history."),
      at:stamp(task.updatedAt),priority:overdue ? "high" : "medium",url:"/jarvis?task="+encodeURIComponent(task.id),
      actionLabel:t("Открыть задачу","Open task"),
    });
  }
  implementationSignals(row,steps,followups,emit);
  workflowSignals(row,ctx,followups.length>0 || needsReply || unresolvedTask || steps.length>0,emit);
}
