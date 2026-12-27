import {t} from "../i18n.js";
import {FIELDS} from "../smartsheet.js";
import {contactKey,siteKey} from "../archive/analysis.js";
import {coordinatorText} from "../routing/coordinator.js";
import {inspectionAcceptance} from "../routing/inspection-evidence.js";
import {publishedDecision} from "../rules/decisions.js";
import {compatibleStudy} from "../guidance/study.js";
import {snapshot} from "./context.js";
import {knowledgeVersion,loadOfficialKnowledge} from "./knowledge.js";
import {modelIdentity} from "./openai.js";
import {intakeHistory} from "./intake-history.js";
import {checkPreApproval,csdDecision} from "./preapproval-check.js";
import {requiredReviews} from "../guidance/review-policy.js";
import {actionEvidence,actionLabels} from "../guidance/actions.js";
import {checkAction} from "./action-proof.js";
import {actionState} from "./intake-decision.js";
import {impactActionLabels} from "../guidance/impact.js";

// Reconcile saved analyses on read. Keep the action order aligned with the
// rendered findings. The current sheet is the authority for actual progress.
function projectReviews(row,{intake,analysis},sources,fact) {
  const requirements=requiredReviews(row);
  const byId=new Map(sources.map(s=>[s.id,s]));
  const evidence=requirements.length ? actionEvidence(row) : [];
  const actions=[],nextSteps=[];
  for (const {id,rule,source,reason} of requirements) {
    // A recorded request, waiver or result has its own state in the live plan.
    // Never issue a duplicate instruction from an earlier AI finding.
    if (evidence.some(e=>e.action===id)) continue;
    const ruleId="review:"+rule+":"+id;
    if (!sources.some(s=>s.id===ruleId)) sources.push({id:ruleId,kind:"handbook",label:source,text:reason});
    const refs=[fact,ruleId];
    actions.push({id,status:"required",text:reason,sources:refs});
    nextSteps.push({text:t(...actionLabels[id])+t(" · Требуется — "," · Required — ")+reason,sources:refs});
  }
  for (const [i,action] of intake.actions.entries()) {
    if (requirements.some(r=>r.id===action.id)) continue;
    const checked=checkAction(action,byId,intake.observations || [],intake.unread || []);
    actions.push(checked);
    const label=actionLabels[action.id] || impactActionLabels[action.id];
    if (label) nextSteps.push({text:t(...label)+" · "+actionState(checked.status)+" — "+checked.text,sources:checked.sources});
    else if (analysis.nextSteps[i]) nextSteps.push(analysis.nextSteps[i]);
  }
  return {actions,nextSteps};
}

function precedents(config,row,official,initial,decision,intake) {
  if (!config.jarvisArchiveEnabled || config.jarvisLearningEnabled===false) return {history:null,examples:[]};
  const study=config.knowledgeSource?.cachedGuidanceStudy?.();
  if (!compatibleStudy(study,config,official.version)) return {history:intake.history || null,examples:[]};
  const {rows,...history}=intakeHistory(row,official,study,decision);
  // Verify contacts against the same cohort the model saw. An accepted
  // inspection release can move into another cohort for the role comparison.
  const changed=decision?.acceptance?.status==="verified" && intake.choices.some(c=>c.email && !c.soleOption);
  return {history,examples:changed ? intakeHistory(row,official,study,initial).rows : rows};
}

// Verify the actual person separately from the role. A directory match alone
// does not distinguish multiple candidates. For older saved reviews the cited
// case IDs live in the original finding, before the checked summary is built.
function supportedPerson(choice,result,examples,site,rules) {
  if (!choice?.email) return null;
  if (choice.soleOption) return {email:choice.email,personSource:t("Единственный контакт отдела в списке на момент разбора.",
    "Sole department contact listed at analysis time.")};
  const claim=result.analysis.approvers.find(a=>a.text.startsWith("Pre-Approval · "+choice.department+" — "));
  if (!site || !claim || !rules.includes(choice.ruleId || claim.sources[1])) return null;
  const key=contactKey(choice.email);
  const matches=new Set();
  for (const c of examples) {
    if (c.site!==site || !claim.sources.includes("history:"+c.number)) continue;
    const i=c.route.indexOf(choice.department);
    if (!key || i<0 || c.contacts?.[i]!==key) return null;
    matches.add(c.number);
  }
  if (matches.size<2) return null;
  return {email:choice.email,personSource:t("Та же площадка","Same site")+" "+site+" · "+
    [...matches].map(n=>"ECN "+n).join(", ")};
}

function exceptionReason(decision,row) {
  if (!decision.acceptance) return coordinatorText(decision);
  if (decision.acceptance.status==="verified") {
    return t("Для материала ","Material ")+row.itemNumber+
      t(" подтверждена приёмка трёх партий — "," has three accepted lots — ")+decision.acceptance.lots.join(", ")+". "+
      t("Заявка касается только снятия флага Incoming Inspection. Применено исключение координатора к строке 40 DWKID-7206.",
        "The request only removes the Incoming Inspection flag. The coordinator exception to DWKID-7206 row 40 applies.");
  }
  return decision.acceptance.status==="conflict" ?
    t("Проверь противоречия в данных о партиях и объём работ. Для выбора отдела нужна ручная проверка.",
      "Check conflicting lot evidence and the scope of work. Review the route manually.") :
    t("Проверь приёмку трёх разных партий этого материала по журналу или отчётам. Завершение проверок само по себе не подтверждает приёмку.",
      "Verify acceptance of three distinct lots of this material in the log or reports. Completed inspections alone do not establish acceptance.");
}

