import test from "node:test";
import assert from "node:assert/strict";
import { savedFollowup } from "../services/jarvisSavedFollowup.js";
import { createSavedStore, savedConfig } from "../services/jarvisSavedStore.js";
import { aiKey, buildPacket, pack } from "../agents/ecn-agent/src/followup-agent/ai-packet.js";
import { analyzeRow } from "../agents/ecn-agent/src/followup-agent/analysis.js";
import { stateKey } from "../agents/ecn-agent/src/followup-agent/ledger.js";
import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";
import { withLanguage } from "../agents/ecn-agent/src/i18n.js";

const sync = "2027-01-11T15:00:00Z";
const at = Date.parse(sync);
const owner = "owner@example.org", susan = "susan@example.org", recipient = "john@example.org";
const original = "@john@example.org Please update the drawing.";
const draft = "@john@example.org Could you please share an update on the drawings?";

function fixture(t, { mode = "shadow", changeModel = false, blocked = false } = {}) {
  const config = savedConfig({
    sheetId: ECF_SHEET_ID, jarvisEnabled: true, token: "private-token",
    followupEmail: owner, followupDays: 7, followupAiAuto: true,
    followupAgent: { mode, ai: true, holidays: [], susanEmails: [susan], susanUntil: "2026-12-31",
      reviewerModel: "reviewer", perRecipient: 7, total: 20 },
    jarvisFollowupSendMode: "auto", jarvisCommunicationEnabled: true, jarvisActionsEnabled: true,
    openaiKey: "private-key", openaiModel: "other", jarvisCommunicationModel: "communication",
    openaiResponsesUrl: "https://example.invalid/responses", jarvisDailyLimit: 300, jarvisMonthlyLimit: 2000,
  });
  const source = { id: "31", createdAt: "2026-12-28T15:00:00Z", author: { email: susan }, text: original };
  const row = { id: "1000", ecnNumber: "20261228-01", status: "Approved - Awaiting Further Action",
    modifiedAt: source.createdAt, attachments: [], fields: [{ columnId: "211", title: "Comment/Updates", value: "" }],
    discussions: [{ id: "21", parentType: "ROW", parentId: "1000", comments: [source] }] };
  const options = { ...config.followupAgent, now: at, semantic: true, email: owner, reminderIds: new Set() };
  const { packet, basis } = buildPacket(row, analyzeRow(row, options), options, config);
  const answer = { sourceId: source.id, outcome: "open", recipient, primaryId: "", promiseDay: "",
    roles: [{ email: recipient, role: "assignee" }], topic: "drawings", reason: "Waiting for drawings.",
    evidence: [{ id: source.id, quote: original }], draft };
  const results = Object.fromEntries(["investigate", "draft", "review"].map(role =>
    [role, pack(packet, { decisions: [{ ...answer, draft: role === "investigate" ? "" : draft }] })]));
  const meta = { lastSyncAt: sync, commentsSyncAt: sync, attachmentsSyncAt: sync, workflowSnapshotComplete: true,
    [aiKey(row.id)]: { basis, revision: 3, results, checkedAt: at },
    [stateKey]: { revision: 1, history: [{ at: sync, rowId: row.id, status: "ready", initiator: "susan" }] } };
  const tables = {
    rows: [{ id: row.id, hash: "test", snapshot: JSON.stringify(row) }],
    meta: Object.entries(meta).map(([key, value]) => ({ key, value: JSON.stringify(value) })),
    jarvis_communication_reservations: [1, 2, 3].map(id => ({ id, row_id: row.id, basis, at })),
    jarvis_actions: blocked ? [{ id: "1", version: "v", taskId: "task", rowId: row.id, sourceVersion: "v",
      rowHash: "test", type: "comment.send", payload: "{}", status: "VERIFYING", message: "",
      createdAt: sync, expiresAt: sync }] : [],
  };
  if (changeModel) config.jarvisCommunicationModel = "new-model";
  const view = createSavedStore({ tables, config });
  t.after(view.dispose);
  return { ...view, config, now: () => Date.parse("2027-01-17T02:00:00Z") };
}

test("the overnight report restores validated results, handover, usage and history without any work", t => {
  const input = fixture(t);
  const network = t.mock.method(globalThis, "fetch", () => assert.fail("Unexpected network call"));
  const report = withLanguage("en", () => savedFollowup(input));
  assert.equal(report.readOnly, true);
  assert.match(report.warning, /Read-only/);
  assert.equal(report.lastSyncAt, sync);
  assert.equal(report.mode, "shadow");
  assert.equal(report.ai.running, false);
  assert.equal(report.ai.processed, 1);
  assert.equal(report.ai.used, 3);
  assert.equal(report.ai.limit, 300);
  assert.equal(report.ai.monthlyLimit, 2000);
  assert.equal(report.summary.susan, 1);
  assert.equal(report.summary.ready, 1);
  assert.equal(report.history[0].rowId, "1000");
  assert.equal(report.items[0].canSend, false);
  assert.equal(report.items[0].draft, draft);
  assert.equal(report.items[0].ai.evidence[0].text, original);
  assert.doesNotMatch(JSON.stringify(report), /private-token|private-key|example.invalid/);
  assert.match(withLanguage("ru", () => savedFollowup(input)).warning, /Только просмотр/);
  assert.equal(network.mock.callCount(), 0);
});

test("an auto-enabled snapshot honors pending manual actions and never grants send permissions", t => {
  const ready = savedFollowup(fixture(t, { mode: "auto" }));
  assert.equal(ready.summary.ready, 1);
  assert.equal(ready.items[0].canSend, false);
  const report = savedFollowup(fixture(t, { mode: "auto", blocked: true }));
  assert.equal(report.summary.held, 1);
  assert.equal(report.items[0].canSend, false);
});

test("a verdict from another model cannot be presented as verified", t => {
  const report = savedFollowup(fixture(t, { changeModel: true }));
  assert.equal(report.ai.processed, 0);
  assert.equal(report.ai.pending, 1);
  assert.equal(report.ai.running, false);
  assert.equal(report.items[0].draft, "");
  assert.equal(report.items[0].status, "analyzing");
});
