import { mkdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { AiError } from "../ai/attachments.js";
import { archiveLibraryPath, digest, loadOfficialKnowledge, officialKnowledgeVersion } from "../ai/knowledge.js";
import { archiveDocument, comparison, createArchiveAnalysis, relatedExamples, siteKey } from "./analysis.js";
import { archiveDay, createArchiveReader } from "./reader.js";
import { policyMode } from "../core/policy-engine.js";

const fail = (status, message) => { throw new AiError(status,message); };
const conflict = () => fail(409,"Данные изменились. Обнови список и проверь предложение.");
const states = new Set(["draft","published","rejected","revoked","stale"]);
const validId = id => typeof id === "string" && /^[1-9]\d{0,15}$/.test(id);
function scope(input) {
  if (!input || typeof input !== "object" || Array.isArray(input) || Object.keys(input).some(k => !["site","from","to"].includes(k))) fail(400,"Проверь фильтры архива.");
  const {site="", from="", to=""} = input;
  if (typeof site !== "string" || site.length > 100 || typeof from !== "string" || typeof to !== "string" ||
    (from && !archiveDay(from)) || (to && !archiveDay(to)) || (from && to && from > to)) fail(400,"Проверь площадку и даты завершения.");
  return {site:site.trim(), from, to};
}
function inScope(row, filter) {
  return (!filter.site || siteKey(row.site) === siteKey(filter.site)) &&
    (!filter.from || row.completed >= filter.from) && (!filter.to || (row.completed && row.completed <= filter.to));
}
const material = row => digest(row);
const pageSize = 35;

export function createArchiveService(config, reader = createArchiveReader(config)) {
  const directory = config.knowledgeDirectory;
  mkdirSync(directory,{recursive:true});
  const db = new DatabaseSync(archiveLibraryPath(directory));
  db.exec("PRAGMA busy_timeout=5000");
  db.exec(
    "BEGIN IMMEDIATE;" +
    "CREATE TABLE IF NOT EXISTS archive_cases(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, base TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);" +
    "CREATE INDEX IF NOT EXISTS archive_state ON archive_cases(state,base);" +
    "CREATE TABLE IF NOT EXISTS archive_history(id TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL, base TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,revision));" +
    "CREATE TABLE IF NOT EXISTS archive_runs(seq INTEGER PRIMARY KEY, sheet_version INTEGER NOT NULL, base TEXT NOT NULL, filters TEXT NOT NULL, result TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS archive_library(base TEXT PRIMARY KEY, version TEXT NOT NULL, content TEXT NOT NULL); COMMIT;"
  );
  const select = db.prepare("SELECT * FROM archive_cases WHERE id=?");
  const last = db.prepare("SELECT * FROM archive_runs ORDER BY seq DESC LIMIT 1");
  const log = db.prepare("INSERT INTO archive_history VALUES (?,?,?,?,?,?,?)");
  const save = db.prepare("INSERT OR REPLACE INTO archive_cases VALUES (?,?,?,?,?,?)");
  const stop = new AbortController();
  let work;

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try { const result=fn(); db.exec("COMMIT"); return result; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function entry(id) {
    const record = validId(id) && select.get(id);
    if (!record) fail(404,"Архивное предложение не найдено.");
    return record;
  }
  function store(id, old, fingerprint, base, state, data, action) {
    const revision = (old?.revision || 0) + 1, body = JSON.stringify(data);
    save.run(id,fingerprint,base,revision,state,body);
    log.run(id,revision,action,new Date().toISOString(),base,state,body);
  }
  function updateLibrary(base) {
    const parts = {documents:[],sections:[]};
    for (const record of db.prepare("SELECT data,revision FROM archive_cases WHERE state='published' AND base=? ORDER BY id").iterate(base)) {
      const {document,section} = archiveDocument(JSON.parse(record.data),record.revision);
      parts.documents.push(document); parts.sections.push(section);
    }
    if (parts.documents.length) db.prepare("INSERT OR REPLACE INTO archive_library VALUES (?,?,?)").run(base,digest(parts),JSON.stringify(parts));
    else db.prepare("DELETE FROM archive_library WHERE base=?").run(base);
  }
  function sameBase(base) {
    if (base !== officialKnowledgeVersion(directory)) fail(409,"Редакция процедур изменилась. Повтори разбор архива.");
  }
  function recordRun(sheetVersion,base,filters,summary) {
    const result = {...summary, at:new Date().toISOString(), filters};
    db.prepare("INSERT INTO archive_runs(sheet_version,base,filters,result) VALUES (?,?,?,?)")
      .run(sheetVersion,base,JSON.stringify(filters),JSON.stringify(result));
    return result;
  }
  async function scan(input, signal) {
    const filters = scope(input), kb = loadOfficialKnowledge(directory), previous = last.get();
    if (!kb.version) fail(409,"Опубликуй исходные процедуры в базе знаний перед разбором архива.");
    const sheetVersion = await reader.version(signal);
    if (previous?.sheet_version === sheetVersion && previous.base === kb.version && previous.filters === JSON.stringify(filters)) {
      return transaction(() => {
        sameBase(kb.version);
        if (last.get()?.seq !== previous.seq) conflict();
        const {matched,total,undated=0} = JSON.parse(previous.result);
        return recordRun(sheetVersion,kb.version,filters,{matched,total,undated,analyzed:0,unchanged:matched,stale:0});
      });
    }
    const rows = await reader.snapshot(sheetVersion,signal);
    const analyze = createArchiveAnalysis(kb);
    return transaction(() => {
      sameBase(kb.version);
      if (last.get()?.seq !== previous?.seq) conflict();
      const old = new Map(db.prepare("SELECT id,fingerprint,base,state,revision FROM archive_cases").all().map(r => [r.id,r]));
      const changedEditions = new Set();
      let matched=0, analyzed=0, stale=0, undated=0;
      for (const row of rows.values()) {
        if (!row.closed || !row.number || !row.description) continue;
        if(!row.completed && (!filters.site || siteKey(row.site)===siteKey(filters.site))) undated++;
        if (!inScope(row,filters)) continue;
        matched++;
        const existing=old.get(row.id), fingerprint=material(row);
        old.delete(row.id);
        if (existing?.fingerprint === fingerprint && existing.base === kb.version && existing.state !== "stale") continue;
        if (existing?.state === "published") changedEditions.add(existing.base);
        store(row.id,existing,fingerprint,kb.version,"draft",analyze(row),existing ? "reanalyzed" : "analyzed");
        analyzed++;
      }
      // The snapshot covers the entire archive. A narrower filter must preserve unrelated cases.
      for (const existing of old.values()) {
        const row = rows.get(existing.id);
        if (existing.state === "stale" || (row && material(row) === existing.fingerprint)) continue;
        if (existing.state === "published") changedEditions.add(existing.base);
        store(existing.id,existing,existing.fingerprint,existing.base,"stale",JSON.parse(select.get(existing.id).data),"source_changed");
        stale++;
      }
      for (const base of changedEditions) updateLibrary(base);
      return recordRun(sheetVersion,kb.version,filters,{matched,total:rows.size,undated,analyzed,unchanged:matched-analyzed,stale});
    });
  }
  function exclusive(fn) {
    if (work) fail(409,"Архив уже обрабатывается. Дождись завершения операции.");
    const signal = AbortSignal.any([stop.signal,AbortSignal.timeout(180000)]);
    work = Promise.resolve().then(()=>fn(signal)).finally(()=>{work=undefined;});
    return work;
  }
  function list(query) {
    const state=query.get("state") || "", search=(query.get("q") || "").trim().toLowerCase(), page=Number(query.get("page") || 1);
    const filter=scope({site:query.get("site") || "",from:query.get("from") || "",to:query.get("to") || ""});
    if ((state && !states.has(state)) || !Number.isSafeInteger(page) || page < 1 || search.length > 180) fail(400,"Проверь фильтр списка.");
    const base = officialKnowledgeVersion(directory);
    const effective = "CASE WHEN base<>? AND state NOT IN ('rejected','revoked') THEN 'stale' ELSE state END";
    const records = db.prepare("SELECT id,revision," + effective + " AS displayState, json_extract(data,'$.row.number') AS number,"+
      "json_extract(data,'$.row.site') AS site,json_extract(data,'$.row.completed') AS completed,json_extract(data,'$.row.description') AS description "+
      "FROM archive_cases ORDER BY completed DESC, number DESC, id").all(base);
    const filtered=records.filter(r => inScope(r,filter) && (!state || r.displayState===state) &&
      (!search || [r.number,r.site,r.description].some(v=>v.toLowerCase().includes(search))));
    const pages=Math.max(1,Math.ceil(filtered.length/pageSize)), current=Math.min(page,pages);
    const previous=last.get();
    return {items:filtered.slice((current-1)*pageSize,current*pageSize),page:current,pages,total:filtered.length,
      last:previous ? JSON.parse(previous.result) : null,hasKnowledge:Boolean(base),busy:Boolean(work)};
  }
  function detail(id) {
    const record=entry(id), data=JSON.parse(record.data);
    const candidates=db.prepare("SELECT json_extract(data,'$.row') AS facts, json_extract(data,'$.referenceId') AS referenceId "+
      "FROM archive_cases WHERE base=? AND state<>'stale' AND id<>?").all(record.base,id)
      .map(r=>({row:JSON.parse(r.facts),referenceId:r.referenceId}));
    const history=db.prepare("SELECT revision,action,at,state,json_extract(data,'$.statement') AS statement FROM archive_history WHERE id=? ORDER BY revision DESC").all(id);
    return {...data,id,revision:record.revision,state:record.state,base:record.base,currentBase:record.base===officialKnowledgeVersion(directory),
      comparison:comparison(data),examples:relatedExamples(data,candidates),history};
  }
  function check(item) {
    if (!validId(item?.id) || !Number.isSafeInteger(item.revision)) fail(400,"Проверь выбранную версию предложения.");
    const record=entry(item.id);
    if (item.revision!==record.revision) conflict();
    return record;
  }
  function decide(action,input) {
    return transaction(() => {
      const r=check(input), data=JSON.parse(r.data);
      if (action==="revoke" && r.state==="published") {
        store(r.id,r,r.fingerprint,r.base,"revoked",data,"revoked"); updateLibrary(r.base);
      } else if (action==="reject" && r.state==="draft") {
        store(r.id,r,r.fingerprint,r.base,"rejected",data,"rejected");
      } else if (action==="restore" && ["rejected","revoked"].includes(r.state)) {
        sameBase(r.base); store(r.id,r,r.fingerprint,r.base,"draft",data,"restored");
      } else if (action==="edit" && r.state==="draft") {
        sameBase(r.base);
        if (typeof input.statement!=="string" || !input.statement.trim() || input.statement.length>1800 ||
          typeof input.referenceId!=="string" || (input.referenceId && !data.references.some(s=>s.id===input.referenceId))) fail(400,"Проверь текст и выбранный источник.");
        if (input.referenceId!==data.referenceId) data.referenceMethod=input.referenceId ? "coordinator" : "";
        data.statement=input.statement.trim(); data.referenceId=input.referenceId;
        store(r.id,r,r.fingerprint,r.base,"draft",data,"edited");
      } else conflict();
      return {ok:true};
    });
  }
  async function publish(input,signal) {
    if (policyMode("archive.publish",config)!=="CONFIRM") fail(403,"Публикация архивных прецедентов отключена.");
    const items=input?.items;
    if (!Array.isArray(items) || !items.length || items.length>50 || new Set(items.map(i=>i?.id)).size!==items.length) fail(400,"Выбери от 1 до 50 разных предложений.");
    const base=officialKnowledgeVersion(directory);
    const records=items.map(item=>{
      const r=check(item);
      if (r.state!=="draft" || !base || base!==r.base) conflict();
      return r;
    });
    const version=await reader.version(signal);
    // All known cases were checked for changes at the last full scan.
    if (last.get()?.sheet_version!==version) {
      for (const r of records) {
        const row=await reader.row(r.id,signal);
        if (!row.closed || material(row)!==r.fingerprint) fail(409,"Источник изменился в ECN Archive. Повтори разбор перед публикацией.");
      }
      if (await reader.version(signal)!==version) conflict();
    }
    return transaction(()=>{
      sameBase(base);
      for (const item of items) {
        const r=check(item);
        if (r.state!=="draft" || r.base!==base) conflict();
        store(r.id,r,r.fingerprint,base,"published",JSON.parse(r.data),"published");
      }
      updateLibrary(base);
      return {published:items.length};
    });
  }
  return {list,detail,decide,scan:input=>exclusive(signal=>scan(input,signal)),publish:input=>exclusive(signal=>publish(input,signal)),
    async close(){stop.abort();await work?.catch(()=>{});db.close();}};
}
