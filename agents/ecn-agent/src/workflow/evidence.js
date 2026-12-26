import { t } from "../i18n.js";
import { emptyKnowledge, loadKnowledge, loadOfficialKnowledge, selectKnowledge } from "../ai/knowledge.js";
import { attachmentOption, fileLimits } from "../ai/attachments.js";
import { validateReview } from "../ai/openai.js";
import { matchingPrecedents, siteKey } from "../archive/analysis.js";
import { classify, clean, dimensions, revision, topicById } from "../rules/topics.js";
import { matchesScope } from "../rules/analysis.js";
import { publishedDecision } from "../rules/decisions.js";
import { routingCatalog } from "../routing/evidence.js";
import { isApprovalEligible } from "../approvals.js";

const short=(value,n=220)=>String(value ?? "").replace(/https?:\/\/\S+/giu,"…").replace(/\s+/gu," ").trim().slice(0,n);
const result=(state,summary,evidence=[],data={})=>({state,summary,evidence:evidence.filter(Boolean).slice(0,12).map(v=>short(v,340)),data});
const unavailable=()=>result("BLOCKED",t("Не удалось проверить версию базы знаний. Обнови её и повтори проверку.",
  "Could not verify the knowledge version. Refresh it before retrying."));
const selectedTopic=(row,prior)=>prior?.analysis?.data?.topic || classify(row).id;

function library(config) {
  const source=config.knowledgeSource || config.knowledgeDirectory;
  if (!source) return {kb:emptyKnowledge,official:emptyKnowledge};
  const official=loadOfficialKnowledge(source);
  return {kb:loadKnowledge(source,official),official};
}

// Use only a current review whose citations are still internally consistent.
// Cache entries containing attachment metadata alone are not file reviews.
function currentReview(status) {
  const r=status?.latest;
  if (!r?.id || !status.basis || status.stale || status.basis!==r.basis) return null;
  try { return {...r,analysis:validateReview(r.analysis,r.sources)}; }
  catch { return null; }
}

function knowledgeResult(row,prior,config,review) {
  const {kb,official}=library(config);
  const topic=topicById(selectedTopic(row,prior));
  const catalog=routingCatalog(row,official);
  const decision=publishedDecision(row,config,official.version,review?.intake?.resolution?.acceptance);
  const query=[row.description,row.itemDescription,row.ecnType,row.site].filter(Boolean).join(" ");
  const rules=catalog.rules.map(rule=>({...rule,heading:rule.label,
    line:rule.matrix ? Number(rule.label.match(/DWKID-7206 · строка (\d+)/u)?.[1]) : 0}));
  const fixed=rules.filter(r=>r.id==="local:csd" || topic?.matrix.includes(r.line));
  const ranked=selectKnowledge({sections:rules},query,5);
  const chosen=[...new Set([...fixed,...ranked])].slice(0,7);
  const evidence=chosen.map(r=>r.label);
  const ruleIds=chosen.map(r=>r.id);
  if (decision) {
    const {title,id}=decision.rule;
    ruleIds.unshift("coordinator:"+id);
    evidence.unshift(t("Решение координатора · ","Coordinator rule · ")+t(title.ru,title.en));
  }
  const data={version:kb.version,official:official.version,ruleIds,
    matrix:chosen.map(r=>r.line).filter(Boolean),needsReview:!ruleIds.length || !!decision?.manual || !!catalog.questions.length};
  if (!ruleIds.length) return result("PASS",official.version ?
    t("Совпадений в опубликованных процедурах нет.","No matching published procedures were found.") :
    t("Нет опубликованной базы знаний.","No knowledge base has been published."),[],data);
  return result("PASS",t("Найдены основания для проверки маршрута. Сопоставь их с описанием ECN.",
    "Candidate sources found. Check them against the ECN scope."),[...catalog.questions,...evidence],data);
}

