import { t } from "../i18n.js";
import { snapshot, specialistFacts } from "../ai/context.js";
import { selectKnowledge } from "../ai/knowledge.js";
import { FIELDS } from "../smartsheet.js";
import { csdProposal, isSimpleCsd } from "../csd-approvals.js";

export const stages = ["Pre-Approval", "Implementation Review", "Completion Notification"];
const clean = value => String(value ?? "").trim().replace(/\s+/g, " ").toLowerCase();
const titleKey = value => clean(value).replace(/[.!]+$/, "").trim();
export const csdRule = {id:"local:csd", label:"Правило координатора · создание CSD",
  text:"Создание только клиентского чертежа CSD для существующего изделия требует Pre-Approval в Engineering."};

// The archive uses the original local rule as stable evidence. Localize only
// the generated copy shown in the route or included in a model request.
function localCsdRule() {
  return t(csdRule, {id:csdRule.id,label:"Coordinator rule · CSD creation",
    text:"Creating only a customer drawing (CSD) for an existing item requires Engineering Pre-Approval."});
}

export function parseMatrixSection(section) {
  const match = /^DWKID-7206 · строка \d+ · (.+)$/u.exec(section.heading);
  if (!match) return null;
  const lines = section.text.trim().split(/\r?\n/);
  if (lines.length !== stages.length || !stages.every((stage,i) => lines[i].startsWith(stage + ": "))) return null;
  const departments = lines.map((line,i) => {
    const value = line.slice(stages[i].length+2).trim();
    return value === "нет отметок YES" ? [] : value.split(/\s*,\s*/).filter(Boolean);
  });
  return {type:match[1], lines, departments};
}

// The published CSV keeps the three marks in a single versioned knowledge section.
// Procedures and training examples never acquire authority from an uploaded file.
export function routingCatalog(row,kb,files=[]) {
  const snap = snapshot(row,kb,"approval-routing");
  const {facts,coverage}=specialistFacts(row,snap,files);
  const docs = new Map(kb.documents.map(d => [d.id,d]));
  const sections = kb.sections.filter(s => ["handbook","procedure"].includes(docs.get(s.document)?.kind) &&
    !/(?:^| › )(?:пример(?:\s|$)|учебный\s)/iu.test(s.heading));
  const query = [row.description,row.itemDescription,row.ecnType,row.site,
    ...facts.filter(s=>s.kind!=="field").map(s=>s.text.slice(0,1000))].join(" ");
  const prose = sections.filter(s => !parseMatrixSection(s));
  const relevant = selectKnowledge({sections:prose},query,12);
  const selected = [...sections.filter(s => parseMatrixSection(s)),...relevant];
  const rules = [];
  let remaining = 60000;
  const questions = [];
  for (const s of selected) {
    if (remaining<s.text.length+s.heading.length) {
      if (parseMatrixSection(s)) questions.push(t("Какая строка матрицы действует здесь? Матрица превысила лимит одного разбора.","Which matrix row applies? The matrix exceeded the size limit for one review."));
      else coverage.push(t("Раздел не вошёл в лимит одного разбора: ","Section omitted due to the size limit — ")+s.heading);
      continue;
    }
    const doc = docs.get(s.document);
    rules.push({id:s.id,label:[doc.title,doc.revision,s.heading].join(" · "),text:s.heading+"\n"+s.text,matrix:parseMatrixSection(s)});
    remaining-=s.text.length+s.heading.length;
  }
  if (isSimpleCsd(row)) rules.push(localCsdRule());
  if (relevant.length<prose.length) coverage.push(t("Для процедур и руководств переданы подходящие к заявке разделы.","The review includes relevant sections of procedures and handbooks."));
  return {facts,rules,questions,coverage,hasProse:prose.length>0};
}

export function evidence(rule,ruleQuote,fact,factQuote,reason,location="") {
  return {rule:{id:rule.id,label:rule.label,quote:ruleQuote},
    fact:{id:fact.id,label:fact.label,quote:factQuote,location},reason};
}

export function emptyRoute() {
  return {stages:stages.map(stage=>({stage,assessed:false,departments:[]})),rules:[],questions:[]};
}

export function addDepartment(route,stage,department,proof) {
  const group=route.stages.find(s=>s.stage===stage);
  group.assessed=true;
  let entry=group.departments.find(d=>d.department===department);
  if(!entry){entry={department,evidence:[]};group.departments.push(entry);}
  entry.evidence.push(proof);
}

export function applyMatrix(route,rule,fact,factQuote,reason,location) {
  route.rules.push(evidence(rule,rule.matrix.type,fact,factQuote,reason,location));
  for (const [i,stage] of stages.entries()) {
    route.stages[i].assessed=true;
    const proof=evidence(rule,rule.matrix.lines[i],fact,factQuote,reason,location);
    for(const department of rule.matrix.departments[i])addDepartment(route,stage,department,proof);
  }
}

function descriptionFact(row) {
  const field=row.fields?.find(f=>f.columnId===FIELDS.description);
  return {id:"field:"+(field?.columnId || "description"),label:field?.title || "Description of Change",text:row.description};
}

