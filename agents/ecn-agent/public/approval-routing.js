const statuses={
  RULE_APPLIED:"Маршрут определён по правилу", PASS:"Маршрут подтверждён независимой проверкой",
  NEEDS_HUMAN_REVIEW:"Требуется решение координатора", BLOCKED:"Проверка приостановлена",
  PENDING:"Проверка в работе", NEEDS_REVISION:"Запрошено исправление",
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
  for (const [label,source] of [["Правило",item.rule],["Факт ECN",item.fact]]) {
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
    if (!phase.departments.length) body.append(el("span",phase.assessed ? "По матрице участники не требуются" : "Нет основания для назначения"));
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
  box.append(el("h3","Маршрут согласования"));
  const plan=data.plan, review=plan?.review;
  if (review) {
    const status=el("p",statuses[review.status] || review.status);status.className="routing-status";box.append(status);
    if (plan.note) box.append(el("p",plan.note));
    if (review.status!=="PENDING" && review.status!=="BLOCKED") {
      phases(plan,box);
      if (plan.rules.length && !plan.stages.some(s=>s.departments.length)) {
        const applied=fold("Применённые правила");applied.append(...plan.rules.map(proof));box.append(applied);
      }
    }
    if (plan.questions?.length) {
      const list=el("ul");
      list.append(...plan.questions.map(q=>el("li",q)));
      box.append(el("h4","Что уточнить"),list);
    }
    if (review.independent || review.history?.length || review.step) {
      const audit=fold("Независимая проверка");
      if (review.step && review.status==="BLOCKED") audit.append(el("p","Проверка остановилась на этапе "+review.step+"."));
      for (const turn of review.history || []) {
        const round=fold((turn.round ? "Исправление "+turn.round : "Первичная проверка")+" · "+statuses[turn.status]);
        for (const issue of turn.findings || []) {
          round.append(el("p",issue.message),el("small","Серьёзность · "+issue.severity+" · "+issue.correction));
          if (issue.sources.length) round.append(el("small",issue.sources.join(" · ")));
        }
        const draft=fold("Маршрут аналитика");phases(turn.draft,draft);round.append(draft);
        const checked=fold(turn.round ? "Повторная проверка" : "Независимый вывод по исходным данным");
        phases(turn.checked,checked);round.append(checked);audit.append(round);
      }
      box.append(audit);
    }
  }
  if (onAnalyze) {
    const picked=new Set(data.routing.attachmentIds), files=data.routing.files;
    if (files.length) {
      const picker=fold("Вложения для анализа ("+files.length+")");
      for (const file of files) {
        const label=el("label"), input=el("input");input.type="checkbox";
        input.checked=picked.has(file.id);input.disabled=Boolean(file.reason);
        input.addEventListener("change",()=>{if(input.checked)picked.add(file.id);else picked.delete(file.id);onEdit();});
        label.append(input,document.createTextNode(file.name+(file.reason ? " · "+file.reason : "")));picker.append(label);
      }
      box.append(picker);
    }
    const run=el("button",data.busy ? "Идёт разбор…" : "Проверить маршрут");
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
