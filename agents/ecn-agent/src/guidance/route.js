import { t } from "../i18n.js";
import { contactKey } from "../archive/analysis.js";
import { isSimpleCsd } from "../csd-approvals.js";
import { clean } from "../rules/topics.js";
import { coordinatorText } from "../routing/coordinator.js";
import { rankedRoutes } from "./similar.js";

function sameSet(vote,departments) {
  const mapped=departments.includes("Production/Operations") ?
    [...new Set(vote.map(d=>["Production","Operations","Production Auto-Pack"].includes(d) ? "Production/Operations" : d))] : vote;
  return mapped.length===departments.length && mapped.every(d=>departments.includes(d));
}
const sample=c=>({number:c.number,link:c.link,source:"Pre-Approval",excerpt:c.description,archived:true});
const freq=(n,total)=>n+t(" из "," of ")+total;

// An old email address is not a directory. Historical contacts must resolve
// uniquely within the current Smartsheet column for the proposed department.
function people(departments,groups,choices,cohort,info) {
  const result=[];
  for (const department of departments) {
    const group=groups.find(g=>g.department===department);
    if (!group) continue;
    const email=group.current || choices.find(c=>c.department===department)?.email;
    const options=group.options || [];
    const chosen=options.find(c=>clean(c.email)===clean(email));
    if (email) {
      result.push({department,email,name:chosen?.name || "",reason:group.current ? "Smartsheet" :
        t("Предложение из формы согласования","Approval form suggestion")});
      continue;
    }
    if (!cohort.strong || !options.length) continue;
    const recent=cohort.rows.filter(c=>c.route.includes(department)).slice(0,15);
    let observed=recent.filter(c=>
      (info.site ? info.site===c.site : info.item && c.item===info.item && info.customer && c.customer===info.customer));
    // Without a verified site, only mention a unanimous recent pattern.
    // This is a candidate in the read-only card, never a form selection.
    const crossSite=observed.length<3;
    if (crossSite) {
      if (recent.length<8 || recent.some(c=>c.site && c.site!==info.site)) continue;
      observed=recent;
    }
    if (observed.length<3) continue;
    const keys=observed.map(c=>c.contacts[c.route.indexOf(department)]);
    const candidates=options.filter(c=>contactKey(c.email) && contactKey(c.email)===keys[0]);
    const count=keys.filter(k=>k===keys[0]).length;
    if (candidates.length===1 && count>=3 && count/keys.length>=(crossSite ? 1 : .85) && keys[0]===keys[1])
      result.push({department,email:candidates[0].email,name:candidates[0].name,
        reason:t("Архив · ","Archive · ")+freq(count,keys.length)+(crossSite ?
          t(". Проверь площадку и делегата.",". Verify site and delegate.") : "")});
  }
  return result;
}

