import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";
import { decode, readDashboardHead } from "./jarvisSnapshot.js";
import { savedConfig } from "./jarvisSavedStore.js";
import { createSavedView } from "./jarvisSavedView.js";

// Only the records needed for read-only ECN views. No Telegram sessions,
// conversation history, credentials, leases or background runtime.
const meta = ["sheetId", "sheet", "paused", "lastSyncAt", "commentsInitialized", "commentsSyncAt",
  "attachmentsInitialized", "attachmentsSyncAt", "unavailableCommentAttachmentCount", "workflowSnapshotComplete",
  "approvalTracking", "jarvisControl/v1", "jarvisProactive/v1", "jarvisFollowupAgent/v1", "numberedAnalysis/v1",
  /^jarvis(?:Checklist|Execution|FollowupAI|Weekly)\/v1\/[1-9]\d*$/];
const records = ["rows", "comment_views", "followup_analysis", "hidden_followups", "approval_dispatch",
  "communication_answers", "communication_styles", "jarvis_sources", "jarvis_events", "jarvis_tasks"];
const reservations = ["jarvis_analysis_reservations", "jarvis_approval_reservations",
  "jarvis_sap_reservations", "jarvis_communication_reservations"];

async function readTables(db, dataset, options) {
  const table = db.collection("ecn_operations");
  const filter = { dataset, deleted: false };
  const opts = { ...options, projection: { _id: 0, table: 1, row: 1, blob: 1 } };
  const metaDoc = await table.findOne({ ...filter, table: "meta", "row.key": "lastSyncAt" }, opts);
  const date = new Date(JSON.parse(metaDoc.row.value));
  if (!Number.isFinite(date.getTime())) throw new Error("Invalid snapshot date");
  const month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1);
  const data = {};
  const cursor = table.find({ ...filter, $or: [
    { table: { $in: records } },
    { table: "meta", "row.key": { $in: meta } },
    { table: "comment_operations", "row.sheet_id": ECF_SHEET_ID },
    { table: "jarvis_actions", "row.type": "comment.send",
      "row.status": { $in: ["WAITING_FOR_USER", "EXECUTING", "VERIFYING", "CANCELLED"] } },
    { table: { $in: reservations }, "row.at": { $gte: month } },
    { table: { $in: ["meta", "comment_operations"] }, blob: { $exists: true } },
  ] }, opts);
  for await (const doc of cursor) {
    const row = await decode(doc, db, options);
    if (doc.table === "meta" && !meta.some(key => key instanceof RegExp ? key.test(row.key) : row.key === key)) continue;
    if (doc.table === "comment_operations" && row.sheet_id !== ECF_SHEET_ID) continue;
    (data[doc.table] ??= []).push(row);
  }
  // The UI shows only these entries. Never hydrate the unbounded activity log.
  for (const [name, limit] of [["events", 100], ["runs", 1]]) {
    const recent = table.find({ ...filter, table: name }, opts).sort({ "row.id": -1 }).limit(limit);
    data[name] = [];
    for await (const doc of recent) data[name].push(await decode(doc, db, options));
  }
  return data;
}

// Serialize projection swaps with reads (guidance can yield). A page requests
// several panels at once, but only the first needs to open a snapshot session.
export function createSavedReader({ getClient, now = Date.now, config = savedConfig, idleMs = 120000 }) {
  let view, revision, checkedAt = -Infinity, timer, queue = Promise.resolve();
  function release() {
    view?.dispose();
    view = revision = null;
    checkedAt = -Infinity;
  }
  async function refresh(time) {
    if (view && time >= checkedAt && time - checkedAt < 10000) return;
    const client = getClient();
    const db = client.db("jarvis_ecn");
    const session = client.startSession({ snapshot: true });
    try {
      const options = { session, maxTimeMS: 8000 };
      const head = await readDashboardHead(db, options);
      const key = [head.dataset, head.revisions.main].join(":");
      if (revision !== key) {
        release();
        const tables = await readTables(db, head.dataset, options);
        view = createSavedView({ tables, config: config() });
        revision = key;
      }
      checkedAt = now();
    } finally {
      await session.endSession();
    }
  }
  return (path, query, language) => {
    const result = queue.then(async () => {
      clearTimeout(timer);
      try {
        await refresh(now());
        return await view.read(path, query, language);
      } finally {
        timer = setTimeout(release, idleMs);
        timer.unref();
      }
    });
    queue = result.then(() => {}, () => {});
    return result;
  };
}