// No archive scan or publication. Reuse approved precedents and the current
// read-only study. Exclude the live ECN and unresolved, mixed or foreign cases.
async function archiveResult(row,prior,config,signal) {
  const {kb,official}=library(config);
  const candidates=new Map();
  const data={edition:kb.version,study:"",examples:[],count:0};
  function add(number,site,departments) {
    if (number && number!==row.ecnNumber && !candidates.has(number))
      candidates.set(number,{number,site:siteKey(site),departments});
  }
  for (const match of matchingPrecedents(kb,row)) {
    const doc=kb.documents.find(d=>d.archive?.id===match.id);
    const decisions=doc?.preApproval?.decisions || [];
    if (!doc?.preApproval?.hasScopeNotes && decisions.every(d=>clean(d.decision)==="approved"))
      add(match.number,match.site,decisions.map(d=>d.department));
  }
  const topic=selectedTopic(row,prior);
  const source=config.knowledgeSource;
  const notes=[];
  if (config.jarvisArchiveEnabled && config.jarvisLearningEnabled!==false && source?.ruleSnapshot && !topic.startsWith("other-")) {
    let snapshot;
    try { snapshot=await source.ruleSnapshot(); }
    catch { notes.push(t("Анализ архива недоступен.","Archive study unavailable.")); }
    signal?.throwIfAborted();
    const {head,study}=snapshot || {};
    if (study && study.official===official.version && head.official===official.version && study.revision===revision &&
        study.sheetId===String(config.sheetId) && study.archiveSheetId===String(config.archiveSheetId)) {
      data.study=head.ruleStudy;
      const cases=study.topics.find(v=>v.id===topic)?.cases || [];
      const attrs=dimensions(row);
      const rank=item=>4*Number(!!attrs.item && matchesScope(item,{item:attrs.item}))+
        2*Number(!!attrs.site && matchesScope(item,{site:attrs.site}))+
        Number(!!attrs.family && matchesScope(item,{family:attrs.family}));
      for (const entry of cases.filter(c=>!c.reason && !c.mixed && c.route.length)
        .sort((a,b)=>rank(b)-rank(a) || b.number.localeCompare(a.number)))
        add(entry.number,entry.site,entry.route);
    } else if (study) notes.push(t("Устаревшая или чужая выборка исключена.","An outdated or unrelated study was excluded."));
  }
  data.count=candidates.size;
  data.examples=[...candidates.values()].slice(0,5);
  const evidence=data.examples.map(c=>["ECN "+c.number,c.site,c.departments.join(", ")].filter(Boolean).join(" · "));
  return result(data.count ? "PASS" : "SKIPPED",data.count ?
    t("Похожие ECN служат примерами. Маршрут проверяется отдельно.","Similar ECNs are examples. The route is verified separately.") :
    t("Подходящих архивных примеров нет.","No matching archive examples."),[...notes,...evidence],data);
}

const referencesFile=/\b(?:attach(?:ed|ments?)|enclosed|see (?:the )?(?:file|pdf|spreadsheet|print))\b|приложенн|во вложении|см\.? вложени/iu;
function linkedFile(file,row) {
  return file.parentType==="ROW" ? file.parentId===row.id : file.parentType==="COMMENT" &&
    row.discussions?.some(d=>d.comments?.some(c=>c.id===file.parentId));
}
function autoEligible(row,files) {
  return files.length<=fileLimits.count && files.every(f=>/^[1-9]\d{0,18}$/.test(f.id) && linkedFile(f,row) &&
    !attachmentOption(f).reason && Number.isFinite(f.sizeInKb) && f.sizeInKb>0) &&
    files.reduce((n,f)=>n+f.sizeInKb*1024,0)<=fileLimits.total;
}

