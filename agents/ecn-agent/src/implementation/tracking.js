import { localDay, workingDays } from "../approval-monitor/clock.js";
import { extractActions } from "./extract.js";

// Same calendar as Approval Monitoring. The start day is zero. Search calendar
// dates, not elapsed hours, so DST changes cannot move a deadline by a day.
export function businessDue(since,days,timeZone,holidays=[]) {
  const day=localDay(since,timeZone);
  if (!day || !Number.isInteger(days) || days<0 || days>3660 ||
      workingDays(day,day,timeZone,holidays)===null) return null;
  const start=Date.parse(day+"T00:00:00Z");
  const date=n=>new Date(start+n*86400000).toISOString().slice(0,10);
  let lo=0,hi=Math.ceil((days+holidays.length)/5)*7;
  while (lo<hi) {
    const mid=Math.floor((hi+lo)/2);
    const count=workingDays(day,date(mid),timeZone,holidays);
    if (count===null) return null;
    if (count>=days) hi=mid;
    else lo=mid+1;
  }
  return date(lo);
}

const clean=s=>String(s ?? "").trim().toLowerCase();
const datePrefix=/^\s*(?:(\d{4}-\d{2}-\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))\b\s*[-–—:]?\s*/;
const update=/^comments?\s*\/\s*updates?$/i;
const reminder=/\b(?:reminder|follow[ -]?up|following up|checking in|update on|status of|copy of|please confirm)\b|напомин|напомн/iu;
const future=/\b(?:not|never|no|wasn't|hasn't|will|would|should|must|need\w*|to be|to get|can be|may be|could be|if|unless|once|whether)\b|не (?:был|отправ|направ)|нужно|необходимо|будет|буду|если/iu;
const past=/\b(?:sent|forwarded|submitted|assigned|emailed|has been requested|was requested)\b|(?:отправ|направ)(?:ил[аи]?|лен[аоы]?)(?!\p{L})/iu;
const unsent=/(?:\bnot|\bnever|n['’]t)\s+(?:yet\s+)?(?:been\s+)?(?:sent|forwarded|submitted|assigned)\b|не (?:бы\p{L}* )?(?:отправ|направ)/iu;
const request=/^(?:(?:can|could|would) you )?(?:(?:please|kindly) )?(?:review|provide|perform|complete|check|update|create|notify|prepare|run|verify)\b|^(?:просьба|прошу|пожалуйста|проверьте|обновите)/iu;
const address=/(?<![\w.%+@-])@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi;
const validEmail=/^[\w.+%-]+@[\w-]+(?:\.[\w-]+)+$/;

// Only original notes and discussions have enough context for a recipient.
// Avoid assignment based on the requester, the pre-approval or an author.
function* sources(row) {
  for (const discussion of row.discussions || []) {
    for (const c of discussion.comments || []) {
      const value=c.createdAt;
      const at=localDay(value,"UTC") ? (value.length===10 ? value : new Date(value).toISOString()) : "";
      yield {source:"discussion",at,text:c.text || "",author:clean(c.author?.email),
        discussionId:String(discussion.id ?? c.discussionId ?? ""),commentId:String(c.id ?? "")};
    }
  }
  const notes=(row.fields || []).filter(f=>update.test(String(f.title).trim())).map(f=>f.value);
  for (const value of [...notes,...(row.notes || [])]) {
    let at="";
    for (const line of String(value ?? "").split(/\r?\n/)) {
      const match=datePrefix.exec(line);
      if (match) {
        const [,iso,m,d,y]=match;
        at=iso || [y.padStart(4,"20"),m.padStart(2,"0"),d.padStart(2,"0")].join("-");
      } else if (/^\s*\d{1,2}\/\d{1,2}\b/.test(line)) at="";
      yield {source:"note",at,text:line.slice(match?.[0].length || 0)};
    }
  }
}

// The archive extractor redacts addresses. Recover them only from the exact
// source sentence of the active ECN, matching both the date and the excerpt.
function* matching(row,event) {
  for (const origin of sources(row)) {
    if (origin.source!==event.source || origin.at!==event.at) continue;
    for (const sentence of origin.text.split(/(?<=[.!?])\s+|[;\r\n]/)) {
      const text=sentence.normalize("NFKC").trim();
      if (!text) continue;
      const facts=extractActions({ecnNumber:row.ecnNumber,discussions:[{comments:[{text}]}]});
      if (!facts.some(e=>e.action===event.action && e.state===event.state && e.quote===event.quote)) continue;
      yield {...origin,text,shared:facts.some(e=>e.action!==event.action)};
    }
  }
}

function recipient(origin,event,ownEmail) {
  const {text,shared,author}=origin;
  const found=[...text.matchAll(address)];
  if (!found.length) return {};
  if (shared || found.length!==1 || /\b(?:cc|bcc|fyi|copy|copied)\b|https?:\/\//i.test(text))
    return {ambiguous:true};
  const email=clean(found[0][0].replace(/^@/,""));
  if (!validEmail.test(email) || email.length>254 || email===ownEmail || email===author)
    return {ambiguous:true};
  const before=clean(text.slice(0,found[0].index)).replace(/\s+/g," ");
  const tail=clean(text.slice(found[0].index+found[0][0].length)).replace(/\s+/g," ");
  const after=tail.replace(/^[,:\s–—-]+/,"");
  const quote=clean(event.quote);
  if (/\b(?:sent|forwarded|submitted|assigned|emailed) (?:for (?:purchase|purchasing|planning|pricing) review )?(?:to|for review by)$|(?:отправ|направ)(?:ил[аи]?|лен[аоы]?)$/iu.test(before)) {
    // Ensure the addressee falls inside this particular request, not in
    // an adjacent clause about a different task in the same sentence.
    const redacted=before+" "+tail;
    const start=redacted.indexOf(quote);
    if (start>=0 && start<=before.length && start+quote.length>=before.length &&
        start===redacted.lastIndexOf(quote)) return {email};
  }
  const direct=event.source==="discussion" && found[0][0].startsWith("@") &&
    /^(?:hi|hello|dear|hey|добрый день|здравствуйте)?[,\s]*$/iu.test(before) &&
    after.startsWith(quote.replace(/^[,:\s–—-]+/,"")) && request.test(after) &&
    !/\b(?:send|forward|assign|route|remind|ask|sent|forwarded|assigned)\b/i.test(after);
  return direct ? {email,direct} : {ambiguous:true};
}

function candidate(row,event,ownEmail) {
  const quote=(event.quote || "").replace(/^[,:\s–—-]+/,"");
  if (event.state!=="requested" || reminder.test(quote) || future.test(quote.replace(/^(?:could|would) you /i,""))) return;
  const dispatched=past.test(quote) && !quote.includes("?") &&
    !/\b(?:please|kindly|have this|can you|could you|to have|to get)\b/i.test(quote);
  const origins=[...matching(row,event)];
  const targets=origins.map(o=>recipient(o,event,ownEmail));
  const direct=targets.some(t=>t.direct);
  if (!dispatched && !direct) return;
  const emails=new Set(targets.map(t=>t.email).filter(Boolean));
  const ambiguous=emails.size>1 || targets.some(t=>t.ambiguous);
  const source=origins.length===1 ? origins[0] : null;
  return {event,ambiguous,email:ambiguous ? "" : [...emails][0] || "",
    discussionId:source?.discussionId || "",commentId:source?.commentId || ""};
}

// Day-only log entries cannot establish an order within a day.
function after(at,other,zone) {
  const day=localDay(at,zone), before=localDay(other,zone);
  if (!day || !before) return false;
  return day>before || (day===before && String(at).length>10 && String(other).length>10 &&
    new Date(at).valueOf()>new Date(other).valueOf());
}

// A reply may resolve the issue without naming the department. Hold the
// reminder for human review, without marking the step complete.
function replied(row,requests,email,now,zone) {
  if (!email) return false;
  return requests.some(r=>r.discussionId && (row.discussions || []).some(thread=>
    String(thread.id)===r.discussionId && thread.comments?.some(c=>
      clean(c.author?.email)===email && String(c.id)!==r.commentId && String(c.text || "").trim() &&
      after(c.createdAt,r.event.at,zone) && !after(c.createdAt,now,zone))));
}

// A requested action is not necessarily a dispatched request. Deadline
// calculation for steps without a reliable send date belongs to the caller.
export function trackImplementation(row,step,{now=Date.now(),timeZone,holidays=[],thresholds=[3,5,10],
    since=null,ownEmail="",assignedEmail=""}={}) {
  const empty={sent:false,since:null,sinceSource:"unknown",days:null,level:0,email:"",emailSource:"unknown",
    ambiguous:["unclear","conflict"].includes(step.state) || step.action==="purchasingPlanning",
    discussionId:"",commentId:"",quote:""};
  if (empty.ambiguous || !["requested","pending"].includes(step.state) || step.manual) return empty;
  const today=localDay(now,timeZone), created=localDay(row.createdAt,timeZone);
  const floor=since && localDay(since,timeZone);
  if (!today || (since && !floor)) return empty;
  const candidates=[],denials=[];
  for (const event of step.evidence || []) {
    if (event.action!==step.action || !["discussion","note"].includes(event.source)) continue;
    const day=localDay(event.at,timeZone);
    if (event.at && (!day || day>today || (created && day<created))) continue;
    if (event.at?.length>10 && (after(event.at,now,timeZone) || after(row.createdAt,event.at,timeZone))) continue;
    if (floor && (!day || day<floor || (day===floor && String(since).length>10 &&
        (event.at.length===10 || Date.parse(event.at)<new Date(since).valueOf())))) continue;
    if (unsent.test(event.quote)) {denials.push(event.at);continue;}
    const item=candidate(row,event,clean(ownEmail));
    if (item) candidates.push({...item,day});
  }
  if (!candidates.length) return empty;
  const requests=candidates.filter(item=>denials.every(at=>after(item.event.at,at,timeZone)));
  if (!requests.length) return {...empty,ambiguous:true};
  // Repeated requests and reminders must not reset the clock. Conflicting
  // assignees require a manual choice instead of selecting the latest name.
  requests.sort((a,b)=>(a.day || "9999-12-31").localeCompare(b.day || "9999-12-31") ||
    (a.event.at || "").localeCompare(b.event.at || ""));
  const first=requests[0];
  const emails=new Set(requests.map(r=>r.email).filter(Boolean));
  const replyPending=replied(row,requests,clean(assignedEmail) || [...emails][0],now,timeZone);
  const ambiguous=emails.size>1 || requests.some(r=>r.ambiguous) || replyPending;
  const contact=ambiguous ? null : requests.find(r=>r.email);
  const anchor=contact || first;
  const at=first.event.at || null;
  const days=at ? workingDays(at,now,timeZone,holidays) : null;
  return {sent:true,since:at,sinceSource:at ? first.event.source : "unknown",days,
    level:days===null ? 0 : thresholds.filter(n=>days>=n).length,
    email:contact?.email || "",emailSource:contact?.event.source || "unknown",ambiguous,
    discussionId:anchor.discussionId,commentId:anchor.commentId,quote:first.event.quote,
    ...(replyPending ? {replyPending:true} : {})};
}
