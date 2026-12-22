import { t, language } from "../i18n.js";
import { APPROVALS } from "../smartsheet.js";
import { loadOfficialKnowledge, emptyKnowledge } from "../ai/knowledge.js";
import { clean, topicById } from "../rules/topics.js";
import { activeCoordinatorRules, coordinatorDecision } from "../routing/coordinator.js";
import { activeReviews, reviewedDecision } from "../rules/decisions.js";
import { matrixGuidance } from "./matrix.js";
import { profile, compatibleStudy } from "./study.js";
import { cohort, stepStats } from "./similar.js";
import { preApproval } from "./route.js";
import { nextSteps } from "./steps.js";
import { recordedWork } from "./history.js";
import { executionPlan } from "./execution.js";
import { policyMode } from "../core/policy-engine.js";

export function guidanceCard(row,{kb,study,decision,detail,groups=[],warnings=[],store,enabled,input,conversationOptions}) {
  const {sections}=kb;
  const matrix=matrixGuidance(row,sections);
  const info=profile(row);
  if (info.id==="reactivate" && info.type==="new") warnings.push(t(
    "В поле ECN Type стоит New, в описании указано возобновление выпуска. Подтверди тип заявки.",
    "ECN Type is New but the request describes reactivation. Verify the change type."));
  if (!info.type) warnings.push(t("Уточни отсутствующий ECN Type.","Confirm the missing ECN Type."));
  const similar=cohort(info,row.ecnNumber,row.description,matrix,study?.cases || []);
  const route=preApproval({row,info,cohort:similar,matrix,decision,detail,groups,warnings});
  const signals=recordedWork(row);
  const actions=nextSteps({row,signals,cohort:similar,matrix,sections,byStep:stepStats(info,row.ecnNumber,study?.cases || [],similar)});
  const size=similar.rows.length;
  if (study && !size) warnings.push(t("Близких аналогов нет. Уточни объём работ и недостающие данные.",
    "No close examples. Clarify the scope and missing details."));
  if (size && !similar.strong) warnings.push(t("Мало сопоставимых заявок или условия различаются. Проверь примеры вручную.",
    "Few comparable requests or differing conditions. Check examples manually."));
  if (row.commentsLoaded===false) warnings.push(t("Обсуждения загружены не полностью.","Some discussions are missing."));
  const card={rowId:String(row.id),number:String(row.ecnNumber),report:!!study,topic:topicById(info.id)?.title[language()] || row.ecnType,
    scope:study ? (size ? similar.basis+" · " : "")+size+t(" аналогов из "," similar cases out of ")+study.cases.length+
      " · ECN Archive v"+study.version : "",route,actions,warnings:[...new Set(warnings)]};
  card.executionPlan=executionPlan({row,card,kb,study,signals,info,store,enabled,input,conversationOptions});
  return card;
}

// Read the active ECN after loading evidence. A decision is scoped to the
// displayed version and cannot invoke approval or Smartsheet operations.
export async function guidanceFor(id,{config,store,approvals,followupIds},input) {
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
    decision=coordinatorDecision(row,activeCoordinatorRules(config,kb.version)) || reviewedDecision(row,activeReviews(config,kb.version));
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
  return guidanceCard(row,{kb,study,decision,detail,groups,warnings,store,enabled:config.jarvisEnabled,input,conversationOptions});
}
