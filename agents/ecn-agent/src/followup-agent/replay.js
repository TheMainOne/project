import { localDay } from "../approval-monitor/clock.js";
import { analyzeRow } from "./analysis.js";
import { reviewCandidate } from "./reviewer.js";

const day = 86_400_000;
const hour = 3_600_000;
const ny = new Intl.DateTimeFormat("en-US", {timeZone:"America/New_York", hour:"2-digit", hourCycle:"h23"});
const email = value => String(value || "").toLowerCase().trim();
const created = event => Date.parse(event.createdAt);
const edited = event => Date.parse(event.modifiedAt || event.createdAt);

// Simulate the first ordinary reminder window. Model no remembered approvals or
// future deadlines: only the conversation prefix can establish those.
function checkpoint(source, days, holidays) {
  const at = edited(source);
  let calendar = Date.parse(localDay(at)) + days * day;
  let time = Math.max(8 * hour, Number(ny.format(at)) * hour + at % hour);
  if (time >= 18 * hour) { calendar += day; time = 8 * hour; }
  while ([0,6].includes(new Date(calendar).getUTCDay()) || holidays.has(new Date(calendar).toISOString().slice(0,10))) {
    calendar += day;
    time = 8 * hour;
  }
  // Noon UTC always has the same NY offset as the business window, even after DST changes.
  return calendar + time + (12 - Number(ny.format(calendar + 12 * hour))) * hour;
}

// This is a communications-only replay. Smartsheet does not retain historical
// row fields in this snapshot. Use a synthetic active context, never today's
// status, approvals, checklist, notes, attachment contents or dispatch ledger.
function historicalRow(row, at) {
  const discussions = [];
  for (const thread of row.discussions) {
    const comments = [];
    for (const comment of thread.comments) {
      if (created(comment) > at) continue;
      // A later edit erased the text available back then. Omit this sample.
      if (!(edited(comment) <= at && created(comment) <= edited(comment))) return null;
      const {id, text, createdAt, modifiedAt} = comment;
      comments.push({id, text, createdAt, modifiedAt, discussionId:thread.id, author:{email:comment.author?.email}});
    }
    if (comments.length) discussions.push({id:thread.id, comments});
  }
  const attachments = [];
  for (const file of row.attachments || []) {
    if (!localDay(file.createdAt)) return null;
    if (created(file) <= at) attachments.push({id:file.id, createdAt:file.createdAt});
  }
  return {id:row.id, ecnNumber:"REPLAY", status:"Approved", fields:[], approvals:[],
    discussions, attachments, commentsLoaded:true, attachmentsLoaded:true, modifiedAt:new Date(at).toISOString()};
}

// A later message is a descriptive signal only. It neither proves the
// proposed nudge was correct nor grants any permission for future delivery.
export function replayHistory(rows, options) {
  const {email:owner, susanEmails=[], susanUntil="", now, days=7} = options;
  const initiators = new Set([owner, ...susanEmails].map(email).filter(Boolean));
  const holidays = new Set(options.holidays);
  const result = {sampled:0, approved:0, held:0, answeredLater:0, omitted:0, limited:false};
  if (!Number.isSafeInteger(now) || !localDay(now) || !Number.isInteger(days) || days < 1 || days > 365) return result;
  let attempts = 0, scanned = 0, comparisons = 0;
  for (const row of rows) {
    if (++scanned > 500) { result.limited = true; break; }
    if (!Array.isArray(row.discussions)) continue;
    const size = row.discussions.reduce((n, d) => n + (d.comments?.length || 0), 0);
    if (size > 250 || row.attachments?.length > 250) { result.limited = true; continue; }
    const checkpoints = new Map();
    for (const thread of row.discussions) for (const source of thread.comments || []) {
      if (!initiators.has(email(source.author?.email)) || !localDay(edited(source))) continue;
      const at = checkpoint(source, days, holidays);
      if (at > now) continue;
      if (++attempts > 200 || result.sampled >= 100) { result.limited = true; return result; }
      if (!checkpoints.has(at)) {
        const prefix = historicalRow(row, at);
        const context = {email:owner, susanEmails, susanUntil, days, now:at, holidays, manual:false};
        // The analyzer may compare each request with every subsequent reply.
        // Bound CPU work even for a long row with many distinct checkpoint times.
        const messages = prefix?.discussions.reduce((n,d) => n + d.comments.length, 0) || 0;
        comparisons += messages * messages;
        if (comparisons > 250_000) { result.limited = true; return result; }
        checkpoints.set(at, {prefix, context, candidates: prefix ? analyzeRow(prefix, context) : []});
      }
      const {prefix, context, candidates} = checkpoints.get(at);
      if (!prefix) { result.omitted++; continue; }
      const candidate = candidates.find(entry =>
        entry.sourceId === source.id && entry.discussionId === thread.id);
      if (!candidate) continue;
      result.sampled++;
      if (candidate.status !== "ready" || reviewCandidate(prefix, candidate, context).decision !== "approve") {
        result.held++;
        continue;
      }
      result.approved++;
      if (thread.comments.some(c => email(c.author?.email) === candidate.recipient &&
          created(c) > at && created(c) <= Math.min(now, at + 7 * day))) result.answeredLater++;
    }
  }
  return result;
}
