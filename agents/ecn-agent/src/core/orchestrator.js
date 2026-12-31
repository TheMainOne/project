import { AiError } from "../ai/reviews.js";
import { t } from "../i18n.js";
import { createAgentRegistry } from "./agent-registry.js";
import { policyMode } from "./policy-engine.js";
import { isApprovalEligible } from "../approvals.js";
import { routingAgents } from "../routing/reviewer.js";
import { sapAgent } from "../sap/planner.js";
import { communicationAgent } from "../communication/topics.js";

const manual = "Автоанализ выключен. Можно выполнить ИИ-разбор в карточке ECN и повторить задачу.";
const noKey = "Для анализа требуется настроить доступ к AI.";
const budget = "Исчерпан лимит автоматических AI-запросов.";
const paused = "Мониторинг на паузе.";
const outsideHours = "Автоматический разбор продолжится в рабочее время.";
const incomplete = "Ожидается полная загрузка комментариев и вложений ECN.";
const missingRules = "Ожидается опубликованная база знаний с матрицей согласования.";

class Waiting extends AiError {
  constructor(reason) { super(409, reason); }
}

export function createOrchestrator({ config, store, reviews, monitor, actions, workflow, approvals }) {
  const tasks = store.tasks;
  const registry = createAgentRegistry(reviews);
  const limits = { get dailyLimit(){return config.jarvisDailyLimit;}, get monthlyLimit(){return config.jarvisMonthlyLimit;} };
  let stopped = false;
  let timer;
  let running = null;
  let activeTaskId = null;
  let lastError = null;
  const automated = () => config.automationAllowed?.() !== false;
  // IDs are revision-specific. A manual request must never grant permission
  // for the next version of that ECN or for the entire background queue.
  const requested = new Set();
  if (config.automationAllowed) {
    for (const {rowId} of tasks.manualIntakeRows()) {
      const pending = tasks.intakeState(rowId,false);
      if (pending.id && tasks.pending(pending.id)) requested.add(pending.id);
    }
  }

  function intake(task) {
    if (!config.jarvisNumberedAnalysis && !tasks.manualIntake?.(task.rowId)) return false;
    return store.numberedIntake?.(task.rowId)===task.ecnNumber && tasks.currentVersion(task.rowId)===task.sourceVersion;
  }
  function intakeVersion(rowId) {
    if (!isApprovalEligible(store.row(rowId)) || approvals?.getAttempt?.(rowId)) return null;
    return tasks.currentVersion(rowId);
  }

  async function requestIntake(rowId,version) {
    if (!config.openaiKey) throw new AiError(503,t(noKey,"Configure OpenAI access first."));
    await config.knowledgeSource?.refresh();
    await config.operations?.refresh();
    if (stopped || store.getMeta("paused")) throw new AiError(409,t(paused,"Monitoring is paused."));
    if (!reviews.intakeReady()) throw new AiError(503,t(missingRules,"Publish the knowledge base with its approval matrix first."));
    store.refreshJarvisSources();
    if (!version || intakeVersion(rowId)!==version) throw new AiError(409,t(
      "Заявка изменилась. Открой актуальную ECN с номером в Initial Review.",
      "This ECN has changed. Open the current numbered ECN in Initial Review."));
    if (!store.getMeta("workflowSnapshotComplete")) throw new AiError(409,t(incomplete,"Waiting for all ECN comments and files."));
    if (reviews.isBusy?.(rowId) || approvals?.isPreparing?.(rowId)) throw new AiError(409,t(
      "Для этой ECN уже идёт разбор.","An analysis is already running for this ECN."));
    const usage=tasks.budgetUsage();
    if (usage.monthly>=limits.monthlyLimit || usage.daily>=limits.dailyLimit) {
      const monthly=usage.monthly>=limits.monthlyLimit;
      throw new AiError(429,(monthly ? t("Исчерпан месячный лимит","Monthly limit reached") : t("Исчерпан дневной лимит","Daily limit reached"))+
        " · "+(monthly ? usage.monthly+"/"+limits.monthlyLimit : usage.daily+"/"+limits.dailyLimit)+" UTC");
    }
    tasks.materialize(automated() ? null : rowId);
    const state=tasks.requestIntake(rowId,version);
    requested.add(state.id);
    void wake();
    return state;
  }
  function authorizeAnalysis(task,numbered) {
    if (stopped || store.getMeta("paused")) throw new Waiting(paused);
    if (!automated() && !requested.has(task.id)) throw new Waiting(outsideHours);
    if (numbered ? !intake(task) : policyMode("ecn.analyze", config) !== "AUTO") throw new Waiting(manual);
    if (!config.openaiKey) throw new Waiting(noKey);
    if (numbered && !store.getMeta("workflowSnapshotComplete")) throw new Waiting(incomplete);
    if (numbered && !reviews.intakeReady()) throw new Waiting(missingRules);
  }

  async function execute(task) {
    const agent = registry.forTask(task.type);
    if (!agent || agent.id !== task.agent) return { status: "BLOCKED", reason: "Для задачи отсутствует обработчик." };
    try {
      const numbered=intake(task);
      const check=()=>authorizeAnalysis(task,numbered);
      const result = await agent.run(task, part => {
        check();
        if (!tasks.reserveAnalysis(task.id, task.claimToken, limits,part)) throw new Waiting(budget);
      }, check, numbered);
      // A knowledge publication or a concurrent poll can supersede a running analysis.
      store.refreshJarvisSources();
      return { status: "COMPLETED", result };
    } catch (error) {
      if (stopped) return { status: "WAITING_FOR_USER", reason: paused };
      if (error instanceof Waiting) return { status: "WAITING_FOR_USER", reason: error.message };
      if (error instanceof AiError) {
        if ([401,403,404].includes(error.providerStatus) || error.status === 503 || (error.providerUnavailable && !error.retryable)) {
          return { status: "BLOCKED", reason: error.message };
        }
        // A malformed model answer can be generated again, with a fresh
        // reservation and the normal bounded task backoff. Never reuse it.
        const invalidAnswer=intake(task) && error.status===502 && !error.providerStatus && !error.providerUnavailable;
        const retryable = Boolean(error.retryable || invalidAnswer || error.status === 409 || error.status === 504);
        return { status: "FAILED", reason: error.message, retryable, onExhaustion: retryable ? "BLOCKED" : "FAILED" };
      }
      return { status: "FAILED", reason: "Ошибка локальной обработки задачи." };
    }
  }

  function resumeScheduled() {
    tasks.resumeWaiting(paused);
    tasks.resumeWaiting(outsideHours);
    const all=policyMode("ecn.analyze", config) === "AUTO";
    if ((all || config.jarvisNumberedAnalysis || tasks.manualIntakeRows?.().length) && config.openaiKey) {
      const eligible=task=>all || intake(task);
      tasks.resumeWaiting(manual,eligible);
      tasks.resumeWaiting(noKey,eligible);
      if (store.getMeta("workflowSnapshotComplete")) {
        tasks.resumeWaiting(incomplete,intake);
        if (reviews.intakeReady()) tasks.resumeWaiting(missingRules,intake);
      }
      const usage = tasks.budgetUsage();
      if (usage.daily < limits.dailyLimit && usage.monthly < limits.monthlyLimit) tasks.resumeWaiting(budget,eligible);
    }
  }
  function pickTask() {
    if (automated()) return tasks.claim();
    for (const id of requested) {
      const task = tasks.claim(id);
      if (task) return task;
      if (!tasks.pending(id)) requested.delete(id);
    }
    return null;
  }
  async function drain() {
    // Acquiring the MongoDB lease can finish after closing time.
    if (!automated() && !requested.size) return;
    if (config.knowledgeSource) await config.knowledgeSource.refresh();
    if (!automated() && !requested.size) return;
    store.refreshJarvisSources();
    if (automated()) tasks.materialize();
    if (store.getMeta("paused")) return;
    if (automated()) resumeScheduled();
    for (let count = 0; count < 20 && !stopped && !store.getMeta("paused"); count++) {
      const task = pickTask();
      if (!task) break;
      activeTaskId = task.id;
      const outcome = await execute(task);
      if (config.operations) await config.operations.refresh();
      tasks.finish(task.id, task.claimToken, outcome);
      if (requested.has(task.id) && !tasks.pending(task.id)) requested.delete(task.id);
    }
  }
  function wake() {
    if (stopped) return Promise.resolve();
    // A separate lease keeps long model calls out of the approval dry run.
    const preview=workflow?.wake();
    if (!running && (automated() || requested.size)) {
      running = Promise.resolve().then(() => config.operations ? config.operations.withLease("analysis",drain) : drain()).then(() => { lastError = null; })
        .catch(error => { lastError = error instanceof AiError || error.name==="OperationalError" ? error.message : "Очередь задач недоступна."; })
        .finally(() => { running = null; activeTaskId = null; });
    }
    return preview ? Promise.all([running,preview]) : running || Promise.resolve();
  }
  return {
    actions, workflow, wake, intakeVersion, requestIntake,
    start() {
      if (stopped || timer) return;
      timer = setInterval(wake, 5000);
      timer.unref();
      void wake();
    },
    listTasks() {
      const outstanding = new Map((actions?.outstanding() || []).map(row => [row.taskId, row]));
      return tasks.list().map(task => {
        const pending = outstanding.get(task.id);
        return {...task, needsConfirmation:Boolean(pending?.needsConfirmation), needsVerification:Boolean(pending?.needsVerification)};
      });
    },
    getTask(id) {
      const task = tasks.get(id);
      if (task?.result?.intake && intake(task)) {
        const current=store.intakeState?.(task.rowId);
        if (current?.id===task.id) task.result=current.result || null;
      }
      return task && {...task, numberedAnalysis:intake(task),canPrepareApproval:isApprovalEligible(store.row(task.rowId))};
    },
    setDeadline(id, {version,previousDueDate,dueDate}) {
      store.refreshJarvisSources();
      return tasks.setDeadline(id,version,previousDueDate,dueDate);
    },
    retry(id, version) {
      store.refreshJarvisSources();
      const task = tasks.retry(id, version);
      requested.add(task.id);
      void wake();
      return task;
    },
    getStatus() {
      const status = monitor.status();
      return {
        enabled: true, autoAnalyze: config.jarvisAutoAnalyze, autoApprovals: config.jarvisAutoApprovals, aiConfigured: Boolean(config.openaiKey),
        numberedAnalysis:Boolean(config.jarvisNumberedAnalysis),
        running: Boolean(running), paused: Boolean(store.getMeta("paused")), activeTaskId, lastError,
        approvalReviewEnabled:Boolean(config.jarvisApprovalReviewEnabled),
        approvalMonitorEnabled:Boolean(config.jarvisApprovalMonitorEnabled),
        approvalMemoryEnabled:Boolean(config.jarvisApprovalMemoryEnabled),
        archiveEnabled:Boolean(config.jarvisArchiveEnabled),
        sapPlanEnabled:Boolean(config.jarvisSapPlanEnabled),
        communicationEnabled:Boolean(config.jarvisCommunicationEnabled),
        agents:[...registry.list(),...(config.jarvisApprovalReviewEnabled ? routingAgents.map(({id,taskType})=>({id,taskType})) : []),
          ...(workflow && policyMode("workflow.preview",config)!=="DISABLED" ? workflow.agents : []),
          ...(config.jarvisApprovalMonitorEnabled ? [{id:"approval-monitor",taskType:"approval.monitor"}] : []),
          ...(store.checklists && policyMode("implementation.monitor",config)==="AUTO" ?
            [{id:"implementation-monitor",taskType:"implementation.monitor"}] : []),
          ...(policyMode("conversation.analyze",config)==="AUTO" ?
            [{id:"conversation-intelligence",taskType:"conversation.analyze"}] : []),
          ...(config.jarvisSapPlanEnabled ? [sapAgent] : []),...(config.jarvisCommunicationEnabled ? [communicationAgent] : []),
          ...(config.jarvisArchiveEnabled ? [{id:"ecn-archive",taskType:"archive.analyze"}] : [])],
        ...limits, usage: tasks.budgetUsage(),
        lastSyncAt: store.getMeta("lastSyncAt"), monitorState: status.state, manualOnly: Boolean(status.manualOnly),
      };
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      await Promise.all([running, actions?.close(), workflow?.close()]);
    },
  };
}
