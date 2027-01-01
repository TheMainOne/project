import { localDay } from "../approval-monitor/clock.js";
import { inAutomationHours } from "../automation-hours.js";
import { planFollowupDate } from "../communication/followup-dates.js";
import { workflowFor } from "../guidance/workflow.js";
import { t } from "../i18n.js";
import { extractActions } from "../implementation/extract.js";
import { describe, draftFor, readReply, requestedDay } from "./analysis-topics.js";

const hour=3600000, day=24*hour;
const ny=new Intl.DateTimeFormat("en-US",{timeZone:"America/New_York",hour:"2-digit",hourCycle:"h23"});
const iso=millis=>new Date(millis).toISOString();
const normalize=value=>typeof value==="string" ? value.trim().toLowerCase() : "";
const email=value=>/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/i.test(normalize(value)) ? normalize(value) : "";
const actionable = new Set(["preparation","initial","approvals","implementation","packagingApproval",
  "notificationApproval","notificationDispatch","notificationResponse","customerService"]);

// Work with calendar days in New York. A scheduled instant is always during
// office hours, so the offset at 12:00 UTC also applies on DST weekends.
export function dueAt(since,days,latestDate,promiseDay,holidays) {
  const time=Number(ny.format(since))*hour+since%hour;
  let date=promiseDay ? Date.parse(promiseDay)+day : Date.parse(localDay(since))+days*day;
  let at=promiseDay ? 8*hour : Math.max(8*hour,time);
  if (latestDate) {
    const logged=Date.parse(latestDate)+days*day;
    if (logged>date) { date=logged; at=8*hour; }
  }
  if (at>=18*hour) { date+=day; at=8*hour; }
  while ([0,6].includes(new Date(date).getUTCDay()) || holidays.has(iso(date).slice(0,10))) {
    date+=day;
    at=8*hour;
  }
  return date+at+(12-Number(ny.format(date+12*hour)))*hour;
}

function messages(row,options,owners) {
  const threads=new Set(), ids=new Set(), comments=[];
  const floor=row.createdAt ? Date.parse(row.createdAt) : -Infinity;
  for (const thread of row.discussions || []) {
    const discussionId=String(thread.id || "");
    if (!discussionId || threads.has(discussionId) || !Array.isArray(thread.comments) ||
      (thread.parentType && thread.parentType!=="ROW") ||
      (thread.parentId!=null && String(thread.parentId)!==String(row.id))) return null;
    threads.add(discussionId);
    for (const c of thread.comments) {
      const id=String(c.id || ""), author=email(c.author?.email);
      const created=Date.parse(c.createdAt), modified=Date.parse(c.modifiedAt || c.createdAt);
      if (!id || ids.has(id) || (c.discussionId!=null && String(c.discussionId)!==discussionId) ||
          typeof c.text!=="string" || c.createdAt?.length<=10 || c.modifiedAt?.length<=10 ||
          !localDay(c.createdAt) || !localDay(c.modifiedAt || c.createdAt) ||
          !(floor<=created && created<=modified && modified<=options.now)) return null;
      ids.add(id);
      const initiator=owners.get(author);
      const historical=initiator!=="susan" || !options.susanUntil || localDay(modified)<=options.susanUntil;
      const message=describe(c.text.trim());
      comments.push({...c,...message,author,created,modified,discussionId,id,initiator:historical ? initiator : null,
        reminder:message.reminder || Boolean(options.reminderIds?.has(id))});
    }
  }
  return comments.sort((a,b)=>a.created-b.created || a.id.localeCompare(b.id));
}

function candidate(source) {
  return {sourceId:source.id,discussionId:source.discussionId,sourceAt:source.createdAt,original:source.text,
    initiator:source.initiator,recipient:source.target,topics:source.topics,
    openTopics:[...source.topics],lastSentAt:null,replyId:"",replyAt:null,promiseDay:null,reminders:0};
}

const intersects=(a,b)=>a.some(key=>b.includes(key));
const sameRequest=(a,b)=>a.target && a.target===b.target && a.line===b.line;
const anotherECN=(text,row)=>(text.match(/\b\d{8}-\d{2,}\b/g) || []).some(n=>n!==String(row.ecnNumber));
const withdrawal=msg=>msg.initiator && !msg.asks && !msg.line.includes("?") &&
  /^(?:please )?(?:(?:cancel(?:led|ed)?|disregard|ignore|no longer needed|no need)\b|отменяю|больше не нужно)/iu.test(msg.line);
const changed=()=>t("Условия или поручения пересекаются. Проверь актуальную версию запроса.",
  "The scope or requests overlap. Check the current request.");
