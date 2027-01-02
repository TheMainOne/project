import { createHash } from "node:crypto";
import { hostname } from "node:os";
import { inAutomationHours } from "../agents/ecn-agent/src/automation-hours.js";
import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";
import { isNumberingCandidate } from "../agents/ecn-agent/src/numbering-rules.js";
import { commentVerification } from "../agents/ecn-agent/src/smartsheet-write.js";

// This reader must stay independent of the worker, its leases and SQLite projections.
const zone = "America/New_York";
const day = new Intl.DateTimeFormat("sv-SE", { timeZone: zone });
const clean = (value, max = 180) => typeof value === "string" ? value.trim().slice(0, max) : "";
const newest = (a, b) => b.at.localeCompare(a.at);
const validDate = value => typeof value === "string" && Number.isFinite(Date.parse(value));
const keys = ["paused", "lastSyncAt", "commentsSyncAt", "attachmentsSyncAt",
  "unavailableCommentAttachmentCount", "sheet"];

export function serverHealth(now, device, meta) {
  const scheduled = inAutomationHours(now);
  const seen = device?.lastSeenAt;
  const age = now - Date.parse(seen);
  const live = age >= -60000 && age < 180000 && device?.monitorState !== "stopped";
  let state;
  if (!live) state = "offline";
  else if (meta.paused || device.monitorState === "paused") state = "paused";
  else if (["error", "needs_token"].includes(device.monitorState)) state = "error";
  else if (device.monitorState === "syncing") state = "syncing";
  else if (!scheduled) state = "off_hours";
  else if (!validDate(meta.lastSyncAt) || now - Date.parse(meta.lastSyncAt) > 6 * 60000) state = "stale";
  else state = device.monitorState === "watching" ? "watching" : "unknown";
  return { state, scheduled, lastSeenAt: validDate(seen) ? seen : null };
}

function sheetLink(value) {
  try {
    const url = new URL(value);
    if (url.origin === "https://app.smartsheet.com" && /^\/sheets\/[\w-]+\/?$/.test(url.pathname))
      return url.origin + url.pathname;
  } catch { /* Some snapshots have no permalink. */ }
  return null;
}

function summarize(row) {
  const fields = row.fields || [];
  return {
    id: row.id, number: clean(row.ecnNumber), line: row.rowNumber, status: clean(row.status),
    type: clean(row.ecnType), priority: clean(row.priority), site: clean(row.site),
    item: clean(row.itemNumber), title: clean(row.itemDescription), by: clean(row.requestedBy),
    customer: clean(fields.find(f => /^customer$/i.test(f.title?.trim()))?.value),
    updated: row.modifiedAt, pendingNumber: isNumberingCandidate(row),
    comments: (row.discussions || []).reduce((n, t) => n + (t.comments?.length || 0), 0),
    files: row.attachments?.length || 0,
  };
}

// Keep undated comments in source order before the dated ones, as in the sheet.
const commentTime = c => c.at ? Date.parse(c.at) : -Infinity;
const threadTime = t => commentTime(t.comments.at(-1));

function describe(row) {
  const threads = (row.discussions || []).filter(t => t.comments?.length).map(t => ({
    title: clean(t.title),
    comments: t.comments.map(c => ({
      at: validDate(c.createdAt) ? c.createdAt : null,
      by: clean(c.author?.name || c.author?.email),
      text: typeof c.text === "string" ? c.text : "",
    })).sort((a, b) => commentTime(a) - commentTime(b)),
  })).sort((a, b) => threadTime(b) - threadTime(a));

  // Only these candidates can reach the legacy preview. Avoid flattening the whole history.
  const recent = threads.slice(0, 5).flatMap(t => t.comments.slice(-5)).filter(c => c.at)
    .sort((a, b) => commentTime(a) - commentTime(b)).slice(-5)
    .map(c => ({ ...c, text: clean(c.text, 4000) }));
  return {
    ...summarize(row), created: row.createdAt, description: clean(row.description, 8000), recent, threads,
    attachments: (row.attachments || []).map(f => ({ name: clean(f.name, 300), at: f.createdAt })),
  };
}

