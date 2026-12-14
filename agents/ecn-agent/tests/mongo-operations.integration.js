import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { MongoClient } from "mongodb";
import { knowledgeSettings } from "../src/config.js";
import { openOperations } from "../src/operations/runtime.js";
import { operationRepository } from "../src/operations/repository.js";
import { migrate, signature } from "../src/operations/import.js";
import { emptyTables, families } from "../src/operations/model.js";
import { openStore } from "../src/store.js";
import { openNumberingStore } from "../src/numbering-store.js";
import { createNumberer } from "../src/numbering.js";
import { createMonitor } from "../src/monitor.js";
import { createCommentService } from "../src/comment-service.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

// Opt-in test. The randomly named database contains only synthetic records.
test("MongoDB synchronizes two agents, fences old writers and preserves completed work", async t => {
  const { uri } = knowledgeSettings();
  const database = "ecn_test_" + randomUUID().replaceAll("-", "").slice(0, 24);
  const client = new MongoClient(uri, { promoteBuffers: true, serverSelectionTimeoutMS: 8000 });
  const db = client.db(database);
  let isolated = false;
  const clients = [];
  t.after(async () => {
    try {
      await Promise.allSettled(clients.map(c => c.close()));
      if (isolated && /^ecn_test_[0-9a-f]{24}$/.test(database) && db.databaseName === database)
        await db.dropDatabase();
    } finally {
      await client.close();
    }
  });
  await client.connect();
  assert.equal((await db.listCollections().toArray()).length, 0);
  isolated = true;
  const repo = operationRepository(client, db, SHEET_ID);
  const data = Object.fromEntries(families.map(f => [f, emptyTables(f)]));
  data.main.meta.push({ key: "sheetId", value: JSON.stringify(SHEET_ID) });
  data.numbering.numbering_counters.push({ day: "20261117", last_sequence: 9 });
  assert.equal((await migrate(repo, data)).changed, true);
  const head = await repo.head();
  assert.equal(signature(await repo.readBackup(head.imports[0].backup)), signature(data));
  const first = await openOperations({ uri, database }, SHEET_ID);
  clients.push(first);
  const second = await openOperations({ uri, database }, SHEET_ID);
  clients.push(second);
  const stores = clients.map(operations => openStore(null, SHEET_ID, { operations, jarvisEnabled: true }));
  const ledgers = clients.map(operations => openNumberingStore(null, { operations }));
  const sheet = normalizedSheet();
  const row = sheet.rows[0];
  Object.assign(row, { ecnNumber: "", numberOccupied: false, numberWritable: true });
  const writes = [];
  const api = {
    async readSheet() {
      return { version: 1, rows: [{ ...row }] };
    },
    async readInventory() {
      return { rows: [] };
    },
    async readRow() {
      return { ...row };
    },
    async assignNumber(id, number) {
      writes.push([id, number]);
      Object.assign(row, { ecnNumber: number, numberOccupied: true });
    },
  };
  const monitors = clients.map((operations, i) => {
    const store = stores[i];
    const numberer = createNumberer({
      api,
      ledger: ledgers[i],
      addEvent: store.addEvent,
      enabled: true,
      assertOwner: operations.assertOwner,
      archiveSheetId: "9000",
      archiveColumnId: "9001",
      wait: async () => {},
    });
    return createMonitor({
      operations,
      store,
      numberer,
      pollSeconds: 3600,
      tokenConfigured: true,
      reader: { read: async () => structuredClone(sheet) },
    });
  });
  try {
    const results = await Promise.all(monitors.map(m => m.sync()));
    assert.equal(
      results.every(r => r.ok),
      true,
      JSON.stringify(results),
    );
    assert.deepEqual(writes, [[row.id, "20261117-10"]]);
    await Promise.all(clients.map(c => c.refresh()));
    for (const ledger of ledgers) assert.equal(ledger.assignment(row.id).state, "assigned");
    stores[0].tasks.materialize();
    await second.refresh();
    const task = stores[1].tasks.claim();
    assert.ok(task);
    await first.refresh();
    assert.equal(stores[0].tasks.claim(), null);
    stores[1].tasks.finish(task.id, task.claimToken, { status: "COMPLETED", result: { ok: true } });
    await first.refresh();
    assert.equal(stores[0].tasks.get(task.id).status, "COMPLETED");
    stores[0].tasks.setDeadline(task.id, task.sourceVersion, null, "2026-12-22");
    await second.refresh();
    assert.equal(stores[1].tasks.get(task.id).dueDate, "2026-12-22");
    let posts = 0;
    const comments = clients.map((operations, i) =>
      createCommentService({
        operations,
        sheetId: SHEET_ID,
        store: stores[i],
        refresh: async () => {},
        writer: {
          async postComment() {
            posts++;
            return { commentId: "987", discussionId: "321" };
          },
        },
      }),
    );
    const message = { operationId: randomUUID(), rowId: row.id, text: "Synthetic verification" };
    assert.equal((await comments[0].submit(message)).status, "sent");
    await second.refresh();
    assert.equal((await comments[1].submit(message)).status, "sent");
    assert.equal(posts, 1);
    await Promise.all(comments.map(c => c.close()));
    ledgers[0].reserve("444", "20261117");
    assert.throws(() => ledgers[1].reserve("555", "20261117"), { status: 409 });
    assert.equal(ledgers[1].assignment("555"), null);
    await second.refresh();
    assert.equal(ledgers[1].reserve("555", "20261117").number, "20261117-12");
    ledgers[1].markAttempted("555");
    await first.refresh();
    assert.equal(ledgers[0].markAttempted("555"), null);
    assert.equal(ledgers[0].assignment("555").state, "attempted");
    assert.equal((await migrate(repo, data)).changed, false);
    const stolen = await repo.acquire("analysis", head.dataset);
    assert.equal(await repo.acquire("analysis", head.dataset), null);
    await db
      .collection("ecn_control")
      .updateOne({ _id: SHEET_ID }, { $set: { "leases.analysis.until": new Date(0) } });
    const replacement = await repo.acquire("analysis", head.dataset);
    assert.ok(replacement);
    assert.equal(await repo.renew(stolen), false);
    await repo.release(stolen);
    await repo.assertOwner(head.dataset, [replacement]);
    await assert.rejects(
      repo.commit({
        family: "numbering",
        dataset: head.dataset,
        revision: (await repo.head()).revisions.numbering,
        changes: [],
        leases: [stolen],
      }),
      { status: 409 },
    );
    await repo.release(replacement);
    const extra = structuredClone(data);
    extra.numbering.numbering_counters[0].last_sequence = 21;
    assert.equal((await migrate(repo, extra)).changed, true);
    await second.refresh();
    assert.equal(ledgers[1].reserve("777", "20261117").number, "20261117-22");
    assert.equal(stores[1].tasks.get(task.id).status, "COMPLETED");
    assert.equal(stores[1].tasks.get(task.id).dueDate, "2026-12-22");
    assert.equal(ledgers[1].assignment("555").state, "attempted");
  } finally {
    await Promise.all(monitors.map(m => m.stop()));
    for (const s of [...stores, ...ledgers]) s.close();
  }
});
