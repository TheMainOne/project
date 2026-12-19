import { digest } from "../ai/knowledge.js";
import { createArchiveReader } from "../archive/reader.js";
import { t } from "../i18n.js";
import { canonicalDepartments } from "../learning/intent.js";
import { activeCoordinatorRules } from "../routing/coordinator.js";
import { APPROVALS } from "../smartsheet.js";
import { buildStudy, compareMatrix, describe, subset, topicSummary } from "./analysis.js";
import { currentRules, ruleKey, scopeOf } from "./decisions.js";
import { simulateRule } from "./simulation.js";
import { revision, topicById } from "./topics.js";

const invalid=()=>{throw Object.assign(new Error(),{status:400});};
function fail(status,ru,en) { throw Object.assign(new Error(t(ru,en)),{status,code:"RULES"}); }
const stale=()=>fail(409,"Данные изменились. Обнови страницу и проверь примеры заново.",
  "The evidence or a decision changed. Refresh the page and check the examples again.");
const token=head=>digest([head.official,head.ruleStudy,head.routeReview,head.coordinatorRoutes]);
const publicEvent=({signature,key,...rest})=>rest;
const latest=(events,id)=>events.filter(e=>e.id===id).map(publicEvent);
const metadata=({revision,official,sheetId,archiveSheetId})=>({format:1,revision,official,sheetId,archiveSheetId});
const inWorkspace=(study,config)=>study.sheetId===String(config.sheetId) && study.archiveSheetId===String(config.archiveSheetId);

