import { digest } from "../ai/knowledge.js";
import { AiError } from "../ai/attachments.js";
import { t } from "../i18n.js";
import { isActiveRow } from "../store.js";
import { clean } from "../rules/topics.js";
import { buildImplementationStudy, exampleMatches, implementationCard, indexStudy, proposalsFor, reliabilityCriteria,
  revision, sourceFilters } from "./analysis.js";
import { createImplementationReader } from "./reader.js";
import { buildGuidanceStudy } from "../guidance/study.js";
import { withBacktest } from "../guidance/backtest.js";
import { activeCoordinatorRules } from "../routing/coordinator.js";
import { conversationsFor } from "../communication/outcomes.js";
import { policyMode } from "../core/policy-engine.js";

const invalid=()=>{throw Object.assign(new Error(),{status:400});};
const stale=()=>{throw new AiError(409,t("Результаты изменились. Обнови страницу и проверь примеры снова.",
  "Results have changed. Refresh the page and check the examples again."));};
const token=head=>digest([head.official,head.implementationStudy,head.implementationReview]);
const enabled=config=>config.jarvisEnabled && config.jarvisLearningEnabled!==false && config.jarvisArchiveEnabled;
const filters=["all","support","completed","requested","notRequired","conflicts","unclear","unknown","exceptions",...sourceFilters];
const latest=events=>new Map(events.map(e=>[e.key,e]));