const unclear=()=>t("Есть ответ или уточнение. Проверь, что ещё требуется.",
  "A reply or change needs review. Check what remains open.");

function logDate(row,entry,now) {
  const fields=(row.fields || []).filter(f=>/^comment\s*\/\s*updates$/i.test(f.title?.trim()));
  if (!fields.length || !entry.recipient) return {};
  const plan=planFollowupDate({...entry,value:fields.length===1 ? fields[0].value : null,
    recipients:[entry.recipient],date:localDay(now)});
  return {unsafe:["unsafe","ambiguous"].includes(plan.status),
    day:plan.latestDate>localDay(entry.sourceAt) ? plan.latestDate : null};
}

function inspect(row,source,history,facts,owners,options) {
  const {now,days,holidays}=options;
  const entry=candidate(source);
  const {recipient,topics}=entry;
  const finish=(status,reason,due=null)=>{
    const topic=entry.openTopics.length===1 ? entry.openTopics[0] : topics.length===1 ? topics[0] : "other";
    return {...entry,topic,draft:["skipped","resolved"].includes(status) ? "" : draftFor(entry.recipient,topic),
      status,reason,due:due===null ? null : iso(due)};
  };
  let warning="";
  if (!recipient || owners.has(recipient)) {
    entry.recipient="";
    warning=t("Уточни исполнителя. В исходном комментарии нет одного явного @адреса.",
      "Check the assignee. The original comment lacks a single direct @mention.");
  } else if (!topics.length || source.unsafe || source.unclearRequest || source.overlap || topics.includes("purchasingPlanning") ||
      anotherECN(source.text,row) || source.modified!==source.created) warning=changed();
  const completed=new Set(), commitments=new Map();
  let since=source.modified, lastEvidence=source.modified;
  for (const msg of history) {
    if (msg===source || msg.modified<source.created) continue;
    const shared=intersects(topics,msg.topics);
    if (msg.discussionId!==source.discussionId) {
      // Evidence elsewhere can block a send but never proves completion.
      if (msg.initiator && msg.asks && shared && msg.target!==recipient) {
        warning ||= t("В другой ветке появился запрос по этой теме с другим адресатом. Проверь назначение.",
          "Another thread has a request on the same topic with a different recipient. Check the assignment.");
      }
      if ((msg.author===recipient && (shared || !msg.topics.length)) ||
          (msg.initiator && msg.target===recipient && (shared || (msg.reminder && !msg.topics.length))))
        warning ||= t("В другом обсуждении есть возможное продолжение. Сверь ветки.",
          "Another discussion may continue this request. Check both threads.");
      continue;
    }
    if (msg.created<=lastEvidence || msg.modified!==msg.created || anotherECN(msg.text,row)) {
      warning ||= changed();
      continue;
    }
    lastEvidence=msg.modified;
    if (msg.initiator) {
      if ((msg.reminder || sameRequest(source,msg)) && (!msg.addresses.length || msg.target===recipient) &&
          (!msg.topics.length || shared) && !msg.unsafe) {
        entry.reminders++;
        entry.lastSentAt=iso(msg.modified);
        since=msg.modified;
        if (completed.size===topics.length || [...commitments.values()].some(p=>localDay(since)<=p.day))
          warning ||= unclear();
        continue;
      }
      if (completed.size && completed.size===topics.length && /^(?:thank you|thanks|спасибо)[!.]*$/iu.test(msg.line)) continue;
      if (withdrawal(msg) && (!msg.topics.length || shared))
        return finish("skipped",t("Координатор отменил запрос.","The coordinator withdrew this request."));
      warning ||= changed();
      continue;
    }
    if (msg.author!==recipient || !recipient) { warning ||= unclear(); continue; }
    entry.replyId=msg.id;
    entry.replyAt=iso(msg.modified);
    const results=readReply(source,msg,owners);
    if (!results) { warning ||= unclear(); continue; }
    for (const [key,result] of results) {
      if (result==="completed") {
        completed.add(key);
        commitments.delete(key);
      } else if (completed.has(key) || (commitments.has(key) && commitments.get(key).day!==result)) warning ||= unclear();
      else commitments.set(key,{day:result,at:msg.modified});
    }
  }
  entry.openTopics=topics.filter(key=>!completed.has(key));
  if (!warning && completed.size && !entry.openTopics.length)
    return finish("resolved",t("Адресат подтвердил выполнение в этой ветке.",
      "The assignee confirmed completion in this thread."));

  const commitment=entry.openTopics.length===1 && commitments.get(entry.openTopics[0]);
  entry.promiseDay=commitment?.day || null;
  if (entry.openTopics.length!==1 || (completed.size && !commitment)) warning ||= unclear();
  if ((row.attachments || []).some(file=>!localDay(file.createdAt) || Date.parse(file.createdAt)>=source.created))
    warning ||= t("После запроса появилось вложение или неизвестна его дата. Проверь документ.",
      "An attachment appeared after the request or has no date. Check the document.");
  if (facts.some(f=>topics.includes(f.action) && ["completed","notRequired"].includes(f.state)))
    warning ||= t("В полях ECN есть признак выполнения или отмены. Сверь результат.",
      "ECN fields may indicate completion or cancellation. Verify the result.");
  const log=logDate(row,entry,now);
  if (log.unsafe) warning ||= t("Проверь даты в Comment/Updates.","Check dates in Comment/Updates.");
  const promised=commitment?.at>since ? commitment.day : null;
  const requested=requestedDay(source);
  if (requested===null) warning ||= t("Уточни срок в исходном поручении.","Check the original requested deadline.");
  const ordinary=dueAt(since,days,log.day,promised,holidays);
  const due=requested ? Math.max(ordinary,dueAt(since,days,null,requested,holidays)) : ordinary;
  if (due>now && due>ordinary) return finish("waiting",
    t("Срок исходного поручения ещё не наступил.","The requested deadline has not passed."),due);
  if (due>now) return finish("waiting",promised ?
    t("Дождись обещанного срока.","Wait for the promised date.") :
    t("Срок следующего напоминания ещё не наступил.","The next reminder is not due yet."),due);
  if (entry.reminders>=2) warning ||= t("Уже отправлено два напоминания. Выбери следующий шаг.",
    "Two reminders have already been sent. Choose the next step.");
  if (warning) return finish("review",warning,due);
  if (!inAutomationHours(now) || holidays.has(localDay(now))) return finish("waiting",
    t("Ожидание рабочего времени.","Waiting for working hours."),due);
  return finish("ready",promised ? t("Обещанный срок прошёл.","The promised date has passed.") :
    t("Срок наступил, подтверждения выполнения нет.","Follow-up is due and completion has not been confirmed."),due);
}

