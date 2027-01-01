import { t as tr } from "./i18n.js";
import { CommentRequestError } from "./comment-service.js";
import { normalizeDiscussions, normalizeSheet } from "./smartsheet.js";
import { AiError } from "./ai/attachments.js";
import { buildHistory, classifyHistory, DAY, hash, verifyTopics } from "./ai/followup-analysis.js";
import { applyAnswers, channels, defaultStyle, emailDraft, styledQuestion, trackTopics } from "./communication/topics.js";
import { conversationActions } from "./communication/conversations.js";
import { conversationsFor } from "./communication/outcomes.js";
import { policyMode } from "./core/policy-engine.js";
import { createWeeklyFollowups } from "./communication/weekly.js";
import { operationKey } from "./communication/notification-history.js";
const changed = () => new CommentRequestError(409,tr("Переписка или строка изменилась. Обнови данные и сверь очередь перед подтверждением.","The discussion or row changed. Refresh the data and check the queue before confirming."));

// Format at display/confirmation time so existing, reviewed topics do not need another AI call.
function questionForThread(question, ecnNumber) {
  let text = question.trim().replace(/(?<![\w-])(?:ECN\s*#?\s*)?(\d{8}-\d{2,})(?![\w-])/gi,
    (match, id) => id === ecnNumber ? "this ECN" : match);
  text = text.replace(/^(?:just )?(?:following up|checking in)(?: on my (?:earlier|previous) request)?(?: (?:for|on) this ECN)?\s*[,.:—–-]\s*(?=\S)/i, "");
  text = text.replace(/^(?:can|could|would) you (?:please )?(?:confirm|let me know) (?:whether|if) (the (?:customer )?notifications?) (?:has|have) been sent\?$/i,
    "Did $1 go out?");
  text = text.replace(/^should (the (?:customer )?notifications?) be (?:issued|sent) now\?$/i, "Should $1 go out now?");
  text = text.replace(/^(?:could|would|can) you (?:please|kindly) /i, "Can you ");
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function draftForThread(topics, ecnNumber,style) {
  const lines = new Map();
  for (const topic of topics) {
    const audience = topic.recipients.map(email => "@"+email).join(" ");
    if (!lines.has(audience)) lines.set(audience,new Set());
    lines.get(audience).add(styledQuestion(questionForThread(topic.question,ecnNumber),style));
  }
  return [...lines].map(([audience,questions]) => [audience,...questions].filter(Boolean).join(" ")).join("\n");
}

// Reconcile at read time. Keep the verified AI result and the coordinator's
// decisions intact, including when Intelligence is later switched off.
function reviewReplies(row,topics,comments,options,assignments) {
  // A generated reminder is not a new request and must not displace the
  // original source ID if it happens to use very similar wording.
  const reminders=new Set(comments.filter(c=>c.reminder).map(c=>c.id.slice(1)));
  const signals=conversationsFor(row,{...options,followupIds:()=>reminders},assignments)
    .filter(s=>s.action!=="other" && s.state!=="open");
  if (!signals.length) return topics;
  // A single comment can contain a second, independent question. Match
  // only the original wording, never the generated subject or draft.
  const clauses=new Map(topics.map(topic=>{
    const quote=topic.requestQuote || topic.evidence.find(e=>e.id==="C"+topic.sourceId)?.quote;
    return [topic,conversationActions(quote)];
  }));
  return topics.map(topic=>{
    if (topic.status!=="open") return topic;
    const matches=signals.filter(s=>s.sourceId===topic.sourceId && s.discussionId===topic.discussionId);
    if (!matches.length) return topic;
    const peersFor=s=>topics.filter(t=>t.sourceId===topic.sourceId && clauses.get(t).includes(s.action));
    const matching=matches.filter(s=>clauses.get(topic).includes(s.action));
    if (!matching.length && matches.some(s=>peersFor(s).length)) return topic;
    // An abbreviated quote may identify no topic at all. Hold for review
    // rather than treating that as confirmation or sending another prompt.
    const signal=matching[0] || matches[0];
    const reply=comments.find(c=>c.id==="C"+signal.replyId && c.thread===topic.discussionId);
    const exact=matching.length===1 && peersFor(signal).length===1 &&
      (!topic.recipients.length || (topic.recipients.length===1 && topic.recipients[0]===signal.recipient));
    const resolved=exact && signal.state==="completed" && reply && !reply.reminder && Date.parse(reply.createdAt)>topic.since;
    const evidence=[...topic.evidence];
    if (reply && !evidence.some(e=>e.id===reply.id)) evidence.push({id:reply.id,label:reply.name || reply.author || tr("Комментарий","Comment"),
      at:reply.createdAt,day:null,quote:signal.reply});
    const reason=resolved || signal.state!=="completed" ? signal.reason :
      tr("Проверь, на какую часть просьбы получен ответ.","Check which part of this request the reply answers.");
    return {...topic,status:resolved ? "resolved" : "uncertain",reason,evidence,question:"",
      reviewSource:reply?"reply":"assignment"};
  });
}

export function createFollowups({store,comments,config,reader,cell,refresh,canAutoSend=()=>false,onDecision,classify = classifyHistory,now = Date.now}) {
  const automationAllowed = () => config.automationAllowed?.() !== false;
  let running = null, stopped = false, lastError = null, cooldown = 0;
  const failures = new Map();
  const shutdown = new AbortController();
  const settings=()=>config.jarvisCommunicationEnabled && config.jarvisCommunicationModel ? {...config,openaiModel:config.jarvisCommunicationModel} : config;
  const history = row => row && buildHistory(row,settings(),now(),comments.followupIds(row,config.followupEmail));
  const style=()=>config.jarvisCommunicationEnabled && config.followupEmail ? store.communication.style(config.followupEmail) : defaultStyle;
  const legacy=()=>!["auto","shadow"].includes(config.followupAgent?.mode);
  const sendMode=()=>legacy() ? policyMode("followup.send",config) : "DISABLED";
  const intelligence=()=>policyMode("conversation.analyze",config)==="AUTO";
  const weekly=createWeeklyFollowups({config,store,comments,cell,now,operationKey,changed,canAutoSend,stopped:()=>stopped});

  function visible(item) {
    if (store.followupHidden(item.sourceId,config.followupEmail)) return null;
    let id = operationKey(config.sheetId,item.rowId,item.discussionId,item.sourceId,config.followupEmail);
    let previousError = "";
    for (;;) {
      const prior = comments.get(item.rowId,id);
      if (!prior) return {...item,operationId:id,previousError};
      if (prior.status === "sent") return null;
      if (prior.status !== "rejected") return {...item,operationId:id,blocked:prior.status};
      previousError = prior.error;
      id = operationKey(id,"retry");
    }
  }

  function openItems(row,basis,topics,preferences) {
    const groups = new Map();
    for (const topic of topics) {
      if (topic.status !== "open" || topic.since + config.followupDays * DAY > now()) continue;
      if (!groups.has(topic.sourceId)) groups.set(topic.sourceId,[]);
      groups.get(topic.sourceId).push(topic);
    }
    const items = [];
    for (const group of groups.values()) {
      const [first] = group;
      const draft = draftForThread(group,row.ecnNumber,preferences);
      const decisionVersion=first.decisionVersion || 0;
      const item = visible({rowId:row.id, ecn:row.ecnNumber, discussionId:first.discussionId, sourceId:first.sourceId,
        original:first.original, due:new Date(first.since+config.followupDays*DAY).toISOString(),
        topics:group, draft, basis:hash([basis,config.followupDays,first.sourceId,draft,...(decisionVersion ? [decisionVersion] : [])])});
      if (item) items.push(item);
    }
    return items;
  }

  function overview(rows,includeAudit = true,olderThanDays,weeklyEntries=[],ownPending) {
    const items = [], audit = [], waiting = [], awaitingRowIds=[],requests=[],answers=[],preferences=style();
    if (store.getMeta("commentsInitialized")) for (const row of rows) {
      const decisions=config.followupEmail && store.communication ? store.communication.decisions(row.id,config.followupEmail) : [];
      if (includeAudit && config.jarvisCommunicationEnabled) {
        for (const d of decisions.filter(d=>d.active)) answers.push({...d,rowId:row.id,ecn:row.ecnNumber,channelLabel:channels[d.channel]});
      }
      const ctx = history(row);
      if (!ctx) continue;
      const saved = !ctx.problem && store.followupAnalysis(row.id,config.followupEmail,ctx.basis);
      if (!saved) {
        const failure = failures.get(row.id);
        waiting.push({ecn:row.ecnNumber,rowId:row.id,reason:ctx.problem || (failure?.basis===ctx.basis ? failure.message() : "")});
        continue;
      }
      const tracked=config.jarvisCommunicationEnabled || config.weeklyFollowups || decisions.length ? applyAnswers(trackTopics(saved,ctx.data.comments),decisions,ctx.basis) : saved;
      const checkReplies=intelligence() && tracked.some(t=>t.status==="open");
      const assignedOwners=checkReplies ? store.checklists?.assignmentsFor?.(row.id) : undefined;
      const topics=checkReplies ? reviewReplies(row,tracked,ctx.data.comments,
        {conversationEnabled:true,now:now(),ownEmail:config.followupEmail},assignedOwners) : tracked;
      const completed=new Set();
      const scheduled=weekly.candidates(row,ctx,tracked,group=>draftForThread(group,row.ecnNumber,preferences),ownPending,
        {reviewed:topics,completed,assignedOwners});
      weeklyEntries.push(...scheduled);
      items.push(...openItems(row,ctx.basis,topics,preferences).filter(item=>
        !completed.has(item.sourceId) && !scheduled.some(s=>s.enabled && s.sourceId===item.sourceId)));
      if (includeAudit && config.jarvisCommunicationEnabled) for (const topic of topics.filter(t=>t.status!=="resolved")) {
        requests.push({...topic,rowId:row.id,ecn:row.ecnNumber,due:new Date(topic.since+config.followupDays*DAY).toISOString()});
      }
      if(olderThanDays!==undefined && topics.some(t=>t.status==="open" && t.since+olderThanDays*DAY<now()))awaitingRowIds.push(row.id);
      if (includeAudit) for (const t of topics) {
        if (t.status !== "open") audit.push({rowId:row.id,ecn:row.ecnNumber, ...t});
      }
    }
    return {items:items.sort((a,b)=>a.due.localeCompare(b.due)),audit,waiting,running:Boolean(running),
      ...(includeAudit && config.jarvisEnabled && config.weeklyFollowups!==undefined ? {weekly:weekly.report(weeklyEntries)} : {}),
      ...(olderThanDays===undefined ? {} : {awaitingRowIds}),
      ...(config.jarvisCommunicationEnabled ? {communication:true,requests:requests.sort((a,b)=>a.since-b.since),
        answers:answers.sort((a,b)=>b.version-a.version),style:preferences,sendMode:sendMode()} : {}),
      email:config.followupEmail,days:config.followupDays,model:settings().openaiModel,auto:Boolean(config.followupAiAuto && (!config.jarvisCommunicationEnabled || config.jarvisEnabled)),
      configured:Boolean(config.openaiKey && config.followupEmail),lastSyncAt:store.getMeta("lastSyncAt"),error:lastError?.() || ""};
  }

  async function analyze(manual) {
    lastError = null;
    if (manual && refresh) {
      const result = await refresh();
      if (!result?.summary) throw new CommentRequestError(503,tr("Не удалось обновить снимок Smartsheet. Повтори сверку после восстановления доступа.","Could not refresh the Smartsheet snapshot. Retry the review when access is restored."));
    }
    if (!store.getMeta("commentsInitialized")) throw new CommentRequestError(409,tr("Сначала дождись полной загрузки обсуждений ECF.","Wait for all ECF discussions to load first."));
    for (const row of store.readRows()) {
      if (stopped || (!manual && (!automationAllowed() || !config.followupAiAuto || store.getMeta("paused")))) break;
      const ctx = history(store.row(row.id));
      if (!ctx || ctx.problem || store.followupAnalysis(row.id,config.followupEmail,ctx.basis)) continue;
      const prev = failures.get(row.id);
      if (!manual && prev?.basis===ctx.basis && now()<prev.retryAt) continue;
      // Both the classic and Communication Agent queues use the shared
      // background allowance whenever JARVIS is active.
      if (!manual && (config.jarvisEnabled || config.jarvisCommunicationEnabled) && !store.tasks?.reserveCommunication(row.id,ctx.basis,
        {dailyLimit:config.jarvisDailyLimit,monthlyLimit:config.jarvisMonthlyLimit})) {
        failures.set(row.id,{basis:ctx.basis,message:()=>tr("Ожидает доступной квоты фоновой сверки.","Waiting for background review quota to become available."),retryAt:0});continue;
      }
      try {
        const signal = AbortSignal.any([shutdown.signal,AbortSignal.timeout(120_000)]);
        const raw = await classify({data:ctx.data,config:settings(),signal});
        const topics = verifyTopics(raw,ctx.data,Boolean(config.jarvisCommunicationEnabled),Boolean(config.weeklyFollowups));
        if (!stopped && history(store.row(row.id))?.basis === ctx.basis) {
          store.saveFollowupAnalysis(row.id,config.followupEmail,ctx.basis,topics);
          failures.delete(row.id);
        }
      } catch (error) {
        if (stopped) break;
        const message = ()=>error instanceof AiError ? error.message : tr("ИИ-сверка не завершилась. Проверь подключение и повтори попытку.","The AI review did not finish. Check your connection and try again.");
        failures.set(row.id,{basis:ctx.basis,message,retryAt:now()+30*60_000});
        if (!(error instanceof AiError) || error.status !== 422) {
          lastError = message;
          cooldown = now()+30*60_000;
          break;
        }
      }
    }
  }
  function start(manual = true) {
    if (running) return {status:"running"};
    if (stopped || !config.followupEmail || (manual && !config.openaiKey)) {
      if (manual) throw new CommentRequestError(409,tr("Для сверки укажи ECN_FOLLOWUP_EMAIL и OPENAI_API_KEY в .env.","Set ECN_FOLLOWUP_EMAIL and OPENAI_API_KEY in .env to run the review."));
      return;
    }
    if (!manual && (!automationAllowed() || store.getMeta("paused"))) return;
    const shouldAnalyze=config.openaiKey && (manual || ((legacy() || !config.followupAgent?.ai) && config.followupAiAuto && now()>=cooldown &&
      (!config.jarvisCommunicationEnabled || policyMode("communication.review",config)==="AUTO")));
    // A single sender must own reminders even if its policy is temporarily paused.
    const shouldSend=!manual && sendMode()==="AUTO" && config.token && reader;
    const shouldSchedule=!manual && reader && weekly.active();
    if (!shouldAnalyze && !shouldSend && !shouldSchedule) return;
    if (manual) cooldown = 0;
    running = Promise.resolve().then(async()=>{
      if (shouldAnalyze) await analyze(manual);
      if (shouldSchedule && automationAllowed() && weekly.active()) await sendWeekly();
      if (shouldSend && automationAllowed()) await sendDue();
    }).catch(error=>{
      lastError = ()=>error instanceof CommentRequestError ? error.message : tr("Сверка прервана. Проверь доступ к сервисам и локальной базе.","The review was interrupted. Check access to the services and local database.");
    }).finally(()=>{running=null;});
    return {status:"running"};
  }
  const needsReview=(report,item)=>report.audit.some(t=>t.rowId===item.rowId && t.sourceId===item.sourceId && t.status==="uncertain");
  async function sendDue() {
    // A per-request opt-out must not fall through to the old one-shot auto sender.
    if (config.weeklyFollowups) return;
    const report=overview(store.readRows());
    for (const item of report.items) {
      if (stopped || !automationAllowed() || store.getMeta("paused") || sendMode()!=="AUTO") break;
      if (item.blocked || item.previousError || item.topics.some(t=>!t.autoAddressed) ||
          needsReview(report,item) || !canAutoSend(item)) continue;
      try {await act("automatic",{...item,text:item.draft});}
      catch (error) {if (error.status!==409) throw error;}
    }
  }
  function scheduledFor(row,ownPending) {
    const entries=[];
    if (row && config.weeklyFollowups) overview([row],false,undefined,entries,ownPending);
    return entries;
  }
  // A verified reply and its date alone do not justify another model call.
  // Undo only those two known changes on a copy and compare the entire history.
  function retainReview(row,item,result,snapshot) {
    const current=store.row(row.id);
    const after=history(current);
    if (!after || after.problem || !after.data.comments.some(c=>c.id==="C"+result.commentId &&
        c.own && c.reminder && c.thread===item.discussionId && c.text===item.draft)) return;
    const copy={...current,
      discussions:current.discussions.map(thread=>({...thread,comments:thread.comments.filter(c=>c.id!==result.commentId)})),
      fields:current.fields.map(f=>f.columnId===snapshot.columnId && f.value===snapshot.nextValue ? {...f,value:snapshot.value} : f)};
    const before=history(row);
    if (!before || history(copy)?.basis!==before.basis) return;
    const saved=store.followupAnalysis(row.id,config.followupEmail,before.basis);
    if (saved) store.saveFollowupAnalysis(row.id,config.followupEmail,after.basis,saved);
  }
  async function sendWeekly() {
    for (const row of store.readRows()) {
      if (!automationAllowed() || !weekly.active()) break;
      for (const item of scheduledFor(row)) {
        if (!weekly.due(item)) continue;
        const currentItem=current=>scheduledFor(current,item.operationId).find(entry=>
          entry.sourceId===item.sourceId && entry.version===item.version && weekly.due(entry));
        const snapshot=await weekly.prepare(item,row);
        if (!snapshot || !currentItem(store.row(row.id))) continue;
        const checkPolicy=async()=>{
          await config.operations?.assertOwner();
          if (!weekly.due(item)) throw changed();
        };
        const result=await post({row,item,text:item.draft,automatic:true,weeklyDay:snapshot.day,currentItem,checkPolicy});
        if (result.status==="sent" && result.discussionId===item.discussionId && result.commentId) {
          const saved=await weekly.record(item,snapshot);
          await comments.recordWeeklyDate?.(row.id,result.id,saved);
          if (!saved) store.addEvent("weekly_date_error",tr("Напоминание отправлено. Проверь дату в Comment/Updates.",
            "Reminder delivered. Check the date in Comment/Updates."),row.id);
          if (automationAllowed() && refresh && (await refresh())?.summary) retainReview(row,item,result,snapshot);
        }
        // Any write invalidates this row's review. Recheck other requests after a new snapshot.
        break;
      }
    }
  }
  function communicationAction(action,input) {
    if (!config.jarvisCommunicationEnabled || !config.followupEmail) throw new CommentRequestError(403,tr("Учёт ответов выключен.","Reply tracking is disabled."));
    const owner=config.followupEmail,at=new Date(now()).toISOString();
    if (action==="preferences") return store.communication.saveStyle(owner,input);
    const row=store.row(input.rowId);
    if (!row) throw changed();
    const findTopic=()=>{
      const current=store.row(row.id);
      return current && overview([current]).requests.find(t=>t.key===input.key);
    };
    if (action==="answer") {
      const entry=store.communication.answer(owner,input,findTopic,at);
      onDecision?.(input.rowId);
      return {status:"answered",version:entry.version};
    }
    if (action==="reopen") {
      const entry=store.communication.reopen(owner,input,at);
      onDecision?.(input.rowId);
      return {status:"reopened",version:entry.version};
    }
    if (action==="email-draft") {
      if (!["supplier","colleague"].includes(input.audience)) throw new CommentRequestError(400,tr("Укажи получателя письма.","Select an email recipient."));
      const topic=findTopic();
      if (!topic || topic.status!=="open" || topic.basis!==input.basis) throw changed();
      return emailDraft(row,topic,input.audience,questionForThread(topic.question,row.ecnNumber),style());
    }
    throw changed();
  }
  function act(action,input,beforeWrite) {
    if (["answer","reopen","email-draft","preferences"].includes(action)) return communicationAction(action,input);
    const row = store.row(input?.rowId);
    if (action==="weekly" || action==="weekly-link" || action==="weekly-recipients")
      return weekly.configure(action,input,scheduledFor(row).find(entry=>entry.sourceId===input.sourceId));
    function currentItem(current) {
      const report=overview([current],action==="automatic");
      return report.items.find(i=>i.discussionId===input.discussionId && i.basis===input.basis && i.operationId===input.operationId &&
        (action!=="automatic" || !needsReview(report,i)));
    }
    const item = row && currentItem(row);
    if (!item) throw changed();
    if (action === "dismiss") {
      store.hideFollowup(item.sourceId,config.followupEmail);
      return {status:"dismissed"};
    }
    if (!["confirm","automatic"].includes(action)) throw changed();
    if (item.blocked) return comments.verify(row.id,item.operationId);
    function checkPolicy() {
      if (!legacy())
        throw new CommentRequestError(409,tr("Отправкой управляет Follow-up Agent. Открой его очередь.","Use the Follow-up Agent queue for delivery."));
      if (action==="automatic" && (!automationAllowed() || config.weeklyFollowups || sendMode()!=="AUTO" || !canAutoSend(item))) throw changed();
      if (config.jarvisCommunicationEnabled && (sendMode()==="DISABLED" || stopped || store.getMeta("paused")))
        throw new CommentRequestError(403,tr("Отправка напоминаний отключена или приостановлена.","Reminders are disabled or paused."));
    }
    checkPolicy();
    if (!config.token || !reader) throw new CommentRequestError(409,tr("Для отправки нужен доступ к обсуждениям Smartsheet.","Access to Smartsheet discussions is required to send a reminder."));
    if (!beforeWrite && input.text !== item.draft) throw changed();
    return post({row,item,text:input.text,automatic:action==="automatic",currentItem,checkPolicy,beforeWrite});
  }
  function post({row,item,text,automatic,weeklyDay,currentItem,checkPolicy,beforeWrite}) {
    const expected = history(row).basis;
    function invalidate() {
      store.forgetFollowupAnalysis(row.id,config.followupEmail,expected);
      // A proven change should remove the old card immediately, including on a paused panel.
      if (refresh && (!automatic || automationAllowed())) Promise.resolve().then(refresh).catch(()=>{});
      throw changed();
    }
    return comments.submit({operationId:item.operationId,rowId:row.id,discussionId:item.discussionId,text},
      async (liveRow,liveThread) => {
        if (String(liveRow.id)!==row.id || !row.modifiedAt || liveRow.modifiedAt!==row.modifiedAt) invalidate();
        if (automatic && !automationAllowed()) throw changed();
        const threads = await reader.readRowDiscussions(row.id);
        const target = threads.find(t=>t.id===item.discussionId);
        // The per-discussion and row-wide reads must agree even if clocks or row timestamps did not advance.
        if (!target || hash(target.comments)!==hash(normalizeDiscussions([liveThread])[0].comments)) invalidate();
        const columns = row.fields.map(f=>({id:f.columnId,title:f.title,type:f.type}));
        const live = normalizeSheet({id:config.sheetId,columns,rows:[liveRow]}).rows[0];
        live.discussions = threads;
        if (history(live)?.basis!==expected) invalidate();
        if ((weeklyDay || intelligence()) && !currentItem(live)) throw changed();
        if(beforeWrite)await beforeWrite();
        else if (config.operations) await config.operations.refresh();
        await checkPolicy();
        if(history(store.row(row.id))?.basis!==expected)invalidate();
        if (store.followupHidden(item.sourceId,config.followupEmail)) throw changed();
        if (!currentItem(store.row(row.id))) throw changed();
      },{followup:true,automatic,weeklyDay,sourceId:item.sourceId,linked:item.linked,
        templates:item.templates,confirmedRecipients:item.confirmedRecipients});
  }
  return {overview,list:rows=>overview(rows,false).items,act,start, idle:()=>running || Promise.resolve(),
    async close() { stopped=true;shutdown.abort();await running; }};
}
