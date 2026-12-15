import { t } from "../i18n.js";
import { digest } from "../ai/knowledge.js";
import { isSimpleCsd } from "../csd-approvals.js";
import { contactQuestion, csdRule, parseMatrixSection } from "../routing/evidence.js";
import { contactKey, customerKey, siteKey } from "./analysis.js";
import { archiveDay } from "./reader.js";

const clean = value => String(value ?? "").trim().toLowerCase().replace(/\s+/g," ");
const description = value => clean(value).replace(/[.!?]+$/, "").trim();
const minimumShare = 0.8;

// A similar-looking title is not a reason to select a person. Require the
// same change, a pure CSD, or a specific, verified matrix row for this department.
function comparableCases(row, documents) {
  const site = siteKey(row.site), item = clean(row.itemNumber), type = clean(row.ecnType);
  const customer = customerKey(row.fields?.find(f => clean(f.title)==="customer")?.value);
  const csd = isSimpleCsd(row);
  if (!type || !description(row.description) || (!site && !(item && customer))) return [];
  const cases = [];
  for (const {archive:a,preApproval:facts,revision} of documents) {
    if (!a || !facts || !a.number || clean(a.number)===clean(row.ecnNumber) || a.id===row.id) continue;
    if (type!==clean(a.ecnType) || (site && site!==siteKey(a.site))) continue;
    const sameItem = Boolean(item && item===clean(a.itemNumber));
    if (!site && (!sameItem || customer!==facts.customerKey)) continue;
    if (customer && facts.customerKey && customer!==facts.customerKey) continue;
    const archiveCsd = a.referenceId===csdRule.id && isSimpleCsd(a);
    if (csd !== archiveCsd) continue;
    if (csd && (facts.hasScopeNotes || facts.decisions.some(d=>d.department!=="Engineering"))) continue;
    const exact = csd || description(a.description)===description(row.description);
    if (!exact && !["exact","coordinator"].includes(facts.referenceMethod)) continue;
    cases.push({a,facts,revision,sameItem,exact});
  }
  return cases;
}

function assignments(cases, group, choice, matrix) {
  const allowed = new Map();
  for (const person of group.options) {
    const key = contactKey(person.email);
    if (key) allowed.set(key,person);
  }
  const rules = new Set([choice.rule,...(choice.evidence || []).map(e=>e.rule.id)].filter(id=>matrix.has(id)));
  const matches = [];
  for (const {a,facts,revision,sameItem,exact} of cases) {
    if (!exact && !rules.has(a.referenceId)) continue;
    const decision = facts.decisions.find(d=>d.department===group.department && d.decision==="approved");
    if (!decision) continue;
    const person = allowed.get(decision.contactKey);
    const date = archiveDay(decision.date) || archiveDay(a.completed);
    matches.push({a,revision,sameItem,person,date});
  }
  // Do not let a common contact for other products outweigh this material's history.
  const preferred = matches.some(m=>m.sameItem) ? matches.filter(m=>m.sameItem) : matches;
  const distinct = new Map();
  for (const match of preferred) {
    const key = clean(match.a.number);
    const previous = distinct.get(key);
    if (!previous) distinct.set(key,match);
    else if (previous.person?.email!==match.person?.email) previous.person = undefined;
  }
  return [...distinct.values()].sort((a,b)=>b.date.localeCompare(a.date) || a.a.number.localeCompare(b.a.number));
}

function suggest(choice, group, matches) {
  const total = matches.length;
  if (!total) return choice;
  const counts = new Map();
  for (const {person} of matches) {
    if (!person) continue;
    const existing = counts.get(person.email);
    if (existing) existing.count++;
    else counts.set(person.email,{email:person.email,name:person.name || "",count:1});
  }
  const candidates = [...counts.values()].sort((a,b)=>b.count-a.count || a.email.localeCompare(b.email));
  const best = candidates[0], sameItem = matches[0].sameItem;
  const minimum = sameItem ? 2 : 3;
  const examples = matches.slice(0,8).map(({a,date,person})=>({
    number:a.number,link:a.link,site:a.site,itemNumber:a.itemNumber,description:a.description,date,email:person?.email || "",
  }));
  let email = group.current || "", message;
  if (group.current) message = t("Сохранён контакт из Smartsheet.","The current Smartsheet contact has been retained.");
  else if (choice.historyConflict) message = t("В рабочем листе есть расхождения. Выбери сотрудника вручную.","Assignments in the active sheet differ. Choose an approver manually.");
  else if (matches.some(m=>!m.person)) message = t("Не все контакты есть в справочнике отдела. Выбери сотрудника вручную.","Some contacts are missing from the department directory. Choose an approver manually.");
  else if ((candidates.length>1 && best.count<minimum) || best.count/total<minimumShare || matches.some(m=>
    m.person.email!==best.email && (!m.date || m.date===matches[0].date))) {
    message = t("Согласующие в архиве различаются. Выбери сотрудника вручную.","The archive shows different approvers. Choose an approver manually.");
  } else if (choice.email && choice.email!==best.email) {
    message = t("Архив и текущая рекомендация расходятся. Выбери сотрудника вручную.","The archive and the current recommendation differ. Choose an approver manually.");
  } else if (best.count<minimum) {
    email = choice.email || "";
    message = t("Для рекомендации по архиву нужно хотя бы "+minimum+" согласования одного сотрудника.","An archive recommendation requires at least "+minimum+" approvals by the same person.");
  } else {
    email = best.email;
    message = (best.name || email)+" · "+best.count+t(" из "," of ")+total+t(" одобренных ECN "," approved ECNs ")+
      (sameItem ? t("по этому материалу.","for this material.") : t("с таким изменением на этой площадке.","with this change at this site."));
  }
  const version = digest(matches.map(m=>[m.a.id,m.revision]));
  return {...choice,email,archiveEvidence:{total,message,candidates,examples,version}};
}

// Run after routing and review, never add departments or modify the cached
// model output. The UI applies existing coordinator decisions over this proposal.
export function withArchiveContacts(plan, row, groups, kb) {
  if (!plan?.choices?.length || plan.error || (plan.review && !["PASS","RULE_APPLIED"].includes(plan.review.status))) return plan;
  const cases = comparableCases(row,kb.documents);
  if (!cases.length) return plan;
  const matrix = new Set(kb.sections.filter(s=>parseMatrixSection(s)).map(s=>s.id));
  const csd = isSimpleCsd(row);
  const questions = new Set(plan.questions || []);
  const choices = plan.choices.map(choice=>{
    const group = groups.find(g=>g.department===choice.department);
    if (!group) return choice;
    const result = suggest(choice,group,assignments(cases,group,choice,matrix));
    if (result===choice) return choice;
    const question = contactQuestion(choice.department,plan.review?.method==="csd");
    if (result.email) questions.delete(question);
    else if (choice.email) questions.add(question);
    if (csd && choice.email!==result.email) {
      result.reason = t("Запрошено создание клиентского чертежа для существующего изделия.","This request is for a customer drawing for an existing item.");
      if (!plan.review || plan.review.method==="csd") result.source=t(csdRule.label,"Coordinator rule · CSD creation");
    }
    return result;
  });
  return {...plan,choices,...(plan.questions ? {questions:[...questions]} : {})};
}
