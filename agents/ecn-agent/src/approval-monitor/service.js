import { t } from "../i18n.js";
import { digest } from "../ai/knowledge.js";
import { attachmentIdentity } from "../ai/attachments.js";
import { CommentRequestError } from "../comment-service.js";
import { commentRevision } from "../comments.js";
import { policyMode } from "../core/policy-engine.js";
import { localDay, monitorSettings, workingDays } from "./clock.js";
import { approvalComments } from "./comments.js";
import { clean, decision, decisionDay, declinedRow, monitoringRow, observeApprovals, startOf, trackedDepartments } from "./tracking.js";

const emailFormat=/^[\w.+%-]+@[\w-]+(?:\.[\w-]+)+$/;
const order={declined:0,stuck:1,unknown:2,pending:3,approved:4};
const fail=(status,message)=>{throw new CommentRequestError(status,message);};
const stale=()=>fail(409,t("Данные согласования изменились. Обнови снимок и проверь получателя и текст заново.","Approval details changed. Refresh the snapshot and review the recipient and text again."));

// Ignore presentation metadata and row position. A different contact, cell
// value, decision or discussion invalidates the preview on both laptops.
function revision(row) {
  return digest([row.id,row.ecnNumber,row.status,row.site,row.description,
    row.approvals.map(a=>[a.department,a.available,a.status,a.contacts.map(c=>[c.email,c.name])]),
    (row.fields || []).map(f=>[f.columnId,f.value]).sort(([a],[b])=>String(a).localeCompare(String(b))),
    commentRevision(row)]);
}

// Use the same operation on every laptop for this assignment and threshold,
// even when two people edit the draft differently. Only a definite rejection
// permits another attempt.
function operationId(key,level,failures) {
  const h=digest(["approval-reminder",key,level,failures]);
  return [h.slice(0,8),h.slice(8,12),"4"+h.slice(13,16),"a"+h.slice(17,20),h.slice(20,32)].join("-");
}

function draftFor(item) {
  const age=(item.sinceSource==="observed" ? "at least " : "")+item.days+" business day"+(item.days===1 ? "" : "s");
  return "Hi @"+item.email+", could you please review ECN "+item.number+" for "+item.department+"? "+
    "Your approval has been pending for "+age+". Please let me know if you need any additional information. Thank you!";
}

function singleRecipient(text,email) {
  const words=text.toLowerCase().split(/[\s,;:!?()[\]<>]+/).filter(word=>word.includes("@"));
  return words.length===1 && words[0].replace(/\.$/,"")==="@"+email;
}

