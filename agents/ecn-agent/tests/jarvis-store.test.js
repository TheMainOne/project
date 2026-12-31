import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { openStore } from "../src/store.js";
import { normalizeSheet } from "../src/smartsheet.js";
import { SHEET_ID, rawSheet } from "./fixtures.js";

function fixture(t, count = 1) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-queue-"));
  const path = join(dir, "test.sqlite");
  const stores = new Set();
  const clock = { value: Date.UTC(2026, 6, 30, 10), context: "model-A:kb-1" };
  const sheet = normalizeSheet(rawSheet({ count }));
  const open = (enabled = true) => {
    const store = openStore(path, SHEET_ID, {
      jarvisEnabled: enabled, jarvisContextVersion: () => clock.context, jarvisNow: () => clock.value,
    });
    stores.add(store);
    return store;
  };
  const close = store => { store.close(); stores.delete(store); };
  const sql = statement => {
    const db = new DatabaseSync(path);
    try { db.exec(statement); } finally { db.close(); }
  };
  t.after(() => {
    for (const store of stores) store.close();
    rmSync(dir, { recursive: true, force: true });
  });
  return { open, close, clock, sheet, save: store => store.saveSheet(sheet, store.beginRun()), sql };
}

test("enabling JARVIS bootstraps historical and manually numbered active ECNs without a second sheet read", t => {
  const f = fixture(t, 4);
  f.sheet.rows[1].status = "Complete and Closed";
  f.sheet.rows[2].ecnNumber = " ";
  f.sheet.rows[3].priority = "Urgent";
  const off = f.open(false);
  f.save(off);
  assert.equal(off.tasks, null);
  assert.equal(off.refreshJarvisSources(), false);
  assert.throws(() => f.sql("SELECT * FROM jarvis_events"), /no such table/);
  f.close(off);
  const store = f.open(), q = store.tasks;
  assert.equal(q.currentVersion("1001"), null);
  assert.equal(q.currentVersion("1002"), null);
  assert.equal(q.materialize(), 2);
  assert.equal(q.claim().rowId, "1003"); // Urgent before the older, standard-priority event.
  f.save(store);
  assert.equal(q.materialize(), 0);
  assert.equal(q.list().length, 2);
});

test("a selected task can run without recovering an expired or claiming an urgent background task", t => {
  const f = fixture(t, 3), store = f.open(), q = store.tasks;
  f.sheet.rows[0].priority = f.sheet.rows[1].priority = "Urgent";
  f.save(store);
  assert.equal(q.materialize("1002"), 1);
  const [selected] = q.list();
  assert.equal(selected.rowId, "1002");
  assert.equal(q.materialize(), 2);
  const abandoned = q.claim();
  assert.equal(abandoned.rowId, "1000");
  f.clock.value += 300000;
  assert.equal(q.claim(selected.id).id, selected.id);
  assert.equal(q.get(abandoned.id).status, "ANALYZING");
  assert.equal(q.claim(selected.id), null);
  assert.equal(q.claim().rowId, "1001");
  assert.equal(q.get(abandoned.id).status, "QUEUED");
});

test("snapshot and outbox roll back together, and task creation and event acknowledgement roll back together", t => {
  const f = fixture(t), store = f.open(), q = store.tasks;
  f.sql("CREATE TRIGGER fault BEFORE INSERT ON jarvis_events BEGIN SELECT RAISE(ABORT, 'injected event failure'); END;");
  assert.throws(() => f.save(store), /injected event failure/);
  assert.equal(store.row("1000"), null);
  assert.equal(store.getMeta("lastSyncAt"), null);
  assert.equal(q.currentVersion("1000"), null);
  f.sql("DROP TRIGGER fault");
  f.save(store);
  f.close(store); // Interruption after the snapshot commit, before dispatch.
  const reopened = f.open().tasks;
  f.sql("CREATE TRIGGER fault BEFORE UPDATE ON jarvis_events BEGIN SELECT RAISE(ABORT, 'injected ack failure'); END;");
  assert.throws(() => reopened.materialize(), /injected ack failure/);
  assert.deepEqual(reopened.list(), []);
  f.sql("DROP TRIGGER fault");
  assert.equal(reopened.materialize(), 1);
  assert.equal(f.open().tasks.materialize(), 0);
  assert.equal(reopened.list().length, 1);
});

test("late result/confirmation cannot attach to a replaced ECN revision, even after ABA or removal and reinsertion", t => {
  const f = fixture(t), store = f.open(), q = store.tasks, row = f.sheet.rows[0];
  f.save(store); q.materialize();
  const original = q.claim();
  row.description += " B"; f.save(store);
  row.description = row.description.slice(0, -2); f.save(store);
  assert.equal(q.materialize(), 2);
  assert.equal(q.get(original.id).status, "STALE");
  assert.equal(q.finish(original.id, original.claimToken, { status: "COMPLETED", result: "late" }), false);
  assert.equal(q.reserveAnalysis(original.id, original.claimToken, { dailyLimit: 5, monthlyLimit: 5 }), false);
  assert.notEqual(q.currentVersion(row.id), original.sourceVersion);
  assert.throws(() => q.retry(original.id, original.sourceVersion), { status: 409 });
  assert.equal(q.list().filter(task => task.status === "STALE").length, 2);
  const current = q.claim();
  f.sheet.rows = []; f.save(store);
  assert.equal(q.currentVersion(row.id), null);
  assert.equal(q.get(current.id).status, "STALE");
  f.sheet.rows = [row]; f.save(store); q.materialize();
  assert.notEqual(q.claim().sourceVersion, current.sourceVersion);
  row.ecnNumber = ""; f.save(store);
  assert.equal(q.currentVersion(row.id), null);
});

