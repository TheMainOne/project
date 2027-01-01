import { policyMode } from "../core/policy-engine.js";
import { t } from "../i18n.js";
import { hash } from "../ai/followup-analysis.js";
import { aiKey, buildPacket, pack, unpack } from "./ai-packet.js";
import { runRole, validateRole } from "./ai-roles.js";
import { reconcile } from "./ai-consensus.js";

const stages=["investigate","draft","review","arbitrate"];
const failed=()=>t("ИИ не подтвердил результат. Отправка заблокирована, доступен повторный разбор.",
  "AI verification failed. Sending is blocked. The review can be retried.");
const paused=()=>t("Для ИИ нужны ключ OpenAI, JARVIS_COMMUNICATION_ENABLED и автоматический разбор переписки в управлении JARVIS.",
  "AI needs an OpenAI key, JARVIS_COMMUNICATION_ENABLED and automatic conversation review in JARVIS Control.");
const quota=()=>t("Общий лимит ИИ исчерпан. Очередь продолжится автоматически после его обновления.",
  "The shared AI allowance is exhausted. Pending work resumes automatically after reset.");

export function aiAuthorized(config) {
  return Boolean(config.openaiKey && policyMode("communication.review",config)==="AUTO");
}

// All stages see a single snapshot. Resume from the last independently validated
// result, including across process restarts and daily/monthly allowance resets.
export function readJob({row,candidates,options,config,store}) {
  const input=buildPacket(row,candidates,options,config);
  const key=aiKey(row.id);
  const saved=store.shared.get(key);
  const current=saved?.basis===input.basis ? saved : {};
  const job={...input,key,revision:saved?.revision || 0,rowId:row.id,
    previous:{},results:current.results || {},attempts:current.attempts || 0,retryAt:current.retryAt || 0};
  if (input.problem) return job;
  try {
    for (const role of stages) {
      if (role==="draft" && !job.previous.investigate.decisions.some(d=>d.outcome==="open")) {
        // There is nothing to write. The independent reviewer still runs.
        job.previous.draft=job.previous.investigate;
        continue;
      }
      if (role==="arbitrate") {
        const verdict=reconcile(input.packet,job.previous);
        if (!verdict.disputed.length) {job.verdict=verdict;break;}
      }
      if (!job.results[role]) {job.role=role;break;}
      job.previous[role]=validateRole({role,packet:input.packet,result:unpack(input.packet,job.results[role])});
    }
    if (job.previous.arbitrate) job.verdict=reconcile(input.packet,job.previous);
  } catch {
    job.invalid=true;
    job.problem=failed();
  }
  return job;
}

export function aiSummary(config,store,jobs,items,running) {
  const usage=store.tasks.budgetUsage();
  const enabled=aiAuthorized(config);
  const limit=config.jarvisDailyLimit;
  const todo=[...jobs.values()].filter(j=>!j.verdict);
  const errors=todo.filter(j=>j.attempts || j.invalid);
  const oversized=todo.filter(j=>j.problem && !j.invalid);
  const message=!enabled ? paused() : todo.length && (usage.daily>=limit || usage.monthly>=config.jarvisMonthlyLimit) ?
    quota() : oversized.length ? oversized[0].problem : errors.length ? failed() : "";
  return {enabled,running,total:jobs.size,processed:jobs.size-todo.length,pending:todo.length,
    pendingRequests:items.filter(i=>i.status==="analyzing").length,failed:errors.length,
    limit,used:usage.daily,monthly:usage.monthly,monthlyLimit:config.jarvisMonthlyLimit,message};
}

function writeJob(store,job,patch) {
  store.shared.update(job.key,old=>{
    if ((old?.revision || 0)!==job.revision) throw new Error("Stale review");
    return {basis:job.basis,revision:job.revision+1,results:job.results,...patch};
  });
}

export function retryFailed(store,jobs) {
  for (const job of jobs.values()) {
    if (!job.verdict && (job.invalid || job.attempts)) writeJob(store,job,{results:job.invalid ? {} : job.results});
  }
}

// Runs under the existing preparation lease. AI requests never acquire a
// Smartsheet writer. Reserve exactly one shared allowance unit per actual role.
export function createWorker({config,store,now,allowed,lookup,invoke=runRole}) {
  const shutdown=new AbortController();
  let work=null,nextTry=0;
  const active=()=>!shutdown.signal.aborted && allowed() && aiAuthorized(config);
  async function latest(expected) {
    await config.operations?.refresh();
    if (!active()) return;
    await config.operations?.assertOwner();
    const job=lookup(expected.rowId);
    return job && job.basis===expected.basis && job.revision===expected.revision && active() ? job : undefined;
  }
  async function advance(jobs) {
    if (!active() || now()<nextTry) return;
    // Finish a partially reviewed ECN before opening another. Never spend a
    // whole allowance on retries of an unparseable response.
    const queue=[...jobs.values()].filter(j=>j.role && !j.problem && j.attempts<3 && j.retryAt<=now())
      .sort((a,b)=>a.attempts-b.attempts || stages.indexOf(b.role)-stages.indexOf(a.role) ||
        b.packet.requests.length-a.packet.requests.length || a.rowId.localeCompare(b.rowId));
    let selected=queue.shift(),step=0;
    while (selected && step<stages.length) {
      const usage=store.tasks.budgetUsage();
      if (usage.daily>=config.jarvisDailyLimit || usage.monthly>=config.jarvisMonthlyLimit) return;
      const job=await latest(selected);
      if (!job?.role || job.problem || !active()) return;
      const {role,packet,previous}=job;
      const limits={dailyLimit:config.jarvisDailyLimit,monthlyLimit:config.jarvisMonthlyLimit};
      if (!store.tasks.reserveCommunication(job.rowId,hash([job.basis,role]),limits)) {
        // The shared ledger can also refuse a recently reserved role after a
        // restart. Let another ECN proceed rather than queuing behind that row.
        if (step) return;
        selected=queue.shift();
        continue;
      }
      step++;
      const model=["review","arbitrate"].includes(role) ? job.reviewer : job.model;
      const signal=AbortSignal.any([shutdown.signal,AbortSignal.timeout(120000)]);
      let answer;
      try {
        const result=await invoke({role,packet,previous,config,model,signal});
        signal.throwIfAborted();
        answer=pack(packet,validateRole({role,packet,result}));
      } catch(error) {
        if (!await latest(job)) return;
        const delay=error?.providerStatus===429 ? 30*60000 : 10*60000;
        if (error?.providerStatus || error?.providerUnavailable) nextTry=now()+delay;
        writeJob(store,job,{attempts:job.attempts+1,retryAt:now()+delay*(job.attempts+1)});
        return;
      }
      if (!await latest(job)) return;
      writeJob(store,job,{results:{...job.results,[role]:answer}});
      selected=lookup(job.rowId);
      if (selected?.basis!==job.basis || !selected?.role) return;
    }
  }
  return {
    run(jobs) {
      if (!work) work=advance(jobs).finally(()=>{work=null;});
      return work;
    },
    running:()=>Boolean(work),
    async close() { shutdown.abort(); await work?.catch(()=>{}); },
  };
}
