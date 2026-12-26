import { language, withLanguage } from "../i18n.js";
import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { loadKnowledge, loadOfficialKnowledge, digest } from "./knowledge.js";
import { publishedMatrix } from "./intake-context.js";
import { runIntake } from "./intake.js";
import { projectIntake } from "./intake-resolution.js";
import { snapshot, reviewContext } from "./context.js";
import { fileLimits, attachmentOption, readSelectedFiles, reviewFiles, reviewFileIds, AiError } from "./attachments.js";
import { modelIdentity, requestReview } from "./openai.js";

export { AiError };
export function createReviewService({ config, store, reader, fetchImpl = fetch }) {
  if (!config.operations) mkdirSync(dirname(config.reviewDatabasePath), { recursive:true });
  const db = config.operations?.database("reviews") ?? new DatabaseSync(config.reviewDatabasePath);
  db.exec("PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS ai_reviews (sheet TEXT NOT NULL,row_id TEXT NOT NULL,cache_key TEXT NOT NULL,body TEXT NOT NULL,last_used INTEGER NOT NULL,PRIMARY KEY(sheet,row_id,cache_key));");
  const latest = db.prepare("SELECT body FROM ai_reviews WHERE sheet=? AND row_id=? AND cache_key NOT LIKE 'part/%' ORDER BY (json_extract(body,'$.basis')=?) DESC, (COALESCE(json_extract(body,'$.language'),'ru')=?) DESC, last_used DESC, rowid DESC LIMIT 1");
  const cached = db.prepare("SELECT body FROM ai_reviews WHERE sheet=? AND row_id=? AND cache_key=?");
  const save = db.prepare("INSERT INTO ai_reviews(sheet,row_id,cache_key,body,last_used) VALUES (?,?,?,?,(SELECT COALESCE(MAX(last_used),0)+1 FROM ai_reviews WHERE sheet=? AND row_id=?)) ON CONFLICT(sheet,row_id,cache_key) DO UPDATE SET last_used=excluded.last_used");
  const inFlight = new Map();
  const stopping = new AbortController();
  function current(rowId) {
    const row = store.row(rowId);
    if (!row) throw new AiError(404,"Строка отсутствует в последнем снимке ECF.");
    let kb,official;
    try {
      const source=config.knowledgeSource || config.knowledgeDirectory;
      official=loadOfficialKnowledge(source);
      kb=loadKnowledge(source,official);
    }
    catch (error) {
      if (error instanceof AiError) throw error;
      throw new AiError(503,config.knowledgeSource ? "Не удалось прочитать опубликованную базу знаний MongoDB." :
        "Опубликованная база знаний повреждена или недоступна. Проверь data/knowledge и выполни npm run kb:publish.");
    }
    return { row,kb,official,snap:snapshot(row,kb,modelIdentity(config)) };
  }
  function summarize(rowId, ctx, result) {
    return {
      enabled:Boolean(config.openaiKey), model:config.openaiModel, basis:ctx.snap.basis,
      knowledge:{version:ctx.kb.version,documents:ctx.kb.documents.map(({ title,revision }) => ({title,revision}))},
      files:ctx.snap.files.map(attachmentOption), limits:fileLimits, smartsheetConfigured:Boolean(config.token),
      latest:result || null, stale:Boolean(result && result.basis !== ctx.snap.basis), busy:inFlight.has(rowId),
    };
  }
  function status(rowId) {
    const ctx = current(rowId);
    const hit = latest.get(config.sheetId,rowId,ctx.snap.basis,language());
    const result=projectIntake(config,ctx.row,hit && JSON.parse(hit.body));
    const view=summarize(rowId,ctx,result);
    if (hit && !result) view.stale=true;
    return view;
  }
  async function work(rowId, ctx, ids, beforeRequest, analystVersion) {
    const { kb,snap,row } = ctx;
    const items=reviewFiles(snap.files,ids,config.token && reader);
    const signal = AbortSignal.any([stopping.signal,AbortSignal.timeout(180_000)]);
    function ensureCurrent() {
      signal.throwIfAborted();
      if (current(rowId).snap.basis !== snap.basis) throw new AiError(409,"Данные ECN или база знаний изменились. Открой актуальную версию и повтори разбор.");
    }
    let stage = "загрузка материалов";
    try {
      const files = await readSelectedFiles(items,{reader,fetchImpl,signal,ensureCurrent});
      if (config.knowledgeSource) await config.knowledgeSource.refresh();
      ensureCurrent();
      const keyParts = [snap.basis,files.map(f => [f.id,f.hash])];
      if (analystVersion !== undefined) keyParts.push({analystVersion});
      // Keep existing Russian cache entries and the source basis used by pending
      // confirmations. A manual English analysis gets its own reusable entry.
      if (language()!=="ru") keyParts.push({language:language()});
      const key = digest(keyParts);
      stage = "чтение сохранённого разбора";
      const hit = cached.get(config.sheetId,rowId,key);
      let result;
      if (hit) result = JSON.parse(hit.body);
      else {
        stage = "подготовка полей и фрагментов базы знаний";
        const { sources,coverage } = reviewContext(row,snap,kb,items,analystVersion !== undefined);
        if (!sources.some(s => ["field","comment","file"].includes(s.kind))) throw new AiError(422,"В строке нет материалов для анализа.");
        stage = "обработка ответа OpenAI";
        beforeRequest?.();
        const analysis = await requestReview({ key:config.openaiKey,model:config.openaiModel,endpoint:config.openaiResponsesUrl,files,sources,coverage,fetchImpl,signal });
        if (config.knowledgeSource) await config.knowledgeSource.refresh();
        ensureCurrent();
        result = { id:key,language:language(),basis:snap.basis,model:config.openaiModel,knowledgeVersion:kb.version,attachmentIds:ids,
          ...(analystVersion === undefined ? {} : {analystVersion}), createdAt:new Date().toISOString(),sources,coverage,analysis };
      }
      stage = "сохранение результата в SQLite";
      save.run(config.sheetId,rowId,key,JSON.stringify(result),config.sheetId,rowId);
      return { ...summarize(rowId,ctx,result), busy:false, reused:Boolean(hit) };
    } catch (error) {
      if (error instanceof AiError) throw error;
      if (signal.aborted) throw new AiError(504,"Истекло время разбора или агент завершает работу. Автоматического повтора нет.");
      throw new AiError(500,"Внутренняя ошибка агента. Этап — " + stage + ".");
    }
  }
  function analyze(rowId, input, { beforeRequest, analystVersion } = {}) {
    if (!config.openaiKey) throw new AiError(409,"Добавь OPENAI_API_KEY в .env и перезапусти ECN Agent.");
    if (stopping.signal.aborted) throw new AiError(503,"Агент завершает работу.");
    const ids=reviewFileIds(input);
    const ctx = current(rowId);
    if (input.basis !== ctx.snap.basis) throw new AiError(409,"Снимок ECN или версия справочника изменились. Проверь данные и повтори разбор.");
    const job = digest([input.basis,ids,analystVersion,language()]);
    const running = inFlight.get(rowId);
    if (running) {
      if (running.job === job) return running.promise;
      throw new AiError(409,"Для этого ECN уже выполняется разбор с другим набором данных.");
    }
    const promise = withLanguage(language(),()=>work(rowId,ctx,ids,beforeRequest,analystVersion)).finally(() => inFlight.delete(rowId));
    inFlight.set(rowId,{job,promise});
    return promise;
  }
  function intakeReady() {
    try {return publishedMatrix(loadOfficialKnowledge(config.knowledgeSource || config.knowledgeDirectory));}
    catch {return false;}
  }
  function analyzeIntake(rowId,beforeRequest) {
    if (inFlight.has(rowId)) throw new AiError(409,"Для этого ECN уже выполняется разбор.");
    const ctx=current(rowId);
    const signal=AbortSignal.any([stopping.signal,AbortSignal.timeout(210_000)]);
    const promise=withLanguage(language(),()=>runIntake({
      ctx,config,store,reader,fetchImpl,signal,current:()=>current(rowId),beforeRequest,
      read:key=>JSON.parse(cached.get(config.sheetId,rowId,key)?.body || "null"),
      save:(key,result)=>save.run(config.sheetId,rowId,key,JSON.stringify(result),config.sheetId,rowId)
    })).catch(error=>{
      if (signal.aborted) throw new AiError(504,"Разбор прерван. Проверка повторится.");
      throw error;
    }).finally(()=>inFlight.delete(rowId));
    inFlight.set(rowId,{job:"numbered",promise});
    return promise;
  }
  return { status,analyze,analyzeIntake,intakeReady,isBusy:id=>inFlight.has(id),async close() {
    stopping.abort();
    await Promise.allSettled([...inFlight.values()].map(x => x.promise));
    db.close();
  } };
}
