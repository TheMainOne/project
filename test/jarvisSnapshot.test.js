import test from "node:test";
import assert from "node:assert/strict";
import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";
import { commentVerification } from "../agents/ecn-agent/src/smartsheet-write.js";
import { createDashboardReader, dashboardData, serverHealth } from "../services/jarvisSnapshot.js";

const at = "2026-07-06T14:00:00.000Z";
const now = Date.parse(at);
const meta = (key, value) => ({ key, value: JSON.stringify(value) });
const row = (id, extra = {}) => ({ id, snapshot: JSON.stringify({ id, status: "Initial Review", ...extra }) });
const tables = overrides => ({ meta: [], rows: [], runs: [], events: [], comment_operations: [], ...overrides });

test("schedule follows New York weekdays and DST with an exclusive 18:00 cutoff", () => {
  for (const [date, opening] of [["2026-03-06", 13], ["2026-03-09", 12], ["2026-11-02", 13]]) {
    const start = Date.parse(date + "T" + opening + ":00:00Z");
    const end = start + 10 * 3600000;
    const live = at => ({ monitorState: "watching", lastSeenAt: new Date(at).toISOString() });
    assert.equal(serverHealth(start - 1, live(start - 1), {}).state, "off_hours");
    assert.equal(serverHealth(start, null, {}).state, "offline");
    assert.equal(serverHealth(end - 1, null, {}).scheduled, true);
    assert.equal(serverHealth(end, live(end), {lastSyncAt: new Date(start).toISOString()}).state, "off_hours");
    assert.equal(serverHealth(end, null, {}).state, "offline");
  }
  for (const date of ["2026-03-07", "2026-03-08"]) {
    const time = date + "T16:00:00Z";
    assert.equal(serverHealth(Date.parse(time), { monitorState: "watching", lastSeenAt:time }, {}).state, "off_hours");
    assert.equal(serverHealth(Date.parse(time), { monitorState: "stopped", lastSeenAt:time }, {}).state, "offline");
  }
});

test("health distinguishes an expired heartbeat from a stale sync or a paused worker", () => {
  const device = { monitorState: "watching", lastSeenAt: at };
  const fresh = { lastSyncAt: at };
  assert.equal(serverHealth(now + 180000, device, fresh).state, "offline");
  assert.equal(serverHealth(now, device, { lastSyncAt: new Date(now - 420000).toISOString() }).state, "stale");
  assert.equal(serverHealth(now, device, { paused: true }).state, "paused");
  assert.equal(serverHealth(now, { ...device, monitorState: "error" }, fresh).state, "error");
});

test("dashboard counts checks by local date and discloses only selected ECN fields", () => {
  const { snapshot, details } = dashboardData(tables({
    meta: [meta("sheet", { permalink: "https://app.smartsheet.com/sheets/demo?token=PRIVATE" }), meta("other", "PRIVATE")],
    rows: [row("1", { description: "detail only", fields: [{ title: "Customer", value: "Sample" },
      { title: "Other", value: "PRIVATE" }], attachments: [{ name: "doc.pdf", url: "PRIVATE" }] }),
      row("2", { ecnNumber: "20260706-01" })],
    runs: [
      { finished_at: "2026-07-06T03:59:59Z", status: "success", detail: '{"added":50}' },
      { finished_at: "2026-07-06T04:00:00Z", status: "success", detail: '{"added":1,"changed":3}' },
      { finished_at: at, status: "error", detail: "PRIVATE" },
    ],
    events: Array(2).fill({ at, row_id: "2", kind: "numbering_assigned", message: "PRIVATE" }),
  }), now);
  assert.deepEqual(snapshot.daily, { checks: 2, failed: 1, added: 1, changed: 3, numbered: 1, sent: 0 });
  assert.equal(snapshot.sheetUrl, "https://app.smartsheet.com/sheets/demo");
  assert.equal(snapshot.rows.find(r => r.id === "1").customer, "Sample");
  assert.deepEqual(snapshot.rows.filter(r => r.pendingNumber).map(r => r.id), ["1"]);
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE|detail only|doc\.pdf/);
  assert.equal(details.get("1").description, "detail only");
  assert.doesNotMatch(JSON.stringify([...details]), /PRIVATE/);
});

test("ECN details keep all comment threads, dates and full text out of the summary", () => {
  const long = "Line 1\n" + "я".repeat(4500) + "\nLine 3";
  const early = "2026-07-06T09:30:00-04:00";
  const late = "2026-07-06T10:05:00-04:00";
  const { snapshot, details } = dashboardData(tables({ rows: [row("1", { discussions: [
    { title: " Earlier ", comments: [{ createdAt: at, text: "Earlier reply" }] },
    { title: "Undated", comments: [{ text: "Missing date" }, { createdAt: "PRIVATE", text: "Bad date" }] },
    { id: "PRIVATE", title: "Drawings", url: "PRIVATE", comments: [
      { id: "PRIVATE", createdAt: late, text: long, author: { name: " Susan ", email: "PRIVATE" },
        attachments: [{ name: "PRIVATE", url: "PRIVATE" }] },
      { createdAt: early, text: "Please check", author: { email: "a@example.test" } },
    ] },
    { title: "Empty", comments: [] },
  ] }), row("2")] }), now);
  assert.equal(snapshot.rows[0].comments, 5);
  assert.doesNotMatch(JSON.stringify(snapshot), /threads|recent|Earlier reply|Drawings|Please check|Line 1|PRIVATE/);
  const detail = details.get("1");
  assert.deepEqual(detail.threads, [
    { title: "Drawings", comments: [
      { at: early, by: "a@example.test", text: "Please check" },
      { at: late, by: "Susan", text: long },
    ] },
    { title: "Earlier", comments: [{ at, by: "", text: "Earlier reply" }] },
    { title: "Undated", comments: [
      { at: null, by: "", text: "Missing date" }, { at: null, by: "", text: "Bad date" },
    ] },
  ]);
  assert.deepEqual(detail.recent.map(c => c.at), [early, at, late]);
  assert.equal(detail.recent.at(-1).text, long.slice(0, 4000));
  assert.doesNotMatch(JSON.stringify(detail), /PRIVATE/);
  assert.deepEqual(details.get("2").threads, []);
});

