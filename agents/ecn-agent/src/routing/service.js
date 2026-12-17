import { t, language, withLanguage } from "../i18n.js";
import { randomUUID } from "node:crypto";
import { AiError, attachmentIdentity, attachmentOption, fileLimits, readSelectedFiles } from "../ai/attachments.js";
import { digest } from "../ai/knowledge.js";
import { csdRoute, publishedPlan, routingCatalog } from "./evidence.js";
import { coordinatorPlan } from "./coordinator.js";
import { localMatrixPlan, reviewWorkflow, unresolved } from "./workflow.js";

const stale=()=>new AiError(409,"Заявка, файлы или маршрут изменились. Открой актуальную версию.");
const hashes=files=>files.map(f=>[f.id,f.hash]);
export function routingVersion(base,row,config) {
  return digest(["approval-routing:1",base,Boolean(config.openaiKey),config.jarvisApprovalReviewModel || config.openaiModel,
    row.commentsLoaded===true,row.attachmentsLoaded===true,row.fields.map(f=>[f.columnId,f.title,f.type]),
    (row.attachments || []).map(attachmentIdentity).sort((a,b)=>a[0].localeCompare(b[0]))]);
}

function selected(row,ids) {
  if (!Array.isArray(ids) || ids.length>fileLimits.count || new Set(ids).size!==ids.length ||
      ids.some(id=>typeof id!=="string")) throw new AiError(400,"Выбери до пяти разных вложений этой заявки.");
  return [...ids].sort().map(id=>{
    const item=row.attachments?.find(f=>f.id===id);
    if (!item) throw stale();
    const option=attachmentOption(item);
    if (option.reason) throw new AiError(422,option.name+" · "+option.reason);
    return item;
  });
}

