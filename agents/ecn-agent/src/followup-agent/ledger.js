import { localDay } from "../approval-monitor/clock.js";
import { hash, mentions } from "../ai/followup-analysis.js";
import { operationKey } from "../communication/notification-history.js";
import { planFollowupDate, followupChoices } from "../communication/followup-dates.js";

export const stateKey = "jarvisFollowupAgent/v1";
export const sourceKey = (sheet, email, row, source) => hash([sheet, email, row, source]);
export const logFields = row => row.fields?.filter(f => /^comment\s*\/\s*updates$/i.test(f.title.trim())) || [];
const format = d => d.slice(5,7)+"/"+d.slice(8,10)+"/"+d.slice(2,4);

// Include attachment revisions and all discussions, not just row.modifiedAt.
// Presentation fields such as unread counts can change without changing the request.
export function evidence(row) {
  return hash([row.id,row.ecnNumber,row.status,row.modifiedAt,row.site,row.itemNumber,row.description,
    row.fields?.map(c=>[c.columnId,c.value]).sort(([a],[b])=>String(a).localeCompare(String(b))),
    row.approvals,row.discussions,row.attachments]);
}

// Preserve every existing character. A first entry is possible only with
// unambiguous text and an exact, single addressed request in the discussion.
export function logPlan(item,value,date) {
  if (typeof value !== "string") return {status:"unsafe"};
  // The log describes the original assignment, including copied colleagues.
  // It never supplies the recipients of a new message.
  const routed=item.proof?.outcome==="open" && item.proof.recipient===item.recipient;
  const recipients=routed ? [...new Set(mentions(item.original))] : [item.recipient];
  const input = {...item, value, recipients, date,confirmedRecipients:routed ? [item.recipient] : undefined};
  const plan = planFollowupDate(input);
  if (routed && !item.linked && ["missing","ambiguous"].includes(plan.status)) {
    // Link paraphrased entries only when a verified exact excerpt corroborates
    // one same-day suggestion with an explicit email. Never link by name alone.
    const citations=item.proof.evidence.filter(e=>/^U\d+\.\d+$/.test(e.id) && e.quote.length>=24);
    const choices=followupChoices(input).filter(c=>c.recommended &&
      c.label.toLowerCase().includes(item.recipient) && citations.some(e=>c.label.includes(e.quote)));
    if (choices.length===1) {
      const linked=choices[0].id;
      return {...planFollowupDate({...input,linked}),linked};
    }
  }
  if (plan.status !== "missing" || item.linked) return plan;
  const original = routed ? item.original.trim().replace(/\s+/gu," ") : item.original.trim();
  const day = localDay(item.sourceAt);
  if (!day || day >= date || /[\r\n]/.test(original) || original.length > 850 ||
      !original.toLowerCase().includes("@"+item.recipient.toLowerCase()) ||
      value.toLowerCase().includes(item.recipient.toLowerCase())) return {status:"ambiguous"};
  const added = value + (value && !value.endsWith("\n") ? "\n" : "") + format(day)+" & "+format(date)+" - "+original;
  if (planFollowupDate({...input,value:added}).status !== "already") return {status:"unsafe"};
  return {status:"append",value:added,latestDate:day};
}

// Use the legacy key chain too. On the same dataset another process may have
// already reserved this exact send, including a send from before the upgrade.
export function nextReceipt(item,receipts,sheet,email) {
  const map=new Map(receipts.map(op=>[op.id,op]));
  let id=operationKey(sheet,item.rowId,item.discussionId,item.sourceId,email);
  let failures=0;
  while (map.has(id)) {
    const op=map.get(id);
    if (op.status==="sent") id=operationKey(id,"weekly");
    else if (op.status==="rejected" && !op.attempted && !op.day) {
      failures++;
      id=operationKey(id,"retry");
    } else return {id,blocked:true};
  }
  return {id,failures};
}

export function dailyUsage(receipts,at) {
  let used=0,sent=0;
  const today=localDay(at);
  const counts=new Map();
  for (const op of receipts) {
    if (localDay(op.at)!==today || op.status==="rejected") continue;
    used++;
    if (op.agent && op.status==="sent") sent++;
    for (const addr of new Set(op.recipientList)) counts.set(addr,(counts.get(addr)||0)+1);
  }
  return {counts,used,sent};
}
