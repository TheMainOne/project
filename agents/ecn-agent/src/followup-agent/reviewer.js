import { localDay } from "../approval-monitor/clock.js";
import { inAutomationHours } from "../automation-hours.js";
import { completedTaskReply, conversationActions } from "../communication/conversations.js";
import { planFollowupDate } from "../communication/followup-dates.js";
import { weeklyMessage } from "../communication/notification-history.js";
import { promiseFromReply } from "../communication/promise.js";
import { workflowFor } from "../guidance/workflow.js";
import { extractActions } from "../implementation/extract.js";
import { t } from "../i18n.js";
import { safeAiDraft } from "./ai-safety.js";

const dayMs = 86_400_000;
const clock = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23",
});
const email = value => String(value || "").trim().toLowerCase();
const address = /@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi;
const recipientOf = text => [...text.matchAll(address)].map(m => email(m[0].replace(/^@/, "")));
const normalize = text => text.normalize("NFKC").trim().toLowerCase().replace(/\s+/gu, " ");
const skip = (ru, en) => ({decision: "skip", reason: t(ru, en)});
const escalate = (ru, en) => ({decision: "escalate", reason: t(ru, en)});
const stale = () => skip("Исходная запись изменилась или недоступна. Нужна новая сверка.", "The source has changed or is unavailable. Recheck the latest snapshot.");
const early = () => skip("Срок напоминания ещё не наступил.", "The reminder is not due yet.");
const ambiguous = () => escalate("Нужна проверка адресата, запроса или ответа в обсуждении.", "Review the recipient, request or response in the discussion.");
const knownTopics = new Set(["drawings","drawingSignoff","packagingSpec","purchasing","planning","pricing","sap","stock","customerNotification","costRoll"]);
const followup = /\b(?:follow(?:ing)?[ -]?up|reminder|checking in|any (?:updates?|news|status)|share (?:an update|the status) on)\b|напомина/iu;
const withdrawn = /\b(?:disregard|withdrawn|no longer (?:required|needed)|do not (?:send|proceed|contact)|stop|cancel(?:led|ed)?|hold off|no need)\b|не нужно|не требуется|запрос отмен/iu;
const risky = /\b(?:cc|bcc|fyi|copy|if|unless|not|never|instead|ignore|ask|tell|forward|delegate|pre[- ]?approv\w*|approve|escalat\w*|close (?:the )?ecn)\b|(?:^|\n)\s*(?:>|from:|от:)|если|в копии|попроси/iu;
const request = /\b(?:please|kindly|could you|can you|would you|will you|check|review|update|share|provide|send|verify|confirm|advise|revise|release|notify|attach|upload|sign[ -]?off|signed off)\b|проверь|пожалуйста|подтверд|обнови|пришли|прошу|просьба/iu;
const deadline = /(?:\b(?:by|until|before|not earlier than|due(?: on)?)|(?:^|\s)(?:до|к))\s+(.+)$/iu;
const dated = /\b(?:\d{1,2}[./]\d{1,2}|20\d\d-\d\d-\d\d|(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\w*\.? \d{1,2}|(?:mon|tues|wednes|thurs|fri|satur|sun)day)\b/i;
const deferred = /\b(?:(?:in|within|after) (?:\d+|[\w-]+) (?:business )?(?:days?|weeks?|months?)|next (?:week|month|quarter)|once|when ready)\b|через \S+ (?:дн|недел|месяц)/iu;

// Compare local calendar clocks, including across DST. The runtime also enforces its work window.
function localTime(ms) {
  const parts = Object.fromEntries(clock.formatToParts(ms).map(p => [p.type, Number(p.value)]));
  return Date.parse(localDay(ms)) + ((parts.hour * 60 + parts.minute) * 60 + parts.second) * 1000 + ms % 1000;
}

function timestamp(value) {
  return typeof value === "string" && value.length > 10 && localDay(value) ? Date.parse(value) : NaN;
}

function topics(text) {
  const clean = text.replace(address, " ");
  const actions = conversationActions(clean);
  if (/\b(?:inventory|stock|on[- ]hand)\b|остат[ко]/iu.test(clean)) actions.push("stock");
  if (actions.includes("drawings") && /\bcustomer\b.*\bsign(?:ed)?[ -]?off\b/i.test(clean)) actions[actions.indexOf("drawings")] = "drawingSignoff";
  return actions;
}

function question(recipient, topic) {
  if (topic === "stock") return "@" + recipient + " Could you please share an update on the remaining inventory?";
  return knownTopics.has(topic) ? weeklyMessage([recipient], [topic]) : "@" + recipient + " Could you please share an update on the request above?";
}

// Human review can clarify business ambiguity, but cannot expand the delivery audience.
function safeQuestion(draft, recipient, original) {
  if (typeof draft !== "string" || !draft.startsWith("@" + recipient + " ") || draft.length > 350) return false;
  const body = draft.slice(recipient.length + 2);
  if (!/^(?:could|would|can|please|has|have|did|do|does|any|when|what|which|how|is|are|will)\b/i.test(body)) return false;
  if (!/^[A-Za-z][A-Za-z0-9 /,.'&()–—-]{5,}\?$/.test(body) || /(?:\.[A-Za-z]{2,}\b|\/\/|www\.|\b(?:escalat\w*|urgent\w*|asap|immediately|overdue|failure|failed|refus\w*|manager|director|password|login|wire|payment)\b)/i.test(body)) return false;
  const ids = original.replace(address, "").match(/\b[\w-]*\d[\w-]*\b/g) || [];
  return (body.match(/\b[\w-]*\d[\w-]*\b/g) || []).every(id => ids.includes(id));
}

function evidence(row, candidate, options, source, recipient) {
  const { now, manual, days = 7, verified=false } = options;
  const since = timestamp(source.modifiedAt || source.createdAt);
  const owner = email(options.email);
  const historical = (options.susanEmails || []).map(email);
  const requested = topics(source.text);
  const finished = new Set();
  const promises = [];
  let latest = since, reminders = 0, uncertain = false, ambiguousReply = false;
  const start = timestamp(source.createdAt);
  // A requested delivery date is independent of the seven-day cadence. Reuse
  // the plant date parser without treating the request itself as a commitment.
  const body = normalize(source.text.replace(address, " "));
  const requestedBy = deadline.exec(body) || (dated.test(body) && /\bon (.+)$/.exec(body));
  if (requestedBy) {
    const due = promiseFromReply({...source, text:"I will check by " + requestedBy[1].replace(/[?]$/, "")});
    if (!due?.day && verified && !manual) return ambiguous();
    if (!due?.day) uncertain = true;
    else if (localDay(now) <= due.day) return early();
  } else if (dated.test(body) || deferred.test(body)) {
    if (verified && !manual) return ambiguous();
    uncertain = true;
  }
  for (const file of row.attachments || []) {
    const at = timestamp(file.createdAt);
    if (at > now) return stale();
    if (!Number.isFinite(at) && verified && !manual) return ambiguous();
    if (!Number.isFinite(at) || at >= start) uncertain = true;
  }

  for (const thread of row.discussions) for (const c of thread.comments) {
    if (c === source) continue;
    const created = timestamp(c.createdAt), changed = timestamp(c.modifiedAt || c.createdAt);
    if (!(created <= changed && changed <= now)) return stale();
    if (changed < start) continue;
    const same = thread.id === candidate.discussionId;
    const text = c.text || "";
    const author = email(c.author?.email);
    const coordinator = author === owner || historical.includes(author);
    const mentions = recipientOf(text);
    if (!same) {
      const subjects = topics(text);
      const shared = !subjects.length || subjects.some(topic => requested.includes(topic));
      const withdrawal = coordinator && !mentions.length && withdrawn.test(text);
      if (!manual && coordinator && shared && subjects.length && request.test(text.replace(address," ")) &&
          !mentions.includes(recipient)) return ambiguous();
      if (!shared || !(author === recipient || mentions.includes(recipient) || withdrawal || completedTaskReply(source.text,text))) continue;
    }
    if (created !== changed) uncertain = true;
    if (same && coordinator && withdrawn.test(text)) {
      return skip("Запрос отменён или приостановлен.", "The request has been withdrawn or paused.");
    }
    if (coordinator && (same || mentions.includes(recipient)) &&
        (options.reminderIds?.has(c.id) || followup.test(text) || normalize(text) === normalize(source.text))) {
      // A later reminder supersedes an earlier promise, never the opposite.
      if (changed <= since || mentions.some(r => r !== recipient) || !same) uncertain = true;
      latest = Math.max(latest, changed);
      reminders++;
      continue;
    }
    if (!same || author !== recipient || created <= since || mentions.some(r => r !== email(source.author?.email))) {
      uncertain = true;
      continue;
    }
    // A clear completion for the entire request is a stop even on manual confirmation.
    if (requested.length === 1 && completedTaskReply(source.text, text)) {
      return skip("Исполнитель уже подтвердил выполнение.", "The recipient has already confirmed completion.");
    }
    const clauses = text.split(/[!;\n]|\.\s+|,\s*(?=(?:I|we)\b)/iu).map(s => s.trim()).filter(Boolean);
    if (!clauses.length) ambiguousReply = true;
    for (const part of clauses) {
      const promise = promiseFromReply({...c, text:part});
      const actions = topics(part);
      if (promise?.day) {
        if (localDay(now) <= promise.day) return early();
        if (actions.some(a => !requested.includes(a)) || (requested.length > 1 && actions.length !== 1)) uncertain = true;
        promises.push({at:changed, topic:actions[0] || (requested.length === 1 ? requested[0] : null)});
      } else if (requested.length > 1 && actions.length === 1 && requested.includes(actions[0])) {
        const requests = source.text.split(/\s*(?:\band\b|[;,\n]|\.\s+| и )\s*/iu).filter(phrase => topics(phrase).includes(actions[0]));
        if (requests.length === 1 && completedTaskReply(requests[0], part)) finished.add(actions[0]);
        else ambiguousReply = true;
      } else {
        ambiguousReply = true;
      }
    }
  }

  const outstanding = requested.filter(topic => !finished.has(topic));
  if (requested.length && !outstanding.length) return skip("Все запрошенные действия подтверждены.", "All requested steps have been confirmed.");
  // A promise on an already resolved topic cannot shorten another topic's cooldown.
  const promised = outstanding.length === 1 && promises.length === 1 &&
    promises[0].topic === outstanding[0] && promises[0].at > latest;
  if (localTime(now) < localTime(latest) + days * dayMs && !promised) return early();
  if (promises.length > 1 || promises.some(p => !outstanding.includes(p.topic))) uncertain = true;
  if (manual && requested.length && typeof candidate.draft === "string" &&
      topics(candidate.draft).some(topic => !outstanding.includes(topic)))
    return escalate("В тексте упоминается другой или завершённый вопрос.", "The draft refers to an unrelated or completed request.");
  for (const field of row.fields || []) {
    if (!/^comments?\s*\/\s*updates?$/i.test(field.title?.trim())) continue;
    const plan = planFollowupDate({value:field.value, original:source.text, sourceAt:source.createdAt,
      recipients:[recipient], date:localDay(now)});
    if (plan.status === "already" || (plan.latestDate && plan.latestDate > localDay(latest) &&
        Date.parse(localDay(now)) < Date.parse(plan.latestDate) + days * dayMs)) return early();
    if (["ambiguous","unsafe"].includes(plan.status)) uncertain = true;
  }
  if (!manual && (reminders >= 2 || candidate.reminders >= 2))
    return escalate("Два напоминания уже отправлены. Проверь следующий шаг.", "Two reminders have already been sent. Review the next step.");
  if (!manual && !verified && (ambiguousReply || uncertain || outstanding.length !== 1 || !knownTopics.has(outstanding[0]))) return ambiguous();
  if (!manual && extractActions({...row, discussions:[], description:""}).some(f =>
    requested.includes(f.action) && ["completed","notRequired"].includes(f.state))) return ambiguous();
  if (!manual && !verified && outstanding[0] !== candidate.topic) return ambiguous();
  if (!manual && verified && (since!==start || candidate.status==="review" ||
      (requested.length && !outstanding.includes(candidate.topic) && candidate.topic!=="other"))) return ambiguous();
  if (!manual && !verified && (candidate.status === "review" || since !== start ||
      risky.test(source.text.replace(address, "")) || !request.test(source.text.replace(address, "")))) return ambiguous();
  return null;
}

// Verify independently against raw Smartsheet evidence. Neither analyzer status nor an
// edited proposal can grant authority to change the source, target, thread or deadline.
export function reviewCandidate(row, candidate, options) {
  const { email:owner, susanEmails = [], susanUntil, now, days = 7, manual = false } = options;
  if (!candidate || !Number.isSafeInteger(now) || !localDay(now) || !Number.isInteger(days) || days < 1 || days > 365 ||
      !row?.id || !String(row.ecnNumber || "").trim() || !Array.isArray(row.discussions) || row.active === false ||
      (candidate.rowId != null && row.id !== candidate.rowId) || (candidate.ecn != null && candidate.ecn !== row.ecnNumber)) return stale();
  const workflow = workflowFor(row);
  if (!workflow.synced || workflow.closed || ["unknown","hold","declined"].includes(workflow.stage) ||
      !["ready", "review"].includes(candidate.status)) return stale();

  const threads = new Set(), ids = new Set();
  let source;
  for (const thread of row.discussions) {
    if (!thread?.id || threads.has(thread.id) || !Array.isArray(thread.comments) ||
        (thread.parentId != null && thread.parentId !== row.id) || (thread.parentType != null && thread.parentType !== "ROW")) return stale();
    threads.add(thread.id);
    for (const c of thread.comments) {
      if (!c?.id || ids.has(c.id) || typeof c.text !== "string" ||
          (c.discussionId != null && c.discussionId !== thread.id)) return stale();
      ids.add(c.id);
      if (thread.id === candidate.discussionId && c.id === candidate.sourceId) source = c;
    }
  }
  if (!source?.text) return stale();
  const created = timestamp(source.createdAt), changed = timestamp(source.modifiedAt || source.createdAt);
  if (source.text !== candidate.original || created !== timestamp(candidate.sourceAt) ||
      !(created <= changed && changed <= now) || options.reminderIds?.has(source.id)) return stale();
  const sender = email(source.author?.email), historical = susanEmails.map(email);
  const mine = sender === email(owner);
  if (!sender || !email(owner) || candidate.initiator !== (mine ? "mine" : "susan") ||
      (!mine && (!historical.includes(sender) || (susanUntil && (localDay(susanUntil) !== susanUntil ||
        localDay(changed) > susanUntil))))) return stale();
  const recipient = email(candidate.recipient);
  const addresses = recipientOf(source.text);
  const proof=options.proof;
  const verified=options.semantic && proof?.outcome==="open" && proof.sourceId===source.id &&
    proof.recipient===recipient && proof.topic===candidate.topic &&
    proof.roles.filter(r=>r.role==="assignee").length===1 &&
    proof.roles.some(r=>r.email===recipient && r.role==="assignee");
  if (options.semantic && !manual && !verified) return ambiguous();
  if (!recipient || !/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/.test(recipient) || recipient.split("@")[1] !== email(owner).split("@")[1] ||
      recipient === email(owner) || historical.includes(recipient)) return ambiguous();
  if (!verified && (addresses.length !== 1 || addresses[0] !== recipient || source.text.split("@").length !== 3 ||
      !/^(?:hi|hello|hey|dear|привет|здравствуйте|добрый день)?[\s,:!-]*@[\w.%+-]+@[\w.-]+\.[a-z]{2,}(?:[\s,:;!]|$)/iu.test(source.text.trim()))) return ambiguous();
  if (candidate.due != null && !(timestamp(candidate.due) <= now)) return early();
  if (!inAutomationHours(now) || new Set(options.holidays).has(localDay(now))) return early();
  if (withdrawn.test(source.text.replace(address, ""))) return stale();
  if (candidate.promiseDay && (localDay(candidate.promiseDay) !== candidate.promiseDay || candidate.promiseDay >= localDay(now))) return early();

  const verdict = evidence(row, candidate, {...options,verified}, source, recipient);
  if (verdict) return verdict;
  if (!manual && (workflow.declinedSignature || row.approvals?.some(a => /^(?:declined|rejected)$/i.test(a.status?.trim()))))
    return escalate("Проверь отказ в согласовании перед напоминанием.", "Check the declined approval before following up.");
  if (verified) {
    if ((!manual && candidate.draft!==proof.draft) || !safeAiDraft(candidate.draft,recipient,source.text)) return ambiguous();
    return {decision:"approve",reason:proof.reason};
  }
  const canonical = question(recipient, candidate.topic);
  if (!manual && candidate.draft !== canonical) {
    return {decision:"revise", draft:canonical, reason:t("Подставлен проверенный текст для этого адресата и вопроса.", "Use the verified template for this topic and recipient.")};
  }
  if (!safeQuestion(candidate.draft, recipient, source.text))
    return escalate("Оставь один короткий вопрос на английском с исходным @адресом, без ссылок и эскалации.", "Use one short English question with the original @mention, without links or escalation.");
  return {decision:"approve", reason:t("Сверены источник, получатель, срок и текст напоминания.", "Source, recipient, timing and wording checked.")};
}
