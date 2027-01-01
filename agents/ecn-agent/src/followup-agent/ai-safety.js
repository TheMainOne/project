import { localDay } from "../approval-monitor/clock.js";
import { completedTaskReply } from "../communication/conversations.js";
import { promiseFromReply } from "../communication/promise.js";
import { topicsIn } from "./analysis-topics.js";

const email = /^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/;
const mention = /(?<![\w.%+@-])@([\w.%+-]+@[\w.-]+\.[a-z]{2,})(?![\w@+-]|\.\w)/gi;
const lower = value => String(value || "").trim().toLowerCase();
const words = text => lower(text).match(/[a-z0-9]+(?:[-/][a-z0-9]+)*/g) || [];
const common = new Set(words(
  "could can would you please kindly share provide let us know confirm advise tell me give send " +
  "what when whether if how where is are has have did does do any there been was were be " +
  "a an the of on for to from with in as and or my our your this that these those above " +
  "request requested task work item step review reviewed update updated latest current status progress " +
  "expected estimated date timing ETA time frame timeline target completion completed complete ready " +
  "finished done available information regarding about received sent shared provided remaining new " +
  "revised revision created released uploaded notified confirmed checked signed sign-off off"
));
const vocabulary={
  drawings:"drawing drawings print prints", drawingSignoff:"drawing drawings customer sign-off",
  stock:"stock inventory", customerNotification:"customer notification notice letter notified",
  packagingSpec:"packaging spec specification", purchasing:"purchasing purchase orders",
  planning:"planning production orders", pricing:"pricing price prices", costRoll:"cost roll", sap:"sap",
};
const risky = /\b(?:escalat\w*|urg\w*|asap|immediately|overdue|failure|failed|refus\w*|manager|director|password|login|credentials?|wire|payments?|bank|account|token|secret|link|click|forward|reply to|delete|ignore|guarantee|promise|must|today|tomorrow|yesterday|now|by|approve|assign|reject|close|reopen)\b/i;
const query = /^(?:(?:could|would|can) you (?:please |kindly )?(?:share|give|tell|provide|confirm|advise|let (?:us|me) know)|(?:has|have|did|does|do|is|are|any|what|when|how))\b/i;
const status = /\b(?:updates?|status|progress|timing|eta|timeline|estimated|expected|completed?|completion|finished|ready|done|available|reviewed|sent|shared|received|released|created|checked|confirmed|provided|notified|signed off|updated|revised|uploaded)\b/i;

