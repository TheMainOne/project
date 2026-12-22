import { t, withLanguage } from "../i18n.js";
import { isApprovalEligible, selectedApprovalEmails } from "../approvals.js";
import { digest, emptyKnowledge, loadKnowledge, loadOfficialKnowledge } from "../ai/knowledge.js";
import { requestStructured } from "../ai/openai.js";
import { withArchiveContacts } from "../archive/contacts.js";
import { activeCoordinatorRules, coordinatorDecision, coordinatorPlan } from "../routing/coordinator.js";
import { csdRoute, publishedPlan, routingCatalog } from "../routing/evidence.js";
import { assessRoute, compareRoutes, EvidenceError, verifiedRoute } from "../routing/reviewer.js";
import { localMatrixPlan, reviewWorkflow } from "../routing/workflow.js";
import { activeReviews, reviewedDecision } from "../rules/decisions.js";

const unique=values=>[...new Set(values.filter(Boolean).map(s=>String(s).slice(0,300)))].slice(0,24);
const stop=(state,summary,evidence=[])=>({state,summary,evidence:unique(evidence),data:{choices:[]}});
const human=(ru,en,evidence)=>stop("HUMAN_REVIEW",t(ru,en),evidence);
const stale=()=>stop("WAITING",t("Изменились данные маршрута. Повтори подбор.","Routing inputs changed. Run routing again."));
const invalid=()=>stop("BLOCKED",t("Не удалось проверить маршрут по источникам.","The route could not be verified against its sources."));
const named=choices=>choices.map(c=>c.department).sort();
const sameNames=(a,b)=>digest(named(a))===digest(named(b));
const selectable=(plan,groups)=>plan.choices.map(({department,email})=>({
  department,email:(email || groups.find(g=>g.department===department)?.current || "").trim().toLowerCase(),
}));
const canCall=(ctx,config)=>ctx.allowAi===true && !!config.openaiKey && typeof ctx.beforeRequest==="function";
const conflict=()=>human("Источники расходятся в выборе подразделений. Сверь маршрут вручную.",
  "The sources disagree about departments. Check the route manually.");

function planEvidence(plan) {
  return unique(plan.choices.flatMap(c=>[
    c.source,c.personSource,
    ...((c.evidence || []).map(p=>p.rule.id+" · "+p.fact.id)),
    ...(c.archiveEvidence?.examples || []).slice(0,3).map(e=>"ECN "+e.number),
  ]));
}

// Contacts can be derived from the archive only for a department already
// selected by a procedure. An active Smartsheet contact always has priority.
function enrich(input,plan) {
  if (!plan || input.coordinator || !input.archiveContacts) return plan;
  return withArchiveContacts(plan,input.row,input.groups,input.library);
}

function sourcePlan(input) {
  const {details,row,groups,history,catalog}=input;
  const {memory,learnedRoute,plan}=details;
  if (details.attempt) return stop("BLOCKED",t("По этой ECN уже есть операция отправки.","A dispatch already exists for this ECN."));
  if (details.busy || plan?.review?.status==="PENDING") return stop("WAITING",t(
    "Разбор согласований ещё не завершён.","The approval analysis is still running."));
  if (memory?.status==="review" || learnedRoute?.conflicts) return conflict();
  if (input.coordinator?.manual) return human("Правило координатора требует ручной проверки.",
    "The coordinator rule requires manual review.",[input.coordinator.rule.id]);
  if (plan?.error || (plan?.review && !["RULE_APPLIED","PASS"].includes(plan.review.status)))
    return human("В текущем маршруте остались вопросы. Проверь согласующих.",
      "The current route has unresolved questions. Check approvers.",plan.questions);

  const direct=coordinatorPlan(input) || csdRoute(row,groups,history) || localMatrixPlan(input,catalog);
  if (direct?.review.status==="NEEDS_HUMAN_REVIEW") return conflict();
  const checked=plan?.review?.status==="PASS" ? plan : null;
  if (checked && (!checked.review.independent || !checked.rules?.length || checked.review.issues?.length ||
      compareRoutes(checked,checked.review.independent).length)) return invalid();
  if (direct && checked && !sameNames(direct.choices,checked.choices)) return conflict();
  const authority=checked || direct;
  if (memory?.record) {
    const {record,status}=memory;
    if (!["case","rule"].includes(status) || !record.active || !record.reason?.trim()) return conflict();
    try {selectedApprovalEmails(groups,record.contacts);} catch {return invalid();}
    const choices=record.contacts.filter(c=>c.email);
    if (authority && !sameNames(choices,authority.choices)) return conflict();
    return {method:status,plan:{choices:choices.map(c=>({...c,source:t("Решение координатора","Coordinator decision")+" · v"+record.version}))}};
  }
  if (learnedRoute) {
    const choices=learnedRoute.departments.map(department=>({department,source:learnedRoute.id+" · v"+learnedRoute.version}));
    if (authority && !sameNames(choices,authority.choices)) return conflict();
    if (!authority) return {method:"learned",plan:enrich(input,{choices})};
  }
  if (authority) return {method:authority.review.method,plan:checked || enrich(input,authority)};
  if (plan?.review) return conflict();
  // A legacy recommendation without an independent check is not sufficient
  // proof. Analyze the source records again only with an explicit AI grant.
  return null;
}

