import { t } from "./i18n.js";
import { correctionLink } from "./learning-links.js";
const areas={material_master:t("Карточка материала", "Material master"),plant_extension:t("Расширение на завод", "Plant extension"),bom:t("Спецификация (BOM)", "Bill of materials (BOM)"),
  routing:t("Технологический маршрут", "Routing"),purchasing:t("Закупки", "Purchasing"),costing:t("Калькуляция", "Costing"),cost_roll:t("Пересчёт себестоимости", "Cost roll"),
  quality:t("Управление качеством", "Quality management"),discontinuation:t("Прекращение использования", "Discontinuation"),packaging:t("Спецификация упаковки", "Packaging specification")};
const verbs={check:t("Проверить", "Check"),create:t("Создать", "Create"),extend:t("Расширить", "Extend"),change:t("Изменить", "Edit"),remove:t("Убрать", "Remove"),retain:t("Сохранить текущее значение", "Keep current value"),calculate:t("Рассчитать", "Calculate")};
const states={ANALYZING:t("Аналитик готовит план", "Analyst preparing the plan"),UNDER_REVIEW:t("Идёт независимая проверка", "Independent review in progress"),NEEDS_REVISION:t("Аналитик проверяет замечания", "Analyst reviewing feedback"),
  PENDING:t("Ожидает продолжения", "Waiting to resume"),SOURCE_CHECKED:t("Шаг сверен с источниками", "Step verified against sources"),PASS:t("План прошёл независимую проверку", "Plan passed independent review"),
  NEEDS_HUMAN_REVIEW:t("Требуется уточнение", "Clarification required"),BLOCKED:t("Подготовка остановлена", "Preparation stopped")};