export function createRuleCenter({config,store,reader,now=Date.now}) {
  const source=config.knowledgeSource;
  let busy=false;
  async function snapshot(input) {
    const snap=await source.ruleSnapshot();
    if (input!==undefined && input?.token!==token(snap.head)) stale();
    const {study,head}=snap;
    if (study && !inWorkspace(study,config)) fail(409,
      "Снимок относится к другому листу. Проверь настройки ECF и архива.",
      "This study belongs to a different sheet. Check the ECF and archive settings.");
    const current=study && study.revision===revision && study.official===head.official;
    return {...snap,current};
  }
  async function list() {
    const {study,head,review,current}=await snapshot();
    const base={token:token(head),busy,ready:!!current,refreshRequired:!!study && !current};
    if (!current) return base;
    const decisions=currentRules(review);
    const confirmed=activeCoordinatorRules(config,study.official);
    const topics=study.topics.map(topic=>{
      const item=topicSummary(topic);
      if (item.mode==="existing" && item.id!=="csd" && !confirmed?.rules.some(r=>r.id===item.id)) item.mode="manual";
      if (!item.single && item.mode==="review") item.mode="manual";
      const events=latest(decisions,item.id);
      const status=events.some(e=>e.status==="approved") ? "approved" :
        events.find(e=>!Object.keys(e.scope).length)?.status || (events.some(e=>e.status==="stale") ? "stale" : "pending");
      return {...item,status,active:events.filter(e=>e.status==="approved").length};
    });
    return {...base,topics,at:study.at,version:study.version,totals:study.totals,
      approved:decisions.filter(e=>e.status==="approved").length};
  }
  async function selected(input) {
    const snap=await snapshot(input);
    if (!snap.current) stale();
    const topic=snap.study.topics.find(t=>t.id===input.id);
    const scope=scopeOf(input.scope);
    if (!topic || !scope) invalid();
    return {...snap,topic,scope};
  }
  async function inspect(input) {
    const {topic,scope,review,study}=await selected(input);
    const {query="",filter="",page=0}=input;
    if (typeof query!=="string" || query.length>200 || !["","exceptions","excluded","matrix","single"].includes(filter) ||
        !Number.isSafeInteger(page) || page<0 || page>100000) invalid();
    const cols=store.getMeta("sheet")?.columns || [];
    const directory=new Map(APPROVALS.map(([d,id])=>[d,config.jarvisArchiveContactsEnabled===false ? [] :
      cols.find(c=>c.columnId===id && c.type==="CONTACT_LIST")?.contactOptions || []]));
    const existing=topic.id==="csd" ? ["Engineering"] :
      activeCoordinatorRules(config,study.official)?.rules.find(r=>r.id===topic.id)?.departments;
    return {...describe(topic,scope,directory,{query,filter,page}),existing,
      decisions:latest(currentRules(review),topic.id),history:latest(review?.events || [],topic.id).reverse(),
      hasDirectory:[...directory.values()].some(list=>list.length)};
  }
  async function simulate(input) {
    if (!input || typeof input!=="object" || Array.isArray(input)) invalid();
    const departments=canonicalDepartments(input.departments);
    const {sample="eligible",filter="differences",page=0,year=""}=input;
    if (!departments?.length || !["eligible","single","all"].includes(sample) ||
        !["differences","matched","missed","extra","all"].includes(filter) ||
        !Number.isSafeInteger(page) || page<0 || page>100000 ||
        typeof year!=="string" || (year && year!=="unknown" && !/^20\d{2}$/.test(year))) invalid();
    return simulateRule(await selected(input),departments,{sample,filter,page,year});
  }
  async function decide(input) {
    const {head,study,review,topic,scope}=await selected(input);
    const {action,reason}=input;
    if (input.confirmed!==true || topicById(topic.id).mode!=="review" ||
        !["approve","reject","revoke"].includes(action) ||
        typeof reason!=="string" || !reason.trim() || reason.length>500) invalid();
    const key=ruleKey(topic.id,scope), events=review?.events || [];
    const previous=currentRules(review).find(e=>e.key===key);
    const cases=subset(topic,scope), simple=cases.filter(r=>!r.mixed);
    if (action==="revoke" ? previous?.status!=="approved" : !cases.length) invalid();
    if (action==="reject" && previous?.status==="approved") invalid();
    let departments=[],override=false;
    if (action==="approve") {
      departments=canonicalDepartments(input.departments);
      if (!departments?.length || !simple.length) invalid();
      const compared=compareMatrix(topic.matrix,departments);
      override=compared.some(m=>m.missing.length || m.extra.length);
      if (override && input.matrixAcknowledged!==true)
        fail(422,"Подтверди, что проверил отличия от матрицы DWKID-7206.",
          "Acknowledge the differences from the DWKID-7206 matrix.");
    }
    const matching=simple.filter(r=>r.route.join("|")===departments.join("|"));
    const event={id:topic.id,key,scope,signature:topic.signature,sourceVersion:study.version,
      version:events.length+1,at:new Date(now()).toISOString(),reason:reason.trim(),override,
      status:{approve:"approved",reject:"rejected",revoke:"revoked"}[action],departments,
      count:cases.length,single:simple.length,support:matching.length,examples:(matching.length ? matching : simple).slice(0,4).map(r=>r.number)};
    await source.commitRules(head,{review:{...metadata(study),events:[...events,event]}});
    return {event:publicEvent(event),overview:await list()};
  }
  async function scan(input) {
    if (busy) stale();
    busy=true;
    try {
      const {head,official,study,review,current}=await snapshot(input);
      if (!official.version || !head.official) fail(409,"Нужна опубликованная база знаний.","Publish the knowledge base first.");
      const archive=reader || createArchiveReader(config),signal=AbortSignal.timeout(240000);
      const version=await archive.version(signal);
      if (!current || version!==study.version) {
        const rows=await archive.snapshot(version,signal);
        const next=buildStudy(rows.values(),{version,official:official.version,sections:official.sections,
          sheetId:config.sheetId,archiveSheetId:config.archiveSheetId,now:now()});
        if (!next.totals.closed || !next.totals.valid)
          fail(422,"Нет проверяемых согласований. Предыдущий снимок сохранён.",
            "No verifiable approvals. The previous study was kept.");
        const events=[...(review?.events || [])];
        // A changed sample can invalidate a decision. Scanning can never
        // activate or reactivate a suggestion on behalf of the coordinator.
        for (const e of currentRules(review)) {
          if (["approved","rejected"].includes(e.status) &&
              next.topics.find(t=>t.id===e.id)?.signature!==e.signature) {
            events.push({...e,version:events.length+1,status:"stale",at:next.at,sourceVersion:version});
          }
        }
        if (await archive.version(signal)!==version) stale();
        await source.commitRules(head,{study:next,...(review && {review:{...metadata(next),events}})});
      }
    } finally {busy=false;}
    return list();
  }
  return {list,inspect,simulate,decide,scan};
}