// Superseded questions about the exception are not current tasks. Never discard
// a later-stage issue just because the same department appeared there.
function relevantQuestions(questions,acceptance,id) {
  if (acceptance?.status!=="verified") return questions.slice();
  return questions.filter(q=>{
    if (/implementation review|completion notification/i.test(q.text)) return true;
    if (/\bProduction\s*\/\s*Operations\b/i.test(q.text)) return false;
    if (/(?:трет[ьи]|отдельн|separate|third).{0,50}(?:отч[её]т|report|pdf)|(?:отч[её]т|report|pdf).{0,50}(?:трет[ьи]|отдельн|separate|third)/iu.test(q.text)) return false;
    return !(q.sources.includes(id) && /inspection text|post to insp/iu.test(q.text));
  });
}

// Apply the same check at every read, including completed tasks and cached
// pre-schema responses. Neither the original model answer nor the ECN changes.
export function projectIntake(config,row,result) {
  const source=config.knowledgeSource || config.knowledgeDirectory;
  if (!result?.intake) return result;
  // A stored answer is audit evidence only until it passes the current
  // snapshot and knowledge checks. Never fall back to the raw recipients.
  if (!row || !source || !config.jarvisEnabled) return null;
  const {intake,analysis}=result;
  const official=loadOfficialKnowledge(source);
  if (result.knowledgeVersion!==knowledgeVersion(source) ||
      result.basis!==snapshot(row,{version:result.knowledgeVersion},modelIdentity(config)).basis) return null;
  const initial=publishedDecision(row,config,official.version) || csdDecision(row);
  let decision=initial;
  if (decision?.rule.id==="inspection-release")
    decision=publishedDecision(row,config,official.version,inspectionAcceptance(row,result));
  if (decision) decision={...decision,reason:exceptionReason(decision,row)};
  const acceptance=decision?.acceptance;
  const {history,examples}=precedents(config,row,official,initial,decision,intake);
  const {departments,rules,routeCheck}=checkPreApproval(row,official,result,decision,history);
  const {reason,status,modelMismatch}=routeCheck;
  const sources=result.sources.slice();
  const fact="field:"+FIELDS.description;
  if (!sources.some(s=>s.id===fact)) sources.push({id:fact,kind:"field",label:"Description of Change",text:row.description});
  if (decision) {
    const {rule}=decision;
    const id=rule.id==="local:csd" ? rule.id : "coordinator:"+rule.id;
    rules.push(id);
    if (!sources.some(s=>s.id===id)) sources.push({id,kind:"handbook",label:t(rule.title.ru,rule.title.en),text:t(rule.reason.ru,rule.reason.en)});
  }
  for (const id of rules) {
    const section=official.sections.find(s=>s.id===id);
    if (section && !sources.some(s=>s.id===id)) sources.push({id,kind:"procedure",label:section.heading,text:section.text});
  }
  const refs=[fact,...rules,...(acceptance?.sources || [])].slice(0,20);
  const labels=sources.filter(s=>rules.includes(s.id)).map(s=>s.label);
  routeCheck.evidence.push(...labels.filter(label=>!routeCheck.evidence.includes(label)));
  const files=sources.filter(s=>s.kind==="file" && acceptance?.sources?.includes(s.id));
  if (files.length) routeCheck.evidence.push(t("Приёмка партий","Lot acceptance")+" · "+files.map(s=>s.label).join(", "));
  const choices=departments.map(department=>{
    const prior=intake.choices.find(c=>c.department===department);
    const person=supportedPerson(prior,result,examples,siteKey(row.site),rules);
    if (person) routeCheck.evidence.push(department+" · "+person.personSource);
    return {department,email:"",...person,reason,source:labels.join(" · ")};
  });
  const summary={text:(departments.length ? t("Предварительное согласование","Pre-Approval")+" · "+departments.join(", ")+". " : "")+reason,sources:refs};
  const approvers=[
    ...departments.map(d=>({text:"Pre-Approval · "+d+" — "+reason,sources:refs})),
    ...analysis.approvers.filter(a=>!a.text.startsWith("Pre-Approval · ")),
  ];
  const questions=relevantQuestions(analysis.questions,acceptance,rules[0]);
  if (!acceptance && modelMismatch && decision && !decision.manual) questions.push({text:t(
    "ИИ предложил другой состав. Проверь решение координатора.","The model proposed a different route. Check the coordinator rule."),sources:refs});
  const manual=status!=="confirmed";
  const resolution={ruleId:decision?.rule.id,version:decision?.version,manual,acceptance,status,departments,rules};
  const {actions,nextSteps}=projectReviews(row,result,sources,fact);
  const actionHistory=acceptance?.status==="verified" && intake.ifReleaseVerified || intake.actionHistory;
  return {...result,sources,analysis:{...analysis,summary,approvers,questions,nextSteps},
    intake:{...intake,choices,routeCheck,resolution,actions,actionHistory,manual:manual || !!questions.length || !!result.coverage.length ||
      actions.some(a=>a.status==="check")}};
}
