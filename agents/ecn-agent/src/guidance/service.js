import { t, language } from "../i18n.js";
import { APPROVALS } from "../smartsheet.js";
import { loadOfficialKnowledge, emptyKnowledge } from "../ai/knowledge.js";
import { clean, topicById } from "../rules/topics.js";
import { publishedDecision } from "../rules/decisions.js";
import { matrixGuidance } from "./matrix.js";
import { profile, compatibleStudy } from "./study.js";
import { cohort } from "./similar.js";
import { learnedSteps } from "./learning.js";
import { preApproval } from "./route.js";
import { nextSteps } from "./steps.js";
import { recordedWork } from "./history.js";
import { CHECKLIST_PREFIX } from "../implementation/checklist.js";
import { conversationsFor } from "../communication/outcomes.js";
import { reviewProgress } from "./workflow.js";
import { executionPlan, executionState, saveAnswers } from "./execution.js";
import { clarify } from "./questions.js";
import { policyMode } from "../core/policy-engine.js";

export function guidanceCard(row,{kb,study,decision,detail,groups=[],warnings:initial=[],store,enabled,input,conversationOptions,
    simulation=false,state=executionState(row,store)}) {
  const {sections}=kb;
  const warnings=[...initial];
  const list=store?.getMeta?.(CHECKLIST_PREFIX+row.id);
  const checklist=list?.number===state.number ? list : null;
  const live=!simulation && row.commentsLoaded!==false && checklist?.commentsAvailable!==false;
  const conversations=live ? conversationsFor(row,conversationOptions,checklist?.assignments) : [];
  const current=recordedWork(row);
  const signals=live ? reviewProgress(row,current,conversations,conversationOptions) : current;
  const clarification=simulation ? {row,questions:[],impacts:[],effects:[]} : clarify(row,state.answers,signals);
  row=clarification.row;
  const matrix=matrixGuidance(row,sections);
  const info=profile(row,decision);
  const answered=clarification.questions.filter(q=>q.value);
  const routeChanged=answered.some(q=>["productType","packaging","supplier"].includes(q.id));
  if (state.outdated) warnings.push(t("Изменилось содержание ECN. Проверь уточнения заново.",
    "The scope of this ECN changed. Review the clarifying questions again."));
  if (routeChanged && matrix.matches.length && ["PASS","RULE_APPLIED"].includes(detail?.plan?.review?.status)) {
    // An earlier proposal did not see the answers. Never change the actual form.
    detail={...detail,plan:null};
    warnings.push(t("Подсказка учитывает ответы. Сверь её с выбранными людьми в форме согласования.",
      "Guidance uses your answers. Check it against the people selected in Approvals."));
  }
  if (info.id==="reactivate" && info.type==="new") warnings.push(t(
    "В поле ECN Type стоит New, в описании указано возобновление выпуска. Подтверди тип заявки.",
    "ECN Type is New but the request describes reactivation. Verify the change type."));
  if (!info.type) warnings.push(t("Уточни отсутствующий ECN Type.","Confirm the missing ECN Type."));
  const similar=cohort(info,row.ecnNumber,row.description,matrix,study?.cases || []);
  const route=preApproval({row,info,cohort:similar,matrix,decision,detail,groups,warnings,departmentsOnly:simulation});
  if (routeChanged && route.confidence==="matrix") {
    route.manual=true;
    route.reason=t("Учтены твои ответы. ","Your answers were applied. ")+route.reason;
  }
  const byStep=learnedSteps({row,info,matrix,cases:study?.cases || [],impacts:clarification.impacts});
  const actions=nextSteps({row,signals,matrix,sections,byStep});
  const size=similar.rows.length;
  if (study && !size) warnings.push(t("Близких аналогов нет. Уточни объём работ и недостающие данные.",
    "No close examples. Clarify the scope and missing details."));
  if (size && !similar.strong) warnings.push(t("Мало сопоставимых заявок или условия различаются. Проверь примеры вручную.",
    "Few comparable requests or differing conditions. Check examples manually."));
  if (row.commentsLoaded===false) warnings.push(t("Обсуждения загружены не полностью.","Some discussions are missing."));
  const card={rowId:String(row.id),number:String(row.ecnNumber),report:!!study,topic:topicById(info.id)?.title[language()] || row.ecnType,
    scope:study ? (size ? similar.basis+" · " : "")+size+t(" аналогов из "," similar cases out of ")+study.cases.length+
      " · ECN Archive v"+study.version : "",route,actions,warnings:[...new Set(warnings)]};
  const ai=simulation ? null : store?.intakeState?.(row.id)?.result;
  if (ai) card.warnings.push(...ai.coverage,...ai.analysis.questions.map(q=>q.text));
  card.executionPlan=executionPlan({row,card,kb,study,signals,info,store,enabled,input,checklist,conversations,state,clarification,simulation,ai,byStep});
  return card;
}

