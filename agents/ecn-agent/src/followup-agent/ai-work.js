import { policyMode } from "../core/policy-engine.js";
import { t } from "../i18n.js";
import { hash } from "../ai/followup-analysis.js";
import { aiKey, buildPacket, pack, unpack } from "./ai-packet.js";
import { runRole, validateRole } from "./ai-roles.js";
import { disposition, reconcile } from "./ai-consensus.js";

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

// All stages see a single snapshot. A narrower retry keeps every record and
// every original request ID, but only asks for the missing decisions.
function readPass(packet,results) {
  const previous={};
  for (const role of stages) {
    if (role==="draft" && !previous.investigate.decisions.some(d=>d.outcome==="open")) {
      previous.draft=previous.investigate;
      continue;
    }
    if (role==="arbitrate") {
      const verdict=reconcile(packet,previous);
      if (!verdict.disputed.length && !results.arbitrate) return {previous,verdict};
    }
    if (!results[role]) return {previous,role};
    previous[role]=validateRole({role,packet,result:unpack(packet,results[role])});
  }
  return {previous,verdict:reconcile(packet,previous)};
}

// Validate the shape of the isolated fallback produced by validateRole, including
// previously stored RU/EN results. A model's explanation alone is never permission.
function isolated(d,source) {
  return d?.outcome==="uncertain" && d.topic==="other" && !d.roles.length &&
    d.evidence.length===1 && d.evidence[0].id===source.id &&
    d.evidence[0].quote===source.text.trim().slice(0,200).trim() &&
    ["ИИ не подтвердил источник. Нужна независимая сверка.",
      "Unverified evidence. An independent check is required."].includes(d.reason);
}

function focusedPass(job) {
  const {previous,packet,verdict}=job;
  if (!previous.arbitrate || !verdict) return;
  const owners=new Set([packet.coordinator,...packet.formerCoordinators]);
  const missing=new Set(verdict.decisions.filter(d=>d.outcome==="uncertain").map(d=>d.sourceId));
  const requests=packet.requests.filter(r=>missing.has(r.sourceId) &&
    r.recipients.some(email=>!owners.has(email) && email.split("@")[1]===packet.coordinator.split("@")[1]) &&
    isolated(previous.arbitrate.decisions.find(d=>d.sourceId===r.sourceId),
      packet.records.find(c=>c.id===r.sourceId)));
  if (!requests.length) return;
  const ids=requests.map(r=>r.sourceId);
  const basis=hash([job.basis,"followup-recheck-v1",ids]);
  const saved=job.results.recheck;
  const results=saved?.basis===basis ? saved.results : {};
  const subset={...packet,requests,originalRequestIds:packet.requests.map(r=>r.sourceId)};
  let focused;
  try { focused=readPass(subset,results); }
  catch {
    job.problem=failed();
    job.invalid=true;
    focused={previous:{},role:"investigate"};
  }
  job.focus={...focused,basis,results,packet:subset,ids};
  job.role=focused.role;
  // Keep finished decisions available. Only the affected cards return to the
  // analysis queue. The second pass cannot recursively schedule another pass.
  const stable=verdict.decisions.filter(d=>!ids.includes(d.sourceId));
  const decisions=[...stable];
  for (const d of focused.verdict?.decisions || []) {
    const prior=Object.values(previous).map(p=>p.decisions.find(x=>x.sourceId===d.sourceId));
    const conflict=prior.some(v=>v.outcome!=="uncertain" ? disposition(v)!==disposition(d) :
      d.outcome==="open" && v.roles.some(r=>r.role!=="uncertain" &&
        !d.roles.some(next=>next.email===r.email && next.role===r.role)));
    // A retry must not overrule an earlier completion or change the destination.
    decisions.push(conflict ? verdict.decisions.find(v=>v.sourceId===d.sourceId) : d);
  }
  job.verdict={...verdict,decisions};
}

// Resume from the last independently validated result, including across
// process restarts and daily/monthly allowance resets.
export function readJob({row,candidates,options,config,store}) {
  const input=buildPacket(row,candidates,options,config);
  const key=aiKey(row.id);
  const saved=store.shared.get(key);
  const current=saved?.basis===input.basis ? saved : {};
  const job={...input,key,revision:saved?.revision || 0,rowId:row.id,checkedAt:current.checkedAt,
    previous:{},results:current.results || {},attempts:current.attempts || 0,retryAt:current.retryAt || 0};
  if (input.problem) return job;
  try {
    Object.assign(job,readPass(input.packet,job.results));
    focusedPass(job);
  } catch {
    job.verdict=undefined;
    job.invalid=true;
    job.problem=failed();
  }
  return job;
}

export function aiSummary(config,store,jobs,items,running) {
  const usage=store.tasks.budgetUsage();
  const enabled=aiAuthorized(config);
  const limit=config.jarvisDailyLimit;
  const todo=[...jobs.values()].filter(j=>!j.verdict || j.role);
  const errors=todo.filter(j=>j.attempts || j.invalid);
  const oversized=todo.filter(j=>j.problem && !j.invalid);
  const message=!enabled ? paused() : todo.length && (usage.daily>=limit || usage.monthly>=config.jarvisMonthlyLimit) ?
    quota() : oversized.length ? oversized[0].problem : errors.length ? failed() : "";
  const rechecking=todo.filter(j=>j.focus).length;
  return {enabled,running,total:jobs.size,processed:jobs.size-todo.length,pending:todo.length,rechecking,
    pendingRequests:items.filter(i=>i.status==="analyzing").length,failed:errors.length,
    limit,used:usage.daily,monthly:usage.monthly,monthlyLimit:config.jarvisMonthlyLimit,message};
}

function writeJob(store,job,patch) {
  store.shared.update(job.key,old=>{
    if ((old?.revision || 0)!==job.revision) throw new Error("Stale review");
    return {basis:job.basis,revision:job.revision+1,results:job.results,checkedAt:job.checkedAt,...patch};
  });
}

export function retryFailed(store,jobs) {
  for (const job of jobs.values()) {
    if ((!job.verdict || job.role) && (job.invalid || job.attempts)) {
      const results={...job.results};
      if (job.invalid) delete results.recheck;
      writeJob(store,job,{results:job.invalid && !job.focus ? {} : results});
    }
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
        Number(!!b.focus)-Number(!!a.focus) ||
        b.packet.requests.length-a.packet.requests.length || a.rowId.localeCompare(b.rowId));
    let selected=queue.shift(),step=0;
    while (selected && step<stages.length) {
      const usage=store.tasks.budgetUsage();
      if (usage.daily>=config.jarvisDailyLimit || usage.monthly>=config.jarvisMonthlyLimit) return;
      const job=await latest(selected);
      if (!job?.role || job.problem || !active()) return;
      const {role}=job;
      const {packet,previous,basis}=job.focus || job;
      const limits={dailyLimit:config.jarvisDailyLimit,monthlyLimit:config.jarvisMonthlyLimit};
      if (!store.tasks.reserveCommunication(job.rowId,hash([basis,role]),limits)) {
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
      const patch=job.focus ? {recheck:{basis,results:{...job.focus.results,[role]:answer}}} : {[role]:answer};
      writeJob(store,job,{results:{...job.results,...patch},checkedAt:job.focus ? job.checkedAt : now()});
      selected=lookup(job.rowId);
      if (selected?.basis!==job.basis || !selected?.role || selected.focus?.basis!==job.focus?.basis) return;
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