export function createImplementationService({config,store,reader,now=Date.now,followupIds}) {
  const source=config.knowledgeSource;
  let job=null, cache, ruleCache;
  const progress=()=>({busy:!!job,...(job || {phase:"idle",current:0,total:0})});
  function check() {
    if (!enabled(config)) throw new AiError(403,t("Включи обучение и архив в JARVIS.","Enable Learning and Archive in JARVIS."));
  }
  async function snapshot(input) {
    check();
    const {head,study,review}=await source.implementationSnapshot();
    if (input!==undefined && input?.token!==token(head)) stale();
    if (study && (study.sheetId!==String(config.sheetId) || study.archiveSheetId!==String(config.archiveSheetId)))
      throw new AiError(409,t("Проверь выбранные листы ECF и ECN Archive.","Check the selected ECF and ECN Archive sheets."));
    const ready=Boolean(study && study.official===head.official && study.revision===revision);
    const events=review?.events || [];
    if (ready && cache?.study!==study) cache={study,index:indexStudy(study)};
    const index=ready ? cache.index : new Map();
    return {head,study,ready,index,events,proposals:proposalsFor(index,events)};
  }
  // The dashboard polls frequently. Use the last verified knowledge head
  // between refreshes, but recheck the backing store before a local decision.
  async function checklistRules(fresh=false) {
    try {
      if (!fresh && ruleCache && source.implementationHead &&
          ruleCache.token===token(source.implementationHead())) return ruleCache.value;
      const {head,study,ready,proposals}=await snapshot();
      const value={proposals,unavailable:!!study && !ready};
      ruleCache={token:token(head),value};
      return value;
    } catch {
      ruleCache=undefined;
      return {proposals:[],unavailable:true};
    }
  }
  async function overview(rowId) {
    const {head,study,ready,proposals}=await snapshot();
    const active=store.readRows().filter(r=>isActiveRow(r) && clean(r.ecnNumber)).sort((a,b)=>b.ecnNumber.localeCompare(a.ecnNumber));
    const row=rowId ? active.find(r=>r.id===rowId) : active[0];
    if (rowId && !row) throw new AiError(404,t("ECN больше нет в текущем листе.","The ECN is no longer in the active sheet."));
    return {token:token(head),ready,refreshRequired:!!study && !ready,busy:!!job,reliabilityCriteria,
      version:study?.version,at:study?.at,totals:ready ? study.totals : null,proposals,
      rows:active.map(r=>({id:r.id,number:r.ecnNumber,status:r.status})),
      selected:row ? {...implementationCard(row,proposals,{sapEnabled:!!config.jarvisSapPlanEnabled,
        commentsAvailable:row.commentsLoaded ?? (store.getMeta?.("commentsInitialized")===true &&
          store.getMeta("commentsSyncAt")===store.getMeta("lastSyncAt")),
        conversations:conversationsFor(row,{conversationEnabled:policyMode("conversation.analyze",config)==="AUTO",
          ownEmail:config.followupEmail,now:now(),followupIds},store.checklists?.assignmentsFor?.(row.id))}),
        checklistActive:!!store.checklists?.hasRow(row.id),
        implementationMonitorEnabled:config.jarvisImplementationMonitorEnabled!==false} : null};
  }
  async function selected(input) {
    if (!input || typeof input.key!=="string") invalid();
    const data=await snapshot(input);
    if (!data.ready) stale();
    const proposal=data.proposals.find(p=>p.key===input.key);
    if (!proposal) invalid();
    return {...data,proposal,group:data.index.get(input.key)};
  }
  async function inspect(input) {
    const {proposal,group,events}=await selected(input);
    const {filter="all",query="",page=0}=input;
    if (!filters.includes(filter) || typeof query!=="string" || query.length>200 ||
        !Number.isSafeInteger(page) || page<0 || page>100000) invalid();
    const text=clean(query), size=8;
    const state=r=>r.states[proposal.action] || "unknown";
    const matches=group.rows.filter(r=>exampleMatches(state(r),filter,r,proposal.action) &&
      (!text || clean([r.number,r.description,r.site,...r.evidence.map(e=>e.quote)].join(" ")).includes(text)));
    const examples=matches.slice(page*size,(page+1)*size).map(r=>({
      number:r.number,description:r.description,site:r.site,link:r.link,state:state(r),evidence:r.evidence,
    }));
    return {proposal,examples,total:matches.length,page,size,history:events.filter(e=>e.key===proposal.key)
      .map(({status,reason,at})=>({status,reason,at})).reverse()};
  }
  async function decide(input) {
    if (job) stale();
    const {head,events,proposal,group}=await selected(input);
    const {action,reason,key}=input;
    if (!["approve","reject","revoke"].includes(action) || typeof reason!=="string" ||
        !reason.trim() || reason.length>1000 || Object.keys(input).some(k=>!["token","key","action","reason"].includes(k))) invalid();
    if (action==="approve" && !proposal.eligible)
      throw new AiError(422,t("Для этой выборки доступен только ручной разбор.","This sample requires manual review."));
    if ((proposal.status==="approved") !== (action==="revoke") ||
        (action==="reject" && proposal.status==="rejected")) stale();
    const status={approve:"approved",reject:"rejected",revoke:"revoked"}[action];
    const event={key,topic:proposal.topic,site:proposal.site,action:proposal.action,signature:group.signature,
      status,reason:reason.trim(),at:new Date(now()).toISOString(),study:head.implementationStudy};
    check();
    await source.commitImplementation(head,{events:[...events,event]});
    return {ok:true};
  }
  async function scan(input) {
    if (!input || typeof input.token!=="string" || Object.keys(input).some(k=>k!=="token")) invalid();
    if (job) stale();
    job={phase:"rows",current:0,total:0};
    const signal=AbortSignal.timeout(15*60000);
    try {
      const {head,study,events,ready}=await snapshot(input);
      if (!head.official) throw new AiError(409,t("Нужна опубликованная база знаний.","Publish the knowledge base first."));
      const archive=reader || createImplementationReader(config);
      const version=await archive.version(signal);
      // Read discussions even if only comments have changed. The sheet
      // version alone does not describe the contents of a thread.
      const result=await archive.snapshot(version,signal,progress=>{check();job=progress;},{includeExcluded:true});
      job={phase:"analysis",current:0,total:result.rows.size};
      const next=buildImplementationStudy(result,{version,official:head.official,sheetId:config.sheetId,
        archiveSheetId:config.archiveSheetId,now:now()});
      if (!next.totals.valid || !next.totals.withActions || (study?.totals.comments && !next.totals.comments))
        throw new AiError(422,t("Недостаточно данных для анализа. Сохранён предыдущий снимок.",
          "Insufficient evidence. The previous study was kept."));
      const index=indexStudy(next);
      const log=[...events];
      // A changed sample can retire advice, never authorize it. A later return
      // to an old sample must not restore a prior approval either.
      for (const event of latest(events).values()) {
        if (["approved","rejected"].includes(event.status) && index.get(event.key)?.signature!==event.signature)
          log.push({...event,status:"stale",reason:"",at:next.at});
      }
      let guidance;
      if (source.guidanceStudy) {
        const kb=source.official();
        const studyForGuidance=buildGuidanceStudy(result,{version,official:head.official,
          sections:kb.sections,sheetId:config.sheetId,archiveSheetId:config.archiveSheetId,now:now()});
        guidance=await withBacktest(studyForGuidance,result.rows,{kb,signal,
          coordinator:activeCoordinatorRules(config,head.official),onProgress:progress=>{check();job=progress;}});
      }
      const sameGuidance=!guidance || (await source.guidanceStudy())?.signature===guidance.signature;
      if (await archive.version(signal)!==version) stale();
      check();
      if (sameGuidance && ready && study.version===version && digest([study.totals,study.cases])===digest([next.totals,next.cases]))
        return {ok:true,unchanged:true};
      job={phase:"saving",current:next.totals.valid,total:next.totals.valid};
      await source.commitImplementation(head,{study:next,events:log,guidance});
      return {ok:true};
    } catch (error) {
      if (signal.aborted) throw new AiError(504,t("Превышено время чтения архива. Повтори анализ.",
        "The archive read timed out. Try again."));
      throw error;
    } finally { job=null; }
  }
  return {overview,inspect,decide,scan,progress,checklistRules};
}
