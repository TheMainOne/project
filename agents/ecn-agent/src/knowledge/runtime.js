import { AiError } from "../ai/attachments.js";
import { emptyKnowledge } from "../ai/knowledge.js";
import { createArchiveReader } from "../archive/reader.js";
import { createArchiveService } from "../archive/service.js";
import { validateCoordinatorRules } from "../routing/coordinator.js";
import { validateReview } from "../rules/decisions.js";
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
  let current, failure, pendingRefresh, closing, archiveCache, studyCache, implementationCache;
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
      // Coordinator decisions are versioned independently of the procedural
      // library, archive and personal corrections.
      const coordinator = !head.coordinatorRoutes ? null :
        old?.coordinatorRoutes===head.coordinatorRoutes ? current.coordinator :
          validateCoordinatorRules(await store.json(head.coordinatorRoutes));
      const review = !head.routeReview ? null :
        old?.routeReview===head.routeReview && old.ruleStudy===head.ruleStudy ? current.review :
          validateReview(await store.json(head.routeReview),head.ruleStudy);
      current = {head,official,editions,memory,coordinator,review};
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

  // Load evidence only in the Rules Center. Normal ECN monitoring only
  // needs the small log of explicit decisions.
  async function ruleSnapshot() {
    const {head,official,review}=await refresh();
    if (!head.ruleStudy) return {head,official,review,study:null};
    if (studyCache?.pointer!==head.ruleStudy) {
      const data=readOrWrite(()=>store.json(head.ruleStudy));
      studyCache={pointer:head.ruleStudy,data};
      data.catch(()=>{if (studyCache?.data===data) studyCache=undefined;});
    }
    return {head,official,review,study:await studyCache.data};
  }
  function commitRules(head,{study,review}) {
    return enqueue(async()=>{
      await readOrWrite(async()=>{
        const expected={official:head.official,ruleStudy:head.ruleStudy ?? {$exists:false},
          routeReview:head.routeReview ?? {$exists:false}};
        const changes={};
        if (study) {
          changes.ruleStudy=await store.putJson(study);
          const saved=await store.json(changes.ruleStudy);
          if (saved.official!==head.official || saved.format!==1) throw unavailable();
        }
        if (review) {
          const pointer=changes.ruleStudy || head.ruleStudy;
          changes.routeReview=await store.putJson({...review,study:pointer});
          validateReview(await store.json(changes.routeReview),pointer);
        }
        await store.commit(expected,changes);
      });
      await synchronize();
    });
  }

  // Keep the implementation evidence and the coordinator's decisions separate
  // from the handbook, published precedents and Pre-Approval workflows. Only
  // the implementation panel needs the historical extracts.
  async function implementationSnapshot() {
    const {head}=await refresh();
    const pointer=head.implementationStudy;
    if (!pointer) return {head,study:null,review:null};
    if (implementationCache?.pointer!==pointer) {
      const data=readOrWrite(()=>store.json(pointer));
      implementationCache={pointer,data};
      data.catch(()=>{if (implementationCache?.data===data) implementationCache=undefined;});
    }
    const study=await implementationCache.data;
    const review=head.implementationReview ? await readOrWrite(()=>store.json(head.implementationReview)) : null;
    if (study?.format!==1 || !Array.isArray(study.cases) || (head.implementationReview &&
        (review?.format!==1 || review.study!==pointer || !Array.isArray(review.events)))) throw unavailable();
    return {head,study,review};
  }
  // Fetch the evidence on demand. Routine polling only reads the version pointer.
  let guidanceCache;
  function guidanceStudy() {
    const pointer=ready().head.guidanceStudy;
    if (!pointer) return null;
    if (guidanceCache?.pointer!==pointer) {
      const data=readOrWrite(()=>store.json(pointer));
      const entry=guidanceCache={pointer,data};
      data.then(study=>{entry.study=study;},()=>{if (guidanceCache===entry) guidanceCache=undefined;});
    }
    return guidanceCache.data;
  }
  function commitImplementation(head,{study,events,guidance}) {
    return enqueue(async()=>{
      await readOrWrite(async()=>{
        const expected={official:head.official,implementationStudy:head.implementationStudy ?? {$exists:false},
          implementationReview:head.implementationReview ?? {$exists:false}};
        const changes={};
        if (study) {
          const pointer=await store.putJson(study);
          const saved=await store.json(pointer);
          if (saved.format!==1 || saved.official!==head.official || !saved.cases?.length) throw unavailable();
          changes.implementationStudy=pointer;
        }
        if (guidance) {
          if (!study || guidance.official!==head.official || guidance.version!==study.version ||
              guidance.cases?.length!==study.totals.valid || !guidance.cases.length) throw unavailable();
          expected.guidanceStudy=head.guidanceStudy ?? {$exists:false};
          if (guidance.backtest) expected.coordinatorRoutes=head.coordinatorRoutes ?? {$exists:false};
          changes.guidanceStudy=await store.putJson(guidance);
          const saved=await store.json(changes.guidanceStudy);
          if (saved.signature!==guidance.signature || saved.format!==1) throw unavailable();
        }
        const pointer=changes.implementationStudy || head.implementationStudy;
        if (!pointer || !Array.isArray(events)) throw unavailable();
        const log=await store.putJson({format:1,study:pointer,events});
        if ((await store.json(log)).study!==pointer) throw unavailable();
        changes.implementationReview=log;
        await store.commit(expected,changes);
      });
      await synchronize();
    });
  }

  return {
    refresh, memoryDb, mutateMemory, archiveSnapshot, commitArchive, ruleSnapshot, commitRules,
    implementationSnapshot,commitImplementation,guidanceStudy,
    // The read-only approval projection is synchronous, including for older
    // reviews. Never mix editions after a different study is published.
    cachedGuidanceStudy:()=>guidanceCache && guidanceCache.pointer===ready().head.guidanceStudy ? guidanceCache.study : null,
    implementationHead:()=>ready().head,
    official:() => ready().official,
    coordinatorRules:() => ready().coordinator,
    routeReview:() => ready().review,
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
