import {t} from "../i18n.js";
import {APPROVALS,FIELDS} from "../smartsheet.js";
import {reviewContext} from "./context.js";
import {emptyKnowledge,selectKnowledge} from "./knowledge.js";
import {parseMatrixSection,csdRule} from "../routing/evidence.js";
import {publishedDecision} from "../rules/decisions.js";
import {compatibleStudy} from "../guidance/study.js";
import {clean} from "../rules/topics.js";
import {intakeHistory,inspectionMatch} from "./intake-history.js";
import {requiredReviews} from "../guidance/review-policy.js";
import {recordedWork} from "../guidance/history.js";
import {clarify,clarifySteps,allAnswerLabels} from "../guidance/questions.js";
import {stepComparison,actionHistory} from "../guidance/learning.js";
import {contactKey,siteKey} from "../archive/analysis.js";
import {isSimpleCsd} from "../csd-approvals.js";

export function publishedMatrix(kb) {
  const procedures=new Set(kb.documents.filter(d=>!d.archive && d.kind==="procedure").map(d=>d.id));
  return Boolean(kb.version && kb.sections.some(s=>procedures.has(s.document) && parseMatrixSection(s)));
}

// Publication is the authority boundary. Archive material and training examples
// remain precedents, even if the source document was a handbook.
export async function intakeContext({row,snap,kb,official},config,columns,answers={}) {
  const {sources,coverage}=reviewContext(row,snap,emptyKnowledge,[],false,true);
  const desc=sources.find(f=>f.id==="field:"+FIELDS.description || f.id==="field:description");
  if (row.description?.trim()) {
    if (desc) desc.text=row.description;
    else sources.push({id:"field:description",kind:"field",label:"Description of Change",text:row.description});
  } else coverage.push(t("В ECN нет описания изменения.","The change description is blank."));
  const docs=new Map(kb.documents.map(d=>[d.id,d]));
  const published=official.sections.filter(s=>!docs.get(s.document)?.archive);
  const matrix=published.filter(s=>parseMatrixSection(s));
  for (const s of published) {
    const doc=docs.get(s.document);
    const example=/(?:^| › )(?:пример(?:\s|$)|учебный\s)/iu.test(s.heading);
    sources.push({id:s.id,kind:example ? "precedent" : doc.kind,
      label:[doc.title,doc.revision,s.heading].join(" · "),text:s.text});
  }
  const decision=publishedDecision(row,config,official.version);
  const inspectionRelease=decision?.rule.id==="inspection-release";
  if (decision) {
    const {rule,manual}=decision;
    const conditional=manual && inspectionRelease;
    sources.push({id:"coordinator:"+rule.id,kind:manual && !conditional ? "exception_check" : "handbook",
      label:t(rule.title.ru,rule.title.en),
      text:JSON.stringify({scope:t(rule.reason.ru,rule.reason.en),manual,
        preApproval:manual ? [] : rule.departments,ifVerified:conditional ? rule.departments : undefined})});
  } else if (isSimpleCsd(row)) sources.push({...csdRule,kind:"handbook"});

  const reviewRequirements=requiredReviews(row).map(({id,rule,reason,source})=>{
    const ruleId="review:"+rule+":"+id;
    sources.push({id:ruleId,kind:"handbook",label:source,text:reason});
    return {action:id,ruleId};
  });

  const query=[row.description,row.itemDescription,row.itemNumber,row.site,...snap.files.map(f=>f.name),
    ...snap.comments.slice(0,8).map(c=>c.text)].filter(Boolean).join(" ");
  const site=siteKey(row.site);
  const relevant=inspectionMatch(row,decision);
  const archive=kb.sections.filter(s=>{
    const a=docs.get(s.document)?.archive;
    return a && clean(a.number)!==clean(row.ecnNumber) && String(a.id)!==String(row.id) &&
      (!row.ecnType || !a.ecnType || clean(row.ecnType)===clean(a.ecnType)) &&
      (!site || !a.site || siteKey(a.site)===site) && relevant(a);
  });
  for (const s of selectKnowledge({sections:archive},query,5))
    sources.push({id:s.id,kind:"precedent",label:s.heading,text:s.text.slice(0,3500)});
  const directory=APPROVALS.map(([department,id])=>{
    const column=columns.find(c=>c.columnId===id && c.type==="CONTACT_LIST");
    return {department,options:(column?.contactOptions || []).map(({name,email},i)=>({key:id+"-"+i,name,email}))};
  });
  // Answers describe the scope of this row. Do not rewrite its fields, the
  // directory or Pre-Approval history to make them fit an action precedent.
  const current=recordedWork(row);
  const clarification=clarify(row,answers,current);
  clarifySteps(clarification,answers,new Map(reviewRequirements.map(r=>[r.action,{reviewRule:r.ruleId}])),current);
  const coordinatorAnswers=allAnswerLabels(answers,clarification.questions);
  const actionScope=clarification.effects.map(({id,status,questionId})=>({id,status,questionId}));
  let actions=[],ifReleaseVerified;
  let examples=0,history=null,studyVersion=null;
  if (config.jarvisArchiveEnabled && config.jarvisLearningEnabled!==false && config.knowledgeSource?.guidanceStudy) {
    let study;
    try {study=await config.knowledgeSource.guidanceStudy();} catch { /* optional archive */ }
    if (compatibleStudy(study,config,official.version)) {
      studyVersion=study.signature || study.version;
      const comparison={row,decision,sections:published,study,clarification};
      const {byStep,info}=stepComparison(comparison);
      const summarize=steps=>Object.values(steps).filter(s=>s.count || s.waived || s.conflicts).map(actionHistory).filter(Boolean);
      actions=summarize(byStep);
      // Attachment evidence may change the comparison group after the
      // request. Include that alternative without asserting lot acceptance.
      if (inspectionRelease && (info.id!=="inspection-release" || info.mixed))
        ifReleaseVerified=summarize(stepComparison({...comparison,compareReleaseOnly:true}).byStep);
      const {rows,...stats}=intakeHistory(row,official,study,decision);
      history=stats;
      for (const c of rows) {
        const approvedContacts=[];
        if (site && c.site===site) for (const [i,department] of c.route.entries()) {
          if (!c.contacts?.[i]) continue;
          const group=directory.find(g=>g.department===department);
          const matches=group?.options.filter(p=>contactKey(p.email)===c.contacts[i]);
          if (matches?.length===1) approvedContacts.push({department,personKey:matches[0].key});
        }
        sources.push({id:"history:"+c.number,kind:"precedent",label:"ECN "+c.number,
          text:JSON.stringify({match:history.basis,description:c.description?.slice(0,800),site:c.site,preApproval:c.route,approvedContacts,
            actions:Object.entries(c.actions || {}).map(([action,v])=>[action,v.state,v.source,v.quote?.slice(0,200)])})});
        examples++;
      }
    } else coverage.push(t("Сопоставимые архивные ECN недоступны.","Comparable archive ECNs are unavailable."));
  }
  return {sources,coverage,directory,sections:published.length,matrix:matrix.length,matrixRuleIds:matrix.map(s=>s.id),
    examples,history,manual:!!decision?.manual,inspectionRelease,reviewRequirements,
    studyVersion,actionHistory:actions,ifReleaseVerified,coordinatorAnswers,actionScope};
}
