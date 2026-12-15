import { t } from "../i18n.js";
import { commentEntries } from "../comments.js";
import { APPROVALS } from "../smartsheet.js";
import { localDay } from "./clock.js";

const clean = value => String(value ?? "").trim().toLowerCase();
const address = /(?<![\w.%+@-])@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi;
const updates = /^comments?\s*\/\s*updates?$/i;
const datedLine = /^\s*(?:(\d{4}-\d{2}-\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))\b\s*[-–—:]?\s*/;

// Only a date attached to an update can put it in the current approval cycle.
// Do not borrow the row's modified time or manufacture a time of day.
function fieldEntries(row) {
  const entries = [];
  for (const field of row.fields || []) {
    if (!updates.test(field.title.trim())) continue;
    let entry;
    for (const line of String(field.value ?? "").split(/\r?\n/)) {
      const match = datedLine.exec(line);
      if (match) {
        const [,iso,month,day,year] = match;
        const at = iso || [year.length===2 ? "20"+year : year,month.padStart(2,"0"),day.padStart(2,"0")].join("-");
        entry = {at,author:field.title,text:line.slice(match[0].length)};
        entries.push(entry);
      } else if (/^\s*\d{1,2}\/\d{1,2}\b/.test(line)) entry = undefined;
      else if (entry) entry.text += "\n"+line;
    }
  }
  return entries;
}

const departments = APPROVALS.map(([name])=> {
  const pattern = {
    "Production Auto-Pack":"production\\s+auto[ -]?pack",
    "Production":"production(?!\\s+auto[ -]?pack)",
    "Quality":"quality|qa",
    "Marketing & Project Management":"marketing(?: (?:&|and) project management)?",
  }[name] || name;
  const group = "\\b(?:"+pattern+")\\b";
  // "I need the bill of materials" does not address the Materials team.
  const target = new RegExp("(?:^|\\b(?:for|from|by)\\s+)"+group+"(?=\\s*[,!?:.\\-]|\\s*$)|"+
    group+"\\s+(?:team|approval|is|awaiting|waiting|needs|please)\\b","i");
  return {name,target};
});

function approvalRequest(text) {
  return /\b(?:your approval (?:is |has been )?(?:still )?(?:needed|required|pending|outstanding)|(?:pending|awaiting|waiting for|requesting) your approval|approval reminder)\b/i.test(text) ||
    /\b(?:please|kindly|can you|could you|would you)\s+(?:please\s+|kindly\s+)?(?:review(?: this ECN| ECN \d{8}-\d{2,})?\s+(?:and|&)\s+)?(?:approve|(?:give|provide|submit) (?:your )?approval)\b/i.test(text) ||
    /\b(?:reminder|follow(?:ing)?[ -]?up)\b[^.!?\n]{0,60}\b(?:approve|approval|approvals)\b/i.test(text) ||
    /(?:напоминаю о согласовании|просьба согласовать|пожалуйста,? согласуйте|жду вашего согласования)/iu.test(text);
}

function delayReason(text) {
  if (/\b(?:no longer (?:waiting|blocked|need)|nothing (?:is )?missing|already approved|no (?:more )?(?:questions|issues)|no need|do(?: not|n't) need)\b/i.test(text)) return "";
  if (/\b(?:out of (?:the )?office|on (?:leave|vacation))\b/i.test(text))
    return t("Возможная причина задержки — отсутствие сотрудника.","The approver may be out of the office.");
  if (/\b(?:awaiting|waiting (?:for|on))\s+(?!(?:your |the )?approval\b)|\b(?:on hold|blocked|missing|unable to approve|can(?:not|'t) approve|delayed (?:by|due to))\b/i.test(text) ||
      /(?:не могу согласовать|жду (?:ответ|черт[её]ж|данны|информац))/iu.test(text))
    return t("Возможная причина задержки — ожидание данных или другое препятствие.","Missing information or another issue may be holding up approval.");
  if (/\b(?:clarif(?:y|ication)|before I can approve|need more information)\b/i.test(text) ||
      /(?:уточните|нуж(?:ен|на|ны) (?:черт[её]ж|данные|информация|спецификация))/iu.test(text) ||
      (/\b(?:need|require|please (?:send|provide|confirm|share|attach|check|specify)|can you|could you|would you|what|which|where|how)\b/i.test(text) &&
       /\b(?:drawings?|spec(?:ification)?s?|prints?|revision|versions?|details?|materials?|documentation|attachments?|data|information|BOM|artwork|dimensions?|prices?|cost|samples?|labels?|files?)\b/i.test(text)))
    return t("Возможная причина задержки — нужны уточнения или документы.","The approver may need clarification or additional documents.");
  return "";
}

function inspect(entry, email, department, ownerEmail) {
  const text = entry.text.trim();
  if (!text) return;
  const fromApprover = Boolean(email && entry.from===email);
  const addresses = new Set((text.match(address) || []).map(m=>clean(m.replace(/^@/,""))));
  const body = text.replace(address,"").trim();
  const named = departments.filter(d=>d.target.test(body));
  const forGroup = named.some(d=>d.name===department);
  const directed = addresses.size===1 && addresses.has(email);
  // A contact can sign for more than one department. Never count a request
  // naming a different department against that contact's other assignments.
  if (named.length && !forGroup) return;
  if (addresses.size && !directed && !(fromApprover && addresses.has(ownerEmail))) return;
  if (!fromApprover && !directed && !forGroup) return;
  const reminder = !fromApprover && (directed || (!addresses.size && named.length===1)) && approvalRequest(body);
  const reason = reminder ? "" : delayReason(body);
  if (!reminder && !reason && !/\b(?:approve|approved|approval|declined|ECN)\b/i.test(body)) return;
  return {...entry,text,reason,reminder,reply:fromApprover && Boolean(reason)};
}

export function approvalComments(row, {email,department,since,ownerEmail,timeZone="America/New_York"}) {
  const start = localDay(since,timeZone);
  const empty = {comments:[],lastReminderAt:null,replyPending:false};
  if (!start) return empty;
  const entries = commentEntries(row).map(c=>({
    from:clean(c.author?.email),author:c.author?.name || c.author?.email || t("Комментарий","Comment"),
    at:c.createdAt,text:c.text || "",
  })).concat(fieldEntries(row));
  const relevant = [];
  for (const entry of entries) {
    const numbers = entry.text.match(/\b\d{8}-\d{2,}\b/g);
    if (numbers && row.ecnNumber && !numbers.includes(row.ecnNumber.trim())) continue;
    const day = localDay(entry.at,timeZone);
    if (!day || day<start) continue;
    const timed = entry.at.length>10;
    if (day===start && since.length>10 && (!timed || Date.parse(entry.at)<Date.parse(since))) continue;
    const result = inspect(entry,clean(email),department,clean(ownerEmail));
    if (result) relevant.push({...result,day,time:timed ? Date.parse(entry.at) : null});
  }
  relevant.sort((a,b)=>b.day.localeCompare(a.day) || b.time-a.time);
  const reminder = relevant.find(c=>c.reminder);
  const reply = relevant.find(c=>c.reply && (!reminder || c.day>reminder.day ||
    (c.day===reminder.day && reminder.time!==null && c.time>reminder.time)));
  // Keep the evidence for a blocked reminder visible even on busy rows.
  const visible = relevant.filter((c,i)=>i<5 || c===reminder || c===reply);
  return {comments:visible.map(({author,text,at,reason})=>({author,text,at,reason})),
    lastReminderAt:reminder?.at || null,replyPending:Boolean(reply)};
}