export function createApprovalMonitor({config,store,comments,reader,monitor,approvals,now=Date.now}) {
  const {thresholds,timeZone,holidays}=config.approvalMonitor || monitorSettings();
  const elapsed=(a,b)=>workingDays(a,b,timeZone,holidays);
  const day=value=>localDay(value,timeZone);
  const allowed=()=>policyMode("approval.remind",config)==="CONFIRM";

  function context() {
    const lastSyncAt=store.getMeta("lastSyncAt") || null;
    const paused=Boolean(store.getMeta("paused"));
    const error=monitor.status().error || "";
    const ready=lastSyncAt && store.getMeta("commentsInitialized") && store.getMeta("commentsSyncAt")===lastSyncAt;
    const blocked=paused ? t("Мониторинг на паузе.","Monitoring is paused.") : error ? t("Дождись успешной проверки Smartsheet.","Wait for the next successful Smartsheet check.") :
      !ready ? t("Дождись полного снимка строк и обсуждений.","Wait for all rows and discussions to sync.") : !config.token ? t("Для отправки нужен токен Smartsheet.","A Smartsheet token is required to send reminders.") :
      !allowed() ? t("Отправка напоминаний на этом компьютере отключена.","Reminders are disabled on this computer.") : "";
    return {at:now(),lastSyncAt,paused,error,blocked,tracking:store.getMeta("approvalTracking")};
  }

  function inspect(row,ctx,ownId) {
    if (!row || !monitoringRow(row)) return [];
    const list=trackedDepartments(row);
    const tracking=observeApprovals([row],ctx.tracking,ctx.lastSyncAt)[row.id];
    const dispatch=approvals.getAttempt(row.id);
    const receipts=comments.approvalReminders(row.id);
    if (ownId && !receipts.some(op=>op.id===ownId && op.status==="pending")) stale();
    const history=receipts.filter(op=>op.id!==ownId);
    const declined=declinedRow(row) || list.some(a=>decision(a)==="declined");
    const revisionId=revision(row);
    const base={rowId:row.id,number:row.ecnNumber,description:row.description,site:row.site,
      department:"",name:"",email:"",rawStatus:row.status,since:null,sinceSource:"unknown",days:null,
      level:0,basis:"",draft:"",blocked:"",comments:[],lastReminderAt:null,operationId:"",canVerify:false};
    const items=list.map(a=>{
      const department=a.department;
      const email=a.contacts.length===1 ? clean(a.contacts[0].email) : "";
      const valid=emailFormat.test(email) && email.length<=254;
      const status=valid || decision(a)==="declined" ? decision(a) : "unknown";
      const {since,sinceSource}=startOf(row,a,tracking,dispatch,timeZone,ctx.at);
      const end=status==="pending" ? day(ctx.at) : decisionDay(row,department,timeZone);
      const days=end && day(since) && end>=day(since) && end<=day(ctx.at) ? elapsed(since,end) : null;
      const level=status==="pending" ? thresholds.filter(n=>days>=n).length : 0;
      const evidence=approvalComments(row,{email,department,since,ownerEmail:config.followupEmail,timeZone});
      const item={...base,department,email,name:a.contacts.map(c=>c.name || c.email).join(", "),rawStatus:a.status,
        status,since,sinceSource,days,level,comments:evidence.comments,lastReminderAt:evidence.lastReminderAt};
      const key=digest([config.sheetId,row.id,row.ecnNumber,department,email,tracking.cycle,tracking.departments[department].seen]);
      const attempts=history.filter(op=>op.approvalReminder.key===key);
      const uncertain=attempts.find(op=>op.status==="uncertain" || op.status==="pending");
      const sent=attempts.filter(op=>op.status==="sent");
      const latest=sent[0]?.createdAt;
      if (latest && (!item.lastReminderAt || day(latest)>=day(item.lastReminderAt))) item.lastReminderAt=latest;
      if (uncertain) {
        item.operationId=uncertain.id;
        item.canVerify=uncertain.status==="uncertain" && Boolean(uncertain.discussionId);
        item.blocked=uncertain.status==="pending" ? t("Напоминание уже отправляется.","The reminder is already being sent.") :
          item.canVerify ? t("Прошлая отправка не подтверждена. Сверь её со Smartsheet.","The previous reminder is unconfirmed. Verify it in Smartsheet.") :
          t("Нет номера обсуждения для сверки. Проверь отправку вручную в Smartsheet. Повторная отправка заблокирована.","The discussion ID is missing. Check the reminder manually in Smartsheet. Resending is blocked.");
      } else if (status==="unknown") {
        item.blocked=t("Проверь статус и контакт отдела в Smartsheet.","Check the department's status and contact in Smartsheet.");
      } else if (status==="pending") {
        if (declined) item.blocked=t("По ECN есть отказ. Проверь его перед дальнейшим согласованием.","An approver declined this ECN. Review the decision before proceeding.");
        else if (!/^\d{8}-\d{2,}$/.test(item.number)) item.blocked=t("Проверь номер ECN в Smartsheet.","Check the ECN number in Smartsheet.");
        else if (dispatch?.state==="unconfirmed") item.blocked=t("Сначала сверь отправку ECN на согласование.","First verify that the ECN was sent for approval.");
        else if (list.some(other=>decision(other)==="unknown")) item.blocked=t("Уточни неизвестный статус другого отдела.","Check the unknown approval status of another department.");
        else if (evidence.replyPending) item.blocked=t("Согласующий сообщил о препятствии или запросил уточнение. Проверь обсуждение.","The approver raised an issue or requested clarification. Review the discussion.");
        else if (days===null) item.blocked=t("Не удалось определить начало ожидания.","The start of the waiting period is unknown.");
        else if (!level) item.blocked=t("Первое напоминание доступно после "+thresholds[0]+" раб. дн.",
          "The first reminder is available after "+thresholds[0]+" business day"+(thresholds[0]===1 ? "." : "s."));
        else if (sent.some(op=>op.approvalReminder.level>=level) ||
            (item.lastReminderAt && elapsed(since,item.lastReminderAt)>=thresholds[level-1]))
          item.blocked=t("На этом этапе уже было напоминание.","A reminder was already sent at this stage.");
        else if (item.lastReminderAt && elapsed(item.lastReminderAt,ctx.at)<2)
          item.blocked=t("С последнего напоминания прошло меньше двух рабочих дней.","Fewer than two business days have passed since the last reminder.");
        else {
          const id=operationId(key,level,attempts.filter(op=>op.status==="rejected" && op.approvalReminder.level===level).length);
          item.basis=digest([revisionId,id,since,days,level,item.lastReminderAt]);
          item.draft=draftFor(item);
          item.blocked=ctx.blocked;
          return {item,id,mark:{key,department,level}};
        }
      }
      return {item};
    });
    if (declinedRow(row) && !items.some(({item})=>item.status==="declined"))
      items.push({item:{...base,status:"declined",blocked:t("ECN отклонена. Уточни причину отказа в Smartsheet.","This ECN was declined. Check the reason in Smartsheet.")}});
    else if (!items.length) items.push({item:{...base,status:"unknown",blocked:t("Нет назначенных согласующих.","No approvers assigned.")}});
    else if (!declined && items.every(({item})=>item.status==="approved")) items.push({item:{...base,status:"stuck"}});
    return items;
  }

  function overview() {
    const ctx=context();
    const items=store.readRows().flatMap(row=>inspect(row,ctx)).map(entry=>entry.item);
    items.sort((a,b)=>order[a.status]-order[b.status] || (b.days ?? -1)-(a.days ?? -1) ||
      a.number.localeCompare(b.number) || a.department.localeCompare(b.department));
    return {lastSyncAt:ctx.lastSyncAt,paused:ctx.paused,error:ctx.error,thresholds,timeZone,remindersEnabled:allowed(),items};
  }

  // Command Center polls more frequently than Smartsheet. Cache only counts
  // which depend on the sheet snapshot and day, never permission to send.
  let summaryKey,counts;
  function summary() {
    const key=JSON.stringify([store.getMeta("lastSyncAt"),day(now())]);
    if (key!==summaryKey) {
      const {items}=overview();
      const pending=items.filter(i=>i.status==="pending");
      counts={pending:pending.length,delayed:pending.filter(i=>i.level>0).length,firstThreshold:thresholds[0],
        declined:new Set(items.filter(i=>i.status==="declined").map(i=>i.rowId)).size,
        stuck:items.filter(i=>i.status==="stuck").length};
      summaryKey=key;
    }
    return {...counts,remindersEnabled:allowed()};
  }

  function check(input,ownId) {
    if (!allowed()) fail(403,t("Отправка напоминаний отключена.","Reminders are disabled."));
    const row=store.row(input.rowId);
    const entry=inspect(row,context(),ownId).find(({item})=>item.department===input.department);
    if (!entry?.id || entry.item.blocked || entry.item.basis!==input.basis) stale();
    return {...entry,row};
  }

  async function confirm(input,{verifyAttachments=false}={}) {
    const {item,id,mark,row}=check(input);
    const fileRevision=source=>digest((source.attachments || []).map(attachmentIdentity)
      .sort(([a],[b])=>String(a).localeCompare(String(b))));
    const reviewedFiles=verifyAttachments && fileRevision(row);
    const text=input.text.trim();
    if (!singleRecipient(text,item.email)) fail(400,t("Оставь в тексте только одного адресата @","Keep only one recipient in the message, @")+item.email+".");
    const rowId=input.rowId;
    return comments.submit({operationId:id,rowId,text},async()=>{
      let live;
      try {
        live=verifyAttachments ? await reader.readActionRow(rowId) : await reader.readApprovalRow(rowId);
        await config.operations?.refresh();
      } catch {
        fail(409,t("Не удалось сверить согласование со Smartsheet. Напоминание не отправлено.","Could not verify the approval in Smartsheet. The reminder was not sent."));
      }
      const current=check(input,id);
      if (current.id!==id || !live || revision(live)!==revision(current.row)) stale();
      if (verifyAttachments && (fileRevision(live)!==reviewedFiles || fileRevision(current.row)!==reviewedFiles)) stale();
    },{approvalReminder:mark});
  }

  async function verify({rowId,department,operationId}) {
    const receipt=comments.approvalReminders(rowId).find(op=>op.id===operationId && op.approvalReminder.department===department);
    if (!receipt) fail(404,t("Не найдено напоминание для этого отдела и ECN.","No reminder found for this department and ECN."));
    return comments.verify(rowId,operationId);
  }
  return {overview,summary,confirm,verify};
}
