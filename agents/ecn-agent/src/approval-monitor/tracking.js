import { digest } from "../ai/knowledge.js";
import { localDay } from "./clock.js";

export const clean = value => String(value ?? "").trim().toLowerCase().replace(/\s+/g," ");
export const declinedRow = row => ["declined","declined - awaiting further action"].includes(clean(row.status));
export const monitoringRow = row => clean(row.status)==="sent for approvals" || declinedRow(row);

export function decision(approval) {
  if (approval.available===false) return "unknown";
  switch (clean(approval.status)) {
    case "submitted": case "pending": return "pending";
    case "approved": return "approved";
    case "declined": case "rejected": return "declined";
    default: return "unknown";
  }
}

export function trackedDepartments(row) {
  return (row.approvals || []).filter(a=>a.available===false || a.contacts?.length || clean(a.status));
}

const ownerKey=approval=>digest((approval.contacts || []).map(c=>clean(c.email) || clean(c.name)).sort());

// Persisted inside the same snapshot transaction as the ECN. A new round,
// reassignment or a return from a decision starts a fresh clock.
export function observeApprovals(rows, previous, observedAt, lastSyncAt, previousRow) {
  const result = {};
  for (const row of rows) {
    if (!monitoringRow(row)) continue;
    const old=previous?.[row.id];
    const same=old && old.number===row.ecnNumber && old.declined===declinedRow(row);
    const before = !same && previousRow?.(row.id);
    const first = !old && before && monitoringRow(before) && before.ecnNumber===row.ecnNumber &&
      declinedRow(before)===declinedRow(row);
    const cycle = same ? old.cycle : first ? lastSyncAt || observedAt : observedAt;
    const cutoff = same ? old.cutoff : first || !before ? null : lastSyncAt;
    const departments={};
    for (const approval of trackedDepartments(row)) {
      const owner=ownerKey(approval);
      const status=decision(approval);
      const priorApproval=first && trackedDepartments(before).find(a=>a.department===approval.department);
      const prior=same ? old.departments[approval.department] :
        priorApproval && {owner:ownerKey(priorApproval),status:decision(priorApproval),seen:cycle};
      const reset= !prior || prior.owner!==owner || (prior.status!==status && status==="pending");
      const seen = reset ? observedAt : prior.seen;
      departments[approval.department]={owner,status,seen};
    }
    result[row.id]={number:row.ecnNumber,declined:declinedRow(row),cycle,cutoff,departments};
  }
  return result;
}

function calendarDate(text,zone) {
  const us=/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(text);
  return localDay(us ? us[3].padStart(4,"20")+"-"+us[1].padStart(2,"0")+"-"+us[2].padStart(2,"0") : text,zone);
}

export function decisionDay(row,department,zone) {
  const name=clean(department+" Approval Date");
  const date=row.fields?.find(f=>clean(f.title)===name)?.value;
  return date ? calendarDate(String(date).trim(),zone) : null;
}

function logDay(row,zone,today) {
  let latest=null;
  for (const field of row.fields || []) {
    if (!/^comments?\s*\/\s*updates$/i.test(field.title.trim())) continue;
    for (const line of String(field.value || "").split(/\r?\n/)) {
      const match=/^\s*(\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2})\s*[-:–—]\s*sent for approvals?\.?\s*$/i.exec(line);
      const day=match && calendarDate(match[1],zone);
      if (day && day<=today && (!latest || day>latest)) latest=day;
    }
  }
  return latest;
}

export function startOf(row,approval,tracking,dispatch,zone,now) {
  const info=tracking?.departments[approval.department];
  if (!info) return {since:null,sinceSource:"unknown"};
  const observed={since:info.seen,sinceSource:"observed"};
  const today=localDay(now,zone), created=localDay(row.createdAt,zone);
  const floor=tracking.cutoff && localDay(tracking.cutoff,zone);
  const logged=logDay(row,zone,today);
  const sent=dispatch?.state==="sent" && dispatch.number===row.ecnNumber &&
    approval.contacts?.[0]?.email && clean(dispatch.emails?.[row.approvals.indexOf(approval)])===clean(approval.contacts[0].email) && dispatch.at;
  const day=sent && localDay(sent,zone);
  const reassigned=info.seen!==tracking.cycle;
  if (!reassigned && day && day<=today && (!created || day>=created) && (!logged || logged<=day) &&
      (!tracking.cutoff || Date.parse(sent)>Date.parse(tracking.cutoff))) return {since:sent,sinceSource:"dispatch"};
  if (logged && (!created || logged>=created) && (!floor || logged>floor) &&
      (!reassigned || logged>localDay(info.seen,zone))) return {since:logged,sinceSource:"log"};
  return observed;
}
