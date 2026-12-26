import {t} from "../i18n.js";
import {APPROVALS} from "../smartsheet.js";
import {matrixDepartment,matrixGuidance} from "../guidance/matrix.js";
import {classify,clean} from "../rules/topics.js";
import {parseMatrixSection,csdRule} from "../routing/evidence.js";
import {isSimpleCsd} from "../csd-approvals.js";

const fields=new Set(APPROVALS.map(([department])=>department));
const production=["Production","Production Auto-Pack","Operations"];
// An acknowledgement adds no change of scope. Unknown notes and missing
// comment bodies stay subject to review.
const acknowledgement=text=>/^(?:thanks|thank you|спасибо)[.! ]*$/iu.test(clean(text));
export const sameDepartments=(a,b)=>a.length===b.length && a.every(d=>b.includes(d));

// Source IDs alone are insufficient. Resolve each citation against the current
// publication, not a model-supplied label, archive quote or later stage.
function supportFor(choice,result,official,matrix) {
  const {department}=choice;
  const claim=result.analysis.approvers.find(a=>a.text.startsWith("Pre-Approval · "+department+" — "));
  // Older reviews stored factId and ruleId as the first two citations.
  const fact=choice.factId || claim?.sources[0],rule=choice.ruleId || claim?.sources[1];
  const source=result.sources.find(s=>s.id===fact);
  if (!["field","comment","file"].includes(source?.kind) ||
      (source.kind==="file" && !result.intake.observations.some(f=>f.id===fact && f.readable))) return null;
  const section=official.sections.find(s=>s.id===rule);
  const doc=official.documents.find(d=>d.id===section?.document);
  if (!section || doc?.archive || !["procedure","handbook"].includes(doc?.kind) ||
      /(?:^| › )(?:пример(?:\s|$)|учебный\s)/iu.test(section.heading)) return null;
  const parsed=parseMatrixSection(section);
  const quote=clean(choice.ruleQuote);
  if (parsed) {
    if (doc.kind!=="procedure" || quote && quote!==clean(parsed.lines[0])) return null;
    if (!parsed.departments[0].map(matrixDepartment).includes(department)) return null;
    if (matrix.matches.length && !matrix.matches.some(m=>m.id===rule)) return null;
    const selected=result.intake.scopeCheck?.matrixRuleIds;
    if (selected?.length && !selected.includes(rule)) return null;
  } else {
    // A handbook excerpt can support a draft but cannot confirm its scope.
    if (!quote || !clean(section.text).includes(quote) || !quote.includes(clean(department)) ||
        !/pre[- ]approval|предварительн\S* согласован/iu.test(quote) ||
        /implementation review|completion notification/iu.test(quote)) return null;
  }
  return section;
}

export function csdDecision(row) {
  if (!isSimpleCsd(row)) return null;
  return {rule:{id:csdRule.id,departments:["Engineering"],
    title:{ru:csdRule.label,en:"Coordinator rule · CSD creation"},
    reason:{ru:csdRule.text,en:"Only Engineering reviews a request to create a CSD for an existing item."}},
    manual:false,version:1};
}

