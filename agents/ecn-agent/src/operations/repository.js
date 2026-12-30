import { randomUUID } from "node:crypto";
import { gzipSync, gunzipSync } from "node:zlib";
import { mongoKnowledgeStore } from "../knowledge/mongo-store.js";
import {
  keys,
  families,
  collections,
  recordKey,
  ordered,
  hash,
  emptyTables,
  changed,
  unavailable,
  uninitialized,
  OperationalError,
} from "./model.js";

const leaseDuration = 45_000;
const transactionWindowMs = 20_000;
const roles = new Set(["monitor", "analysis", "preparation", "telegram", "workflow"]);
const corrupt = () => new OperationalError(503, "Нарушена целостность рабочего хранилища MongoDB.");

export async function connectOperations(settings, sheet) {
  const { MongoClient } = await import("mongodb");
  let client;
  try {
    client = new MongoClient(settings.uri, {
      serverSelectionTimeoutMS: 7000,
      connectTimeoutMS: 7000,
      socketTimeoutMS: 30000,
      promoteBuffers: true,
      readPreference: "primary",
      retryWrites: true,
      writeConcern: { w: "majority" },
      readConcern: { level: "majority" },
    });
    await client.connect();
    return operationRepository(client, client.db(settings.database), sheet);
  } catch {
    await client?.close();
    throw unavailable();
  }
}

