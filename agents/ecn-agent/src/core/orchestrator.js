import { AiError } from "../ai/reviews.js";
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

class Waiting extends AiError {
  constructor(reason) { super(409, reason); }
}

export function createOrchestrator({ config, store, reviews, monitor, actions, workflow }) {
  const tasks = store.tasks;
  const registry = createAgentRegistry(reviews);
  const limits = { get dailyLimit(){return config.jarvisDailyLimit;}, get monthlyLimit(){return config.jarvisMonthlyLimit;} };
  let stopped = false;
  let timer;
  let running = null;
  let activeTaskId = null;
  let lastError = null;

  function authorizeAnalysis() {
    if (stopped || store.getMeta("paused")) throw new Waiting(paused);
    if (policyMode("ecn.analyze", config) !== "AUTO") throw new Waiting(manual);
    if (!config.openaiKey) throw new Waiting(noKey);
  }

  async function execute(task) {
    const agent = registry.forTask(task.type);
    if (!agent || agent.id !== task.agent) return { status: "BLOCKED", reason: "Для задачи отсутствует обработчик." };
    try {
      const result = await agent.run(task, () => {
        authorizeAnalysis();
        if (!tasks.reserveAnalysis(task.id, task.claimToken, limits)) throw new Waiting(budget);
      }, authorizeAnalysis);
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
        const retryable = Boolean(error.retryable || error.status === 409 || error.status === 504);
        return { status: "FAILED", reason: error.message, retryable, onExhaustion: retryable ? "BLOCKED" : "FAILED" };
      }
      return { status: "FAILED", reason: "Ошибка локальной обработки задачи." };
    }
  }

  async function drain() {
    if (config.knowledgeSource) await config.knowledgeSource.refresh();
    store.refreshJarvisSources();
    tasks.materialize();
    if (store.getMeta("paused")) return;
    tasks.resumeWaiting(paused);
    if (policyMode("ecn.analyze", config) === "AUTO" && config.openaiKey) {
      tasks.resumeWaiting(manual);
      tasks.resumeWaiting(noKey);
      const usage = tasks.budgetUsage();
      if (usage.daily < limits.dailyLimit && usage.monthly < limits.monthlyLimit) tasks.resumeWaiting(budget);
    }
    for (let count = 0; count < 20 && !stopped && !store.getMeta("paused"); count++) {
      const task = tasks.claim();
      if (!task) break;
      activeTaskId = task.id;
      const outcome = await execute(task);
      if (config.operations) await config.operations.refresh();
      tasks.finish(task.id, task.claimToken, outcome);
    }
  }
  function wake() {
    if (stopped) return Promise.resolve();
    // A separate lease keeps long model calls out of the approval dry run.
    const preview=workflow?.wake();
    if (!running) {
      running = Promise.resolve().then(() => config.operations ? config.operations.withLease("analysis",drain) : drain()).then(() => { lastError = null; })
        .catch(error => { lastError = error instanceof AiError || error.name==="OperationalError" ? error.message : "Очередь задач недоступна."; })
        .finally(() => { running = null; activeTaskId = null; });
    }
    return preview ? Promise.all([running,preview]) : running;
  }
  return {
    actions, workflow, wake,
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
      return task && {...task, canPrepareApproval:isApprovalEligible(store.row(task.rowId))};
    },
    setDeadline(id, {version,previousDueDate,dueDate}) {
      store.refreshJarvisSources();
      return tasks.setDeadline(id,version,previousDueDate,dueDate);
    },
    retry(id, version) {
      store.refreshJarvisSources();
      const task = tasks.retry(id, version);
      void wake();
      return task;
    },
    getStatus() {
      return {
        enabled: true, autoAnalyze: config.jarvisAutoAnalyze, autoApprovals: config.jarvisAutoApprovals, aiConfigured: Boolean(config.openaiKey),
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
        lastSyncAt: store.getMeta("lastSyncAt"), monitorState: monitor.status().state,
      };
    },
    async close() {
      stopped = true;
      clearInterval(timer);
      await Promise.all([running, actions?.close(), workflow?.close()]);
    },
  };
}