test("source revisions track fields, comment edits, attachment identities and published context, including offline changes", t => {
  const f = fixture(t), store = f.open(), q = store.tasks, row = f.sheet.rows[0];
  f.sheet.commentsLoaded = true;
  f.sheet.attachmentsLoaded = true;
  row.attachments = [{ id: "8100", name: "sample.pdf", parentType: "ROW", parentId: row.id }];
  row.discussions = [{ id: "4100", comments: [{ id: "7100", discussionId: "4100", text: "Sample" }] }];
  f.save(store);
  const original = q.currentVersion(row.id);
  row.rowNumber++; row.modifiedAt = "2026-07-31T12:00:00Z"; row.fields.reverse();
  const full = store.row(row.id);
  store.markCommentsSeen(row.id, full.commentsRevision);
  f.save(store); assert.equal(q.currentVersion(row.id), original);
  const versions = new Set([original]);
  for (const edit of [
    () => { row.fields[0].value = "Changed"; },
    () => { row.discussions[0].comments[0].text = "Edited"; },
    () => { row.attachments[0].name = "new-sample.pdf"; },
  ]) {
    edit(); f.save(store); versions.add(q.currentVersion(row.id));
  }
  assert.equal(versions.size, 4);
  f.clock.context = "model-A:kb-2";
  assert.equal(store.refreshJarvisSources(), true);
  versions.add(q.currentVersion(row.id));
  assert.equal(store.refreshJarvisSources(), false);
  f.close(store); f.clock.context = "model-B:kb-2";
  const reboot = f.open();
  versions.add(reboot.tasks.currentVersion(row.id));
  assert.equal(versions.size, 6);
  assert.equal(reboot.tasks.materialize(), 6);
  assert.equal(reboot.tasks.list().filter(task => task.status === "QUEUED").length, 1);
});

test("a disabled observation interval fences a previous approval version even if the visible fields are identical", t => {
  const f = fixture(t), original = f.open(), row = f.sheet.rows[0];
  f.save(original);
  const first = original.tasks.currentVersion(row.id);
  f.close(original);
  const off = f.open(false);
  f.save(off); f.save(off);
  f.close(off);
  const resuming = f.open();
  assert.notEqual(resuming.tasks.currentVersion(row.id), first);
  assert.equal(resuming.tasks.materialize(), 2);
  const current = resuming.tasks.currentVersion(row.id);
  f.close(resuming);
  assert.equal(f.open().tasks.currentVersion(row.id), current);
});

test("only one connection owns a task; a crash recovers after expiry and the previous worker cannot finish", t => {
  const f = fixture(t), first = f.open();
  f.save(first); first.tasks.materialize();
  const t1 = first.tasks.claim();
  const second = f.open(), q = second.tasks;
  assert.equal(q.claim(), null);
  f.close(first);
  f.clock.value += 4 * 60_000;
  assert.equal(q.finish(t1.id, t1.claimToken, { status: "COMPLETED" }), false);
  assert.equal(q.claim(), null);
  f.clock.value += 5000;
  const t2 = q.claim();
  assert.equal(t1.id, t2.id); assert.notEqual(t1.claimToken, t2.claimToken);
  assert.equal(q.finish(t1.id, t1.claimToken, { status: "COMPLETED" }), false);
  assert.equal(q.finish(t2.id, t2.claimToken, { status: "COMPLETED", result: { summary: "done" } }), true);
  f.close(second);
  const done = f.open().tasks.get(t2.id);
  assert.equal(done.attempts, 2);
  assert.deepEqual(done.result, { summary: "done" });
  assert.deepEqual(done.history.map(h => h.status), ["QUEUED", "ANALYZING", "QUEUED", "ANALYZING", "COMPLETED"]);
});

test("temporary failures use bounded persistent backoff, manual retry and both exhaustion dispositions", t => {
  const f = fixture(t), store = f.open(), q = store.tasks;
  f.save(store); q.materialize();
  const [initial] = q.list();
  for (const final of ["FAILED", "BLOCKED"]) {
    for (const delay of [5000, 10000, 0]) {
      const task = q.claim();
      q.finish(task.id, task.claimToken, { status: "FAILED", retryable: true, reason: "provider", onExhaustion: final });
      assert.equal(q.claim(), null);
      const after = q.get(task.id);
      assert.equal(after.status, delay ? "QUEUED" : final);
      assert.equal(after.availableAt, delay ? f.clock.value + delay : 0);
      f.clock.value += delay;
    }
    assert.throws(() => q.retry(initial.id, "expired"), { status: 409 });
    assert.equal(q.retry(initial.id, initial.sourceVersion).status, "QUEUED");
  }
  const claimed = q.claim();
  q.finish(claimed.id, claimed.claimToken, { status: "WAITING_FOR_USER", reason: "setting" });
  assert.equal(q.resumeWaiting("wrong reason"), 0);
  assert.equal(q.resumeWaiting("setting"), 1);
  assert.equal(q.resumeWaiting("setting"), 0);
});

