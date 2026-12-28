import { t } from "../i18n.js";
import { hash, isRequestSource, mentions, requestTime } from "../ai/followup-analysis.js";
import { localDay } from "../approval-monitor/clock.js";
import { workflowFor } from "../guidance/workflow.js";
import { followupChoices, planFollowupDate } from "./followup-dates.js";
import { nextMondayDue } from "./weekly-clock.js";

const key = rowId => "jarvisWeekly/v1/" + rowId;
const inactive = new Set(["unknown","closed","cancelled","declined","hold"]);
const addresses = text => [...new Set(mentions(text))].sort();
const logFields = row => row.fields.filter(f=>/^comment\s*\/\s*updates$/i.test(f.title.trim()));
const checkLog = (entry,value,date) => planFollowupDate({...entry,value,date});

function logWarning(status) {
  if (status==="missing") return t("В Comment/Updates нет исходной записи. Проверь дату, @адрес и текст вопроса.",
    "No matching entry in Comment/Updates. Check the date, @mention and question.");
  if (status==="ambiguous") return t("Не удалось однозначно выбрать запись в Comment/Updates. Проверь текст и дату.",
    "The match in Comment/Updates is ambiguous. Check the text and date.");
  if (status==="unsafe") return t("Не удалось безопасно дописать дату. Проверь формат, длину и доступ к Comment/Updates.",
    "Cannot safely append a date. Check the format, length and permissions of Comment/Updates.");
  return "";
}

