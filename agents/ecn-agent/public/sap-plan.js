const areas={material_master:"Карточка материала",plant_extension:"Расширение на завод",bom:"Спецификация (BOM)",
  routing:"Технологический маршрут",purchasing:"Закупки",costing:"Калькуляция",cost_roll:"Пересчёт себестоимости",
  quality:"Управление качеством",discontinuation:"Прекращение использования",packaging:"Спецификация упаковки"};
const verbs={check:"Проверить",create:"Создать",extend:"Расширить",change:"Изменить",remove:"Убрать",retain:"Сохранить текущее значение",calculate:"Рассчитать"};
const states={ANALYZING:"Аналитик готовит план",UNDER_REVIEW:"Идёт независимая проверка",NEEDS_REVISION:"Аналитик проверяет замечания",
  PENDING:"Ожидает продолжения",SOURCE_CHECKED:"Шаг сверен с источниками",PASS:"План прошёл независимую проверку",
  NEEDS_HUMAN_REVIEW:"Требуется уточнение",BLOCKED:"Подготовка остановлена"};
function fold(title,el) {
  const block=el("details");block.append(el("summary",title));return block;
}
function source(container,name,ref,el) {
  if (!ref) return;
  const block=fold(name+" · "+ref.label,el);
  block.append(el("p",ref.quote,"ai-quote"),el("small",[ref.id,ref.location].filter(Boolean).join(" · ")));
  container.append(block);
}
function steps(container,plan,el) {
  if (plan.noAction) {
    container.append(el("p","По указанной процедуре действий в SAP не требуется."));
    source(container,"Правило",plan.noAction.rule,el);source(container,"Факт ECN",plan.noAction.fact,el);
  }
  const list=el("ol",null,"sap-steps");
  for (const s of plan.steps) {
    const item=el("li");
    item.append(el("strong",areas[s.domain]+" · "+verbs[s.operation]),el("p",s.instruction));
    if (s.material || s.plant) item.append(el("p",[s.material && "Материал "+s.material.quote,s.plant && "Завод "+s.plant.quote].filter(Boolean).join(" · "),"ai-meta"));
    if (s.field || s.value) item.append(el("p",[s.field,s.value].filter(Boolean).join(" → ")));
    if (s.tool) item.append(el("p",(s.tool.type==="transaction" ? "Транзакция SAP" : "Приложение")+" · "+s.tool.name));
    if (s.check) item.append(el("p","Проверка · "+s.check.quote));
    source(item,"Процедура",s.rule,el);source(item,"Факт ECN",s.fact,el);
    source(item,"Материал",s.material,el);source(item,"Завод",s.plant,el);source(item,"Основание проверки",s.check,el);
    list.append(item);
  }
  if (list.children.length) container.append(list);
  for (const e of plan.exceptions) {
    const block=fold("Исключение · "+({applies:"применяется",excluded:"не применяется",unknown:"нужно уточнить"})[e.decision],el);
    block.append(el("p",e.reason));
    if (e.preserve.length) block.append(el("p","Сохранить текущее значение · "+e.preserve.join(", ")));
    source(block,"Процедура",e.rule,el);source(block,"Факт ECN",e.fact,el);container.append(block);
  }
}
export const sapPanel={
  path:"sap-plan",button:"Подготовить план SAP",timeout:510000,
  header(container,state,el) {
    container.append(el("h3","План действий в SAP"),el("p",[
      "Материал в ECN · "+(state.material || "не указан"),"Площадка в ECN · "+(state.plant || "не указана")].join("\n"),"sap-scope"));
    container.append(el("p","Для подготовки в модель передаются данные ECN, выдержки процедур и выбранные файлы.","ai-note"));
    if (!state.knowledgeVersion) container.append(el("p","Для инструкций опубликуй действующие процедуры SAP в базе знаний.","ai-warning"));
    else if (!state.enabled) container.append(el("p","Для нового плана добавь OPENAI_API_KEY в .env и перезапусти агент.","ai-warning"));
  },
  result(container,state,selected,el) {
    const result=state.latest,plan=result.plan;
    if (state.stale) container.append(el("p","Этот план относится к предыдущей версии ECN или правил.","ai-warning"));
    const different=JSON.stringify([...selected].sort())!==JSON.stringify(result.attachmentIds);
    if (different) container.append(el("p","Выбран другой набор вложений. Подготовь план для выбранных файлов.","ai-warning"));
    container.append(el("strong",states[result.status] || result.status));
    if (result.note) container.append(el("p",result.note,"ai-note"));
    if (!plan) return;
    if (plan.questions.length) {
      container.append(el("h4","Что уточнить"));
      const list=el("ul");list.append(...plan.questions.map(q=>el("li",q)));container.append(list);
    }
    const draft=state.stale || different || result.status==="NEEDS_HUMAN_REVIEW";
    if (draft && (plan.steps.length || plan.noAction || plan.exceptions.length)) {
      const block=fold("Посмотреть черновик и основания",el);steps(block,plan,el);container.append(block);
    } else steps(container,plan,el);
    if (plan.review.history?.length) {
      const audit=fold("Независимая проверка",el);
      for (const turn of plan.review.history) {
        const round=fold((turn.round ? "Исправление "+turn.round : "Первичная проверка")+" · "+states[turn.status],el);
        for (const item of turn.findings) round.append(el("p",item.message),el("small",[item.correction,...item.sources].join(" · ")));
        for (const [label,p] of [["План аналитика",turn.draft],["Заключение проверяющего",turn.checked]]) {
          const view=fold(label,el);steps(view,p,el);
          for (const q of p.questions) view.append(el("p",q));round.append(view);
        }
        audit.append(round);
      }
      container.append(audit);
    }
    const context=fold("Материалы разбора",el);
    context.append(el("p",[result.model,result.reviewer].filter(Boolean).join(" · ")));
    for (const message of result.coverage) context.append(el("p",message));
    for (const id of result.attachmentIds) context.append(el("p",state.files.find(f=>f.id===id)?.name || "Вложение "+id));
    container.append(context);
  },
};
