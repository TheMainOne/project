import { hash, mentions } from "../ai/followup-analysis.js";
import { commentVerification } from "../smartsheet-write.js";
import { planFollowupDate } from "./followup-dates.js";

// Use the same stable ID for scheduling, deduplication and tracing old receipts.
export function operationKey(...parts) {
  const h = hash(parts);
  return [h.slice(0,8), h.slice(8,12), "4"+h.slice(13,16), "8"+h.slice(17,20), h.slice(20,32)].join("-");
}

const questions={
  drawings:"Could you please share an update on the drawings?",
  drawingSignoff:"Has the customer signed off on the drawings?",
  packagingSpec:"Could you please share an update on the packaging specification?",
  purchasing:"Could you please share the status of the Purchasing review?",
  planning:"Could you please share the status of the Planning review?",
  pricing:"Could you please share an update on pricing?",
  customerNotification:"Could you please share an update on the customer notification?",
  sap:"Could you please share an update on the SAP work?",
  costRoll:"Could you please share an update on the cost roll?",
  purchasingPlanning:"Could you please share the status of the Planning and Purchasing reviews?",
};

export function weeklyMessage(recipients,templates=[]) {
  if (!recipients.length) return "";
  if (templates.length===recipients.length && templates.some(key=>Object.hasOwn(questions,key))) {
    return recipients.map((email,i)=>"@"+email+" "+(Object.hasOwn(questions,templates[i])
      ? questions[templates[i]] : "Could you please share an update on my request above?")).join("\n");
  }
  return recipients.map(email=>"@"+email).join(" ")+" Just following up on my request above. Could you please share an update?";
}

function recipientsOf(text) {
  return [...new Set(mentions(text))];
}

// The journal already stores a digest of the posted body. Keep references for
// the history view without duplicating discussion contents or attached files.
export function notificationMetadata(row,input,{sourceId,linked,weeklyDay,templates,confirmedRecipients}) {
  const meta={ecn:row.ecnNumber || "",recipients:recipientsOf(input.text)};
  if (weeklyDay) meta.weekly=true;
  if (weeklyDay && templates?.length) meta.templates=templates;
  if (weeklyDay && confirmedRecipients?.length) meta.confirmedRecipients=confirmedRecipients;
  const thread=row.discussions?.find(t=>t.id===input.discussionId);
  const source=sourceId && thread?.comments?.find(c=>c.id===sourceId);
  if (source) {
    meta.sourceId=source.id;
    meta.sourceHash=hash([source.createdAt,source.text]);
    if (linked) meta.linked=linked;
  }
  return meta;
}

// Pre-upgrade follow-up receipts contain a thread but no source ID. Recover
// it only through an exact operation-key chain, never by text or proximity.
function sourceIndex(sheetId,row,thread,operations) {
  const index=new Map();
  for (const comment of thread.comments) {
    const owner=comment.author?.email?.trim().toLowerCase();
    if (!owner) continue;
    let id=operationKey(sheetId,row.id,thread.id,comment.id,owner);
    while (operations.has(id) && !index.has(id)) {
      const op=operations.get(id);
      if (op.rowId!==row.id || op.followup?.threadId!==thread.id) break;
      if (Date.parse(comment.modifiedAt || comment.createdAt)<=Date.parse(op.createdAt)) index.set(id,comment);
      if (op.status==="sent") id=operationKey(id,"weekly");
      else if (op.status==="rejected" && !op.weeklyDay) id=operationKey(id,"retry");
      else break;
    }
  }
  return index;
}

function logged(op,row,source) {
  if (!op.weeklyDay || op.status!=="sent") return null;
  const proof=op.notification?.dateLogged;
  if (proof===true) return true;
  const logs=row?.fields?.filter(f=>/^comment\s*\/\s*updates$/i.test(f.title.trim()));
  if (source && logs?.length===1) {
    const plan=planFollowupDate({value:logs[0].value,original:source.text,sourceAt:source.createdAt,
      recipients:recipientsOf(source.text),confirmedRecipients:op.notification?.confirmedRecipients,
      date:op.weeklyDay,linked:op.notification?.linked});
    if (plan.status==="already") return true;
    if (plan.status==="append") return false;
  }
  return proof===false ? false : null;
}

function timestamp(...values) {
  for (const value of values) {
    if (typeof value==="string" && Number.isFinite(Date.parse(value))) return new Date(value).toISOString();
  }
  return "";
}

export function notificationEntries(sheetId,operations,store) {
  const byId=new Map(operations.map(op=>[op.id,op]));
  const rows=new Map(),sources=new Map();
  const entries=[];
  for (const op of operations) {
    const meta=op.notification;
    const kind=op.approvalReminder ? "approval" : meta?.agent ? "followup" : op.weeklyDay || meta?.weekly ? "weekly" : "followup";
    if (!rows.has(op.rowId)) rows.set(op.rowId,store.row(op.rowId));
    const current=rows.get(op.rowId);
    const row=current?.id===op.rowId && (!meta?.ecn || meta.ecn===current.ecnNumber) ? current : null;
    const discussionId=op.followup?.threadId || op.discussionId || null;
    const thread=row?.discussions?.find(t=>t.id===discussionId);
    let source;
    if (thread && op.followup) {
      if (meta) {
        source=thread.comments.find(c=>c.id===meta.sourceId && hash([c.createdAt,c.text])===meta.sourceHash);
      } else {
        if (!sources.has(thread)) sources.set(thread,sourceIndex(sheetId,row,thread,byId));
        source=sources.get(thread).get(op.id);
      }
    }
    const confirmed=op.status==="sent" && /^[1-9]\d*$/.test(op.commentId) &&
      /^[1-9]\d*$/.test(op.discussionId) && discussionId===op.discussionId;
    const status=confirmed ? "sent" : ["rejected","pending"].includes(op.status) ? op.status : "uncertain";
    const matches=text=>typeof text==="string" && commentVerification({text}).textHash===op.expected?.textHash;
    const comment=confirmed && thread?.comments.find(c=>c.id===op.commentId && matches(c.text));
    let text=comment?.text || "";
    if (!text && confirmed && kind==="weekly") {
      // Older receipts lack recipient metadata. The original request is a
      // candidate only: require a digest match on the entire sent message.
      const addresses=meta?.recipients || (source ? recipientsOf(source.text).sort() : []);
      const template=weeklyMessage(addresses,meta?.templates);
      if (addresses.length && matches(template)) text=template;
    }
    const recipients=text ? recipientsOf(text) : meta?.recipients || [];
    entries.push({id:op.id,rowId:op.rowId,ecn:meta?.ecn || row?.ecnNumber || "",discussionId,
      commentId:op.commentId || null,kind,status,at:timestamp(comment?.createdAt,op.deliveredAt,op.createdAt),
      recipients,text,sourceId:meta?.sourceId || source?.id || null,original:source?.text || "",
      department:op.approvalReminder?.department || "",error:op.error || "",
      dateLogged:confirmed ? logged(op,row,source) : null,automatic:op.followup?.automatic===true});
  }
  return entries.sort((a,b)=>b.at.localeCompare(a.at) || a.id.localeCompare(b.id));
}
