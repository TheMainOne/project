import test from "node:test";
import assert from "node:assert/strict";
import { commentFingerprints } from "../agents/ecn-agent/src/comments.js";
import { createFollowups } from "../agents/ecn-agent/src/followups.js";
import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";
import { createSavedStore, savedConfig } from "../services/jarvisSavedStore.js";

const meta = (key, value) => ({ key, value: JSON.stringify(value) });
const at = "2027-01-01T22:59:00Z";
const configForTest = () => savedConfig({
  sheetId: ECF_SHEET_ID, language: "en", displayName: "Demo", pollSeconds: 120, jarvisEnabled: true,
  jarvisCommunicationEnabled: true, jarvisCommunicationModel: "review-model", openaiModel: "default-model",
  openaiResponsesUrl: "https://example.test/responses", openaiKey: "PRIVATE", token: "PRIVATE",
  knowledgeMongo: { uri: "PRIVATE" }, operationsMongo: { uri: "PRIVATE" }, telegram: { token: "PRIVATE" },
  databasePath: "PRIVATE", operations: { refresh() { assert.fail("unexpected worker runtime"); } },
  jarvisDailyLimit: 10, jarvisMonthlyLimit: 30, followupAiAuto: false, followupDays: 7,
  jarvisActionsEnabled: true, jarvisFollowupSendMode: "auto", jarvisAutoApprovals: true, weeklyFollowups: true,
  followupEmail: "owner@example.test", followupAgent: { mode: "shadow", ai: true, susanEmails: [], holidays: [] },
  automationAllowed: () => true,
});

test("saved settings preserve model identity without credentials or an automation runtime", () => {
  const config = configForTest();
  assert.doesNotMatch(JSON.stringify(config), /PRIVATE/);
  assert.equal(config.token, undefined);
  assert.equal(config.tokenConfigured, true);
  assert.equal(config.operations, undefined);
  assert.equal(config.openaiKey, true);
  assert.equal(savedConfig({}).openaiKey, false);
  assert.equal(config.automationAllowed(), false);
  assert.equal(config.jarvisCommunicationModel, "review-model");
  assert.equal(config.openaiResponsesUrl, "https://example.test/responses");
});

test("saved workspace reads ECNs, receipts and shared limits without observing or writing changes", () => {
  const config = configForTest();
  const row = {
    id: "123", rowNumber: 1, status: "Initial Review", ecnNumber: "20270101-01",
    fields: [{ columnId: "12", title: "Customer", value: "Demo" }],
    discussions: [{ id: "30", comments: [{ id: "31", text: "Please review.", createdAt: at }] }],
    attachments: [],
  };
  const tables = {
    meta: [meta("sheetId", ECF_SHEET_ID), meta("lastSyncAt", at), meta("commentsInitialized", true),
      meta("jarvisControl/v1", { overrides: { dailyLimit: 300, monthlyLimit: 2000,
        communication: "auto", actions: "disabled" } }),
      meta("jarvisFollowupAI/v1/123", { revision: 8 })],
    rows: [{ id: row.id, hash: "abc", snapshot: JSON.stringify(row) }],
    comment_views: [{ row_id: row.id, fingerprints: JSON.stringify(commentFingerprints(row)) }],
    comment_operations: [{ id: "op", sheet_id: ECF_SHEET_ID, row_id: row.id, fingerprint: "abc",
      result: JSON.stringify({ id: "op", rowId: row.id, status: "sent", createdAt: at, commentId: "31",
        discussionId: "30", followup: { threadId: "30" }, notification: { agent: true } }) }],
    jarvis_communication_reservations: [{ id: 1, row_id: row.id, basis: "abc", at: Date.parse(at) }],
    jarvis_actions: [{
      id: "pending", version: "1", taskId: "task", rowId: row.id, sourceVersion: "v", rowHash: "abc",
      type: "comment.send", status: "WAITING_FOR_USER", message: "", createdAt: at, expiresAt: at,
      payload: JSON.stringify({ discussionId: "30", text: "Reminder" }),
    }],
  };
  const original = structuredClone(tables);
  const { store, comments, dispose, canAutoSend } = createSavedStore({ tables, config });
  try {
    assert.deepEqual(store.state().rows[0].gridValues, { 12: "Demo" });
    assert.equal(store.row(row.id).unreadCommentCount, 0);
    assert.equal(store.row(row.id).discussions[0].comments[0].text, "Please review.");
    assert.equal(store.shared.revision("jarvisFollowupAI/v1/123"), 8);
    assert.equal(store.getMeta("jarvisAppliedContext"), null);
    assert.equal(store.tasks.budgetUsage().daily, 1);
    assert.deepEqual([...comments.followupIds(row, config.followupEmail)], ["31"]);
    assert.equal(comments.followupReceipts()[0].agent, true);
    assert.equal(comments.get(row.id, "op").status, "sent");
    assert.equal(canAutoSend({ rowId: row.id, operationId: "other", discussionId: "30", draft: "Reminder" }), false);
    assert.equal(canAutoSend({ rowId: row.id, operationId: "other", discussionId: "30", draft: "New" }), true);
    const followups = createFollowups({ config, store, comments, canAutoSend });
    assert.equal(followups.overview(store.readRows()).weekly.mode, "off");
    assert.equal(comments.submit, undefined);
    assert.throws(() => store.setLanguage("ru"), /readonly/i);
    assert.equal(store.getMeta("language"), null);
    assert.deepEqual(tables, original);
  } finally { dispose(); }
  assert.equal(config.jarvisDailyLimit, 300);
  assert.equal(config.jarvisMonthlyLimit, 2000);
  assert.equal(config.followupAiAuto, true);
  assert.equal(config.jarvisActionsEnabled, false);
  assert.equal(config.jarvisFollowupSendMode, "disabled");
  assert.equal(config.jarvisAutoApprovals, true);
  assert.equal(config.weeklyFollowups, false);
  assert.equal(config.automationAllowed(), false);
});

test("saved projections reject a different sheet and cannot leak state to the next read", () => {
  assert.throws(() => createSavedStore({
    tables: { meta: [meta("sheetId", "wrong")] }, config: configForTest(),
  }), /Unexpected ECN sheet/);
  const config = configForTest();
  const { store, dispose } = createSavedStore({ tables: {}, config });
  try {
    assert.deepEqual(store.readRows(), []);
    assert.equal(config.jarvisDailyLimit, 10);
    assert.equal(config.followupAiAuto, false);
  } finally { dispose(); }
});