test("budget reservations are atomic, survive restart, never exceed UTC day/month caps and fence stale tokens", t => {
  const f = fixture(t, 3), store = f.open(), q = store.tasks;
  f.clock.value = Date.UTC(2026, 0, 30, 23, 59, 59);
  f.save(store); q.materialize();
  const limit = { dailyLimit: 1, monthlyLimit: 1 };
  const a = q.claim(), b = q.claim();
  const second = f.open().tasks;
  assert.equal(second.reserveAnalysis(a.id, a.claimToken, {dailyLimit: 0, monthlyLimit: 1}), false);
  assert.equal(q.reserveAnalysis(a.id, a.claimToken, limit), true);
  assert.equal(second.reserveAnalysis(a.id, a.claimToken, { dailyLimit: 2, monthlyLimit: 2 }), false);
  assert.equal(second.reserveAnalysis(b.id, b.claimToken, limit), false);
  assert.deepEqual(q.budgetUsage(), { daily: 1, monthly: 1 });
  f.clock.value += 2000;
  assert.deepEqual(second.budgetUsage(), { daily: 0, monthly: 1 });
  assert.equal(q.reserveAnalysis(b.id, b.claimToken, limit), false);
  f.clock.value = Date.UTC(2026, 1, 1);
  assert.deepEqual(f.open().tasks.budgetUsage(), { daily: 0, monthly: 0 });
  assert.equal(second.reserveAnalysis(b.id, b.claimToken, limit), false);
  const c = q.claim();
  assert.equal(q.reserveAnalysis(c.id, c.claimToken, limit), true);
});

test("dependency cycles are rejected; blocked descendants recover or invalidate with the prerequisite", t => {
  const f = fixture(t, 3), store = f.open(), q = store.tasks;
  f.save(store); q.materialize();
  const [child, parent, ancestor] = [0, 1, 2].map(i => q.list().find(task => task.rowId === f.sheet.rows[i].id));
  q.addDependency(child.id, parent.id);
  q.addDependency(parent.id, ancestor.id);
  q.addDependency(parent.id, ancestor.id);
  assert.deepEqual(q.get(parent.id).dependencies, [ancestor.id]);
  assert.throws(() => q.addDependency(ancestor.id, child.id), { status: 409 });
  assert.throws(() => q.addDependency(child.id, child.id), { status: 409 });
  const failed = q.claim(); assert.equal(failed.id, ancestor.id);
  q.finish(failed.id, failed.claimToken, { status: "FAILED", reason: "invalid result" });
  assert.equal(q.get(child.id).status, "BLOCKED");
  assert.equal(q.get(parent.id).status, "BLOCKED");
  assert.throws(() => q.retry(child.id, child.sourceVersion), { status: 409 });
  q.retry(ancestor.id, ancestor.sourceVersion);
  for (const prerequisite of [ancestor, parent, child]) {
    const task = q.claim(); assert.equal(task.id, prerequisite.id);
    q.finish(task.id, task.claimToken, { status: "COMPLETED", result: { summary: "checked" } });
  }
  f.sheet.rows[2].status = "Declined"; f.save(store);
  assert.equal(q.get(ancestor.id).status, "STALE");
  assert.equal(q.get(parent.id).status, "BLOCKED");
  assert.equal(q.get(child.id).status, "BLOCKED");
  assert.equal(q.claim(), null);
});

test("calendar deadlines migrate, survive restart, order equal priorities and protect concurrent edits", t=>{
  const f=fixture(t,2);
  let store=f.open();
  f.save(store);store.tasks.materialize();
  const original=store.tasks.list().find(task=>task.rowId==="1001");
  f.close(store);
  f.sql("ALTER TABLE jarvis_tasks DROP COLUMN due_date"); // Pre-deadline Phase 1 database.
  store=f.open();
  const q=store.tasks;
  const set=(previous,value)=>q.setDeadline(original.id,original.sourceVersion,previous,value);
  assert.equal(q.get(original.id).dueDate,null);
  assert.throws(()=>set(null,"2027-02-29"),{status:400});
  set(null,"2028-02-29");
  assert.throws(()=>set(null,"2028-03-01"),{status:409});
  assert.equal(f.open().tasks.get(original.id).dueDate,"2028-02-29");
  assert.equal(q.claim().id,original.id);
  set("2028-02-29",null);
  assert.equal(q.get(original.id).availableAt,0);
  assert.equal(q.get(original.id).dueDate,null);
  f.sheet.rows[1].description="New version";f.save(store);
  assert.throws(()=>set(null,"2028-03-01"),{status:409});
});