async function attachmentResult(ctx,config,reviews,numbered) {
  const {row,signal}=ctx;
  const files=row.attachments || [];
  const required=referencesFile.test(row.description) ||
    row.fields?.some(f=>/^comments?\s*\/\s*updates?$/i.test(f.title.trim()) && referencesFile.test(f.value)) ||
    row.discussions?.some(d=>d.comments?.some(c=>referencesFile.test(c.text))) || false;
  const ids=files.map(f=>f.id);
  const data={required,total:files.length,reviewed:[],unread:ids.slice(0,100),reviewId:"",needsReview:required};
  if (!files.length) return result(required ? "PASS" : "SKIPPED",required ?
    t("В заявке упомянут файл, но вложения отсутствуют. Проверь вручную.",
      "The ECN references a file, but there are no attachments. Check manually.") :
    t("Вложений нет.","No attachments."),[],data);
  const notes=[];
  let status;
  try { status=reviews?.status(row.id); }
  catch { notes.push(t("Сохранённый разбор недоступен.","Saved analysis unavailable.")); }
  let review=currentReview(status);
  // All or nothing for auto-selection. Never silently sample the first few
  // files or download arbitrary links. The review service checks live metadata,
  // byte limits and file signatures before submitting to the model.
  if (!numbered && required && ctx.allowAi && config.jarvisWorkflowFilesEnabled && typeof ctx.beforeRequest==="function" &&
      status?.enabled && status.smartsheetConfigured && !status.busy && autoEligible(row,files) &&
      ids.some(id=>!review?.attachmentIds?.includes(id))) {
    const response=await reviews.analyze(row.id,{basis:status.basis,attachmentIds:ids},{
      beforeRequest:()=>{
        signal?.throwIfAborted();
        if (!config.jarvisWorkflowFilesEnabled || !ctx.allowAi) throw new Error("Attachment review disabled");
        ctx.beforeRequest("attachment-review");
      }
    });
    signal?.throwIfAborted();
    review=response?.basis===status.basis ? currentReview(response) : null;
  }
  const cited=new Set(review ? [review.analysis.summary,...review.analysis.changes].flatMap(c=>c.sources) : []);
  if (review?.intake) {
    for (const f of review.intake.observations) if (f.readable) cited.add(f.id);
    for (const f of review.intake.unread) cited.delete(f.id);
  }
  const supplied=new Set(review?.sources?.filter(s=>s.kind==="file").map(s=>s.id));
  const reviewed=ids.filter(id=>review?.attachmentIds?.includes(id) && supplied.has("file:"+id) && cited.has("file:"+id));
  data.reviewId=review?.id || "";
  data.reviewed=reviewed;
  data.unread=ids.filter(id=>!reviewed.includes(id)).slice(0,100);
  data.needsReview=required && (data.unread.length>0 || !!review?.analysis.questions.length);
  for (const file of files.slice(0,8)) {
    const reason=attachmentOption(file).reason;
    notes.push(short(file.name,120)+" · "+(reviewed.includes(file.id) ? t("есть ссылка в разборе","cited in analysis") :
      reason || t("только метаданные","metadata only")));
  }
  if (data.needsReview) notes.unshift(t("До согласования проверь упомянутые файлы.","Check referenced files before approval."));
  return result("PASS",t("Файлы с подтверждённой ссылкой в разборе · ","Files cited in the analysis · ")+
    reviewed.length+" / "+files.length,notes,data);
}

export function createEvidenceWorkers({store,config,reviews}) {
  async function intake({row}) {
    if (!isApprovalEligible(row)) return result("WAITING",t("Нужна заявка Initial Review с номером ECN.",
      "Waiting for a numbered Initial Review ECN."));
    const last=store?.getMeta?.("lastSyncAt");
    if (["comments","attachments"].some(key=>row[key+"Loaded"]===false ||
        (last && store.getMeta(key+"SyncAt")!==last)))
      return result("WAITING",t("Дождись полной синхронизации комментариев и вложений.",
        "Wait for comments and attachments to finish syncing."));
    if (!clean(row.description)) return result("HUMAN_REVIEW",t("Уточни описание изменения.",
      "Clarify the change description."));
    const data={number:row.ecnNumber,type:row.ecnType || "",site:siteKey(row.site)};
    return result("PASS",t("Заявка с номером и описанием готова к разбору.",
      "The numbered request includes a description and is ready for analysis."),
      [row.ecnNumber,row.ecnType,row.site,row.itemNumber],data);
  }
  async function analysis({row}) {
    let review;
    try { review=currentReview(reviews?.status(row.id)); } catch { /* Local scope detection is independent of AI. */ }
    const verified=review?.intake?.resolution?.acceptance?.status==="verified";
    const {id:topic,mixed}=verified ? {id:"inspection-release",mixed:false} : classify(row);
    const {title}=topicById(topic);
    const questions=review?.analysis.questions.map(q=>short(q.text)) || [];
    const data={topic,mixed,site:dimensions(row).site,reviewId:review?.id || "",reviewBasis:review?.basis || "",questions};
    const evidence=[row.description,row.itemDescription,review?.analysis.summary.text,...questions];
    if (mixed) evidence.unshift(t("Объединены разные изменения. Проверь область работ.",
      "Multiple changes detected. Check the scope."));
    return result("PASS",[t(title.ru,title.en),row.ecnType,data.site,
      review ? t("с актуальным ИИ-разбором","current AI analysis") : t("по полям ECN","ECN fields")].filter(Boolean).join(" · "),evidence,data);
  }
  async function knowledge({row,prior}) {
    try { return knowledgeResult(row,prior,config,store?.intakeState?.(row.id)?.result); }
    catch { return unavailable(); }
  }
  async function archive({row,prior,signal}) {
    try { return await archiveResult(row,prior,config,signal); }
    catch { signal?.throwIfAborted();return unavailable(); }
  }
  const workers={intake,analysis,knowledge,archive,attachments:ctx=>attachmentResult(ctx,config,reviews,
    config.jarvisNumberedAnalysis && store?.numberedIntake?.(ctx.row.id))};
  return Object.fromEntries(Object.entries(workers).map(([name,worker])=>[name,async ctx=>{
    ctx.signal?.throwIfAborted();
    return worker(ctx);
  }]));
}