function fold(title,el) {
  const block=el("details");block.append(el("summary",title));return block;
}
function source(container,name,ref,el) {
  if (!ref) return;
  const block=fold(name+" · "+ref.label,el);
  block.append(el("p",ref.quote,"ai-quote"),el("small",[ref.id,ref.location].filter(Boolean).join(" · ")));
  container.append(block);
}
function steps(container,plan,el,rowId) {
  if (plan.noAction) {
    container.append(el("p",t("По указанной процедуре действий в SAP не требуется.", "This procedure requires no SAP actions.")));
    source(container,t("Правило", "Rule"),plan.noAction.rule,el);source(container,t("Факт ECN", "ECN evidence"),plan.noAction.fact,el);
  }
  const list=el("ol",null,"sap-steps");
  for (const s of plan.steps) {
    const item=el("li");
    item.append(el("strong",areas[s.domain]+" · "+verbs[s.operation]),el("p",s.instruction));
    if (s.material || s.plant) item.append(el("p",[s.material && t("Материал ", "Material ")+s.material.quote,s.plant && t("Завод ", "Plant ")+s.plant.quote].filter(Boolean).join(" · "),"ai-meta"));
    if (s.field || s.value) item.append(el("p",[s.field,s.value].filter(Boolean).join(" → ")));
    if (s.tool) item.append(el("p",(s.tool.type==="transaction" ? t("Транзакция SAP", "SAP transaction") : t("Приложение", "Application"))+" · "+s.tool.name));
    if (s.check) item.append(el("p",t("Проверка · ", "Check · ")+s.check.quote));
    source(item,t("Процедура", "Procedure"),s.rule,el);source(item,t("Факт ECN", "ECN evidence"),s.fact,el);
    source(item,t("Материал", "Material"),s.material,el);source(item,t("Завод", "Plant"),s.plant,el);source(item,t("Основание проверки", "Verification evidence"),s.check,el);
    if (rowId) item.append(correctionLink(rowId,"sap",t("Исправить этот шаг","Correct this step"),
      ()=>({original:s.instruction})));
    list.append(item);
  }
  if (list.children.length) container.append(list);
  for (const e of plan.exceptions) {
    const block=fold(t("Исключение · ", "Exception · ")+({applies:t("применяется", "applies"),excluded:t("не применяется", "does not apply"),unknown:t("нужно уточнить", "needs clarification")})[e.decision],el);
    block.append(el("p",e.reason));
    if (e.preserve.length) block.append(el("p",t("Сохранить текущее значение · ", "Keep current value · ")+e.preserve.join(", ")));
    source(block,t("Процедура", "Procedure"),e.rule,el);source(block,t("Факт ECN", "ECN evidence"),e.fact,el);container.append(block);
  }
}
export const sapPanel={
  path:"sap-plan",button:t("Подготовить план SAP", "Prepare SAP plan"),timeout:510000,
  header(container,state,el) {
    container.append(el("h3",t("План действий в SAP", "SAP action plan")),el("p",[
      t("Материал в ECN · ", "ECN material · ")+(state.material || t("не указан", "unspecified")),t("Площадка в ECN · ", "ECN site · ")+(state.plant || t("не указана", "unspecified"))].join("\n"),"sap-scope"));
    container.append(el("p",t("Для подготовки в модель передаются данные ECN, выдержки процедур и выбранные файлы.", "The model receives the ECN data, procedure excerpts and selected files to prepare the plan."),"ai-note"));
    if (!state.knowledgeVersion) container.append(el("p",t("Для инструкций опубликуй действующие процедуры SAP в базе знаний.", "Publish the current SAP procedures in the knowledge base to generate instructions."),"ai-warning"));
    else if (!state.enabled) container.append(el("p",t("Для нового плана добавь OPENAI_API_KEY в .env и перезапусти агент.", "Add OPENAI_API_KEY to .env and restart the agent to create a new plan."),"ai-warning"));
  },
  result(container,state,selected,el,rowId) {
    const result=state.latest,plan=result.plan;
    if (state.stale) container.append(el("p",t("Этот план относится к предыдущей версии ECN или правил.", "This plan refers to an earlier version of the ECN or rules."),"ai-warning"));
    const different=JSON.stringify([...selected].sort())!==JSON.stringify(result.attachmentIds);
    if (different) container.append(el("p",t("Выбран другой набор вложений. Подготовь план для выбранных файлов.", "The attachment selection changed. Prepare a plan for the selected files."),"ai-warning"));
    container.append(el("strong",states[result.status] || result.status));
    if (result.note) container.append(el("p",result.note,"ai-note"));
    if (!plan) return;
    if (plan.questions.length) {
      container.append(el("h4",t("Что уточнить", "Questions to clarify")));
      const list=el("ul");list.append(...plan.questions.map(q=>el("li",q)));container.append(list);
    }
    const draft=state.stale || different || result.status==="NEEDS_HUMAN_REVIEW";
    const learningId=Array.isArray(state.learningGuide) && !state.stale && !different ? rowId : null;
    if (draft && (plan.steps.length || plan.noAction || plan.exceptions.length)) {
      const block=fold(t("Посмотреть черновик и основания", "View draft and evidence"),el);steps(block,plan,el,learningId);container.append(block);
    } else steps(container,plan,el,learningId);
    if (plan.review.history?.length) {
      const audit=fold(t("Независимая проверка", "Independent review"),el);
      for (const turn of plan.review.history) {
        const round=fold((turn.round ? t("Исправление ", "Revision ")+turn.round : t("Первичная проверка", "Initial review"))+" · "+states[turn.status],el);
        for (const item of turn.findings) round.append(el("p",item.message),el("small",[item.correction,...item.sources].join(" · ")));
        for (const [label,p] of [[t("План аналитика", "Analyst’s plan"),turn.draft],[t("Заключение проверяющего", "Reviewer’s assessment"),turn.checked]]) {
          const view=fold(label,el);steps(view,p,el);
          for (const q of p.questions) view.append(el("p",q));round.append(view);
        }
        audit.append(round);
      }
      container.append(audit);
    }
    const context=fold(t("Материалы разбора", "Analysis materials"),el);
    context.append(el("p",[result.model,result.reviewer].filter(Boolean).join(" · ")));
    for (const message of result.coverage) context.append(el("p",message));
    for (const id of result.attachmentIds) context.append(el("p",state.files.find(f=>f.id===id)?.name || t("Вложение ", "Attachment ")+id));
    container.append(context);
  },
};
