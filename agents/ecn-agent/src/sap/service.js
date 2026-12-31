import { t, language, withLanguage } from "../i18n.js";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { AiError, attachmentOption, fileLimits, readSelectedFiles, reviewFileIds, reviewFiles } from "../ai/attachments.js";
import { snapshot } from "../ai/context.js";
import { digest, officialKnowledgeVersion, loadOfficialKnowledge } from "../ai/knowledge.js";
import { modelIdentity } from "../ai/openai.js";
import { independentReview } from "../core/independent-review.js";
import { policyMode } from "../core/policy-engine.js";
import { isActiveRow } from "../store.js";
import { sapCatalog } from "./sources.js";
import { assessSap, compareSapPlans, planSources } from "./planner.js";

const leaseMs=180000;
const stale=()=>new AiError(409,"Исходные данные SAP-плана изменились. Открой актуальный ECN.");
const eligible=row=>Boolean(row?.ecnNumber && isActiveRow(row));
const paused=()=>t("Подготовка приостановлена. Проверенные шаги сохранены.","Preparation paused. Verified steps have been saved.");
const quota=()=>t("Достигнут лимит фоновых AI-запросов. Подготовка продолжится при доступной квоте.","The background AI request limit has been reached. Preparation will resume when quota becomes available.");
const lookup=/^(?:please\s+)?(?:check|verify|display|проверь(?:те)?|сверить|показать)(?:\s|$)/iu;
const change=/\b(?:and|then|replace|change|remove|extend|update|set|create|except|unless)\b|изменить|за исключением/iu;