export function createWeeklyFollowups({config,store,comments,cell,now,operationKey,changed,canAutoSend,stopped}) {
  const active = () => Boolean(config.weeklyFollowups && config.jarvisEnabled && config.token &&
    config.followupEmail && cell && !stopped() && !store.getMeta("paused") && store.getMeta("commentsInitialized"));
  const identity = sourceId => hash([config.sheetId,config.followupEmail,sourceId]);
  const preflights = new Map();

  // Start with the legacy ID, including manual retries. Each verified delivery,
  // never the passage of time or a changed draft, unlocks exactly one new ID.
  function ledger(rowId,discussionId,sourceId,ownPending) {
    let id=operationKey(config.sheetId,rowId,discussionId,sourceId,config.followupEmail);
    let count=0,lastSent=null,weeklyDay=null;
    for (;;) {
      const prior=comments.get(rowId,id);
      if (!prior || (id===ownPending && prior.status==="pending"))
        return {operationId:id,count,lastSent,weeklyDay};
      if (prior.status==="rejected" && !prior.weeklyDay) {
        id=operationKey(id,"retry");
        continue;
      }
      if (prior.status!=="sent" || !prior.createdAt || prior.discussionId!==discussionId)
        return {operationId:id,count,lastSent,weeklyDay,blocked:prior.status};
      lastSent=prior.deliveredAt || prior.createdAt;
      weeklyDay=prior.weeklyDay;
      count++;
      id=operationKey(id,"weekly");
    }
  }

  function candidates(row,ctx,topics,draftFor,ownPending) {
    if (!config.weeklyFollowups || !config.jarvisEnabled) return [];
    const preferences=store.shared.get(key(row.id));
    const fields=logFields(row), today=localDay(now());
    const entries=[];
    for (const sourceId of new Set(topics.filter(topic=>topic.status==="open").map(topic=>topic.sourceId))) {
      if (store.followupHidden(sourceId,config.followupEmail)) continue;
      const group=topics.filter(topic=>topic.sourceId===sourceId);
      const open=group.filter(topic=>topic.status==="open");
      const source=ctx.data.comments.find(c=>c.id==="C"+sourceId);
      if (!source || !isRequestSource(source)) continue;
      const discussionId=source.thread, recipients=addresses(source.text);
      const delivery=ledger(row.id,discussionId,sourceId,ownPending);
      const preference=preferences?.sources?.[identity(sourceId)];
      const enabled=preference?.enabled!==false;
      const suggested=draftFor(open);
      // Model output helps identify the outstanding request. Only verified
      // addresses and this fixed text are ever posted without human review.
      const draft=recipients.map(email=>"@"+email).join(" ")+" Just following up on my request above. Could you please share an update?";
      const version=hash([ctx.basis,sourceId,delivery.operationId,draft,preference?.revision || 0,open.map(x=>x.decisionVersion)]);
      const entry={rowId:row.id,ecn:row.ecnNumber,discussionId,sourceId,sourceAt:source.createdAt,linked:preference?.linked || null,
        original:source.text,recipients,enabled,version,draft,count:delivery.count,lastSent:delivery.lastSent,
        operationId:delivery.operationId,basis:hash([ctx.basis,config.followupDays,sourceId,suggested,
          ...(open[0].decisionVersion ? [open[0].decisionVersion] : [])])};
      const value=fields.length===1 ? fields[0].value : null;
      const plan=checkLog(entry,value,today);
      const due=nextMondayDue({now:now(),since:requestTime(source),lastSent:delivery.lastSent,latestDate:plan.latestDate});
      let warning="";
      if (delivery.blocked) warning=t("Предыдущая отправка не подтверждена. Проверь обсуждение в Smartsheet. Автоповтор остановлен.",
        "The previous delivery was not confirmed. Check Smartsheet. Automatic retries are on hold.");
      else if (delivery.weeklyDay && checkLog(entry,value,delivery.weeklyDay).status!=="already")
        warning=t("Напоминание отправлено, но дата "+delivery.weeklyDay+" не подтверждена в Comment/Updates. Проверь запись до следующей отправки.",
          "Reminder sent, but "+delivery.weeklyDay+" is not confirmed in Comment/Updates. Check the entry before the next delivery.");
      else if (!due || inactive.has(workflowFor(row).stage) || !row.modifiedAt)
        warning=t("Проверь статус и дату ECN.","Check the ECN status and date.");
      else if (!recipients.length || recipients.includes(config.followupEmail) ||
          open.some(topic=>!topic.autoAddressed || topic.original!==source.text || topic.discussionId!==discussionId) ||
          addresses(suggested).join()!==recipients.join() || draft.length>4000)
        warning=recipients.length>1
          ? t("В просьбе упомянуты несколько человек. Проверь, от кого ещё нужен ответ.",
            "Multiple people were mentioned. Check who still owes a reply.")
          : t("Нужен однозначный @адрес исполнителя в исходной просьбе.","An explicit, unambiguous @mention is required in the original request.");
      else if (group.some(topic=>topic.status!=="open") || ctx.data.comments.some(c=>c.thread===discussionId &&
          c.id!==source.id && (!c.own || !c.reminder) && requestTime(c)>=Date.parse(source.createdAt)))
        warning=t("В ветке есть ответ или изменение. Сначала проверь обсуждение.","A reply or change needs review in this thread.");
      else if (!canAutoSend(entry) || !canAutoSend({...entry,draft:suggested}))
        warning=t("Проверь связанные действия в очереди JARVIS.","Review related actions in the JARVIS queue.");
      else if (preflights.get(version)>now())
        warning=t("Не удалось сверить строку или доступ к Comment/Updates. Проверь права на запись. Повторная проверка через 10 минут.",
          "Cannot verify the row or access to Comment/Updates. Check write permissions. Rechecking in 10 minutes.");
      else {
        warning=logWarning(plan.status);
        if (entry.linked || ["missing","ambiguous"].includes(plan.status))
          entry.choices=followupChoices({...entry,value});
      }
      const status=!enabled ? t("Отключено","Off") : warning ? t("Отложено до проверки","Held for review") :
        t("Ждём ответа","Waiting for a reply");
      entries.push({...entry,eligible:!warning,warning,status,due:warning ? null : due});
    }
    return entries;
  }

  function report(entries) {
    if (!config.weeklyFollowups) return {mode:"off",paused:false,entries:[],
      summary:t("Расписание выключено. Проверь раздел действий в панели управления JARVIS.",
        "Scheduling is off. Check Actions in the JARVIS Control Panel.")};
    return {mode:"all",schedule:"monday",missing:"hold",paused:!active(),
      summary:t("По понедельникам с 09:00 по Нью-Йорку, минимум через 7 дней. Нужна точная или подтверждённая тобой запись в Comment/Updates.",
        "Mondays from 09:00 New York time, after at least 7 days. A matching or manually verified Comment/Updates entry is required."),
      entries:entries.map(({operationId,basis,sourceAt,...card})=>card)};
  }

  function configure(action,input,entry) {
    if (!entry || input.version!==entry.version) throw changed();
    let change;
    if (action==="weekly-link") {
      if (input.choiceId===entry.linked || (input.choiceId!==null &&
          (!active() || !entry.choices?.some(choice=>choice.id===input.choiceId)))) throw changed();
      change={linked:input.choiceId};
    } else {
      if (typeof input.enabled!=="boolean" || input.enabled===entry.enabled ||
          (input.enabled && (!entry.eligible || !active()))) throw changed();
      change={enabled:input.enabled};
    }
    const id=identity(entry.sourceId);
    store.shared.update(key(entry.rowId),state=>{
      const sources=state?.sources || {};
      return {revision:(state?.revision || 0)+1,sources:{...sources,[id]:{...sources[id],...change,revision:(sources[id]?.revision || 0)+1}}};
    });
    return {status:"updated"};
  }

  function due(entry) {
    return active() && entry?.eligible && entry.enabled && entry.due && Date.parse(entry.due)<=now() &&
      localDay(entry.due)===localDay(now()) && canAutoSend(entry);
  }

  async function prepare(entry,row) {
    for (const [version,until] of preflights) if (until<=now()) preflights.delete(version);
    const snapshot=await cell.read(row.id);
    const day=localDay(now());
    const plan=snapshot.status==="ok" && checkLog(entry,snapshot.value,day);
    if (snapshot.status!=="ok" || snapshot.number!==row.ecnNumber || snapshot.modifiedAt!==row.modifiedAt ||
        snapshot.rowStatus!==row.status || snapshot.value!==logFields(row)[0]?.value ||
        plan.status!=="append") {
      preflights.set(entry.version,now()+600_000);
      return null;
    }
    if (!due(entry)) return null;
    return {...snapshot,day,nextValue:plan.value};
  }

  // The comment and date are separate Smartsheet operations. If the discussion
  // was accepted but the cell changed, keep the receipt and hold for review.
  async function record(entry,snapshot) {
    const live=await cell.read(entry.rowId);
    if (live.status!=="ok" || live.number!==snapshot.number || live.rowStatus!==snapshot.rowStatus ||
        live.columnId!==snapshot.columnId) return false;
    const plan=checkLog(entry,live.value,snapshot.day);
    if (plan.status==="already") return true;
    if (plan.status!=="append" || live.value!==snapshot.value) return false;
    const result=await cell.update(live,plan.value,async()=>{
      await config.operations?.assertOwner();
      const preference=store.shared.get(key(entry.rowId))?.sources?.[identity(entry.sourceId)];
      return active() && preference?.enabled!==false && (preference?.linked || null)===entry.linked;
    });
    return result.status==="saved";
  }
  return {active,candidates,report,configure,due,prepare,record};
}