// Returns a proposal, never a dispatch permission. Strong historical agreement
// can challenge a route but cannot create a role, grant a waiver or pick a name.
export function checkPreApproval(row,official,result,decision,history) {
  const {intake}=result;
  const scope=intake.scopeCheck;
  const raw=intake.choices.map(c=>c.department);
  const evidence=[],rules=[];
  const issue=(ru,en)=>evidence.push(t(ru,en));
  let status="review",departments=[];
  const unread=intake.unread?.length || row.commentsLoaded===false || row.attachmentsLoaded===false;
  const blocked=scope && (scope.scope!=="single" || scope.blockers.length);
  if (unread) issue("Данные загружены не полностью. Проверь обсуждения и вложения.","Review missing discussions or files.");
  if (blocked) {
    issue("Проверь состав работ и противоречия в заявке.","Verify scope and resolve conflicting evidence.");
    evidence.push(...scope.blockers);
  }
  let reason;
  if (decision) {
    if (!decision.manual && !blocked) {
      departments=decision.rule.departments;
      status=unread ? "review" : "confirmed";
    } else if (!blocked && decision.acceptance && ["absent","pending"].includes(decision.acceptance.status)) {
      departments=decision.rule.departments.filter(d=>raw.includes(d));
    }
    reason=decision.reason;
    if (blocked) reason=t("Условия специального правила требуют проверки. Уточни состав работ перед выбором отделов.",
      "The exception requires a scope check before selecting departments.");
  } else {
    const matrix=matrixGuidance(row,official.sections);
    const single=matrix.matches.length===1 && matrix.matches[0].confidence==="exact" && matrix.matches[0];
    const mixed=classify(row).mixed || row.discussions?.some(d=>d.comments?.some(c=>!acknowledgement(c.text))) ||
      row.fields?.some(f=>/^comments?\s*\/\s*updates$/i.test(f.title?.trim()) && clean(f.value) && !acknowledgement(f.value));
    const explicit=single && !mixed && !blocked && matrix.departments.length>0;
    const matches=matrix.matches.map(m=>"DWKID-7206 · "+m.line+" · "+m.title);
    evidence.push(...matches,...matrix.questions);
    if (explicit) {
      // The combined Production/Operations role is not an addressable
      // Smartsheet column. Leave the site-specific choice to the coordinator.
      departments=matrix.departments.filter(d=>fields.has(d));
      rules.push(single.id);
      const sameRow=!scope || (scope.matrixRuleIds.length===1 && scope.matrixRuleIds[0]===single.id);
      if (!sameRow) issue("ИИ выбрал другую строку матрицы. Сверь область изменения.",
        "The AI matrix selection differs. Check the scope of the change.");
      const grounded=intake.choices.every(c=>supportFor(c,result,official,matrix)?.id===single.id);
      if (!grounded) issue("Часть предложений ИИ не подтверждена строкой Pre-Approval.",
        "Some AI suggestions lack support in the Pre-Approval row.");
      if (!matrix.manual && sameRow && grounded && !unread && sameDepartments(raw,departments)) status="confirmed";
      reason=t("Отделы по строке ","Departments from row ")+single.line+" DWKID-7206 · "+single.title+".";
      if (matrix.questions.length) reason+=" "+matrix.questions.join(" ");
    } else if (!blocked && !mixed) {
      for (const choice of intake.choices) {
        const supporting=supportFor(choice,result,official,matrix);
        if (!supporting || matrix.matches.length && !matrix.departments.includes(choice.department)) continue;
        departments.push(choice.department);
        rules.push(supporting.id);
        evidence.push(supporting.heading);
      }
      if (departments.length) reason=t("Подтверди применимость документа к этой заявке. Показаны только роли с основанием для Pre-Approval.",
        "Confirm the document fits this request. Only roles with Pre-Approval evidence are listed.");
    }
    reason ||= blocked || mixed ? t("Объём работ требует ручной проверки. Сверь каждое изменение с матрицей.",
      "Review the scope manually. Match each change to the matrix.") :
      matrix.questions[0] || t("Нет подтверждённого основания для выбора отделов.","No verified basis for selecting departments.");
  }
  if (!departments.length) status="unverified";
  const modelMismatch=!sameDepartments(raw,departments);
  if (modelMismatch)
    issue("Исходный список ИИ отличается от результата проверки. Сверь маршрут перед отправкой.",
      "The original AI list differs from the checked proposal. Verify the route before sending.");
  if (row.approvals?.some(a=>a.contacts?.length && !departments.includes(a.department))) {
    issue("В Smartsheet уже есть другие назначения. Проверь их перед отправкой.",
      "Smartsheet already contains different assignments. Review them before sending.");
    if (departments.length) status="review";
  }
  const top=history?.routes[0];
  const group=d=>production.includes(d) ? "Production/Operations" : d;
  if (history?.strong && top && !sameDepartments(departments.map(group),top.departments.map(group))) {
    issue("Частый маршрут архива отличается. Проверь примеры и применимость правила.",
      "The common archive route differs. Check the examples and rule scope.");
    if (departments.length) status="review";
  }
  return {departments,rules:[...new Set(rules)],routeCheck:{status,modelMismatch,reason,evidence:[...new Set(evidence)],history}};
}
