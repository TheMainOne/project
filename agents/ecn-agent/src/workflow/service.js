import { digest,knowledgeVersion } from "../ai/knowledge.js";
import { isApprovalEligible } from "../approvals.js";
import { rowContentHash } from "../core/task-store.js";
import { policyMode } from "../core/policy-engine.js";
import { t } from "../i18n.js";
import { allowed,compact,compareAssignments,graph,log,newPlan,passed,stopped,validateStep } from "./plan.js";

const fail=status=>{throw Object.assign(new Error("Workflow request rejected"),{status});};
const scope=row=>digest([row.ecnNumber,row.ecnType,row.site,row.itemNumber,row.itemDescription,row.description,
  row.implementation,row.priority,row.customer,(row.attachments || []).map(a=>[a.id,a.name,a.createdAt,a.sizeInKb]).sort()]);
const staleMessage=()=>t("Заявка или источники изменились. Этот результат больше не применяется.",
  "The request or its sources changed. This result is no longer applicable.");
const pausedMessage=()=>t("Обработка приостановлена.","Processing paused.");
const waitingBudget=()=>t("Проверь лимит ИИ или дождись его обновления.","Check the AI limit or wait for it to reset.");
const storedSteps=steps=>Object.fromEntries(steps.filter(passed).map(({id,state,summary,evidence,data})=>[id,{state,summary,evidence,data}]));
const transient=new Set([409,429,502,503,504]);

