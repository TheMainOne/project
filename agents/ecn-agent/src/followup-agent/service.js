import { inAutomationHours } from "../automation-hours.js";
import { localDay } from "../approval-monitor/clock.js";
import { policyMode } from "../core/policy-engine.js";
import { CommentRequestError } from "../comment-service.js";
import { t } from "../i18n.js";
import { hash } from "../ai/followup-analysis.js";
import { isActiveRow } from "../store.js";
import { createPlanner } from "./planner.js";
import { createDelivery } from "./delivery.js";
import { replayHistory } from "./replay.js";
import { stateKey } from "./ledger.js";
import { aiAuthorized, aiSummary, createWorker, retryFailed } from "./ai-work.js";

const conflict=()=>new CommentRequestError(409,t("Очередь изменилась. Обнови страницу.","Queue changed. Refresh the page."));
const busy=()=>new CommentRequestError(409,t("Уже идёт проверка. Попробуй позже.","Another check is running. Try again later."));
const invalid=()=>new CommentRequestError(400,t("Проверь параметры действия.","Invalid action parameters."));
const rank={review:0,ready:1,analyzing:2,held:3,watching:4,waiting:5,resolved:6,skipped:7};
const order=(a,b)=>rank[a.status]-rank[b.status] ||
  (a.due||a.sourceAt).localeCompare(b.due||b.sourceAt) || a.id.localeCompare(b.id);
const event=(item,status,reason,at)=>({at:new Date(at).toISOString(),rowId:item.rowId,ecn:item.ecn,recipient:item.recipient,
  status,reason,initiator:item.initiator});