export function createSapService({config,store,reader,fetchImpl=fetch,request,now=Date.now}) {
  const automationAllowed=()=>config.automationAllowed?.()!==false;
  if (!config.operations) mkdirSync(dirname(config.reviewDatabasePath),{recursive:true});
  const db=config.operations?.database("reviews") ?? new DatabaseSync(config.reviewDatabasePath);
  db.exec(`PRAGMA busy_timeout=5000;
    CREATE TABLE IF NOT EXISTS sap_plans(sheet TEXT NOT NULL,row_id TEXT NOT NULL,cache_key TEXT NOT NULL,
      basis TEXT NOT NULL,touched INTEGER NOT NULL,body TEXT NOT NULL,owner TEXT,lease_until INTEGER,
      PRIMARY KEY(sheet,row_id,cache_key));
    CREATE INDEX IF NOT EXISTS sap_latest ON sap_plans(sheet,row_id,basis,touched);`);
  const sheet=config.sheetId, stop=new AbortController(),jobs=new Map(),instance=randomUUID();
  const source=config.knowledgeSource || config.knowledgeDirectory;
  const latest=db.prepare("SELECT * FROM sap_plans WHERE sheet=? AND row_id=? ORDER BY (basis=?) DESC,touched DESC,rowid DESC LIMIT 1");
  const preferred=db.prepare(`SELECT * FROM sap_plans WHERE sheet=? AND row_id=?
    ORDER BY (basis=?) DESC,(COALESCE(json_extract(body,'$.language'),'ru')=?) DESC,touched DESC,rowid DESC LIMIT 1`);
  const get=db.prepare("SELECT * FROM sap_plans WHERE sheet=? AND row_id=? AND cache_key=?");
  const claim=db.prepare(`INSERT INTO sap_plans VALUES (?,?,?,?,?,?,?,?)
    ON CONFLICT(sheet,row_id,cache_key) DO UPDATE SET owner=excluded.owner,lease_until=excluded.lease_until
    WHERE sap_plans.owner IS NULL OR sap_plans.lease_until<=?`);
  const touch=db.prepare("UPDATE sap_plans SET body=?,touched=(SELECT COALESCE(MAX(touched),0)+1 FROM sap_plans WHERE sheet=? AND row_id=?),lease_until=? WHERE sheet=? AND row_id=? AND cache_key=? AND owner=?");
  const release=db.prepare("UPDATE sap_plans SET owner=NULL,lease_until=NULL WHERE sheet=? AND row_id=? AND cache_key=? AND owner=?");
  const model=config.jarvisSapModel || config.openaiModel, reviewer=config.jarvisSapReviewModel || model;
  const identity=["sap-plan:1",modelIdentity({...config,openaiModel:model}),reviewer];
  let worker,kb;
  function blocked(state) {
    return state.status==="BLOCKED" && !(state.retryAfter && state.retryAfter<=now()) &&
      !(state.needsKey && config.openaiKey && state.blockedInstance!==instance);
  }
  function context(id) {
    const row=store.row(id);
    if (!row) throw new AiError(404,"Заявка отсутствует в текущем снимке.");
    try {
      if (!kb || kb.version!==officialKnowledgeVersion(source)) kb=loadOfficialKnowledge(source);
    } catch (error) {
      if (error instanceof AiError) throw error;
      throw new AiError(503,"Проверь опубликованную базу знаний и повтори подготовку SAP-плана.");
    }
    return {row,kb,snap:snapshot(row,kb,identity)};
  }
  function status(id,ctx=context(id)) {
    const saved=preferred.get(sheet,id,ctx.snap.basis,language()),state=saved && JSON.parse(saved.body);
    return {basis:ctx.snap.basis,material:ctx.row.itemNumber || "",plant:ctx.row.site || "",model,reviewer,
      knowledgeVersion:ctx.kb.version,enabled:Boolean(config.openaiKey),smartsheetConfigured:Boolean(config.token),
      files:ctx.snap.files.map(attachmentOption),limits:fileLimits,busy:jobs.has(id) || Boolean(saved?.owner && saved.lease_until>now()),
      latest:state ? {language:state.language || 'ru',status:state.status,note:state.note,attachmentIds:state.ids,plan:state.plan || null,
        coverage:state.coverage || [],updatedAt:state.updatedAt,model:state.model,reviewer:state.reviewer} : null,
      stale:Boolean(saved && saved.basis!==ctx.snap.basis)};
  }
  function analyze(id,input,{automatic=false}={}) {
    if (stop.signal.aborted) throw new AiError(503,"Агент завершает работу.");
    const ids=reviewFileIds(input),ctx=context(id);
    if (ctx.snap.basis!==input.basis) throw stale();
    if (automatic && ids.length) throw new AiError(400,"Вложения для SAP-плана выбирает координатор.");
    const key=digest([input.basis,ids,language()]),active=jobs.get(id);
    if (active) {
      if (active.key!==key) throw new AiError(409,"Для заявки уже готовится план с другими источниками.");
      return active.promise;
    }
    const promise=withLanguage(language(),()=>run(id,ctx,ids,automatic).finally(()=>jobs.delete(id)).then(()=>status(id)));
    jobs.set(id,{key,promise});return promise;
  }
  async function run(id,{row,kb,snap},ids,automatic) {
    const signal=AbortSignal.any([stop.signal,AbortSignal.timeout(8*60000)]);
    const version=automatic && store.tasks?.currentVersion(id);
    function ensureCurrent() {
      stop.signal.throwIfAborted();
      if (context(id).snap.basis!==snap.basis || (automatic && store.tasks?.currentVersion(id)!==version)) throw stale();
    }
    const items=reviewFiles(snap.files,ids,config.token && reader);
    const files=await readSelectedFiles(items,{reader,fetchImpl,signal,ensureCurrent});
    if (automatic && !automationAllowed()) return;
    if (config.knowledgeSource) await config.knowledgeSource.refresh();
    signal.throwIfAborted();ensureCurrent();
    const key=digest([snap.basis,files.map(f=>[f.id,f.hash]),...(language()==="ru" ? [] : [language()])]),owner=randomUUID();
    const blank={ids,model,reviewer,language:language(),status:"PENDING",note:"",work:{},failures:0};
    if (!claim.run(sheet,id,key,snap.basis,0,JSON.stringify(blank),owner,now()+leaseMs,now()).changes)
      throw new AiError(409,"Этот SAP-план уже готовит другой экземпляр агента.");
    const state=JSON.parse(get.get(sheet,id,key).body);
    function save(reused=false) {
      ensureCurrent();
      if (!reused) state.updatedAt=new Date(now()).toISOString();
      if (!touch.run(JSON.stringify(state),sheet,id,now()+leaseMs,sheet,id,key,owner).changes) throw stale();
    }
    try {
      if (state.plan) {save(true);return;}
      if (automatic && blocked(state)) return;
      const catalog=sapCatalog(row,snap,kb,files);
      state.coverage=catalog.coverage;
      if (!catalog.rules.length) {
        state.status="NEEDS_HUMAN_REVIEW";state.note=t("Для этой заявки нет опубликованной процедуры SAP.","No published SAP procedure applies to this request.");
        state.plan={steps:[],questions:[t("Какая утверждённая процедура применяется к «"+String(row.description || row.ecnNumber || "изменению").slice(0,160)+"»?","Which approved procedure applies to “"+String(row.description || row.ecnNumber || "this change").slice(0,160)+"”?")],exceptions:[],review:{status:state.status}};
        save();return;
      }
      if (!config.openaiKey) {
        state.status="BLOCKED";state.needsKey=true;state.blockedInstance=instance;
        state.note=t("Добавь OPENAI_API_KEY в .env и перезапусти агент для подготовки SAP-плана.","Add OPENAI_API_KEY to .env and restart the agent to prepare the SAP plan.");
        save();return;
      }
      delete state.needsKey;delete state.blockedInstance;
      let pendingReason=paused();
      const review=await independentReview({work:state.work,signal,save,
        allow(step) {
          ensureCurrent();
          if (!automatic) return true;
          if (!automationAllowed() || store.getMeta("paused") || policyMode("sap.plan",config)!=="AUTO") {pendingReason=paused();return false;}
          pendingReason=quota();
          return store.tasks.reserveSap(id,digest([key,step]),{dailyLimit:config.jarvisDailyLimit,monthlyLimit:config.jarvisMonthlyLimit});
        },
        onStep(role) {state.status=role==="independent" || role==="recheck" ? "UNDER_REVIEW" : role==="revision" ? "NEEDS_REVISION" : "ANALYZING";state.note="";save();},
        assess:(role,feedback)=>assessSap({role,feedback,catalog,files,config,fetchImpl,request,
          signal:AbortSignal.any([signal,AbortSignal.timeout(110000)])}),
        simple:draft=>lookup.test(row.description) && !change.test(row.description) && row.commentsLoaded && row.attachmentsLoaded && !snap.comments.length &&
          !snap.files.length && draft.decision==="steps" && draft.steps.length===1 && draft.steps[0].operation==="check" &&
          !catalog.requiredExceptions.length && !draft.exceptions.length && !draft.problems.length && !draft.questions.length,
        compare:compareSapPlans,sources:planSources,question:t("Какое правило и какие действия применимы с учётом расхождений проверки SAP-плана?","Given the discrepancies in the SAP review, which rule and actions apply?")});
      if (config.knowledgeSource) await config.knowledgeSource.refresh();
      state.status=review.status;state.note=review.status==="PENDING" ? pendingReason : "";
      if (review.status!=="PENDING") {
        const {questions,...audit}=review;
        state.plan={...state.work.draft,questions,review:audit};
        delete state.work;
      }
      save();
    } catch (err) {
      if (stop.signal.aborted || err.status===409) throw err;
      state.status="BLOCKED";state.note=err instanceof AiError ? err.message : t("Подготовка SAP-плана прервалась. Повтори запрос.","SAP plan preparation was interrupted. Try again.");
      state.failures++;
      if ([401,403].includes(err.providerStatus)) {state.needsKey=true;state.blockedInstance=instance;}
      state.retryAfter=(err.retryable || err.name==="TimeoutError") && state.failures<3 ? now()+15*60000 : null;
      save();
      if (!automatic) throw new AiError(err.status || 502,state.note);
    } finally {release.run(sheet,id,key,owner);}
  }
  function start() {
    if (worker || stop.signal.aborted || !automationAllowed() || policyMode("sap.plan",config)!=="AUTO" || !store.tasks || !config.openaiKey || store.getMeta("paused")) return worker;
    worker=(async()=>{
      if (config.knowledgeSource) {
        try { await config.knowledgeSource.refresh(); }
        catch (error) {
          if (!stop.signal.aborted) store.addEvent("sap_plan_error",error instanceof AiError ? error.message : "Не удалось прочитать базу знаний.");
          return;
        }
      }
      for (const row of store.readRows().filter(eligible)) {
        if (stop.signal.aborted || !automationAllowed() || store.getMeta("paused")) break;
        try {
          const ctx=context(row.id), saved=latest.get(sheet,row.id,ctx.snap.basis);
          // Resume unfinished work in its original language. Switching the UI
          // never schedules an extra automatic analysis.
          let outputLanguage=language();
          if (saved?.basis===ctx.snap.basis) {
            const state=JSON.parse(saved.body);
            if (state.plan || state.ids.length || blocked(state)) continue;
            outputLanguage=state.language || 'ru';
          }
          const result=await withLanguage(outputLanguage,()=>analyze(row.id,{basis:ctx.snap.basis,attachmentIds:[]},{automatic:true}));
          if (result.latest?.status==="PENDING") {
            const usage=store.tasks.budgetUsage();
            if (usage.daily>=config.jarvisDailyLimit || usage.monthly>=config.jarvisMonthlyLimit) break;
          }
        } catch (err) {
          if (!stop.signal.aborted && err.status!==409) store.addEvent("sap_plan_error","Не удалось подготовить SAP-план.",row.id);
        }
      }
    })().finally(()=>{worker=null;});
    return worker;
  }
  return {status,analyze,start,async close(){
    stop.abort();await worker;await Promise.allSettled([...jobs.values()].map(j=>j.promise));db.close();
  }};
}