// This runner has no Smartsheet writer. Its only terminal product is a
// proposed route for comparison, never an action or an approval receipt.
export function createWorkflow({store,config,monitor,reviews,workers,now=Date.now}) {
  const plans=store.workflows, ops=config.operations;
  const stop=new AbortController();
  const at=()=>new Date(now()).toISOString();
  const automated=()=>config.automationAllowed?.()!==false;
  function mode() {
    const policy=policyMode("workflow.preview",config);
    return policy==="AUTO" && !automated() ? "MANUAL" : policy;
  }
  // Do not acquire a MongoDB lease on an idle night. Manual workflows keep
  // their normal bounded retries, including after a process restart.
  const pendingManual=plan=>plan?.manual && (plan.state==="QUEUED" || plan.state==="RUNNING" ||
    (plan.state==="WAITING" && Number.isFinite(plan.retryAt)));
  const manualRows=new Set(config.automationAllowed ? plans.list().filter(pendingManual).map(p=>p.rowId) : []);
  const canUseAi=()=>!!(config.jarvisWorkflowAiAllowed!==false && config.jarvisWorkflowAiEnabled && config.openaiKey);
  const paused=()=>!!store.getMeta("paused") || monitor.status().state==="paused";
  let running=null, error="",nextWake=0,previousStamp,requested=false;
  function snapshotWarning() {
    const status=monitor.status(), sync=store.getMeta("lastSyncAt"), age=now()-Date.parse(sync);
    if (paused()) return pausedMessage();
    if (!sync || !Number.isFinite(age) || age < -60000 || age>Math.max(600000,3000*(config.pollSeconds || 120)) ||
        status.error || ["error","stopped","needs_token"].includes(status.state))
      return t("Дождись свежего снимка Smartsheet.","Wait for a fresh Smartsheet snapshot.");
    if (store.getMeta("workflowSnapshotComplete")===false ||
        !store.getMeta("commentsInitialized") || !store.getMeta("attachmentsInitialized") ||
        store.getMeta("commentsSyncAt")!==sync || store.getMeta("attachmentsSyncAt")!==sync)
      return t("Дождись полной загрузки обсуждений и вложений.","Wait for a complete sync of comments and attachments.");
    return "";
  }
  function context() {
    const source=config.knowledgeSource;
    const h=source?.implementationHead?.() || {};
    const kb=source || config.knowledgeDirectory;
    const columns=store.getMeta("sheet")?.columns || [];
    return {columns,signature:digest(["workflow/1",kb ? knowledgeVersion(kb) : "",h.official,h.editions,
      h.archive,h.ruleStudy,h.routeReview,h.memory,h.coordinatorRoutes,
      store.shared.revision("jarvisLearning/v1"),columns.filter(c=>c.contactOptions),config.jarvisArchiveEnabled,
      config.jarvisApprovalMemoryEnabled,config.jarvisApprovalReviewEnabled,config.jarvisLearningEnabled,
      canUseAi(),!!config.jarvisWorkflowFilesEnabled,config.jarvisApprovalReviewModel,config.openaiModel])};
  }
  function reviewId(row) {
    try {const state=reviews?.status(row.id);return state && !state.stale ? state.latest?.id || null : null;}
    catch {return "unavailable";}
  }
  function basis(row,ctx,review=reviewId(row)) {
    let route;
    try {route=workers.stamp?.(row.id);}
    catch {route="unavailable";}
    return digest([ctx.signature,rowContentHash(row),store.tasks.currentVersion(row.id),review,route]);
  }
  function checkpoint(plan) {
    plan.updatedAt=at();
    const saved=plans.save(plan);
    if (pendingManual(saved)) manualRows.add(saved.rowId);
    else manualRows.delete(saved.rowId);
    return saved;
  }
  function eligible(row) {
    return isApprovalEligible(row) && /^\d+$/.test(row.id);
  }
  function manualReady() {
    // The projection may have been refreshed by another request since the
    // last checkpoint. Discard obsolete permissions before taking a lease.
    for (const id of manualRows) {
      const plan=plans.get(id);
      if (!pendingManual(plan) || !eligible(store.row(id))) manualRows.delete(id);
      else if (plan.state!=="WAITING" || plan.retryAt<=now()) return true;
    }
    return false;
  }
  function reconcile(plan,row) {
    if (["VERIFIED","STALE"].includes(plan.state)) return;
    const comparison=row && plan.scope===scope(row) && compareAssignments(plan,row);
    if (comparison) {
      plan.state="VERIFIED";
      plan.status=row.status;
      plan.comparison=comparison;
      plan.reason=comparison.matched ? t("Маршрут совпал с назначениями в Smartsheet.","The prediction matches the Smartsheet assignments.") :
        t("Назначения в Smartsheet отличаются от предложения.","Smartsheet assignments differ from the proposal.");
    } else {
      plan.state="STALE";
      plan.reason=staleMessage();
    }
    plan.manual=false;
    log(plan,"workflow",plan.state,plan.reason,at());
    checkpoint(plan);
  }
  function make(row,ctx,old) {
    const key=basis(row,ctx);
    return old?.basis===key && !["STALE","VERIFIED"].includes(old.state) ? old : newPlan(row,key,scope(row),at(),old);
  }
  function view(row,ctx,old) {
    const plan=make(row,ctx,old);
    if (plan!==old) {
      // A GET does not enqueue work. Bind a manual launch to the same snapshot.
      plan.version=digest([old?.version,plan.basis]);
      plan.id=plan.version;
    }
    return compact(plan);
  }
  function overview() {
    const enabled=mode()!=="DISABLED";
    const base={enabled,mode:enabled ? config.jarvisWorkflowMode : "disabled",manualOnly:!automated(),running:!!running,paused:paused(),
      lastSyncAt:store.getMeta("lastSyncAt"),storage:ops ? "mongo":"local",warning:snapshotWarning() || error,items:[],
      aiEnabled:canUseAi(),filesEnabled:canUseAi() && !!config.jarvisWorkflowFilesEnabled};
    if (!enabled) return base;
    const saved=new Map(plans.list().map(p=>[p.rowId,p]));
    try {
      const ctx=context();
      for (const row of store.readRows().filter(eligible)) {
        base.items.push(view(row,ctx,saved.get(row.id)));
        saved.delete(row.id);
      }
    } catch {
      base.warning=t("Не удалось проверить версию базы знаний.","Could not verify the knowledge version.");
    }
    const past=[...saved.values()].sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)).slice(0,100);
    for (const p of past) {
      if (!["VERIFIED","STALE"].includes(p.state)) {
        p.state="STALE"; p.reason=staleMessage();
      }
      base.items.push(compact(p));
    }
    return base;
  }
  function reset(plan,restart) {
    for (const step of plan.steps) {
      if (!restart && passed(step)) continue;
      step.state="QUEUED";step.summary="";step.evidence=[];delete step.data;
    }
    plan.state="QUEUED";plan.reason="";delete plan.retryAt;
  }
  function run({rowId,version}) {
    if (mode()==="DISABLED" || stop.signal.aborted) fail(403);
    if (snapshotWarning()) fail(409);
    const row=store.row(rowId);
    if (!eligible(row)) fail(409);
    const ctx=context(),old=plans.get(rowId),plan=make(row,ctx,old);
    const expected=old===plan ? plan.version : digest([old?.version,plan.basis]);
    if (expected!==version || plan.state==="RUNNING" || (plan.manual && plan.state==="QUEUED")) fail(409);
    reset(plan,plan.state!=="WAITING");
    plan.manual=true;
    log(plan,"workflow","QUEUED",t("Запущена ручная проверка.","Manual run requested."),at());
    checkpoint(plan);
    requested=true;
    void wake(true);
    return {ok:true};
  }
  function canContinue(plan) {
    return !stop.signal.aborted && !snapshotWarning() && (mode()==="AUTO" || mode()==="MANUAL" && plan.manual);
  }
  function suspend(plan) {
    plan.state="WAITING";
    plan.reason=!automated() && !plan.manual
      ? t("Автоматический разбор продолжится в рабочее время.","Automatic analysis will resume during working hours.")
      : pausedMessage();
    plan.retryAt=now();
    for (const step of plan.steps.filter(s=>s.state==="RUNNING")) step.state="WAITING";
    log(plan,"workflow","WAITING",plan.reason,at());
    checkpoint(plan);
  }
  function unchanged(plan) {
    const row=store.row(plan.rowId);
    return eligible(row) && basis(row,context())===plan.basis;
  }
  async function execute(step,plan,row,prior,columns) {
    const controller=AbortSignal.any([stop.signal,AbortSignal.timeout(210000)]);
    const beforeRequest=phase=>{
      controller.throwIfAborted();
      if (!canContinue(plan) || !canUseAi() || !unchanged(plan) ||
          (step.id==="attachments" && !config.jarvisWorkflowFilesEnabled)) fail(409);
      const key=digest(["workflow",plan.basis,step.id,phase]);
      if (!store.tasks.reserveApproval(row.id,key,{dailyLimit:config.jarvisDailyLimit,monthlyLimit:config.jarvisMonthlyLimit}))
        fail(429);
      return true;
    };
    try {
      const work=workers[step.id];
      if (typeof work!=="function") return stopped("BLOCKED",t("Нет обработчика шага.","Missing step handler."));
      // Isolate worker inputs. A worker must not be able to edit the result
      // which will later be validated by the coordinator or another worker.
      const output=await work({row:structuredClone(row),prior:structuredClone(prior),signal:controller,
        beforeRequest,allowAi:canUseAi()});
      controller.throwIfAborted();
      return validateStep(step.id,structuredClone(output),prior,row,columns);
    } catch (err) {
      if (err.status===429) return stopped("WAITING",waitingBudget());
      if (transient.has(err.status) || err.retryable || controller.aborted)
        return stopped("WAITING",t("Источник временно недоступен. Повторим проверку.","Source temporarily unavailable. The step will retry."));
      return stopped("BLOCKED",t("Не удалось проверить результат этапа. Проверь источники и повтори.",
        "Could not validate the result. Check the sources and retry."));
    }
  }
  async function process(plan,row,ctx) {
    let fileAnalysisRefreshed=false;
    if (plan.state==="RUNNING" || plan.state==="WAITING") {
      reset(plan,false);
      log(plan,"workflow","QUEUED",t("Продолжение с последнего проверенного шага.","Resuming from the last verified step."),at());
    }
    while (canContinue(plan)) {
      const wave=allowed(plan);
      if (!wave.length) break;
      const prior=storedSteps(plan.steps);
      const previousReview=reviewId(row);
      for (const step of wave) {
        step.at=at(); step.attempts++;step.state="RUNNING";
        log(plan,step.id,"RUNNING","",step.at);
      }
      plan.state="RUNNING";
      plan=checkpoint(plan);
      const outcomes=await Promise.all(wave.map(step=>execute(step,plan,row,prior,ctx.columns)));
      if (ops) await ops.refresh();
      if (!canContinue(plan)) {suspend(plan);return;}
      if (!unchanged(plan)) {
        const current=store.row(plan.rowId);
        const files=outcomes[wave.findIndex(step=>step.id==="attachments")];
        // A newly cited attachment review changes one input. Re-run the
        // analysis against it without authorizing a different row or KB.
        if (!fileAnalysisRefreshed && eligible(current) && files?.state==="PASS" && files.data?.reviewId &&
            files.data.reviewId!==previousReview && files.data.reviewId===reviewId(current) &&
            basis(current,context(),previousReview)===plan.basis) {
          fileAnalysisRefreshed=true;
          plan.basis=basis(current,context());
          reset(plan,true);
          log(plan,"attachments","REVISE",t("Получен разбор вложений. Сверяем выводы заново.",
            "Attachment review received. Rechecking the findings."),at());
          plan=checkpoint(plan);
          continue;
        }
        reconcile(plan,current);return;
      }
      for (const [i,step] of wave.entries()) {
        const {history=[],...outcome}=outcomes[i];
        for (const h of history) log(plan,step.id,h.state,h.message,at());
        Object.assign(step,outcome,{at:at()});
        log(plan,step.id,step.state,step.summary,step.at);
      }
      const issue=["BLOCKED","HUMAN_REVIEW","WAITING"].map(state=>wave.find(s=>s.state===state)).find(Boolean);
      if (issue) {
        plan.state=issue.state;plan.reason=issue.summary;
        if (plan.state==="WAITING" && issue.attempts<3) plan.retryAt=now()+60000*issue.attempts;
        else plan.manual=false;
      } else if (plan.steps.every(passed)) {
        plan.state="READY";plan.manual=false;
        plan.reason=t("Маршрут проверен. Сверь его перед отправкой через согласования.",
          "Route checked. Review it before dispatch through Approvals.");
        log(plan,"workflow",plan.state,plan.reason,at());
      }
      plan=checkpoint(plan);
      if (plan.state!=="RUNNING") return;
    }
  }
  async function drain() {
    if ((!automated() && !manualRows.size) || snapshotWarning() || mode()==="DISABLED" || stop.signal.aborted) return;
    await config.knowledgeSource?.refresh?.();
    if (!automated() && !manualRows.size) return;
    store.refreshJarvisSources();
    const active=new Map(store.readRows().map(r=>[r.id,r]));
    const ctx=context();
    for (const saved of plans.list()) {
      if (!automated() && !pendingManual(saved)) continue;
      const row=active.get(saved.rowId);
      if (!eligible(row)) reconcile(saved,row);
    }
    const queue=[...active.values()].filter(eligible).map(row=>({row,old:plans.get(row.id)}))
      .sort((a,b)=>Number(!!b.old?.manual)-Number(!!a.old?.manual) ||
        Number(b.row.priority==="Urgent")-Number(a.row.priority==="Urgent"));
    for (const entry of queue) {
      if (stop.signal.aborted || snapshotWarning() || mode()==="DISABLED") break;
      const row=store.row(entry.row.id);
      if (!eligible(row)) continue;
      const old=plans.get(row.id);
      if (!automated() && !pendingManual(old)) continue;
      if (mode()==="MANUAL" && !old?.manual) {
        if (old?.state==="RUNNING") suspend(old);
        continue;
      }
      const plan=make(row,ctx,old);
      if (old?.manual && !plan.manual) manualRows.delete(row.id);
      if (mode()==="MANUAL" && !plan.manual) continue;
      if (plan.state==="WAITING" && (!plan.retryAt || plan.retryAt>now())) continue;
      if (["RUNNING","WAITING","QUEUED"].includes(plan.state)) await process(plan,row,ctx);
    }
  }
  function wake(force=false) {
    if (running) return running;
    if (stop.signal.aborted || mode()==="DISABLED" || (!automated() && (!manualReady() || snapshotWarning()))) return Promise.resolve();
    const stamp=[store.getMeta("lastSyncAt"),mode(),canUseAi(),paused(),store.shared.revision("jarvisLearning/v1")].join();
    if (!force && stamp===previousStamp && now()<nextWake) return Promise.resolve();
    previousStamp=stamp;nextWake=now()+30000;requested=false;
    const work=()=>ops ? ops.withLease("workflow",drain) : drain();
    running=Promise.resolve().then(()=>ops?.detached ? ops.detached(work) : work())
      .then(()=>{error="";}).catch(()=>{
        error=t("Не удалось обновить ход проверки. Повторим с последней сохранённой точки.",
          "Could not update the workflow. Will resume from the last checkpoint.");
        nextWake=0;
      }).finally(()=>{
        running=null;
        if (requested && !stop.signal.aborted) void wake(true);
      });
    return running;
  }
  return {overview,run,wake,agents:Object.keys(graph).map(id=>({id:"workflow-"+id,taskType:"workflow."+id})),
    async close(){stop.abort();await running;}};
}
