import { AiError } from "../ai/attachments.js";
import { emptyKnowledge } from "../ai/knowledge.js";
import { createArchiveReader } from "../archive/reader.js";
import { createArchiveService } from "../archive/service.js";
import { unavailable } from "./mongo-store.js";
import { archiveTables, memoryTables, queryView, restoreRows, rowsOf } from "./records.js";

async function readOrWrite(operation) {
  try { return await operation(); }
  catch (error) {
    if (error instanceof AiError) throw error;
    throw unavailable();
  }
}

export function createKnowledgeRuntime(store) {
  const memoryDb = queryView(memoryTables);
  let current, failure, pendingRefresh, closing, archiveCache;
  let tail = Promise.resolve();

  function enqueue(operation) {
    if (closing) return Promise.reject(unavailable());
    const job = tail.then(operation);
    tail = job.catch(() => {});
    return job;
  }

  async function synchronize() {
    try {
      const head = await store.requiredHead();
      const old = current?.head;
      const official = head.official === old?.official && current ? current.official :
        head.official ? await store.official(head.official) : emptyKnowledge;
      let editions = current?.editions;
      if (!current || head.editions !== old.editions) {
        const index = head.editions ? await store.json(head.editions) : {};
        editions = new Map();
        for (const [base,version] of Object.entries(index)) {
          const prior = current?.editions.get(base);
          editions.set(base, prior?.version === version ? prior :
            {version,content:JSON.stringify(await store.json(version))});
        }
      }
      let memory = current?.memory;
      if (!current || head.memory !== old.memory) {
        memory = await store.readRows(head.memory,memoryTables);
        restoreRows(memoryDb,memoryTables,memory);
      }
      current = {head,official,editions,memory};
      failure = undefined;
      return current;
    } catch (error) {
      failure = error instanceof AiError ? error : unavailable();
      throw failure;
    }
  }

  function refresh() {
    if (closing) return Promise.reject(unavailable());
    pendingRefresh ??= enqueue(synchronize).finally(() => { pendingRefresh = undefined; });
    return pendingRefresh;
  }
  function ready() {
    if (failure) throw failure;
    if (!current || closing) throw unavailable();
    return current;
  }

  // Keep the public read view unchanged until the database acknowledges the
  // new revision. The callback must only modify its private, synchronous view.
  function mutateMemory(work) {
    return enqueue(async () => {
      const snapshot = await synchronize();
      const db = queryView(memoryTables,snapshot.memory);
      let value, memory;
      try {
        value = work(db);
        if (value?.then) throw new TypeError("Approval memory changes must be synchronous");
        memory = rowsOf(db,memoryTables);
      } finally { db.close(); }
      const expected = {official:snapshot.head.official,memory:snapshot.head.memory};
      const pointer = await readOrWrite(() => store.putRows(memoryTables,memory,expected.memory));
      if (pointer !== expected.memory) {
        await readOrWrite(() => store.commit(expected,{memory:pointer}));
        restoreRows(memoryDb,memoryTables,memory);
        current = {...snapshot,head:{...snapshot.head,memory:pointer},memory};
      }
      return value;
    });
  }

  async function archiveSnapshot() {
    const {head,official} = await refresh();
    if (!archiveCache || archiveCache.pointer !== head.archive) {
      const rows = readOrWrite(() => store.readRows(head.archive,archiveTables));
      archiveCache = {pointer:head.archive,rows};
      rows.catch(() => { if (archiveCache?.rows === rows) archiveCache = undefined; });
    }
    return {head,official,rows:await archiveCache.rows};
  }
  async function commitArchive(head, rows) {
    await readOrWrite(async () => {
      const archive = await store.putRows(archiveTables,rows,head.archive);
      const editions = await store.putEditions(rows);
      await store.commit({official:head.official,archive:head.archive,editions:head.editions},{archive,editions});
    });
    // A refresh already in flight might have read the previous pointer. Always
    // queue a new read after the archive publication for read-your-writes.
    await enqueue(synchronize);
  }

  return {
    refresh, memoryDb, mutateMemory, archiveSnapshot, commitArchive,
    official:() => ready().official,
    edition(base,includeContent) {
      const edition = ready().editions.get(base);
      return edition && (includeContent ? edition : {version:edition.version});
    },
    close() {
      closing ??= tail.then(() => memoryDb.close());
      return closing;
    },
  };
}

export function createSharedArchiveService(config, runtime, reader = createArchiveReader(config)) {
  const stop = new AbortController();
  const pending = new Set();
  let busy = false;
  const withStop = signal => AbortSignal.any([signal,stop.signal]);
  const source = {
    version:signal => reader.version(withStop(signal)),
    snapshot:(version,signal) => reader.snapshot(version,withStop(signal)),
    row:(id,signal) => reader.row(id,withStop(signal)),
  };
  function checkRunning() {
    if (stop.signal.aborted) throw new AiError(503,"Обработка архива завершается.");
  }
  function run(method,...args) {
    checkRunning();
    const exclusive = method === "scan" || method === "publish";
    if (exclusive && busy) throw new AiError(409,"Архив уже обрабатывается. Дождись завершения операции.");
    if (exclusive) busy = true;
    const job = (async () => {
      const {head,official,rows} = await runtime.archiveSnapshot();
      checkRunning();
      const db = queryView(archiveTables,rows);
      let service;
      try {
        service = createArchiveService({...config,archiveMergedThrough:head.archiveMergedThrough,knowledgeSource:{official:() => official}},source,db);
        const result = await service[method](...args);
        if (method === "list") return {...result,busy};
        if (method === "detail") return result;
        checkRunning();
        await runtime.commitArchive(head,rowsOf(db,archiveTables));
        return result;
      } finally {
        if (service) await service.close();
        else db.close();
      }
    })().finally(() => { pending.delete(job); if (exclusive) busy = false; });
    pending.add(job);
    return job;
  }
  return {
    list:query => run("list",query),
    detail:id => run("detail",id),
    scan:input => run("scan",input),
    publish:input => run("publish",input),
    decide:(action,input) => run("decide",action,input),
    async close() { stop.abort(); await Promise.allSettled(pending); },
  };
}