// Read the active ECN after loading evidence. A decision is scoped to the
// displayed version and cannot invoke approval or Smartsheet operations.
export async function guidanceFor(id,{config,store,approvals,followupIds},input,operation="decision") {
  const source=config.knowledgeSource;
  const warnings=[];
  let study, kb=emptyKnowledge;
  const enabled=config.jarvisEnabled && config.jarvisLearningEnabled!==false && config.jarvisArchiveEnabled;
  if (enabled && source?.guidanceStudy) {
    try { study=await source.guidanceStudy(); }
    catch { /* show the local request and any readable rules below */ }
  }
  try { if (source || config.knowledgeDirectory) kb=loadOfficialKnowledge(source || config.knowledgeDirectory); }
  catch { warnings.push(t("Официальная база знаний недоступна.","The official knowledge base is unavailable.")); }
  if (!compatibleStudy(study,config,kb.version)) {
    study=null;
    if (enabled) warnings.push(t("Архивные подсказки недоступны. Проверь подключение и повтори анализ в разделе Implementation.",
      "Archive guidance is unavailable. Check the connection and rescan in Implementation."));
  }
  let row=store.row(id);
  if (!row?.ecnNumber) return null;
  const sync=store.getMeta("lastSyncAt");
  if (sync) row={...row,commentsLoaded:row.commentsLoaded!==false && store.getMeta("commentsSyncAt")===sync,
    attachmentsLoaded:row.attachmentsLoaded!==false && store.getMeta("attachmentsSyncAt")===sync};
  let decision,detail;
  if (kb.version) {
    decision=publishedDecision(row,config,kb.version,store.intakeState?.(id)?.result?.intake.resolution?.acceptance);
    if (clean(row.status)==="initial review" && approvals?.detail) {
      try {detail=approvals.detail(id);}
      catch { warnings.push(t("Открой согласования, чтобы проверить поправки и контакты.",
        "Open approvals to verify corrections and contacts.")); }
    }
  }
  const columns=store.getMeta("sheet")?.columns || [];
  const groups=detail?.groups || APPROVALS.map(([department,columnId])=>{
    const current=row.approvals?.find(a=>a.department===department)?.contacts || [];
    const col=columns.find(c=>c.columnId===columnId && c.type==="CONTACT_LIST");
    return {department,options:col?.contactOptions || [],current:current.length===1 ? current[0].email : ""};
  });
  const conversationOptions={conversationEnabled:policyMode("conversation.analyze",config)==="AUTO",ownEmail:config.followupEmail,followupIds};
  const context={kb,study,decision,detail,groups,warnings,store,enabled:config.jarvisEnabled,conversationOptions};
  if (operation==="answers") {
    const state=executionState(row,store);
    const current=guidanceCard(row,{...context,state});
    saveAnswers(state,store,current.executionPlan,input);
    return guidanceCard(row,context);
  }
  return guidanceCard(row,{...context,input});
}