export function createFollowupAgent({config,store,comments,reader,cell,monitor,canAutoSend=()=>false,now=Date.now,invoke}) {
  const settings=config.followupAgent;
  const mode=settings?.mode || "disabled";
  const planner=createPlanner({config,store,comments,canAutoSend,now});
  let stopped=false,running=null,issue="",lastOverview=null;
  function warning() {
    if (!config.jarvisEnabled || !["shadow","auto"].includes(mode) || stopped)
      return t("Агент выключен.","Agent disabled.");
    if (!/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/.test(config.followupEmail || ""))
      return t("Укажи ECN_FOLLOWUP_EMAIL.","Set ECN_FOLLOWUP_EMAIL.");
    if (store.getMeta("paused") || monitor.status().state==="paused")
      return t("Мониторинг на паузе.","Monitoring is paused.");
    const sync=store.getMeta("lastSyncAt"), age=now()-Date.parse(sync);
    if (!sync || !Number.isFinite(age) || age<0 || age>Math.max(300,config.pollSeconds*3 || 0)*1000 ||
        !store.getMeta("workflowSnapshotComplete") || store.getMeta("commentsSyncAt")!==sync ||
        store.getMeta("attachmentsSyncAt")!==sync ||
        monitor.status().error || monitor.status().state==="error")
      return t("Нужна полная свежая синхронизация строк, обсуждений и вложений. Отправки остановлены.",
        "Waiting for a complete, current sheet, discussion and attachment sync. Delivery paused.");
    if (mode==="auto" && (!config.token || policyMode("followup.send",config)!=="AUTO"))
      return t("Нет разрешения на автоотправку. Проверь настройки Follow-up в панели управления.",
        "Automatic delivery is disabled. Check Follow-up permissions in Control.");
    return "";
  }
  const automation=()=>!warning() && config.automationAllowed?.()!==false && inAutomationHours(now());
  const allowed=()=>mode==="auto" && automation() && !settings.holidays.includes(localDay(now())) &&
    (!settings.ai || aiAuthorized(config));
  function lookup(rowId) {
    const row=store.row(rowId);
    if (!row || !isActiveRow(row)) return;
    const ctx=planner.context();
    planner.forRow(row,ctx);
    return ctx.jobs.get(rowId);
  }
  const worker=createWorker({config,store,now,allowed:automation,lookup,invoke});
  function update(change) {
    lastOverview=null;
    store.shared.update(stateKey,old=>{
      const state=old || {};
      return {...state,...change(state),revision:(state.revision||0)+1};
    });
  }
  const log=(item,status,reason)=>update(s=>({history:[event(item,status,reason,now()),...(s.history||[])].slice(0,200)}));
  const send=createDelivery({config,store,reader,comments,cell,now,planner,allowed,log,canAutoSend});
  const deferred=new Map(), checked=new Map();
  function scan() {
    const ctx=planner.context();
    const rows=store.readRows().filter(isActiveRow);
    for (const [key,until] of deferred) if (until<=now()) deferred.delete(key);
    const items=rows.flatMap(row=>row.discussions?.length ? planner.forRow(row,ctx) : []).map(item=>{
      if (item.status!=="ready" || !deferred.has(item.version)) return item;
      return {...item,canSend:false,status:"held",reason:t("Не удалось сверить строку. Повторная проверка через 30 минут.",
        "Row verification failed. Rechecking in 30 minutes.")};
    }).sort(order);
    return {items,ctx,rows:rows.length};
  }
  function overview(summaryOnly=false) {
    const lastSyncAt=store.getMeta("lastSyncAt");
    const problem=warning() || issue;
    const key=[lastSyncAt,store.shared.revision(stateKey),problem,Math.floor(now()/30000)].join("|");
    if (summaryOnly && lastOverview?.key===key) return lastOverview.data;
    const {items,ctx,rows}=mode==="disabled" ?
      {items:[],ctx:{usage:{sent:0},state:{}},rows:0} : scan();
    const summary={rows,mine:0,susan:0,ready:0,analyzing:0,waiting:0,watching:0,review:0,held:0,resolved:0,skipped:0,sentToday:ctx.usage.sent};
    for (const i of items) {
      summary[i.status]++;
      if (!["resolved","skipped"].includes(i.status)) summary[i.initiator]++;
    }
    const data={mode,warning:problem,lastSyncAt,susanConfigured:!!settings?.susanEmails.length,summary,
      limits:{total:settings?.total,perRecipient:settings?.perRecipient}};
    if (settings?.ai && mode!=="disabled") data.ai=aiSummary(config,store,ctx.jobs,items,worker.running());
    lastOverview={key,data};
    if (summaryOnly) return data;
    const canSend=!problem && allowed();
    return {...data,history:ctx.state.history || [],items:items.map(({scope,origin,basis,operationId,linked,proof,watchSince,...item})=>
      ({...item,canSend:canSend && item.canSend}))};
  }

  // Journal meaningful transitions, not a notification per poll. Never persist
  // another copy of the discussion, attachments or editable message draft.
  function observe(items,state) {
    const latest={}, origins={}, watch={}, changes=[];
    for (const item of items) {
      origins[item.id]=state.origins?.[item.id] || item.origin;
      // A new poll or a fresh model pass must not push the deadline back.
      if (item.watchSince!=null) watch[item.id]={scope:item.scope,since:item.watchSince};
      else if (["analyzing","held"].includes(item.status) && state.watch?.[item.id]?.scope===item.scope)
        watch[item.id]=state.watch[item.id];
      const value=hash([item.status,item.recipient,item.due,item.reminders,item.topic,item.replyId]);
      latest[item.id]=value;
      if (state.latest?.[item.id]!==value) changes.push(event(item,item.status,item.reason,now()));
    }
    if (changes.length || Object.keys(state.latest||{}).length!==items.length)
      update(s=>({latest,origins,watch,history:[...changes,...(s.history||[])].slice(0,200)}));
  }
  async function tick() {
    if (mode==="disabled" || stopped || running || worker.running()) return;
    let jobs;
    await exclusive(async()=>{
      issue="";
      if (warning()) return;
      const {items,ctx}=scan();
      observe(items,ctx.state);
      jobs=ctx.jobs;
      // Process at most one verified send per fresh synchronization. The next
      // cycle sees any new replies and the previous delivery's persisted limits.
      if (!allowed()) return;
      // A verification is a GET only. Never retry the POST, even after a restart.
      for (const [key,until] of checked) if (until<=now()) checked.delete(key);
      const prior=ctx.receipts.find(op=>op.agent && op.status==="uncertain" && op.commentId && !checked.has(op.id));
      if (prior) {
        checked.set(prior.id,now()+3600000);
        const result=await comments.verify(prior.rowId,prior.id);
        const original=items.find(i=>i.rowId===prior.rowId && i.sourceId===prior.sourceId);
        if (result?.status==="sent" && original) log(original,"sent",t(
          "Доставка подтверждена повторной сверкой. Проверь дату в Comment/Updates.",
          "Verified delivery on recheck. Check the date in Comment/Updates."));
      }
      const item=items.find(i=>i.status==="ready" && i.canSend);
      if (item) {
        try { await send(item,item.draft,false); }
        catch (error) {
          if (error instanceof CommentRequestError && error.status===409) deferred.set(item.version,now()+1800000);
          else throw error;
        }
      }
    },false).catch(error=>{
      issue=error instanceof CommentRequestError && error.status===403 ? error.message :
        t("Автопроверка приостановлена до следующей синхронизации.","Retrying on the next successful sync.");
    });
    // Keep the panel responsive while a model is reading a discussion. The
    // caller retains the preparation lease. Only the next fresh scan may send.
    if (settings.ai && !issue && jobs?.size) {
      try { await worker.run(jobs); }
      catch { issue=t("Сверка ИИ прервана. Повтор после синхронизации.","AI review interrupted. Retrying after sync."); }
      finally { lastOverview=null; }
    }
  }
  async function exclusive(work,acquire) {
    if (stopped || running) throw busy();
    const locked=async()=>{
      if (!acquire || !config.operations) return work();
      const result=await config.operations.withLease("preparation",work,null);
      if (result===null) throw busy();
      return result;
    };
    running=Promise.resolve().then(locked);
    try {return await running;} finally {running=null;lastOverview=null;}
  }
  async function act(input) {
    if (!input || typeof input!=="object" || Array.isArray(input)) throw invalid();
    const {action,id,version,draft}=input;
    const keys=["replay","retry-ai"].includes(action) ? ["action"] : action==="send" ? ["action","id","version","draft"] : ["action","id","version"];
    if (Object.keys(input).some(k=>!keys.includes(k)) || !["replay","retry-ai","skip","restore","snooze","send"].includes(action)) throw invalid();
    if (warning() || issue) throw conflict();
    if (action==="replay") return replayHistory(store.readRows(),planner.context().options);
    if (action==="retry-ai") return exclusive(()=>{
      if (!settings.ai || !aiAuthorized(config) || warning() || worker.running()) throw conflict();
      retryFailed(store,scan().ctx.jobs);
      return {status:"updated",message:t("Повтор запланирован в рамках общего лимита ИИ.",
        "Retry scheduled within the shared AI allowance.")};
    },true);
    if (![id,version].every(x=>typeof x==="string" && /^[a-f0-9]{64}$/.test(x))) throw invalid();
    if (action==="send" && (typeof draft!=="string" || draft.length>350 || !draft.trim())) throw invalid();
    return exclusive(async()=>{
      if (warning() || issue) throw conflict();
      const item=scan().items.find(i=>i.id===id);
      if (!item || item.version!==version) throw conflict();
      if (action==="send") return send(item,draft.trim(),true);
      if (action==="restore" ? !item.customized : !["waiting","watching","review","ready","held"].includes(item.status)) throw conflict();
      const reason=action==="restore" ? t("Решение отменено.","Decision undone.") :
        action==="skip" ? t("Исключено из напоминаний.","Dismissed.") : t("Отложено на семь дней.","Snoozed for seven days.");
      update(state=>{
        const decisions={...state.decisions};
        if (action==="restore") delete decisions[id];
        else decisions[id]={scope:item.scope,skip:action==="skip",until:action==="snooze" ? now()+7*86400000 : null};
        const status=action==="skip" ? "skipped" : action==="snooze" ? "waiting" : "review";
        return {decisions,history:[event(item,status,reason,now()),...(state.history||[])].slice(0,200)};
      });
      return {status:"updated",message:reason};
    },action==="send");
  }
  return {overview,act,tick,async close(){stopped=true;await worker.close();await running?.catch(()=>{});}};
}