// Persist only verified citations for the next step, never the request,
// attachment bytes or credentials supplied to the provider.
function citationData(reply) {
  const fields=({rule,fact,factQuote,location,reason})=>({rule,fact,factQuote,location,reason});
  return {matrix:reply.matrix.map(fields),questions:reply.questions,
    assignments:reply.assignments.map(c=>({...fields(c),stage:c.stage,department:c.department,ruleQuote:c.ruleQuote}))};
}

function proposed(input,method,plan,draft) {
  const choices=selectable(plan,input.groups);
  if (!choices.length) return human("Определи подразделения для Pre-Approval вручную.",
    "Identify the Pre-Approval departments manually.",plan.questions);
  if (new Set(named(choices)).size!==choices.length ||
      choices.some(c=>!input.groups.some(g=>g.department===c.department))) return invalid();
  return {state:"PASS",summary:t("Предложены отделы Pre-Approval · ","Proposed for Pre-Approval · ")+named(choices).join(", "),
    evidence:planEvidence(plan),data:{method,basis:input.basis,choices,...(draft ? {draft} : {})}};
}

function gate(input,method,plan,prior) {
  const {groups,basis}=input;
  const choices=selectable(plan,groups);
  const evidence=planEvidence(plan);
  const history=(plan.review?.history || []).map(h=>({
    state:h.status==="NEEDS_REVISION" ? "REVISE" : h.status==="PASS" ? "PASS" : "HUMAN_REVIEW",
    message:h.issues?.[0]?.slice(0,300) || t("Проверка маршрута","Route review"),
  }));
  const result=(state,summary,extra=[])=>({state,summary,history,evidence:unique([...extra,...evidence]),
    data:{basis,method,choices,rounds:plan.review?.rounds || 0}});
  if (plan.review?.status==="PENDING") return result("WAITING",t("Проверка приостановлена.","Review paused."));
  if (plan.error || plan.review?.status==="BLOCKED") return result("BLOCKED",invalid().summary);
  if (plan.review?.status==="NEEDS_HUMAN_REVIEW") return result("HUMAN_REVIEW",conflict().summary,plan.questions);
  if (prior.attachments?.data?.needsReview || prior.attachments?.data?.required &&
      (!prior.attachments.data.total || prior.attachments.data.unread?.length))
    return result("HUMAN_REVIEW",t("Проверь обязательные вложения перед выбором маршрута.",
      "Review the required attachments before accepting this route."));
  const analysis=prior.analysis?.data;
  if (analysis?.mixed || analysis?.questions?.length || prior.knowledge?.data?.needsReview)
    return result("HUMAN_REVIEW",t("Уточни состав изменений и открытые вопросы ECN.",
      "Clarify the scope and open questions in this ECN."),analysis?.questions);
  const missing=choices.filter(c=>!c.email);
  if (missing.length) return result("HUMAN_REVIEW",t("Выбери согласующих · ","Choose approvers · ")+named(missing).join(", "));
  if (!choices.length || plan.questions?.length || groups.some(g=>g.current &&
      !choices.some(c=>c.department===g.department && c.email===g.current)))
    return result("HUMAN_REVIEW",t("Сверь текущие назначения и вопросы по маршруту.",
      "Check current assignments and routing questions."),plan.questions);
  if (choices.some(c=>!groups.some(g=>g.department===c.department &&
      (g.current===c.email || g.options.some(p=>p.email===c.email)))))
    return result("HUMAN_REVIEW",t("Контакт отсутствует в справочнике отдела.","A contact is missing from the department directory."));
  try {
    selectedApprovalEmails(groups,groups.map(g=>choices.find(c=>c.department===g.department) || {department:g.department,email:""}));
  } catch {return invalid();}
  return result("PASS",t("Проверены основания Pre-Approval и адреса согласующих. Требуется твоё подтверждение.",
    "Pre-Approval evidence and contacts verified. Your confirmation is required."));
}