function receipt(record, rows) {
  const op = JSON.parse(record.result);
  if (op?.id !== record.id || op.rowId !== record.row_id || !(op.followup || op.approvalReminder)) return null;
  const row = rows.get(record.row_id);
  const same = row && (!op.notification?.ecn || row.ecnNumber === op.notification.ecn);
  const sent = op.status === "sent" && /^[1-9]\d*$/.test(op.commentId) &&
    /^[1-9]\d*$/.test(op.discussionId) && (!op.followup?.threadId || op.followup.threadId === op.discussionId);
  const comment = sent && same && row.discussions?.find(t => t.id === op.discussionId)?.comments
    ?.find(c => c.id === op.commentId && typeof c.text === "string" &&
      commentVerification({ text: c.text }).textHash === op.expected?.textHash);
  const to = comment ? [...comment.text.matchAll(/@([\w.%+-]+@[\w.-]+\.[a-z]{2,})/gi)].map(m => m[1])
    : op.notification?.recipients || [];
  return {
    at: [comment?.createdAt, op.deliveredAt, op.createdAt].find(validDate),
    rowId: same ? row.id : null, number: clean(op.notification?.ecn || row?.ecnNumber),
    kind: op.approvalReminder ? "approval" : op.weeklyDay || op.notification?.weekly ? "weekly" : "followup",
    status: sent ? "sent" : ["pending", "rejected"].includes(op.status) ? op.status : "uncertain",
    department: clean(op.approvalReminder?.department), recipients: [...new Set(to.map(v => clean(v)))],
    text: clean(comment?.text, 2000),
  };
}

// Large row snapshots are stored as immutable, content-addressed assets. Read
// just the referenced value, under the same snapshot as the control record.
export async function decode(doc, db, options) {
  if (doc.row) return doc.row;
  if (!/^[a-f0-9]{64}$/.test(doc.blob)) throw new Error("Invalid dashboard record");
  const asset = await db.collection("op_assets").findOne({ _id: doc.blob }, options);
  const bytes = value => Buffer.isBuffer(value) ? value : Buffer.from(value.value(true));
  const data = asset.data ? bytes(asset.data) : Buffer.concat((await db.collection("op_chunks")
    .find({ asset: doc.blob }, options).sort({ part: 1 }).toArray()).map(part => bytes(part.data)));
  if (data.length !== asset.length || createHash("sha256").update(data).digest("hex") !== doc.blob)
    throw new Error("Invalid dashboard asset");
  return JSON.parse(data.toString("utf8"));
}

async function readTables(db, head, options, now) {
  const since = new Date(now - 8 * 86400000).toISOString();
  const tables = { rows: [], meta: [], events: [], runs: [], comment_operations: [] };
  const cursor = db.collection("ecn_operations").find({
    dataset: head.dataset, deleted: false,
    $or: [
      { table: "rows" }, { table: "meta", "row.key": { $in: keys } },
      { table: "comment_operations", "row.sheet_id": ECF_SHEET_ID },
      { table: "events", "row.at": { $gte: since }, "row.kind": { $nin: ["sync", "baseline"] } },
      { table: "runs", "row.finished_at": { $gte: since } },
      { table: { $in: Object.keys(tables) }, blob: { $exists: true } },
    ],
  }, { ...options, projection: { _id: 0, table: 1, row: 1, blob: 1 } });
  for await (const doc of cursor) tables[doc.table].push(await decode(doc, db, options));
  return tables;
}

