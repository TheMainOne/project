import { t } from "./i18n.js";
const statuses={
  RULE_APPLIED:t("Маршрут определён по правилу", "Route determined by a rule"), PASS:t("Маршрут подтверждён независимой проверкой", "Route verified independently"),
  NEEDS_HUMAN_REVIEW:t("Требуется решение координатора", "Coordinator decision required"), BLOCKED:t("Проверка приостановлена", "Review paused"),
  PENDING:t("Проверка в работе", "Review in progress"), NEEDS_REVISION:t("Запрошено исправление", "Revision requested"),
};
function el(tag,text) {
  const item=document.createElement(tag);
  if (text) item.textContent=text;
  return item;
}
function fold(label) {
  const block=el("details"); block.append(el("summary",label)); return block;
}
function proof(item) {
  const block=el("div"); block.className="routing-proof";
  block.append(el("p",item.reason));
  for (const [label,source] of [[t("Правило", "Rule"),item.rule],[t("Факт ECN", "ECN evidence"),item.fact]]) {
    const line=el("p"); line.append(el("strong",label+" · "),el("span",source.label),
      el("q",source.quote),el("small",[source.id,source.location].filter(Boolean).join(" · ")));
    block.append(line);
  }
  return block;
}
function phases(route,group) {
  const list=el("dl");list.className="routing-stages";
  for (const phase of route.stages) {
    list.append(el("dt",phase.stage));
    const body=el("dd");
    if (!phase.departments.length) body.append(el("span",phase.assessed ? t("По матрице участники не требуются", "The matrix requires no participants") : t("Нет основания для назначения", "No basis for assignment")));
    for (const item of phase.departments) {
      const entry=fold(item.department);
      entry.append(...item.evidence.map(proof)); body.append(entry);
    }
    list.append(body);
  }
  group.append(list);
}
export function routingPanel(data,{onAnalyze,onEdit=()=>{}}={}) {
  const box=el("section");box.className="approval-routing";
  box.append(el("h3",t("Маршрут согласования", "Approval route")));
  const plan=data.plan, review=plan?.review;
  if (review) {
    const status=el("p",statuses[review.status] || review.status);status.className="routing-status";box.append(status);
    if (plan.note) box.append(el("p",plan.note));
    if (review.status!=="PENDING" && review.status!=="BLOCKED") {
      phases(plan,box);
      if (plan.rules.length && !plan.stages.some(s=>s.departments.length)) {
        const applied=fold(t("Применённые правила", "Rules applied"));applied.append(...plan.rules.map(proof));box.append(applied);
      }
    }
    if (plan.questions?.length) {
      const list=el("ul");
      list.append(...plan.questions.map(q=>el("li",q)));
      box.append(el("h4",t("Что уточнить", "Questions to clarify")),list);
    }
    if (review.independent || review.history?.length || review.step) {
      const audit=fold(t("Независимая проверка", "Independent review"));
      if (review.step && review.status==="BLOCKED") audit.append(el("p",t("Проверка остановилась на этапе ", "Review stopped at stage ")+review.step+"."));
      for (const turn of review.history || []) {
        const round=fold((turn.round ? t("Исправление ", "Revision ")+turn.round : t("Первичная проверка", "Initial review"))+" · "+statuses[turn.status]);
        for (const issue of turn.findings || []) {
          round.append(el("p",issue.message),el("small",t("Серьёзность · ", "Severity · ")+issue.severity+" · "+issue.correction));
          if (issue.sources.length) round.append(el("small",issue.sources.join(" · ")));
        }
        const draft=fold(t("Маршрут аналитика", "Analyst’s route"));phases(turn.draft,draft);round.append(draft);
        const checked=fold(turn.round ? t("Повторная проверка", "Second review") : t("Независимый вывод по исходным данным", "Independent assessment of the source data"));
        phases(turn.checked,checked);round.append(checked);audit.append(round);
      }
      box.append(audit);
    }
  }
  if (onAnalyze) {
    const picked=new Set(data.routing.attachmentIds), files=data.routing.files;
    if (files.length) {
      const picker=fold(t("Вложения для анализа (", "Attachments for review (")+files.length+")");
      for (const file of files) {
        const label=el("label"), input=el("input");input.type="checkbox";
        input.checked=picked.has(file.id);input.disabled=Boolean(file.reason);
        input.addEventListener("change",()=>{if(input.checked)picked.add(file.id);else picked.delete(file.id);onEdit();});
        label.append(input,document.createTextNode(file.name+(file.reason ? " · "+file.reason : "")));picker.append(label);
      }
      box.append(picker);
    }
    const run=el("button",data.busy ? t("Идёт разбор…", "Analyzing…") : t("Проверить маршрут", "Review route"));
    run.className="button";run.type="button";run.disabled=data.busy;
    run.addEventListener("click",async()=>{
      run.disabled=true;
      try {await onAnalyze({basis:data.basis,attachmentIds:[...picked]});}
      finally {run.disabled=data.busy;}
    });
    box.append(run);
  }
  return box;
}
