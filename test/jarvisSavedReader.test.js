import test from "node:test";
import assert from "node:assert/strict";
import { createSavedReader } from "../services/jarvisSavedReader.js";
import { savedConfig } from "../services/jarvisSavedStore.js";
import { normalizedSheet, SHEET_ID } from "../agents/ecn-agent/tests/fixtures.js";

test("saved panels share one snapshot, roll forward by revision and never load private worker tables", async () => {
  let time = Date.parse("2027-02-01T07:00:00Z"), sessions = 0, projections = 0;
  const sync = "2027-01-29T22:59:00Z";
  const head = { dataset: "published", format: 1, revisions: { main: 5 } };
  const last = { table: "meta", row: { key: "lastSyncAt", value: JSON.stringify(sync) } };
  const client = {
    startSession(options) {
      assert.equal(options.snapshot, true);
      return { endSession() { sessions++; } };
    },
    db(name) {
      assert.equal(name, "jarvis_ecn");
      return { collection(collection) {
        if (collection === "ecn_control") return { findOne: () => head };
        assert.equal(collection, "ecn_operations");
        return {
          findOne(filter) { assert.equal(filter["row.key"], "lastSyncAt"); return last; },
          find(filter, opts) {
            assert.equal(filter.dataset, head.dataset);
            assert.equal(filter.deleted, false);
            assert.ok(opts.session);
            if (filter.table) return {
              sort(order) {
                assert.deepEqual(order, { "row.id": -1 });
                return { limit(n) { assert.equal(n, filter.table === "runs" ? 1 : 100); return []; } };
              },
            };
            assert.doesNotMatch(JSON.stringify(filter), /tg_|jarvis_history/);
            assert.ok(filter.$or.some(f => f["row.at"]?.$gte === Date.UTC(2027, 0, 1)));
            const keys = filter.$or.find(f => f.table === "meta")["row.key"].$in;
            assert.ok(keys.some(k => k instanceof RegExp && k.test("jarvisFollowupAI/v1/1000")));
            const row = normalizedSheet().rows[0];
            row.itemDescription = "Revision " + ++projections;
            return [last, { table: "rows", row: { id: row.id, hash: "fixture", snapshot: JSON.stringify(row) } }];
          },
        };
      } };
    },
  };
  const read = createSavedReader({ getClient: () => client, now: () => time, idleMs: 1000,
    config: () => savedConfig({ sheetId: SHEET_ID, token: "PRIVATE", jarvisEnabled: true, followupDays: 7,
      followupAgent: { mode: "shadow", ai: false, susanEmails: [], holidays: [] } }) });
  const get = (path, query = {}) => read("/api/" + path, query, "en");
  const [state, row, full, summary] = await Promise.all([
    get("state"), get("rows/1000"), get("followup-agent"), get("followup-agent", { summary: "1" }),
  ]);
  assert.equal(state.saved, true);
  assert.equal(state.commentsWritable, false);
  assert.equal(state.rows[0].itemDescription, "Revision 1");
  assert.equal(row.itemDescription, "Revision 1");
  assert.ok(!row.commentsRevision && !row.intakeVersion);
  assert.equal(full.readOnly, true);
  assert.match(full.warning, /Read-only/);
  assert.deepEqual(summary.summary, full.summary);
  assert.ok(!summary.items && !summary.warning);
  assert.doesNotMatch(JSON.stringify([state, row, full]), /PRIVATE/);
  assert.equal((await get("approvals"))[0].id, "1000");
  assert.equal((await get("jarvis/approval-monitor")).remindersEnabled, false);
  assert.equal((await get("guidance/1000")).executionPlan.editable, false);
  assert.equal(await get("rows/1234"), null);
  assert.equal(sessions, 1);
  time += 12000;
  await get("state");
  assert.equal(projections, 1);
  head.revisions.main++;
  time += 12000;
  assert.equal((await get("rows/1000")).itemDescription, "Revision 2");
  head.dataset = null;
  time += 12000;
  await assert.rejects(get("state"), /dataset/);
  assert.equal(sessions, 4);
});