export function createRouteWorker({config,store,approvals,request=requestStructured}) {
  // detail() is read-only. openDetail() records learning activity, and
  // generate() mutates the real approval plan. Neither belongs in a dry run.
  const read=id=>withLanguage("ru",()=>approvals.detail(id));
  const version=d=>digest([d.basis,d.groups,d.plan,d.memory?.revision,d.learnedRoute,d.attempt,d.busy]);
  function stamp(id) {
    try {return version(read(id));}
    catch {return "unavailable";}
  }
  function source({row,prior}) {
    if (!isApprovalEligible(row)) return stale();
    const details=read(row.id);
    if (details.number && details.number!==row.ecnNumber) return stale();
    const location=config.knowledgeSource || config.knowledgeDirectory;
    const kb=location ? loadOfficialKnowledge(location) : emptyKnowledge;
    const library=location ? loadKnowledge(location,kb) : emptyKnowledge;
    if ([prior.knowledge?.data?.version,prior.archive?.data?.edition].some(v=>v!==undefined && v!==library.version)) return stale();
    const coordinator=coordinatorDecision(row,activeCoordinatorRules(config,kb.version)) ||
      reviewedDecision(row,activeReviews(config,kb.version));
    return {details,basis:version(details),row,groups:details.groups,history:store.readRows(),coordinator,
      catalog:routingCatalog(row,kb),library,archiveContacts:config.jarvisArchiveContactsEnabled!==false};
  }
  async function route(ctx) {
    const input=source(ctx);
    if (input.state) return input;
    const local=sourcePlan(input);
    if (local?.state) return local;
    if (local) return proposed(input,local.method,local.plan);
    if (!input.catalog.rules.length) return human("Не найдено официального правила Pre-Approval.",
      "No published Pre-Approval rule was found.");
    if (!canCall(ctx,config)) return human("Нет проверенного маршрута. Проверь применимое правило.",
      "No verified route is available. Check the applicable rule.");
    const signal=ctx.signal || AbortSignal.timeout(120000);
    signal.throwIfAborted();
    if (ctx.beforeRequest("analyst")!==true) return stop("WAITING",t("Приостановлено до разрешения ИИ-разбора.","Waiting for permission to analyze with AI."));
    let raw;
    const draft=await assessRoute({role:"analyst",catalog:input.catalog,groups:input.groups,files:[],config,signal,
      request:async options=>(raw=await request(options))});
    if (draft.questions.length) return human("Аналитику нужны уточнения по ECN.","The analyst needs clarification.",draft.questions);
    const citations=citationData(raw);
    if (Buffer.byteLength(JSON.stringify(citations))>150000) return invalid();
    return proposed(input,"model",enrich(input,publishedPlan(draft,{status:"PASS"},input)),citations);
  }
  async function review(ctx) {
    const {prior}=ctx, candidate=prior.route?.data;
    if (!candidate || prior.route.state!=="PASS") return invalid();
    const input=source(ctx);
    if (input.state) return input;
    if (input.basis!==candidate.basis) return stale();
    const local=sourcePlan(input);
    if (local?.state) return local;
    if (local) {
      if (candidate.method!==local.method || digest(candidate.choices)!==digest(selectable(local.plan,input.groups))) return invalid();
      return gate(input,local.method,local.plan,prior);
    }
    if (candidate.method!=="model" || !canCall(ctx,config)) return invalid();
    const draft=verifiedRoute(candidate.draft,input.catalog,input.groups);
    const expected=selectable(enrich(input,publishedPlan(draft,{status:"PASS"},input)),input.groups);
    if (digest(candidate.choices)!==digest(expected)) return invalid();
    const signal=ctx.signal || AbortSignal.timeout(360000);
    const plan=await reviewWorkflow({ctx:input,catalog:input.catalog,files:[],config,signal,request,work:{draft},save:()=>{},
      allow:step=>{signal.throwIfAborted();return ctx.beforeRequest(step)===true;}});
    if (stamp(ctx.row.id)!==input.basis) return stale();
    return gate(input,"model",enrich(input,plan),prior);
  }
  function guarded(fn) {
    return async ctx=>{
      ctx.signal?.throwIfAborted();
      try {return await fn(ctx);}
      catch (error) {
        if (error instanceof EvidenceError) return invalid();
        throw error;
      }
    };
  }
  return {route:guarded(route),review:guarded(review),stamp};
}