export function operationRepository(client, db, sheet) {
  const control = db.collection("ecn_control"),
    assets = mongoKnowledgeStore(db, "op_");
  const head = options => control.findOne({ _id: sheet }, options);
  // Device presence must not advance the revision of a sheet or invalidate
  // another laptop's current write. Each installation only updates its key.
  async function deviceStatus({dataset,device}) {
    if (device) {
      if (!/^[0-9a-f]{16}$/.test(device.id)) throw unavailable();
      const saved=await control.updateOne({_id:sheet,dataset},{$set:{["devices."+device.id]:device}});
      if (!saved.matchedCount) throw unavailable();
      return;
    }
    const record=await control.findOne({_id:sheet,dataset},{projection:{devices:1}});
    if (!record) throw unavailable();
    return Object.values(record.devices || {});
  }
  const collection = family => db.collection(collections[family]);
  async function prepare() {
    for (const f of families) await collection(f).createIndex({ dataset: 1, rev: 1 });
    const ledger = collection("numbering");
    const partialFilterExpression = { table: "numbering_assignments", deleted: false };
    await ledger.createIndex({ dataset: 1, "row.number": 1 }, { unique: true, partialFilterExpression });
    await ledger.createIndex(
      { dataset: 1, "row.day": 1, "row.sequence": 1 },
      { unique: true, partialFilterExpression },
    );
  }
  async function encode(dataset, family, change, rev) {
    const { table, key, row } = change;
    if (!Object.hasOwn(keys[family], table) || (row && recordKey(family, table, row) !== key)) throw corrupt();
    const doc = { _id: hash([dataset, table, key]), dataset, table, key, rev, deleted: row === null };
    if (row !== null) {
      const value = ordered(row);
      doc.hash = hash(value);
      if (Buffer.byteLength(JSON.stringify(value)) > 8 * 1024 * 1024) doc.blob = await assets.putJson(value);
      else doc.row = value;
    }
    return doc;
  }
  async function decode(family, doc) {
    if (!Object.hasOwn(keys[family], doc.table) || hash([doc.dataset, doc.table, doc.key]) !== doc._id)
      throw corrupt();
    const row = doc.deleted ? null : doc.blob ? await assets.json(doc.blob) : doc.row;
    if (!doc.deleted && (!row || recordKey(family, doc.table, row) !== doc.key || hash(ordered(row)) !== doc.hash))
      throw corrupt();
    return { table: doc.table, key: doc.key, row };
  }
  async function readFamily(dataset, family, query, session) {
    const result = [];
    const cursor = collection(family).find({ dataset, ...query }, { session });
    for await (const doc of cursor) result.push(await decode(family, doc));
    return result;
  }
  async function snapshot(known = {}) {
    // A snapshot session makes the pointers and all three row sets one view,
    // including when a laptop imports another history during a read.
    const session = client.startSession({ snapshot: true });
    try {
      const state = await head({ session });
      if (!state) throw uninitialized();
      if (state.format !== 1) throw corrupt();
      const reset = known.dataset !== state.dataset,
        changes = {};
      for (const f of families) {
        if (reset || known.revisions?.[f] !== state.revisions[f])
          changes[f] = await readFamily(
            state.dataset,
            f,
            reset ? { deleted: false } : { rev: { $gt: known.revisions[f] } },
            session,
          );
      }
      return { dataset: state.dataset, revisions: state.revisions, reset, changes };
    } finally {
      await session.endSession();
    }
  }
  function guard(filter, leases) {
    const alive = [];
    for (const { role, token } of leases) {
      if (!roles.has(role)) throw changed();
      filter["leases." + role + ".token"] = token;
      alive.push({ $gt: ["$leases." + role + ".until", "$$NOW"] });
    }
    if (alive.length) filter.$expr = { $and: alive };
    return filter;
  }
  async function commit({ dataset, family, revision, changes, leases = [] }) {
    // Driver 7.8+ ignores timeoutMS. Share a deadline across callback retries
    // and batches, then bound the server's commit phase separately.
    const deadline = performance.now() + transactionWindowMs;
    function checkDeadline() {
      if (performance.now() >= deadline) throw unavailable();
    }
    const rev = revision + 1;
    const docs = [];
    for (const change of changes) docs.push(await encode(dataset, family, change, rev));
    const session = client.startSession();
    const field = "revisions." + family;
    try {
      await session.withTransaction(
        async () => {
          checkDeadline();
          const filter = guard({ _id: sheet, dataset, [field]: revision }, leases);
          const ok = await control.updateOne(filter, { $inc: { [field]: 1 } }, { session });
          if (!ok.matchedCount) throw changed();
          for (let at = 0; at < docs.length; at += 300) {
            checkDeadline();
            await collection(family).bulkWrite(
              docs.slice(at, at + 300).map(doc => ({
                replaceOne: { filter: { _id: doc._id }, replacement: doc, upsert: true },
              })),
              { session },
            );
          }
          checkDeadline();
        },
        { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" }, maxCommitTimeMS: transactionWindowMs },
      );
    } catch (error) {
      if (error.code === 11000) throw changed();
      throw error;
    } finally {
      await session.endSession();
    }
    return rev;
  }
  async function acquire(role, dataset) {
    if (!roles.has(role)) throw changed();
    const field = "leases." + role,
      token = randomUUID();
    const ok = await control.updateOne(
      { _id: sheet, dataset, $expr: { $lte: [{ $ifNull: ["$" + field + ".until", new Date(0)] }, "$$NOW"] } },
      [{ $set: { [field]: { token, until: { $add: ["$$NOW", leaseDuration] } } } }],
    );
    return ok.matchedCount ? { role, token, dataset } : null;
  }
  async function renew(lease) {
    const path = "leases." + lease.role + ".until";
    const ok = await control.updateOne(guard({ _id: sheet, dataset: lease.dataset }, [lease]), [
      { $set: { [path]: { $add: ["$$NOW", leaseDuration] } } },
    ]);
    return Boolean(ok.matchedCount);
  }
  async function release({ role, token, dataset }) {
    await control.updateOne(
      { _id: sheet, dataset, ["leases." + role + ".token"]: token },
      { $unset: { ["leases." + role]: "" } },
    );
  }
  async function assertOwner(dataset, leases) {
    if (!(await control.findOne(guard({ _id: sheet, dataset }, leases), { projection: { _id: 1 } }))) throw changed();
  }
  async function stage(dataset, tables) {
    for (const f of families) {
      const batch = [];
      const flush = async () => {
        if (batch.length) await collection(f).insertMany(batch.splice(0));
      };
      for (const [table, rows] of Object.entries(tables[f]))
        for (const row of rows) {
          batch.push(await encode(dataset, f, { table, key: recordKey(f, table, row), row }, 0));
          if (batch.length === 400) await flush();
        }
      await flush();
    }
  }
  async function datasetTables(dataset) {
    const tables = {};
    for (const f of families) {
      tables[f] = emptyTables(f);
      for (const change of await readFamily(dataset, f, { deleted: false })) tables[f][change.table].push(change.row);
    }
    return tables;
  }
  async function activate(previous, dataset, imports) {
    const next = { format: 1, dataset, revisions: { main: 0, reviews: 0, numbering: 0 }, imports, leases: {} };
    if (!previous) {
      try {
        await control.insertOne({ _id: sheet, ...next });
      } catch (error) {
        if (error.code === 11000) throw changed();
        throw error;
      }
    } else {
      const filter = { _id: sheet, dataset: previous.dataset };
      for (const f of families) filter["revisions." + f] = previous.revisions[f];
      filter.$expr = {
        $and: [...roles].map(role => ({ $lte: [{ $ifNull: ["$leases." + role + ".until", new Date(0)] }, "$$NOW"] })),
      };
      if (!(await control.updateOne(filter, { $set: next })).matchedCount) throw changed();
    }
  }
  async function backup(tables) {
    const pointers = {};
    for (const f of families) pointers[f] = await assets.putBytes(gzipSync(JSON.stringify(tables[f])));
    return pointers;
  }
  async function readBackup(pointers) {
    const tables = {};
    for (const f of families) tables[f] = JSON.parse(gunzipSync(await assets.bytes(pointers[f])).toString("utf8"));
    return tables;
  }
  return {
    head,
    deviceStatus,
    prepare,
    snapshot,
    commit,
    acquire,
    renew,
    release,
    assertOwner,
    stage,
    datasetTables,
    activate,
    backup,
    readBackup,
    close: () => client.close(),
  };
}
