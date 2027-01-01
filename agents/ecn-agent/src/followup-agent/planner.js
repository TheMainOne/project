import { analyzeRow, dueAt } from "./analysis.js";
import { reviewCandidate } from "./reviewer.js";
import { aiCandidates } from "./ai-decisions.js";
import { dailyUsage, evidence, logFields, logPlan, nextReceipt, sourceKey, stateKey } from "./ledger.js";
import { localDay } from "../approval-monitor/clock.js";
import { hash } from "../ai/followup-analysis.js";
import { t } from "../i18n.js";

const hold=(item,reason)=>({...item,status:"held",reason,canSend:false});
const omit=(item,reason)=>({...item,status:"skipped",reason,canSend:false});
const scopeOf=(c,row)=>hash([c.sourceAt,c.original,c.initiator,c.discussionId,row.ecnNumber]);
const actions=c=>[...new Set([c.topic,...(c.openTopics || [])].map(k=>k==="drawingSignoff" ? "drawings" : k))];

export function createPlanner({store,config,comments,canAutoSend,now}) {
  const settings=config.followupAgent;
  function context(excludeId) {
    const at=now();
    const receipts=comments.followupReceipts().filter(op=>op.id!==excludeId);
    const byRow=new Map();
    for (const receipt of receipts) {
      if (!byRow.has(receipt.rowId)) byRow.set(receipt.rowId,[]);
      byRow.get(receipt.rowId).push(receipt);
    }
    const state=store.shared.get(stateKey) || {};
    const options={...settings,semantic:settings?.ai===true,now:at,email:config.followupEmail,days:config.followupDays || 7};
    return {options,state,receipts,byRow,jobs:new Map(),usage:dailyUsage(receipts,at)};
  }

  function forRow(row,ctx) {
    const {state,usage}=ctx;
    const options={...ctx.options,reminderIds:comments.followupIds(row,config.followupEmail)};
    const {email,now:at}=options;
    const today=localDay(at);
    let candidates=analyzeRow(row,options);
    if (!candidates.length) return [];
    const basis=evidence(row);
    const operations=ctx.byRow.get(row.id) || [];
    const weekly=store.shared.get("jarvisWeekly/v1/"+row.id);
    const checklist=store.getMeta("jarvisChecklist/v1/"+row.id);
    const record=checklist?.number===row.ecnNumber ? checklist : null;
    const decisions=store.communication.decisions(row.id,email);
    function excluded(c) {
      const key=hash([config.sheetId,email,c.sourceId]);
      return store.followupHidden(c.sourceId,email) || weekly?.sources?.[key]?.enabled===false ||
        decisions.some(d=>d.sourceId===c.sourceId && d.active);
    }
    if (options.semantic) candidates=aiCandidates({row,options,config,store,candidates,ctx,eligible:c=>{
      const pref=state.decisions?.[sourceKey(config.sheetId,email,row.id,c.sourceId)];
      return !excluded(c) && !(pref?.scope===scopeOf(c,row) && (pref.skip || pref.until>at)) &&
        !actions(c).some(key=>Date.parse(record?.cutoffs?.[key])>=Date.parse(c.sourceAt));
    }});
    const entries=candidates.map(candidate=>{
      const {sourceId,recipient,discussionId}=candidate;
      const id=sourceKey(config.sheetId,email,row.id,sourceId);
      const scope=scopeOf(candidate,row);
      const origin=hash([scope,row.site,row.itemNumber,row.itemDescription,row.description]);
      const keys=actions(candidate);
      const cutoffs=keys.map(k=>record?.cutoffs?.[k]);
      const assignments=keys.map(k=>record?.assignments?.[k]).filter(Boolean);
      const pref=state.decisions?.[id];
      const legacy=weekly?.sources?.[hash([config.sheetId,email,sourceId])];
      const item={...candidate,id,scope,origin,basis,rowId:row.id,ecn:row.ecnNumber,linked:legacy?.linked || null,
        canSend:false,customized:false};
      if (item.status==="watching") {
        const prior=state.watch?.[id];
        const sync=Date.parse(store.getMeta("lastSyncAt"));
        const checked=ctx.jobs.get(row.id)?.checkedAt;
        const since=prior?.scope===scope && Number.isFinite(prior.since) ? prior.since :
          Number.isFinite(checked) && checked<=at ? checked :
          Number.isFinite(sync) && sync<=at ? sync : at;
        const until=dueAt(since,options.days,null,null,new Set(settings.holidays));
        item.watchSince=since;
        item.due=new Date(until).toISOString();
        if (at>=until) {
          item.status="review";
          item.ai={...item.ai,stage:"disputed"};
          item.reason=t("За время наблюдения не удалось подтвердить результат. Реши, нужно ли уточнение.",
            "The outcome is still unclear after monitoring. Decide whether clarification is needed.");
        }
      }
      const receipts=operations.filter(o=>o.discussionId===discussionId);
      const next=nextReceipt(item,operations,config.sheetId,email);
      item.operationId=next.id;
      const messages=row.discussions.find(d=>d.id===discussionId).comments;
      if (item.replyId) item.reply=messages.find(m=>m.id===item.replyId)?.text;
      item.version=hash([basis,id,next.id,pref,legacy,options.days,options.susanUntil,options.susanEmails,today,
        item.status,item.draft,item.due,item.proof,cutoffs,assignments,decisions.map(d=>d.version)]);
      if (["resolved","skipped"].includes(item.status)) return item;
      if (excluded(candidate) || cutoffs.some(c=>Date.parse(c)>=Date.parse(item.sourceAt))) {
        return omit(item,t("Учтена прежняя ручная отметка.","A previous manual decision applies."));
      }
      if (pref?.scope===scope && (pref.skip || pref.until>at)) {
        item.customized=true;
        return pref.skip ? omit(item,t("Исключено координатором.","Dismissed by the coordinator.")) :
          {...item,status:"waiting",due:new Date(pref.until).toISOString(),reason:t("Отложено координатором.","Snoozed by the coordinator.")};
      }
      if (next.blocked || receipts.some(o=>["uncertain","pending"].includes(o.status))) {
        return hold(item,t("Сначала нужно сверить предыдущую отправку.","A prior delivery needs verification."));
      }
      const sent=receipts.filter(o=>o.status==="sent" && o.sourceId===sourceId);
      if (sent.some(op=>!op.commentId || (op.sourceHash && op.sourceHash!==hash([item.sourceAt,item.original])) ||
          !messages.some(m=>m.id===op.commentId) ||
          (op.day && !op.dateLogged && logPlan(item,logFields(row)[0]?.value,op.day).status!=="already")))
        return hold(item,t("Сверяем квитанцию и Comment/Updates. Повтор исключён.",
          "Reconciling the receipt and Comment/Updates. No duplicate will be sent."));
      if (["waiting","analyzing","held","watching"].includes(item.status) || item.watchSince!=null) return item;
      if (options.semantic && !item.proof) return hold(item,t("Нет проверенного решения.","No verified decision."));
      if (!recipient) return item;
      if (assignments.some(a=>a.owner && a.owner.trim().toLowerCase()!==recipient))
        return hold(item,t("В чек-листе указан другой исполнитель.","The checklist names a different assignee."));
      if (assignments.some(a=>a.dueDate && a.dueDate>=today))
        return {...item,status:"waiting",due:null,reason:t("Ещё не прошёл срок из чек-листа.","The checklist deadline has not passed.")};
      if (recipient.split("@")[1]!==email.split("@")[1])
        return hold(item,t("Внешний адрес. Доступна только ручная проверка в ECN.","External address. Review only in the ECN."));
      if (!row.modifiedAt || !Number.isFinite(Date.parse(row.modifiedAt)) || legacy?.audience)
        return hold(item,t("Проверь связанные действия или ручной выбор адресатов.",
            "Review related actions or manually selected recipients."));
      if (operations.some(op=>op.status!=="rejected" && op.recipientList.includes(recipient) && localDay(op.at)===today))
        return hold(item,t("По этой ECN уже было сообщение этому адресату сегодня.",
          "This recipient already received a reminder on this ECN today."));
      if (usage.used>=settings.total || (usage.counts.get(recipient)||0)>=settings.perRecipient)
        return hold(item,t("Дневной лимит. Повторная проверка в следующий рабочий день.",
          "Daily limit reached. Recheck next working day."));
      if (next.failures>=3 || receipts.some(op=>op.status==="rejected" && Date.parse(op.at)>at-600000))
        return hold(item,t("Приостановлено после отказа при сверке.","On hold after a failed preflight."));
      const fields=logFields(row);
      const plan=fields.length===1 && logPlan(item,fields[0].value,today);
      if (plan?.linked) item.linked=plan.linked;
      if (plan?.status!=="append" || (plan.latestDate>localDay(item.sourceAt) &&
          Date.parse(today)<Date.parse(plan.latestDate)+options.days*86400000))
        return hold(item,t("Нужна сверка даты или исходной записи Comment/Updates.","Verify the date or source in Comment/Updates."));
      if (state.origins?.[id] && state.origins[id]!==origin) {
        item.status="review";
        item.reason=t("С первого наблюдения изменилось поручение или описание ECN.","The request or ECN scope changed since first seen.");
      } else if (sent.length>=2) {
        item.status="review";
        item.reason=t("Уже есть два напоминания.","Two reminders already sent.");
      }
      if (options.semantic && !item.draft) return item;
      const reviewOptions={...options,proof:item.proof};
      let check=reviewCandidate(row,item,reviewOptions);
      for(let attempt=0;attempt<2 && check.decision==="revise" && check.draft;attempt++) {
        item.draft=check.draft;
        check=reviewCandidate(row,item,reviewOptions);
      }
      if (check.decision==="skip") return hold(item,check.reason);
      if (!canAutoSend(item)) return hold(item,t("Есть связанное ручное действие.","A related manual decision exists."));
      if (check.decision!=="approve" && item.status!=="review") {
        item.status="review";
        item.reason=check.reason;
      }
      item.canSend=item.status==="ready" ? check.decision==="approve" :
        reviewCandidate(row,item,{...reviewOptions,manual:true}).decision==="approve";
      return item;
    });
    // Never independently prompt twice when a handover has left overlapping requests.
    return entries.map(item=>{
      if (!item.canSend) return item;
      const overlap=entries.filter(x=>{
        if (x.id===item.id || (x.discussionId!==item.discussionId && x.topic!==item.topic)) return false;
        if (x.proof?.outcome==="duplicate" && x.ai?.mentions?.includes(item.recipient)) {
          const primary=entries.find(p=>p.sourceId===x.proof.primaryId);
          if (primary?.proof?.outcome==="uncertain") return true;
        }
        return (x.recipient===item.recipient ||
          (["watching","analyzing","held","review"].includes(x.status) && x.ai?.mentions?.includes(item.recipient))) &&
          !["resolved","skipped"].includes(x.status);
      });
      if (overlap.some(x=>x.status==="analyzing" || x.ai?.stage==="unavailable"))
        return item.status==="review" ? {...item,canSend:false,draft:""} :
          hold(item,t("Сначала агент проверит похожие запросы этому адресату.",
            "The agent must check similar requests to this recipient first."));
      return overlap.length ? {...item,status:"review",reason:t("Есть похожее поручение. Выбери одну ветку.",
        "Similar requests exist. Choose one thread.")} : item;
    });
  }
  return {context,forRow};
}
