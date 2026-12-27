import { digest } from "../ai/knowledge.js";
import { localDay, monitorSettings, workingDays } from "../approval-monitor/clock.js";
import { language, t } from "../i18n.js";
import { businessDue, trackImplementation } from "./tracking.js";
import { policyMode } from "../core/policy-engine.js";

const inactive=new Set(["completed","notRequired","blocked"]);
const mail=/^[\w.%+-]+@[\w-]+(?:\.[\w-]+)+$/;
const activities={
  planning:"Planning review",purchasing:"Purchasing review",pricing:"Pricing review",
  drawings:"drawing update",packagingSpec:"packaging specification review",costRoll:"cost roll",
  customerNotification:"customer notification",sap:"SAP update",
};

function actionHint(item,track) {
  if (track.replyPending) return t("Исполнитель ответил в той же ветке. Проверь ответ перед напоминанием.",
    "The owner replied in the request thread. Review their response before following up.");
  if (item.phase==="review") return t("Сверь источники и уточни, какой шаг нужен.",
    "Review the evidence and clarify the next step.");
  if (item.phase==="waiting") {
    if (!item.owner) return t("Уточни адрес исполнителя по записи «","Check the recipient in “")+
      track.quote+t("».","”.");
    if (!item.dueDate) return t("Проверь дату запроса или укажи срок.","Check the request date or set a due date.");
    return item.overdue ? t("Проверь последние ответы и при необходимости напомни исполнителю.",
      "Check recent replies and follow up if needed.") : t("Дождись результата проверки.","Wait for the review outcome.");
  }
  if (item.action==="verify" || item.action==="close") return item.reason;
  if (item.state==="recommended") return t("Сверь утверждённую подсказку с этой ECN перед отправкой.",
    "Check that the approved suggestion applies before sending a request.");
  if (item.state==="requested" || item.state==="pending") return t(
    "Отправка не подтверждена. Проверь обсуждение до повторного запроса.",
    "Dispatch is unconfirmed. Check the conversation before requesting again.");
  return item.reason;
}

function reminder(item) {
  const name=activities[item.action];
  if (!name || !item.owner || !mail.test(item.owner) || !/^[\w.-]+$/.test(item.number) ||
      !item.overdue || item.phase!=="waiting") return "";
  return "Hi @"+item.owner+", could you please share an update on the "+name+" for ECN "+item.number+
    "? Please let me know if you need anything from me. Thank you!";
}

function monitorStep({task,row,assignments,facts,cutoffs},step,ctx) {
  const {action,state,reason,label,evidence,ruleKey}=step;
  const saved=assignments[action];
  const reopened=step.manual?.decision==="reopen" ? step.manual.at : null;
  const conversation=step.conversation;
  const track=trackImplementation(row,step,{...ctx.settings,now:ctx.now,ownEmail:ctx.ownEmail,
    assignedEmail:saved?.owner,since:reopened || cutoffs[action]});
  // A direct request may describe the work without naming the department.
  // Never replace a prior dispatch clock or undo a manual reset.
  if (conversation?.state==="open" && conversation.recipient && !track.sent && !track.ambiguous &&
      !reopened && (!cutoffs[action] || cutoffs[action]<conversation.since)) {
    Object.assign(track,{sent:true,email:conversation.recipient,emailSource:"discussion",since:conversation.since,
      sinceSource:"discussion",discussionId:conversation.discussionId,commentId:conversation.sourceId,quote:conversation.request});
  }
  // A review draft can be redirected after a checklist owner was saved.
  // Keep the manual assignment editable, but never address a reminder to
  // that person until the assignment agrees with the actual dispatch.
  const differentReviewer=["planning","purchasing"].includes(action) && saved?.owner &&
    track.email && track.email!==saved.owner.toLowerCase();
  const ambiguous=differentReviewer || step.state==="conflict" || step.state==="unclear" || !task.checklist.commentsAvailable ||
    action==="purchasingPlanning" || track.replyPending || (track.ambiguous && (!track.sent || !saved?.owner));
  const phase=ambiguous ? "review" : track.sent && !reopened ? "waiting" : "todo";
  const observed=facts[action]?.observedAt;
  const since=phase==="waiting" ? track.since || observed || null : null;
  const sinceSource=since ? (track.since ? track.sinceSource : "observed") : "unknown";
  const {timeZone,thresholds,holidays}=ctx.settings;
  const days=since ? workingDays(since,ctx.now,timeZone,holidays) : null;
  const customDueDate=saved?.dueDate || null;
  const dueDate=customDueDate || (since ? businessDue(since,thresholds[0],timeZone,holidays) : null);
  const overdue=!!dueDate && dueDate<=ctx.today;
  const level=overdue ? Math.max(1,thresholds.filter(n=>days>=n).length) : 0;
  const assignedOwner=saved?.owner || "";
  const owner=assignedOwner || (!ambiguous && !reopened ? track.email : "") || "";
  const ownerSource=assignedOwner ? "manual" : owner ? track.emailSource : "unknown";
  const item={id:task.id,version:task.sourceVersion,rowId:task.rowId,number:task.ecnNumber,site:task.checklist.site,
    description:task.checklist.description,priority:task.priority,action,state,label,reason,evidence,ruleKey,
    since,sinceSource,days,level,phase,dueDate,customDueDate,overdue,owner,ownerSource,assignedOwner,
    commentId:conversation?.sourceId || track.commentId,discussionId:conversation?.discussionId || track.discussionId,
    ...(conversation ? {conversationState:conversation.state} : {})};
  if (phase==="todo" && ["requested","pending"].includes(state) && ["planning","purchasing","pricing"].includes(action))
    item.label=t("Проверить отправку на ","Check dispatch for ")+action[0].toUpperCase()+action.slice(1)+" Review";
  item.next=differentReviewer ? t("Запрос отправлен другому адресату. Сверь ответственного с получателем ",
    "The review was sent to a different recipient. Check the assigned owner against ")+track.email+"." :
    conversation && phase==="review" && !reopened ? step.reason : actionHint(item,track);
  item.draft=ctx.warning || track.ambiguous ? "" : reminder(item);
  return item;
}