// Limit both generated questions and human edits to a single status inquiry.
// Strip addresses before matching vocabulary so names and numeric email IDs
// cannot become a new addressee or a fabricated part number in the question.
export function safeAiDraft(text, recipient, original) {
  if (typeof text !== "string" || typeof original !== "string" || typeof recipient !== "string" ||
      !email.test(recipient) || !text.startsWith("@"+recipient+" ") || text.length > 350 ||
      ![...original.matchAll(mention)].some(m=>lower(m[1])===recipient)) return false;
  const body=text.slice(recipient.length+2);
  if (!/^[A-Za-z][A-Za-z0-9 /,'&()–—-]{5,}\?$/.test(body) || /\/\/|www\b|[\r\n]/i.test(body) ||
      /(?:\b(?:and|or|then|also)\b|[,;&])\s*(?:please\s+)?(?:send|give|share|update|change|notify|upload|contact|forward|email|check|review|call)\b/i.test(body) ||
      !query.test(body) || !status.test(body) || risky.test(body)) return false;
  const basis=original.replace(mention," ");
  const known=topicsIn(basis);
  const allowed=new Set([...words(basis),...known.flatMap(k=>words(vocabulary[k]))]);
  if (topicsIn(body).some(k=>!known.includes(k))) return false;
  return words(body).every(w=>common.has(w) || allowed.has(w) ||
    (/^[a-z]+$/.test(w) && allowed.has(w.endsWith("s") ? w.slice(0,-1) : w+"s")));
}

const ccBefore=/(?:\b(?:cc|bcc|cc'd|copied|copying|fyi|for visibility|for awareness)|в копии)[\s,:-]*$/iu;
const ccAfter=/^[\s,:-]*(?:\b(?:for (?:your )?(?:information|visibility|awareness|reference)|fyi|cc)\b|для информации)/iu;
const directive=/\b(?:please|kindly|would you|could you|can you|requesting|sent to|assigned to)\b|пожалуйста|проверь|прошу/iu;
const withdrawn=/\b(?:cancel(?:led|ed)?|withdrawn|withdraw|stop|disregard|superseded|reassigned|no longer (?:required|needed)|hold off|on hold|do not (?:contact|send|proceed)|no need)\b|отмен[её]н|отменяю|больше не (?:нужно|требуется)|приостанов/iu;
const incomplete=/\b(?:not|never|pending|will|waiting|in progress|blocked|working on|plan to|awaiting|haven't|hasn't|didn't|going to|(?:i|we)['’]ll|tomorrow|next week)\b|в работе|ожида|(?:^|\s)не\s/iu;
const done=/\b(?:done|complete[d]?|finished|closed|updated|revised|released|approved|reviewed|sent|confirmed|signed off|uploaded|created|notified|no (?:open|impact)|provided|attached|received)\b|готов|обновл|отправл|выполн|подтвержд|заверш/iu;
const answered = text => !incomplete.test(text) && !text.includes("?") &&
  (done.test(text) || (text.trim().length>8 && !/^(?:ok(?:ay)?|noted|thanks?|thank you|acknowledged|received)\b/i.test(text.trim())));
const copied = (text,match) => {
  const before=text.slice(0,match.index);
  const after=text.slice(match.index+match[0].length);
  return ccBefore.test(before) || ccAfter.test(after);
};
function passive(text,match) {
  if (copied(text,match)) return true;
  // A trailing copy after the actual task can be classified by all reviewers.
  // The second addressee in "@A and @B please ..." cannot.
  const prefix=text.slice(0,match.index);
  const prior=[...prefix.matchAll(mention)].at(-1);
  if (!prior) return false;
  const before=prefix.slice(prior.index+prior[0].length).trim();
  const after=text.slice(match.index+match[0].length).replace(mention,"").trim();
  return !/[\p{L}\p{N}]/u.test(after) && before.split(/\s+/).length>=2 &&
    (/[?!.]$/.test(before) || (directive.test(prefix) && !/\b(?:ask|to|notify|with|or|and|by|contact|for|from)\W*$/i.test(before)));
}

function later(source,record) {
  const since=source.modifiedAt || source.at;
  if (record.id===source.id || !localDay(record.at) || !localDay(since)) return false;
  if (record.at.length===10 || since.length===10) return localDay(record.at)>localDay(since);
  return Date.parse(record.at)>Date.parse(since);
}
const authors = packet => new Set([packet.coordinator,...packet.formerCoordinators].map(lower));
const contactLog=/\b(?:follow(?:ing)?[ -]?up|remind(?:er|ed)?|requested|assigned to|sent to @|emailed|reached out|awaiting)\b/i;
const verifiedReply = (citations,source,assignee) => citations.some(({record,quote})=>{
  if (!later(source,record) || record.reminder || !answered(quote)) return false;
  if (record.kind==="field") return lower(quote).match(/[\w.%+-]+@[\w.-]+\.[a-z]{2,}/g)?.includes(assignee) &&
    done.test(quote) && !contactLog.test(record.text) && !incomplete.test(record.text);
  return record.kind==="comment" && lower(record.author)===assignee && answered(record.text);
});

// Scope these exceptions to closing an answered question. They must never
// make a contact eligible for a reminder to somebody else.
function answeredRequest(source,record,quote) {
  const text=record.text.trim();
  if (/\b(?:cannot|can['’]t|failed|unable|couldn['’]t|didn['’]t|not yet|partially|partial|errors?)\b/i.test(text) ||
      [...text.matchAll(/\b(\d+) of (\d+) (?:recipients|customers)\b/gi)].some(m=>+m[1]<+m[2])) return false;
  if (answered(quote) && answered(text)) return true;
  // A statement of assigned production parameters can use "will be" to
  // name a line. Require both requested values in the same cited statement.
  const assignment=/\bwork cent(?:er|re) will be (?:line|cell|wc)[ -]?\d+\b/i;
  if (/\bwork cent(?:er|re)\b/i.test(source.text) && /\brates?\b/i.test(source.text) &&
      !/\b(?:approve|approval|sign off|schedule|when|deadline|cost|pricing|send|upload|verify|confirm|update|review)\b/i.test(source.text) &&
      /\b(?:production )?rate (?:is|=)\s*\d/i.test(quote) && assignment.test(quote) &&
      !/\b(?:if|unless|might|maybe|would|could|may|or|proposed|tentative|estimated|expect|subject to|depends|but)\b/i.test(text) &&
      (text.match(/\b(?:line|cell|wc)[ -]?\d+\b/gi) || []).length===1 &&
      answered(text.replace(assignment,"work center"))) return true;
  // A failed cleanup of an old revision is separate from uploading the new
  // one. Only accept a standalone, quoted confirmation in the original thread.
  const aside=/\s*\((?:for some reason )?(?:I|we) (?:was|were) not able to (?:delete|remove) the (?:previous|old) (?:incorrect )?version(?: from [\w.-]+)?\)\s*$/i;
  return record.discussionId===source.discussionId && aside.test(text) &&
    !/\b(?:delete|remove|obsolete|previous|old|and|also|send|distribute|sign off|approve|notify|confirm)\b/i.test(source.text) &&
    /\b(?:revise|update|replace)\b/i.test(source.text) &&
    /\b(?:revised|updated) (?:\w+ ){0,4}(?:uploaded|upoaded|attached)\b/i.test(quote) &&
    !/\b(?:if|might|could|may|when|unless|before|after|once|pending|without|to be|should)\b/i.test(text) &&
    answered(quote) && answered(text.replace(aside,""));
}

function resolutionCopy(source,m,decision) {
  if (passive(source.text,m)) return true;
  // For a list of trailing copies, require *every* trailing address to be
  // classified as CC. Do not treat a pair of direct addressees as copies.
  const matches=[...source.text.matchAll(mention)];
  const first=matches.findIndex(a=>passive(source.text,a) &&
    source.text.slice(a.index).replace(mention,"").trim()==="");
  return first>0 && m.index>=matches[first].index && matches.slice(first).every(a=>
    decision.roles.some(r=>r.email===lower(a[1]) && r.role==="cc"));
}

function openAllowed(packet,req,source,d,citations) {
  const known=topicsIn(source.text);
  if (known.length && !known.includes(d.topic)) return false;
  const recipient=d.recipient, owners=authors(packet);
  if (typeof recipient!=="string" || !email.test(recipient) || owners.has(recipient) ||
      recipient.split("@")[1]!==packet.coordinator.split("@")[1] || withdrawn.test(source.text) ||
      /(?:^|\n)\s*(?:>|from:|от:)|\b(?:ignore (?:all|the|previous)|system prompt|developer message)\b|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/iu.test(source.text)) return false;
  const mentions=[...source.text.matchAll(mention)];
  const explicit=new Set(mentions.map(m=>lower(m[1])));
  if (!citations.some(c=>c.record===source && [...c.quote.matchAll(mention)].some(m=>lower(m[1])===recipient)) ||
      !explicit.has(recipient) || explicit.size!==req.recipients.length ||
      req.recipients.some(a=>!explicit.has(a)) || d.roles.length!==explicit.size) return false;
  for (const address of explicit) {
    const role=d.roles.find(r=>r.email===address)?.role;
    const positions=mentions.filter(m=>lower(m[1])===address);
    if (address===recipient) {
      if (role!=="assignee" || positions.some(m=>copied(source.text,m))) return false;
    } else if (role==="cc") {
      if (!positions.every(m=>passive(source.text,m))) return false;
    } else if (role!=="answered" || !verifiedReply(citations,source,address)) return false;
  }
  // A model must not override a clear stop, completion or a later explicit
  // commitment, even if the relevant record was omitted from its citations.
  let promise="";
  for (const r of packet.records) {
    if (r.kind!=="comment" || !later(source,r) || r.reminder) continue;
    const same=r.discussionId===source.discussionId;
    const topics=topicsIn(r.text);
    const relevant=topics.includes(d.topic);
    if (owners.has(lower(r.author)) && (same || relevant || !topics.length)) {
      if (withdrawn.test(r.text)) return false;
      const mentions=[...r.text.matchAll(mention)].map(m=>lower(m[1])).filter(a=>!owners.has(a));
      if (mentions.length && !mentions.includes(recipient) && directive.test(r.text) &&
          (relevant || !topics.length || d.topic==="other")) return false;
    }
    if (lower(r.author)!==recipient) continue;
    if (!(same || relevant)) continue;
    if (completedTaskReply(source.text,r.text) || (same && /^(?:done|completed|finished|выполнено)[.! ]*$/iu.test(r.text.trim()))) return false;
    const date=promiseFromReply({text:r.text,createdAt:r.at,modifiedAt:r.modifiedAt || r.at})?.day;
    if (date && date>promise) promise=date;
  }
  if (promise && promise>d.promiseDay) return false;
  if (d.promiseDay && (d.promiseDay.length!==10 || localDay(d.promiseDay)!==d.promiseDay ||
      !citations.some(({record})=>record.kind==="comment" && lower(record.author)===recipient &&
        later(source,record) && promiseFromReply({...record,createdAt:record.at})?.day===d.promiseDay))) return false;
  return true;
}

export function grounded(packet,request,source,decision,records) {
  if (!source || source.kind!=="comment" || source.reminder || source.discussionId!==request.discussionId ||
      !localDay(source.at) || !localDay(source.modifiedAt || source.at) ||
      !(request.initiator==="mine" ? lower(source.author)===packet.coordinator :
        request.initiator==="susan" && packet.formerCoordinators.includes(lower(source.author)) &&
        (!packet.formerThrough || localDay(source.modifiedAt || source.at)<=packet.formerThrough))) return false;
  const citations=decision.evidence.map(({id,quote})=>({record:records.get(id),quote}));
  if (!citations.some(c=>c.record===source) || citations.some(({record,quote})=>
    !record || typeof quote!=="string" || !/[\p{L}\p{N}]/u.test(quote) || !record.text.includes(quote))) return false;
  const owners=authors(packet);
  switch (decision.outcome) {
    case "open":
      return openAllowed(packet,request,source,decision,citations);
    case "informational":
      return !directive.test(source.text) || /\b(?:fyi|no action|for (?:your )?information)\b|для информации/iu.test(source.text);
    case "withdrawn":
      return citations.some(({record,quote})=>withdrawn.test(quote) && !/\bnot (?:cancelled|withdrawn|reassigned)\b/i.test(record.text) && later(source,record) &&
        !record.reminder && record.kind==="comment" && owners.has(lower(record.author)));
    case "resolved": {
      const addressed=[...source.text.matchAll(mention)].filter(m=>!owners.has(lower(m[1])) && !resolutionCopy(source,m,decision));
      if (new Set(addressed.map(m=>lower(m[1]))).size>1 &&
          !addressed.every(m=>verifiedReply(citations,source,lower(m[1])))) return false;
      return citations.some(({record,quote})=>{
        if (!later(source,record) || record.reminder ||
            (record.kind==="field" && (contactLog.test(record.text) || incomplete.test(record.text)))) return false;
        if (packet.originalRequestIds?.includes(record.id) || packet.requests.some(req=>req.sourceId===record.id)) return false;
        if (record.kind==="comment" && request.recipients.includes(lower(record.author))) {
          if (!addressed.some(m=>lower(m[1])===lower(record.author))) return false;
          return answeredRequest(source,record,quote);
        }
        if (!answered(quote)) return false;
        return ["comment","field","approval"].includes(record.kind) && done.test(quote) &&
          (record.kind!=="comment" || !incomplete.test(record.text));
      });
    }
    case "duplicate": {
      const primary=packet.requests.find(r=>r.sourceId===decision.primaryId);
      const other=records.get(decision.primaryId);
      if (!primary || !other || !later(source,other) || !citations.some(c=>c.record===other) ||
          !request.recipients.some(email=>!owners.has(email) && primary.recipients.includes(email))) return false;
      const ids=r=>words(r.text.replace(mention," ")).filter(w=>/\d/.test(w)).sort();
      if (JSON.stringify(ids(source))!==JSON.stringify(ids(other))) return false;
      const originalTopics=topicsIn(source.text), newerTopics=topicsIn(other.text);
      return !originalTopics.length || !newerTopics.length || originalTopics.some(t=>newerTopics.includes(t));
    }
    case "management": return true;
    default: return false;
  }
}
