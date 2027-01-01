import { analyzeRow, dueAt } from "./analysis.js";
import { readJob, aiAuthorized } from "./ai-work.js";
import { localDay } from "../approval-monitor/clock.js";
import { inAutomationHours } from "../automation-hours.js";
import { t } from "../i18n.js";

function pending(candidate,job,enabled) {
  const failed=job.problem || job.attempts>0 || !enabled;
  const stage=failed ? "unavailable" : job.role==="arbitrate" ? "disputed" :
    job.previous.investigate ? "investigated" : "pending";
  const reason=job.problem || (!enabled ? t("Проверка ИИ выключена.","AI verification is off.") :
    job.attempts ? t("Проверка ИИ не завершена. Автоотправка заблокирована.","Incomplete AI review. Sending blocked.") :
    stage==="disputed" ? t("Проверяющие разошлись. Идёт повторная сверка.","Reconciling conflicting findings.") :
    t("Ожидает проверки по всей переписке ECN.","Waiting for a review of the complete ECN conversation."));
  return {...candidate,draft:"",status:failed ? "held" : "analyzing",reason,
    ai:{stage,reason,evidence:[],roles:[],grouped:0}};
}

function project(candidate,decision,job,options,records) {
  const {outcome,reason,roles,topic}=decision;
  const grouped=job.verdict.decisions.filter(d=>d.primaryId===candidate.sourceId).length;
  const evidence=decision.evidence.map(({id,quote})=>{
    const record=records.get(id);
    return {text:quote,at:record.at,author:record.author || record.label || record.kind};
  });
  const ai={stage:outcome==="uncertain" ? "disputed" : "verified",reason,roles,grouped,evidence};
  const item={...candidate,topic,ai,reason,proof:decision};
  if (["resolved","withdrawn","informational","duplicate"].includes(outcome))
    return {...item,status:outcome==="resolved" ? "resolved" : "skipped",draft:"",due:null};
  // The model cannot reopen a locally confirmed withdrawal, bypass the
  // coordinator's clock, or invent a recipient for a human approval.
  if (["resolved","skipped"].includes(candidate.status)) return {...candidate,ai};
  if (outcome!=="open") {
    return {...item,status:candidate.status==="waiting" ? "waiting" : "review",
      reason:candidate.status==="waiting" ? candidate.reason : reason};
  }
  const promiseDay=[candidate.promiseDay,decision.promiseDay].filter(Boolean).sort().at(-1);
  const holidays=new Set(options.holidays);
  let due=Date.parse(candidate.due);
  if (promiseDay) {
    const after=dueAt(Date.parse(candidate.sourceAt),options.days,null,promiseDay,holidays);
    due=Math.max(due,after);
  }
  if (!Number.isFinite(due) || item.recipient!==decision.recipient)
    return {...item,status:"held",draft:"",reason:t("Проверь исполнителя и срок.","Verify the recipient and due date.")};
  item.draft=decision.draft;
  item.due=new Date(due).toISOString();
  item.promiseDay=promiseDay || null;
  if (due>options.now || !inAutomationHours(options.now) || holidays.has(localDay(options.now)))
    return {...item,status:"waiting",reason:t("Ожидает срока или рабочего времени.","Waiting for the due date or business hours.")};
  if (item.reminders>=2) return {...item,status:"review",reason:t("Уже было два напоминания.","Two reminders already sent.")};
  return {...item,status:"ready"};
}

// Only the server can create a proof. It is reconstructed from the current
// evidence every time, including inside the write queue just before POST.
export function aiCandidates({row,options,config,store,candidates,ctx,eligible}) {
  // A manual snooze must not invalidate the cached verdicts for the other
  // requests. No job at all when the entire ECN is already dealt with.
  const pendingSources=candidates.filter(c=>!["resolved","skipped"].includes(c.status));
  if (!pendingSources.some(eligible)) return candidates;
  const job=readJob({row,candidates:pendingSources,options,config,store});
  ctx.jobs.set(row.id,job);
  const enabled=aiAuthorized(config);
  const verified=new Map((job.verdict?.decisions || []).map(d=>[d.sourceId,d]));
  const assignees=new Map([...verified.values()].filter(d=>d.outcome==="open").map(d=>[d.sourceId,d.recipient]));
  const inspected=new Map((assignees.size ? analyzeRow(row,{...options,assignees}) : candidates).map(c=>[c.sourceId,c]));
  const records=new Map(job.packet.records.map(r=>[r.id,r]));
  return candidates.map(c=>{
    if (!pendingSources.includes(c) || !eligible(c)) return c;
    const decision=verified.get(c.sourceId);
    if (!decision || !enabled) return pending(c,job,enabled);
    return project(inspected.get(c.sourceId) || c,decision,job,options,records);
  });
}