// Read-only projection. Every interval is computed from source events, never
// from first observation. A handover cannot reset a reminder's cooldown.
export function analyzeRow(row,{email:mine,susanEmails=[],susanUntil="",now=Date.now(),days=7,holidays=[],reminderIds,
    semantic=false,assignees}={}) {
  if (!row?.id || row.active===false || !String(row.ecnNumber || "").trim() || !email(mine) || !Number.isFinite(now) ||
      !localDay(now) || !Number.isSafeInteger(days) || days<1 || days>365 ||
      (susanUntil && (!localDay(susanUntil) || susanUntil.length!==10))) return [];
  const workflow=workflowFor(row);
  if (!workflow.synced || !actionable.has(workflow.stage)) return [];
  const owners=new Map(susanEmails.map(email).filter(Boolean).map(address=>[address,"susan"]));
  owners.set(email(mine),"mine");
  const options={now,days,susanUntil,holidays:new Set(holidays),reminderIds};
  const history=messages(row,options,owners);
  if (!history) return [];
  const sources=[];
  for (const msg of history) {
    if (withdrawal(msg)) {
      for (const previous of sources) {
        if (previous.discussionId===msg.discussionId && (!msg.topics.length || intersects(previous.topics,msg.topics)))
          previous.withdrawn=true;
      }
      continue;
    }
    if (!msg.initiator || reminderIds?.has(msg.id)) continue;
    // Let the investigator see the handover wording as well as independent requests
    // in other discussions. Only an evidence-checked decision can bind an addressee.
    if (semantic && !msg.asks && msg.addresses.length &&
        /\b(?:sent to|assigned to|routed to|forwarded to|please|kindly)\b|\?/iu.test(msg.line)) msg.asks=true;
    if (!msg.asks) continue;
    const prior=sources.find(s=>!s.withdrawn && msg.target && s.target===msg.target &&
      (sameRequest(s,msg) || intersects(s.topics,msg.topics)));
    if (prior && (!semantic || msg.reminder || sameRequest(prior,msg))) {
      // Only the original request owns the timer and ledger. Conflicting versions
      // get a single review, never separate sends in two discussions.
      if (prior.discussionId!==msg.discussionId || (!msg.reminder && !sameRequest(prior,msg))) prior.overlap=true;
      continue;
    }
    if (msg.reminder && !msg.topics.length) continue;
    sources.push(msg);
  }
  if (!sources.length) return [];
  for (const source of sources) {
    if (semantic && assignees?.has(source.id)) source.target=assignees.get(source.id);
  }
  const facts=extractActions({...row,description:"",discussions:[]});
  return sources.map(source=>inspect(row,source,history,facts,owners,options));
}