test("only the legacy preview is limited to five comments across threads", () => {
  const comment = n => ({ createdAt: new Date(now + n * 1000).toISOString(), text: String(n) });
  const discussions = [
    ...[2, 4, 6, 8, 10, 12].map(n => ({ comments: [comment(n)] })),
    { comments: [11, 9, 7, 5, 3, 1].map(comment) },
  ];
  const { details } = dashboardData(tables({ rows: [row("1", { discussions })] }), now);
  const { threads, recent } = details.get("1");
  assert.equal(threads.length, 7);
  assert.deepEqual(threads[1].comments.map(c => c.text), ["1", "3", "5", "7", "9", "11"]);
  assert.deepEqual(recent.map(c => c.text), ["8", "9", "10", "11", "12"]);
});

test("only confirmed reminder receipts count, and only matching verified text is shown", () => {
  const text = "@demo@example.test please review";
  const operation = (id, more = {}, sheet = ECF_SHEET_ID) => ({
    id, sheet_id: sheet, row_id: "1", result: JSON.stringify({
      id, rowId: "1", status: "sent", createdAt: at, discussionId: "2", commentId: "3",
      followup: { threadId: "2" }, expected: commentVerification({ text }), ...more,
    }),
  });
  const { snapshot } = dashboardData(tables({
    rows: [row("1", { discussions: [{ id: "2", comments: [{ id: "3", createdAt: at, text }] }] })],
    comment_operations: [
      operation("weekly", { weeklyDay: "2026-07-06" }), operation("missing", { commentId: null }),
      operation("wrong-thread", { discussionId: "4" }), operation("other-sheet", {}, "99"),
      operation("bad-id", { rowId: "99" }), operation("changed", { expected: { textHash: "unverified" } }),
    ],
  }), now);
  assert.equal(snapshot.reminders.length, 4);
  assert.equal(snapshot.daily.sent, 2);
  assert.equal(snapshot.reminders.filter(r => r.status === "uncertain").length, 2);
  assert.deepEqual(snapshot.reminders.filter(r => r.text).map(r => [r.kind, r.text]), [["weekly", text]]);
});

test("reader scopes queries to the active dataset, refreshing heartbeat independently of cached rows", async () => {
  const worker = { name: "host", lastSeenAt: at, monitorState: "watching" };
  const head = { format: 1, dataset: "a", revisions: { main: 1 },
    devices: { laptop: { ...worker, name: "laptop" }, server: worker } };
  let time = now, reads = 0, sessions = 0;
  const db = { collection(name) {
    if (name === "ecn_control") return { findOne(query, options) {
      assert.deepEqual(query, { _id: ECF_SHEET_ID });
      assert.ok(options.session.snapshot);
      return head;
    } };
    assert.equal(name, "ecn_operations");
    return { find(query, options) {
      assert.ok(options.session.snapshot);
      assert.equal(query.dataset, head.dataset);
      assert.equal(query.deleted, false);
      assert.ok(query.$or.some(q => q.table === "comment_operations" && q["row.sheet_id"] === ECF_SHEET_ID));
      return [{ table: "meta", row: meta("lastSyncAt", at) }, { table: "rows", row: row(String(++reads)) }];
    } };
  } };
  const client = { db: () => db, startSession: options => ({ ...options, endSession() { sessions++; } }) };
  const read = createDashboardReader({ getClient: () => client, deviceName: "host", now: () => time });
  const [first, concurrent] = await Promise.all([read(), read()]);
  assert.equal(first.snapshot.state, "watching");
  assert.equal(concurrent.snapshot.rows[0].id, "1");
  time += 181000;
  assert.equal((await read()).snapshot.state, "offline");
  worker.lastSeenAt = new Date(time).toISOString();
  assert.equal((await read()).snapshot.state, "watching");
  assert.equal(reads, 1);
  head.revisions.main++;
  assert.equal((await read()).snapshot.rows[0].id, "2");
  head.dataset = "b";
  assert.equal((await read()).snapshot.rows[0].id, "3");
  time = Date.parse("2026-07-07T04:00:00Z");
  assert.equal((await read()).snapshot.rows[0].id, "4");
  head.dataset = null;
  await assert.rejects(read(), /dataset/);
  assert.equal(sessions, 7);
});