export function contactQuestion(department,csd=false) {
  return csd ? t("Кто из Engineering согласует создание CSD для этого изделия?","Who in Engineering should approve this CSD?") :
    t("Кто из "+department+" согласует этот ECN?","Who in "+department+" should approve this ECN?");
}

export function csdRoute(row,groups,history) {
  const plan=csdProposal(row,groups,history);
  if(!plan)return null;
  const route=emptyRoute(), fact=descriptionFact(row);
  const rule=localCsdRule();
  const proof=evidence(rule,rule.text,fact,fact.text,t("Запрошен клиентский чертёж для существующего изделия "+row.itemNumber+".","A customer drawing is requested for existing item "+row.itemNumber+"."));
  addDepartment(route,stages[0],"Engineering",proof);
  route.rules.push(proof);
  return {...plan,...route,choices:plan.choices.map(c=>({...c,evidence:[proof]})),
    questions:plan.choices[0].email || groups.find(g=>g.department==="Engineering")?.current ? [] : [contactQuestion("Engineering",true)],
    review:{status:"RULE_APPLIED",method:"csd"}};
}

export function exactMatrixRoute(row,catalog) {
  // A literal standalone type can be routed locally only in the absence of
  // competing procedures, qualifications or other change instructions.
  if(catalog.hasProse || catalog.questions.length || row.discussions?.some(t=>t.comments?.length) ||
     row.fields?.some(f=>/^comments?\s*\/\s*updates$/i.test(f.title.trim()) && String(f.value).trim()) ||
     row.attachments?.length || row.approvals?.some(a=>a.contacts?.length))return null;
  const matches=catalog.rules.filter(r=>r.matrix && titleKey(r.matrix.type)===titleKey(row.description));
  if(matches.length!==1)return null;
  const exact=matches[0], key=titleKey(exact.matrix.type);
  // A more specific row may depend on a site/customer/technical condition.
  if(catalog.rules.some(r=>r!==exact && r.matrix && titleKey(r.matrix.type).includes(key)))return null;
  const route=emptyRoute(),fact=descriptionFact(row);
  applyMatrix(route,exact,fact,fact.text,t("Описание изменения совпадает с типом в опубликованной матрице.","The change description matches a type in the published matrix."));
  return route;
}

const deptKey = name => clean(name).replace(/&/g,"and").replace(/[^\p{L}\p{N}]/gu,"");
export function departmentName(name,groups) {
  return groups.find(g=>deptKey(g.department)===deptKey(name))?.department || name.trim();
}

// History supports a person's identity, never the inclusion of a department.
export function contactFor(row,group,history) {
  if(group.current)return {email:group.current,personSource:t("Текущий контакт в Smartsheet","Current Smartsheet contact")};
  const customer=r=>clean(r.fields?.find(f=>clean(f.title)==="customer")?.value);
  if(!row.itemNumber || !row.site || !customer(row))return {email:""};
  const matches=history.filter(r=>r.id!==row.id && r.ecnNumber && clean(r.itemNumber)===clean(row.itemNumber) &&
    clean(r.site)===clean(row.site) && customer(r)===customer(row) && clean(r.ecnType)===clean(row.ecnType) &&
    titleKey(r.description)===titleKey(row.description));
  const approvals=matches.map(r=>({number:r.ecnNumber,entry:r.approvals?.find(a=>a.department===group.department)}))
    .filter(p=>clean(p.entry?.status)==="approved");
  const emails=new Set(approvals.map(p=>p.entry.contacts?.length===1 ? clean(p.entry.contacts[0].email) : ""));
  if(!emails.size)return {email:""};
  if(emails.size!==1)return {email:"",historyConflict:true};
  const [email]=emails;
  if(!email || !group.options.some(p=>p.email===email))return {email:"",historyConflict:true};
  return {email,personSource:t("Подтверждённое назначение · ECN ","Verified assignment · ECN ")+approvals.at(-1).number};
}

export function publishedPlan(route,review,{row,groups,history}) {
  const questions=[...route.questions], choices=[];
  for(const phase of route.stages){
    for(const entry of phase.departments){
      entry.department=departmentName(entry.department,groups);
    }
  }
  const pre=route.stages[0].departments;
  for(const {department} of pre){
    if(!groups.some(g=>g.department===department)){
      questions.push(t("Какой контактной колонке в Smartsheet соответствует подразделение «"+department+"»?","Which Smartsheet contact column corresponds to “"+department+"”?"));
      review={...review,status:"NEEDS_HUMAN_REVIEW"};
    }
  }
  if(["RULE_APPLIED","PASS"].includes(review.status)){
    for(const entry of pre){
      const group=groups.find(g=>g.department===entry.department);
      const person=contactFor(row,group,history), proof=entry.evidence[0];
      choices.push({...entry,...person,reason:proof.reason,source:proof.rule.label+" · "+proof.fact.label});
      if(!person.email)questions.push(contactQuestion(entry.department));
    }
  }
  return {...route,choices,questions:[...new Set(questions)],review,note:""};
}