export function createRoutingService({db,config,reader,fetchImpl,request,context,stop}) {
  db.exec("CREATE TABLE IF NOT EXISTS approval_routing (row_id TEXT PRIMARY KEY, version TEXT NOT NULL, revision TEXT NOT NULL, body TEXT NOT NULL)");
  const read=db.prepare("SELECT version,revision,body FROM approval_routing WHERE row_id=?");
  const insert=db.prepare("INSERT OR IGNORE INTO approval_routing VALUES (?,?,?,?)");
  const update=db.prepare("UPDATE approval_routing SET version=?,revision=?,body=? WHERE row_id=? AND revision=?");
  const jobs=new Map();

  function view(ctx,saved) {
    const state=saved?.version===ctx.version ? JSON.parse(saved.body) : null;
    const ids=state?.ids || [];
    const simple=!ids.length && (coordinatorPlan(ctx) || csdRoute(ctx.row,ctx.groups,ctx.history));
    let plan=simple || state?.plan || null;
    if (!simple && plan && ["PASS","RULE_APPLIED"].includes(plan.review.status)) {
      // The route is source-verified. A corrected approval on a matching historical
      // ECN can still change the named suggestion without another provider call.
      plan=publishedPlan({stages:plan.stages,rules:plan.rules,questions:[]},plan.review,ctx);
    }
    // An explicit file review can uncover new work. Never let it silently
    // clear a human-review requirement or substitute a different route.
    if (ids.length && ctx.coordinator && plan && ["PASS","RULE_APPLIED"].includes(plan.review.status)) {
      const expected=ctx.coordinator.rule.departments;
      if (ctx.coordinator.manual || plan.choices.length!==expected.length ||
          plan.choices.some(c=>!expected.includes(c.department))) {
        plan={...plan,choices:[],review:{...plan.review,status:"NEEDS_HUMAN_REVIEW"},
          note:ctx.coordinator.manual ? coordinatorPlan(ctx).note :
            t("Состав отделов по файлам отличается от решения координатора. Проверь маршрут вручную.",
              "The file review differs from the coordinator's decision. Check the route manually.")};
      }
    }
    const files=(ctx.row.attachments || []).map(attachmentOption);
    return {plan,basis:digest([ctx.version,ids,state?.hashes || [],plan]),
      routing:{files,attachmentIds:ids,...(ids.length ? {filesVersion:digest([ids,state.hashes || []])} : {})},busy:jobs.has(ctx.row.id),notice:""};
  }
  function detail(ctx) {return view(ctx,read.get(ctx.row.id));}
  function assertCurrent(ctx) {
    stop.throwIfAborted();
    if (context(ctx.row.id).version!==ctx.version) throw stale();
  }
  function generate(ctx,manual,{input={},beforeRequest}) {
    const id=ctx.row.id, saved=read.get(id), current=withLanguage("ru",()=>view(ctx,saved));
    if (!input || typeof input!=="object" || Array.isArray(input)) throw new AiError(400,"Проверь параметры разбора.");
    const items=selected(ctx.row,input.attachmentIds ?? current.routing.attachmentIds);
    const ids=items.map(f=>f.id);
    if (input.basis!==undefined && input.basis!==current.basis) throw stale();
    const key=digest([ctx.version,ids]);
    const pending=jobs.get(id);
    if (pending) {
      if (pending.key!==key && manual) throw new AiError(409,"Для этой заявки уже идёт разбор другого набора источников.");
      return pending.job;
    }
    const previous=saved?.version===ctx.version ? JSON.parse(saved.body) : null;
    const sameSelection=previous && JSON.stringify(previous.ids)===JSON.stringify(ids);
    if (!manual && items.length) return;
    if (sameSelection && previous.plan && !previous.plan.error && previous.plan.review.status!=="PENDING" && (!manual || !items.length)) return;
    if (!manual && previous?.plan?.error && !(previous.retryAfter && previous.retryAfter<=Date.now())) return;
    if (!items.length && (ctx.coordinator || current.plan?.review.method==="csd") && !previous?.ids.length) return;
    // Preserve the language of a partially completed independent review.
    const outputLanguage=sameSelection && previous.work?.draft ? previous.language || "ru" : language();
    const job=withLanguage(outputLanguage,run).finally(()=>jobs.delete(id));
    jobs.set(id,{key,job}); return job;

    async function run() {
      const deadline=AbortSignal.any([stop,AbortSignal.timeout(8*60000)]);
      const ensureCurrent=()=>{deadline.throwIfAborted();assertCurrent(ctx);};
      const files=await readSelectedFiles(items,{reader,fetchImpl,signal:deadline,ensureCurrent});
      if (config.knowledgeSource) await config.knowledgeSource.refresh();
      ensureCurrent();
      const fingerprint=hashes(files);
      const reusable=sameSelection && JSON.stringify(previous.hashes)===JSON.stringify(fingerprint);
      if (reusable && previous.plan && !previous.plan.error && previous.plan.review.status!=="PENDING") return;
      const state=reusable ? previous : {ids,hashes:fingerprint,work:{}};
      state.language=language();
      delete state.retryAfter;
      let revision=saved?.revision;
      function save() {
        assertCurrent(ctx);
        const next=randomUUID(), body=JSON.stringify(state);
        const result=revision ? update.run(ctx.version,next,body,id,revision) : insert.run(id,ctx.version,next,body);
        if (!result.changes) throw stale();
        revision=next;
      }
      const catalog=routingCatalog(ctx.row,ctx.kb,files);
      let plan=!ids.length && (coordinatorPlan(ctx) || csdRoute(ctx.row,ctx.groups,ctx.history) || localMatrixPlan(ctx,catalog));
      if (!plan && !catalog.rules.length) plan=unresolved(ctx,"NEEDS_HUMAN_REVIEW",t("Для этого изменения не найдено опубликованного правила.","No published rule was found for this change."),
        [t("Какая строка матрицы или процедура определяет согласование для «"+String(ctx.row.description || ctx.row.ecnNumber).slice(0,180)+"»?","Which matrix row or procedure governs approval for “"+String(ctx.row.description || ctx.row.ecnNumber).slice(0,180)+"”?")]);
      if (!plan && !config.openaiKey) plan={...unresolved(ctx,"BLOCKED",t("Для независимого разбора укажи OPENAI_API_KEY в .env и перезапусти агента.","Add OPENAI_API_KEY to .env and restart the agent for independent review.")),error:true};
      if (!plan) {
        state.plan=unresolved(ctx,"PENDING",t("Идёт проверка маршрута.","Reviewing the approval route."));
        save();
        try {
          plan=await reviewWorkflow({ctx,catalog,files,config,signal:deadline,fetchImpl,request,work:state.work,save,
            onStep(role) {
              state.plan=unresolved(ctx,"PENDING",role==="analyst" ? t("Аналитик изучает ECN и правила.","The analyst is reviewing the ECN and rules.") :
                role==="revision" ? t("Аналитик проверяет замечания.","The analyst is checking review comments.") : t("Идёт независимая проверка исходных материалов.","The independent reviewer is checking source materials."));
              save();
            },
            allow:step=>{ensureCurrent();return !beforeRequest || beforeRequest(digest([key,fingerprint,step]));}});
        } catch (error) {
          if (stop.aborted || error.status===409) throw error;
          plan={...unresolved(ctx,"BLOCKED",error instanceof AiError ? error.message : t("Разбор прерван. Повтори проверку маршрута.","Review interrupted. Retry the approval route review.")),error:true};
          if (error.retryable || deadline.aborted) state.retryAfter=Date.now()+15*60000;
        }
      }
      if (config.knowledgeSource) await config.knowledgeSource.refresh();
      state.plan=plan; save();
    }
  }
  async function verifyFiles(ctx) {
    const saved=read.get(ctx.row.id);
    if (saved?.version!==ctx.version) return;
    const state=JSON.parse(saved.body);
    if (!state.ids.length) return;
    const files=await readSelectedFiles(selected(ctx.row,state.ids),{reader,fetchImpl,
      signal:AbortSignal.any([stop,AbortSignal.timeout(90000)]),ensureCurrent:()=>assertCurrent(ctx)});
    if (JSON.stringify(hashes(files))!==JSON.stringify(state.hashes)) throw stale();
  }
  return {detail,generate,verifyFiles,close:()=>Promise.allSettled([...jobs.values()].map(j=>j.job))};
}
