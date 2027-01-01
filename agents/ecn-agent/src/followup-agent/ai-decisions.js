import { analyzeRow, dueAt } from "./analysis.js";
import { readJob, aiAuthorized } from "./ai-work.js";
import { topicsIn } from "./analysis-topics.js";
import { grounded } from "./ai-safety.js";
import { localDay } from "../approval-monitor/clock.js";
import { inAutomationHours } from "../automation-hours.js";
import { t } from "../i18n.js";

const mentions=(job,id)=>job.packet.requests.find(r=>r.sourceId===id)?.recipients || [];

function pending(candidate,job,enabled) {
  const failed=job.problem || job.attempts>0 || !enabled;
  const pass=job.focus || job;
  const stage=failed ? "unavailable" : job.role==="arbitrate" ? "disputed" :
    pass.previous.investigate ? "investigated" : "pending";
  const reason=job.problem || (!enabled ? t("Проверка ИИ выключена.","AI verification is off.") :
    job.attempts ? t("Проверка ИИ не завершена. Автоотправка заблокирована.","Incomplete AI review. Sending blocked.") :
    job.focus ? t("ИИ повторно сверяет источники этого поручения.","AI is checking the sources for this request again.") :
    stage==="disputed" ? t("Проверяющие разошлись. Идёт повторная сверка.","Reconciling conflicting findings.") :
    t("Ожидает проверки по всей переписке ECN.","Waiting for a review of the complete ECN conversation."));
  return {...candidate,draft:"",status:failed ? "held" : "analyzing",reason,
    ai:{stage,reason,evidence:[],roles:[],grouped:0,mentions:mentions(job,candidate.sourceId)}};
}

// Distinguish a decision the coordinator can make from waiting for more
// evidence. Never use a model's free-text explanation to grant authority.
function unresolved(candidate,job,ai,records) {
  const {sourceId}=candidate;
  const focused=job.focus?.ids.includes(sourceId);
  const previous=focused ? job.focus.previous : job.previous;
  const votes=Object.values(previous).map(v=>v.decisions.find(d=>d.sourceId===sourceId));
  const final=votes.at(-1);
  const owners=new Set([job.packet.coordinator,...job.packet.formerCoordinators]);
  const contacts=ai.mentions.filter(email=>!owners.has(email));
  const addresses=new Set(votes.flatMap(d=>d.roles.filter(r=>r.role==="assignee").map(r=>r.email)));
  const open=votes.some(d=>d.outcome==="open");
  const action=votes.some(d=>d.outcome==="management") || candidate.reminders>=2 ||
    addresses.size>1 || !contacts.length || open || focused;
  if (action) {
    if (!contacts.length && ai.mentions.length) {
      ai.reason=t("Поручение адресовано координатору. Уточни, кому передать незавершённую работу.",
        "The request was addressed to a coordinator. Choose who should take over outstanding work.");
    } else if (!ai.evidence.length && open) {
      ai.reason=t("Проверь, кто отвечает за задачу и осталась ли она открытой. Условия отправки не подтверждены.",
        "Check who is responsible and whether work is still open. Delivery conditions were not verified.");
    }
    return false;
  }
  // No proposed delivery and no ownership decision. Watch partial answers,
  // superseding requests and evidence gaps through the normal snapshot key.
  // For unsupported verdicts display citations as context, never as proof.
  const request=job.packet.requests.find(r=>r.sourceId===sourceId);
  const source=records.get(sourceId);
  const repeat=final.outcome==="duplicate" && grounded(job.packet,request,source,final,records);
  const responsible=contacts.filter(e=>final.roles.some(r=>r.email===e && r.role!=="cc"));
  if (!repeat && responsible.length!==1) return false;
  const later=final.evidence.filter(e=>{
    const r=records.get(e.id);
    if (e.id===sourceId || r.kind!=="comment" || r.reminder || !responsible.includes(r.author) ||
        !(Date.parse(r.at)>Date.parse(source.modifiedAt || source.at)) ||
        e.quote.trim().length<8 || /^(?:ok(?:ay)?|thank you|thanks|noted|received)[!. ]*$/i.test(e.quote.trim())) return false;
    return r.discussionId===source.discussionId || topicsIn(r.text).includes(final.topic) ||
      (final.topic==="customerNotification" && /\b(?:ecn|customer|notification|letter|recipient)s?\b/i.test(e.quote));
  });
  if (!later.length && !repeat) return false;
  if (later.some(({quote})=>/\b(?:delivery (?:errors?|failed)|undeliverable)\b/i.test(quote) ||
      [...quote.matchAll(/\b(\d+) of (\d+) (?:recipients|customers)\b/gi)].some(m=>+m[1]<+m[2]))) {
    ai.reason=t("Доставка подтверждена не для всех получателей. Проверь отчёт об ошибках.",
      "Delivery was not confirmed for everyone. Check the delivery report.");
    ai.evidence=excerpts(final.evidence,records);
    return false;
  }
  if (!ai.evidence.length) {
    ai.reason=final.outcome==="duplicate"
      ? t("Найден похожий запрос. Связь с основным поручением пока не подтверждена.",
        "A similar request was found. Its connection to the main assignment is unconfirmed.")
      : t("Есть более поздняя запись. Полное выполнение пока не подтверждено.",
        "A later record was found. Full completion is not yet verified.");
    ai.evidence=excerpts(final.evidence,records);
  }
  return true;
}

function excerpts(entries,records) {
  return entries.map(({id,quote})=>{
    const record=records.get(id);
    return {text:quote,at:record.at,author:record.author || record.label || record.kind};
  });
}

function project(candidate,decision,job,options,records) {
  const {outcome,reason,roles,topic}=decision;
  const grouped=job.verdict.decisions.filter(d=>d.primaryId===candidate.sourceId).length;
  const evidence=excerpts(decision.evidence,records);
  const ai={stage:outcome==="uncertain" ? "disputed" : "verified",reason,roles,grouped,evidence,
    mentions:mentions(job,candidate.sourceId)};
  const item={...candidate,topic,ai,reason,proof:decision};
  if (["resolved","withdrawn","informational","duplicate"].includes(outcome))
    return {...item,status:outcome==="resolved" ? "resolved" : "skipped",draft:"",due:null};
  // The model cannot reopen a locally confirmed withdrawal, bypass the
  // coordinator's clock, or invent a recipient for a human approval.
  if (["resolved","skipped"].includes(candidate.status)) return {...candidate,ai};
  if (outcome!=="open") {
    if (outcome==="uncertain" && unresolved(candidate,job,ai,records)) {
      ai.stage="watching";
      return {...item,reason:ai.reason,status:"watching",draft:"",due:null};
    }
    // Do not offer a legacy template for a failed repair or a reported
    // completion. An explicit approval is useful only for a real proposal.
    const proposed=Object.values(job.previous).some(v=>v.decisions.some(d=>
      d.sourceId===candidate.sourceId && d.outcome==="open" && d.recipient===candidate.recipient));
    if (!proposed || job.focus?.ids.includes(candidate.sourceId)) item.draft="";
    return {...item,status:candidate.status==="waiting" ? "waiting" : "review",
      reason:candidate.status==="waiting" ? candidate.reason : ai.reason};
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
  if (job.focus && !pendingSources.some(c=>job.focus.ids.includes(c.sourceId) && eligible(c))) {
    // All requests awaiting the focused pass have since been excluded or
    // snoozed. Other live assignments on this ECN must not trigger that spend.
    job.role=undefined;
  }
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