function summarize(items) {
  const count=fn=>items.filter(fn).length;
  return {total:items.length,ecns:new Set(items.map(i=>i.rowId)).size,
    overdue:count(i=>i.overdue),waiting:count(i=>i.phase==="waiting"),
    needsReview:count(i=>i.phase==="review"),unassigned:count(i=>!i.owner)};
}

// This is a read model of active checklist steps. The only writes are local
// scheduling decisions on the same versioned checklist. No delivery queue.
export function createImplementationMonitor({store,config,monitor,readGuide,now=Date.now}) {
  const settings=config.approvalMonitor || monitorSettings();
  const {timeZone,thresholds}=settings;
  const tasks=store.checklists;
  let cache;
  async function overview() {
    const guide=tasks.any() ? await readGuide?.() : undefined;
    const at=Number(now()), today=localDay(at,timeZone);
    const status=monitor.status();
    const paused=!!store.getMeta("paused") || status.state==="paused";
    const lastSyncAt=store.getMeta("lastSyncAt");
    const age=at-Date.parse(lastSyncAt);
    const stale=paused || !!status.error || ["error","needs_token","stopped"].includes(status.state) ||
      !Number.isFinite(age) || age < -60000 || age>Math.max(600000,3000*(config.pollSeconds || 120));
    const warnings=[];
    if (stale) warnings.push(t("Показан сохранённый снимок. Перед напоминанием дождись свежих данных Smartsheet.",
      "Showing a saved snapshot. Wait for a fresh Smartsheet sync before following up."));
    if (!store.getMeta("commentsInitialized") || store.getMeta("commentsSyncAt")!==lastSyncAt)
      warnings.push(t("Обсуждения загружены не полностью.","Discussions are incomplete."));
    if (guide?.unavailable) warnings.push(t("Архивные подсказки недоступны.","Archive guidance is unavailable."));
    const warning=warnings.join(" ");
    const error=status.error ? t("Не удалось обновить данные Smartsheet.","Smartsheet sync failed.") : "";
    const key=digest([tasks.stamp(),guide,today,language(),lastSyncAt,warning,paused,error]);
    if (cache?.key===key) return cache.data;
    const ctx={settings,now:at,today,ownEmail:config.followupEmail || "",warning};
    const items=tasks.monitoringRows(guide).flatMap(entry=>entry.task.checklist.items
      .filter(step=>!inactive.has(step.state)).map(step=>monitorStep(entry,step,ctx)));
    items.sort((a,b)=>Number(b.overdue)-Number(a.overdue) || b.level-a.level || b.priority-a.priority ||
      (a.dueDate || "~").localeCompare(b.dueDate || "~") || a.number.localeCompare(b.number) || a.action.localeCompare(b.action));
    const data={lastSyncAt,paused,error,warning,timeZone,thresholds,today,items,summary:summarize(items),
      conversationIntelligenceEnabled:!!guide?.conversationEnabled};
    cache={key,data};
    return data;
  }
  async function assign(input) {
    const {id,version,action,owner,dueDate}=input;
    if (typeof owner!=="string" || owner.length>254 || (owner!=="" && (!mail.test(owner) || owner.includes(".."))) ||
        (dueDate!==null && (typeof dueDate!=="string" || dueDate.length!==10 || localDay(dueDate,timeZone)!==dueDate)))
      throw Object.assign(new Error("Invalid assignment"),{status:400});
    const guide=await readGuide?.(true);
    if (policyMode("implementation.monitor",config)!=="AUTO") throw Object.assign(new Error("Monitor disabled"),{status:403});
    return tasks.assign({id,version,action,owner:owner.toLowerCase(),dueDate},guide);
  }
  return {overview,assign};
}