export function dashboardData(tables, now) {
  const meta = Object.fromEntries(tables.meta.filter(r => keys.includes(r.key)).map(r => [r.key, JSON.parse(r.value)]));
  const raw = new Map(tables.rows.map(r => {
    const row = JSON.parse(r.snapshot);
    if (row.id !== r.id) throw new Error("Invalid ECN row");
    return [row.id, row];
  }));
  const rows = [...raw.values()].map(summarize).sort((a, b) => (b.updated || "").localeCompare(a.updated || ""));
  const details = new Map([...raw].map(([id, row]) => [id, describe(row)]));
  const reminders = tables.comment_operations.filter(r => r.sheet_id === ECF_SHEET_ID)
    .map(r => receipt(r, raw)).filter(r => r?.at).sort(newest);
  const today = day.format(now);
  const isToday = at => validDate(at) && day.format(new Date(at)) === today;
  const checks = tables.runs.filter(r => validDate(r.finished_at)).map(r => {
    const ok = r.status === "success";
    const result = ok && r.detail ? JSON.parse(r.detail) : {};
    return { at: r.finished_at, ok, added: result.added || 0, changed: result.changed || 0,
      removed: result.removed || 0, comments: result.comments?.added || 0, files: result.attachments?.added || 0 };
  }).sort(newest);
  const daily = checks.filter(r => isToday(r.at));
  const events = tables.events.filter(r => validDate(r.at)).map(r => ({
    at: r.at, kind: r.kind, rowId: raw.has(r.row_id) ? r.row_id : null,
    number: clean(r.message?.match(/\b\d{8}-\d{2,}\b/)?.[0] || raw.get(r.row_id)?.ecnNumber),
  })).sort(newest);
  const issued = events.filter(e => e.kind === "numbering_assigned" && isToday(e.at));
  const activity = events.filter(e => e.kind !== "numbering_summary" &&
    now - Date.parse(e.at) <= 7 * 86400000);
  const snapshot = {
    sheetUrl: sheetLink(meta.sheet?.permalink), rows, reminders,
    lastSyncAt: meta.lastSyncAt, commentsAt: meta.commentsSyncAt, filesAt: meta.attachmentsSyncAt,
    missingFiles: meta.unavailableCommentAttachmentCount || 0,
    numberedAt: events.find(e => e.kind === "numbering_summary")?.at,
    daily: { checks: daily.length, failed: daily.filter(c => !c.ok).length,
      added: daily.reduce((n, r) => n + r.added, 0), changed: daily.reduce((n, r) => n + r.changed, 0),
      numbered: new Set(issued.map(e => e.number || e.rowId)).size,
      sent: reminders.filter(r => r.status === "sent" && isToday(r.at)).length },
    checks: checks.slice(0, 60), activity,
  };
  return { snapshot, details, paused: meta.paused };
}

const dashboardDatabase = "jarvis_ecn";

export async function readDashboardHead(db, options, includeDevices = false) {
  const projection = { dataset: 1, format: 1, "revisions.main": 1 };
  if (includeDevices) projection.devices = 1;
  const head = await db.collection("ecn_control").findOne({ _id: ECF_SHEET_ID }, { ...options, projection });
  if (!head?.dataset || head.format !== 1 || !Number.isSafeInteger(head.revisions?.main))
    throw new Error("Missing active ECN dataset");
  return head;
}

// A stopped worker is expected overnight. Check only the published metadata.
export async function checkDashboardReady(client, timeoutMS) {
  await readDashboardHead(client.db(dashboardDatabase), { timeoutMS });
}

export function createDashboardReader({ getClient, database = dashboardDatabase, deviceName = hostname(), now = Date.now }) {
  let saved, pending;
  async function read() {
    const client = getClient();
    const db = client.db(database);
    const session = client.startSession({ snapshot: true });
    try {
      const options = { session, maxTimeMS: 8000 };
      const head = await readDashboardHead(db, options, true);
      const time = now();
      // Heartbeats don't change revisions. Keep the projected data, never a cached "online" verdict.
      const revision = [head.dataset, head.revisions.main, day.format(time)].join(":");
      if (saved?.revision !== revision) {
        saved = { revision, ...dashboardData(await readTables(db, head, options, time), time) };
      }
      const device = Object.values(head.devices || {}).find(d => d.name === deviceName);
      const health = serverHealth(time, device, { paused: saved.paused, lastSyncAt: saved.snapshot.lastSyncAt });
      const activity = saved.snapshot.activity.filter(e => time - Date.parse(e.at) <= 7 * 86400000);
      return { details: saved.details, snapshot: { ...saved.snapshot, ...health, activity, now: new Date(time).toISOString() } };
    } finally { await session.endSession(); }
  }
  return () => pending ??= read().finally(() => { pending = null; });
}
