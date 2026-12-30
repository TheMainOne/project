import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNumberingStore } from "../src/numbering-store.js";
import { openStore } from "../src/store.js";
import { emptyTables, families, recordKey, changed } from "../src/operations/model.js";
import { createProjection } from "../src/operations/projection.js";
import { operationRepository } from "../src/operations/repository.js";
import {
  mergeOperational,
  validate,
  readLegacy,
  verifyNumbering,
  migrate,
  signature,
} from "../src/operations/import.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

const empty = () => Object.fromEntries(families.map(f => [f, emptyTables(f)]));
function journal(t) {
  const directory = mkdtempSync(join(tmpdir(), "ecn-operations-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return {
    databasePath: join(directory, "ecn.sqlite"),
    numberingDatabasePath: join(directory, "numbering.sqlite"),
    reviewDatabasePath: join(directory, "ai-reviews.sqlite"),
    sheetId: SHEET_ID,
  };
}

test("MongoDB retries share one deadline and an expired batch cannot enter commit", async t => {
  let time = 0;
  t.mock.method(performance, "now", () => time);
  const changes = Array.from({ length: 301 }, (_, i) => ({ table: "meta", key: String(i), row: null }));
  for (const delay of ["none", "retry", "first batch", "last batch"]) {
    let revisions = 0, batches = 0, committed = false, ended = false;
    const session = {
      async withTransaction(work, options) {
        assert.equal(options.maxCommitTimeMS, 20_000);
        assert.equal(options.writeConcern.w, "majority");
        assert.equal(options.readConcern.level, "snapshot");
        await work();
        if (delay === "retry") {
          time += 20_000;
          await work();
        }
        committed = true;
      },
      async endSession() { ended = true; },
    };
    const collection = {
      async updateOne() { revisions++; return { matchedCount: 1 }; },
      async bulkWrite() {
        batches++;
        if (delay === (batches === 1 ? "first batch" : "last batch")) time += 20_000;
      },
    };
    const repo = operationRepository({ startSession: () => session }, { collection: () => collection }, SHEET_ID);
    const result = repo.commit({ dataset: "sample", family: "main", revision: 3, changes });
    if (delay === "none") assert.equal(await result, 4);
    else await assert.rejects(result, { status: 503 });
    assert.equal(revisions, 1);
    assert.equal(batches, delay === "first batch" ? 1 : 2);
    assert.equal(committed, delay === "none");
    assert.equal(ended, true);
  }
});

test("an unacknowledged numbering transaction rolls back both the counter and assignment", t => {
  let fail = false;
  const commits = [];
  const view = createProjection("numbering", changes => {
    if (fail) throw changed();
    commits.push(changes);
  });
  t.after(() => view.dispose());
  const ledger = openNumberingStore(null, { operations: { database: () => view.database } });
  ledger.observeNumbers(["20261117-03", "20261117-01"]);
  ledger.observeNumbers(["20261117-02"]);
  assert.equal(commits.length, 1);
  fail = true;
  assert.throws(() => ledger.reserve("41", "20261117"), { status: 409 });
  assert.equal(ledger.assignment("41"), null);
  fail = false;
  assert.equal(ledger.reserve("42", "20261117").number, "20261117-04");
  assert.equal(commits.at(-1).length, 2);
  assert.equal(ledger.markAttempted("42").state, "attempted");
  assert.equal(ledger.markAttempted("42"), null);
});

test("the in-memory view applies remote deletes and complete replacements without publishing them back", t => {
  const commits = [];
  const view = createProjection("main", changes => commits.push(changes));
  t.after(() => view.dispose());
  const meta = { key: "sheetId", value: JSON.stringify(SHEET_ID) };
  const change = { table: "meta", key: recordKey("main", "meta", meta), row: meta };
  view.apply([change], true);
  const store = openStore(null, SHEET_ID, { operations: { database: () => view.database }, jarvisEnabled: true });
  assert.equal(commits.length, 0);
  store.saveSheet(normalizedSheet(), store.beginRun());
  const batch = commits.at(-1);
  assert.ok(["rows", "events", "jarvis_events", "jarvis_sources"].every(table => batch.some(r => r.table === table)));
  const row = batch.find(r => r.table === "rows");
  view.apply([{ ...row, row: null }], false);
  assert.equal(store.state().counts.all, 0);
  view.apply([change, ...batch], true);
  assert.equal(store.state().counts.all, 1);
  assert.equal(commits.length, 2);
  store.tasks.materialize();
  assert.equal(store.tasks.list().length, 1);
});

test("the importer locks a running legacy writer and retains uncertain attempts and task deadlines", t => {
  const config = journal(t);
  const store = openStore(config.databasePath, SHEET_ID, { jarvisEnabled: true });
  store.saveSheet(normalizedSheet(), store.beginRun());
  store.tasks.materialize();
  const [task] = store.tasks.list();
  store.tasks.setDeadline(task.id, task.sourceVersion, null, "2026-12-25");
  store.close();
  const ledger = openNumberingStore(config.numberingDatabasePath);
  try {
    ledger.reserve("91", "20261117");
    ledger.markAttempted("91");
    assert.throws(() => readLegacy(config, { lock: true }), /занята/);
  } finally {
    ledger.close();
  }
  const source = readLegacy(config, { lock: true });
  try {
    validate(source.tables);
    assert.equal(source.tables.numbering.numbering_assignments[0].state, "attempted");
    assert.equal(source.tables.main.jarvis_tasks[0].due_date, "2026-12-25");
    assert.equal(source.tables.main.jarvis_history.length, 2);
  } finally {
    source.close();
  }
});

test("independent ledgers take the daily maximum, retain bindings and reject collisions", () => {
  const cloud = empty(),
    other = empty();
  const item = { row_id: "42", day: "20261117", sequence: 4, number: "20261117-04", state: "assigned" };
  cloud.numbering.numbering_counters.push({ day: item.day, last_sequence: 8 });
  cloud.numbering.numbering_assignments.push(item);
  other.numbering.numbering_counters.push({ day: item.day, last_sequence: 6 });
  other.numbering.numbering_assignments.push({
    ...item,
    row_id: "43",
    sequence: 6,
    number: "20261117-06",
    state: "uncertain",
  });
  const merged = mergeOperational(cloud, other);
  validate(merged);
  verifyNumbering(merged.numbering, cloud.numbering);
  assert.equal(merged.numbering.numbering_assignments.length, 2);
  assert.equal(merged.numbering.numbering_counters[0].last_sequence, 8);
  assert.throws(() => verifyNumbering(other.numbering, cloud.numbering));
  other.numbering.numbering_assignments = [{ ...item, row_id: "44" }];
  assert.throws(() => mergeOperational(cloud, other), /numbering_assignments/);
  other.numbering.numbering_assignments = [{ ...item, number: "20261117-05", sequence: 5 }];
  assert.throws(() => mergeOperational(cloud, other), /numbering_assignments/);
});

test("the same current ECN on two laptops retains one task, its deadline and expense records", () => {
  function snapshot(id, version) {
    const data = empty();
    data.main.meta.push({ key: "lastSyncAt", value: JSON.stringify("2026-12-12") });
    data.main.jarvis_sources.push({ row_id: "55", source_version: version, fingerprint: "same" });
    data.main.jarvis_events.push({ id: 1, row_id: "55", source_version: version });
    data.main.jarvis_tasks.push({ id, event_id: 1, status: "WAITING_FOR_USER" });
    data.main.jarvis_history.push({ id: 1, task_id: id, at: version, status: "WAITING_FOR_USER" });
    return data;
  }
  const a = snapshot("task-a", "v1"),
    b = snapshot("task-b", "v2");
  b.main.jarvis_tasks[0].due_date = "2026-12-20";
  b.main.jarvis_analysis_reservations.push({ token: "once", task_id: "task-b", at: 1 });
  const merged = mergeOperational(a, b);
  validate(merged);
  assert.equal(merged.main.jarvis_tasks.length, 1);
  assert.equal(merged.main.jarvis_tasks[0].due_date, "2026-12-20");
  assert.equal(merged.main.jarvis_analysis_reservations[0].task_id, "task-a");
  assert.deepEqual(
    merged.main.jarvis_history.map(r => r.task_id),
    ["task-a", "task-a"],
  );
  b.main.jarvis_sources[0].fingerprint = "superseded";
  const different = mergeOperational(a, b);
  validate(different);
  assert.equal(different.main.jarvis_tasks.length, 2);
  assert.equal(different.main.jarvis_tasks[1].status, "STALE");
  assert.equal(different.main.jarvis_tasks[1].event_id, different.main.jarvis_events[1].id);
});

test("discussion delivery keys follow remapped event IDs and keep their original receipt", () => {
  const a = empty(),
    b = empty();
  a.main.events.push({ id: 7, row_id: "41", kind: "discussion" });
  b.main.events.push({ id: 7, row_id: "42", kind: "discussion" });
  const spec = { kind: "discussion", key: "discussion/7" };
  b.main.tg_outbox.push({
    id: 5,
    bot: "bot",
    peer: "chat",
    event: spec.key,
    spec: JSON.stringify(spec),
    state: "sent",
  });
  const combined = mergeOperational(a, b);
  validate(combined);
  const [delivery] = combined.main.tg_outbox;
  assert.equal(combined.main.events.find(e => e.row_id === "42").id, 8);
  assert.equal(delivery.event, "discussion/8");
  assert.equal(JSON.parse(delivery.spec).key, delivery.event);
  assert.equal(delivery.state, "sent");
  assert.deepEqual(mergeOperational(combined, b), combined);
});

test("an incomplete readback never activates a partial migration, and reimports do not rewind the current state", async () => {
  const source = empty();
  source.main.meta.push({ key: "sheetId", value: JSON.stringify(SHEET_ID) });
  let activated = false;
  const repo = {
    head: async () => null,
    prepare: async () => {},
    backup: t => t,
    readBackup: t => t,
    stage: async () => {},
    datasetTables: async () => empty(),
    activate: async () => {
      activated = true;
    },
  };
  await assert.rejects(migrate(repo, source), /проверка перенесённых/i);
  assert.equal(activated, false);
  repo.head = async () => ({ imports: [{ signature: signature(source) }] });
  assert.equal((await migrate(repo, source)).changed, false);
  assert.equal(activated, false);
});