export function preApproval({row,info,cohort,matrix,decision,detail,groups,warnings,departmentsOnly=false}) {
  const votes=rankedRoutes(cohort.rows), top=votes[0];
  const memory=detail?.memory;
  const corrected=["case","rule"].includes(memory?.status) && memory.record?.active;
  const plan=detail?.plan;
  const verified=["PASS","RULE_APPLIED"].includes(plan?.review?.status) && plan.choices?.length;
  const confirmed=corrected || decision || isSimpleCsd(row);
  const assigned=(row.approvals || []).filter(a=>a.contacts?.length || clean(a.status)==="approved");
  let departments=[],choices=[],reason="",confidence="manual",manual=true;
  const historical=cohort.strong && top?.count>=5 && top.count/top.total>=.8 && top.total>=.8*cohort.rows.length;
  const hold=memory?.status==="review" || decision?.manual || plan?.review?.status==="NEEDS_HUMAN_REVIEW";
  if (assigned.length && clean(row.status)!=="initial review") {
    departments=assigned.map(a=>a.department);
    confidence="confirmed";
    reason=t("Назначения в текущем листе. Проверь статусы ответов.","Current sheet assignments. Check the responses.");
    manual=false;
  } else if (memory?.status==="review") {
    reason=t("Условия сохранённой поправки изменились. Сверь её в согласованиях.",
      "The saved correction needs review. Check the approval form.");
  } else if (corrected) {
    choices=memory.record.contacts.filter(c=>c.email);
    departments=choices.map(c=>c.department);
    reason=t("Применена твоя поправка. ","Your correction applies. ")+memory.record.reason;
    confidence="confirmed";
    manual=false;
  } else if (plan?.numberedAI && plan.routeCheck) {
    choices=plan.choices;
    departments=choices.map(c=>c.department);
    reason=plan.routeCheck.reason;
    manual=plan.routeCheck.status!=="confirmed" || !departments.length;
    if (!manual) confidence="confirmed";
  } else if (plan?.numberedAI && (!decision || decision.manual)) {
    // A review hold calls for checking the suggestion, not hiding it. Only
    // confirmed rules and saved corrections have precedence over this draft.
    choices=plan.choices;
    departments=choices.map(c=>c.department);
    reason=plan.note;
    manual=!!hold || plan.manual || !departments.length;
  } else if (decision?.manual) {
    reason=coordinatorText(decision);
  } else if (hold) {
    reason=plan?.note || t("Проверяющий оставил маршрут на ручную проверку.","The reviewer requested a manual check.");
    if (matrix.departments.length) {
      departments=matrix.departments;
      reason+=" "+t("Перечислены роли матрицы для сверки.","Matrix roles are shown for comparison.");
    }
  } else if (decision || (isSimpleCsd(row) && !plan?.numberedAI)) {
    departments=decision ? decision.rule.departments : ["Engineering"];
    reason=decision ? coordinatorText(decision) : t("Создание только CSD для существующего изделия.","CSD creation only for an existing item.");
    confidence="confirmed";
    manual=false;
  } else if (verified) {
    departments=plan.choices.map(c=>c.department);
    reason=plan.note || t("Проверенное предложение в форме согласования.","Reviewed proposal in the approval form.");
    confidence=plan.review.method==="matrix" ? "matrix" : "confirmed";
    manual=!!plan.questions?.length;
  } else if (matrix.departments.length) {
    departments=matrix.departments;
    confidence="matrix";
    const certain=matrix.matches.length===1 && matrix.matches[0].confidence==="exact";
    manual=matrix.manual || !certain || info.mixed;
    reason=certain ? "DWKID-7206 · "+matrix.matches[0].title :
      t("Предварительно по DWKID-7206. Показаны общие отделы возможных вариантов. Сверь условия каждой строки.",
        "Preliminary DWKID-7206 match. These departments are common to the candidates. Check each row’s conditions.");
  } else if (!matrix.matches.length && historical && !info.mixed && !info.manual && !matrix.questions.some(q=>q.includes("?"))) {
    departments=top.departments;
    confidence="historical";
    reason=t("Самый частый маршрут. Подтверди применимость вручную.","Most common route. Verify it manually.");
  } else {
    reason=t("Единого маршрута нет. Сверь варианты и дополнительные условия.",
      "No single route is established. Compare the alternatives and conditions.");
  }
  if (verified && !hold && !corrected) choices=plan.choices;
  // Backtesting compares department sets. Personal assignments are deliberately
  // unavailable at intake and must not turn every historical route into a hold.
  const contacts=departmentsOnly ? [] : people(departments,groups,choices,cohort,info);
  if (!confirmed && (!verified || matrix.matches.length)) warnings.push(...matrix.questions);
  if (departments.length && clean(row.status)==="initial review") {
    if (assigned.some(a=>!departments.includes(a.department))) {
      manual=true;
      warnings.push(t("Состав в Smartsheet отличается. Сохрани уже назначенных людей до проверки.",
        "Smartsheet assignments differ. Keep existing contacts until reviewed."));
    }
    if (!departmentsOnly && contacts.length<departments.length) {
      manual=true;
      warnings.push(t("Для отделов без имени выбери ответственного по площадке в форме согласования.",
        "Select site approvers in the approval form where no person is listed."));
    }
  }
  if (top && !plan?.routeCheck) {
    const matches=votes.filter(v=>sameSet(v.departments,departments)).reduce((n,v)=>n+v.count,0);
    if (departments.length) reason+=" "+t("Совпадение ролей среди подтверждённых маршрутов · ",
      "Matching roles among verified routes · ")+freq(matches,top.total)+".";
    if (!departments.length || !sameSet(top.departments,departments))
      reason+=" "+t("Частый вариант в архиве · ","Common archived alternative · ")+top.departments.join(", ")+" ("+freq(top.count,top.total)+").";
    if (departments.length && !matches && !confirmed) {
      manual=true;
      warnings.push(t("В выбранных аналогах такой состав не встречался. Сверь матрицу с архивными вариантами.",
        "No selected example used this role set. Check the matrix against archived alternatives."));
    }
  }
  return {departments,contacts,confidence,manual,reason,matrixRows:matrix.matches.map(m=>m.line),matrix:matrix.matches,
    examples:[],alternatives:votes.slice(0,3).map(({departments,count,total,rows})=>({
      departments,count,total,examples:rows.slice(0,2).map(sample)}))};
}
