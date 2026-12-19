import { locale, t } from "./i18n.js";

const el=id=>document.getElementById(id);
const fmt=n=>n.toLocaleString(locale);
const fraction=(n,total)=>fmt(n)+" / "+fmt(total);
const percent=(n,total)=>total ? (n/total).toLocaleString(locale,{style:"percent",maximumFractionDigits:1}) : "—";
const timestamp=new Intl.DateTimeFormat(locale,{dateStyle:"medium",timeStyle:"short"});
const date=value=>value && Number.isFinite(Date.parse(value)) ? timestamp.format(new Date(value)) : "—";
const period=new Intl.DateTimeFormat(locale,{year:"numeric",month:"short",timeZone:"UTC"});
const monthName=key=>period.format(new Date(key+"-01T00:00:00Z"));
const modes={
  manual:t("Подбор по запросу","On-demand routing"),
  numbered:t("Подбор после автонумерации","Routing after auto-numbering"),
  auto:t("Подбор для всех Initial Review","Routing for all Initial Review ECNs"),
};
const statuses={
  changed:t("Есть отличия","Different"),
  matched:t("Совпало","Matched"),
  pending:t("Ожидание","Pending"),
  excluded:t("Вне расчёта","Excluded"),
};
const sources={
  rule:t("Правило","Rule"),csd:t("Правило CSD","CSD rule"),learned:t("Обучение","Learning"),
  matrix:t("Матрица","Matrix"),ai:t("ИИ","AI"),none:t("Нет прогноза","No prediction"),
};
const reasons={
  unconfirmed:t("Нет подтверждения отправки","Dispatch has not been verified"),
  changed:t("После прогноза изменилась версия ECN","The ECN version changed after the prediction"),
  existing:t("К моменту прогноза уже были назначения или правки","Already assigned or edited at prediction time"),
  manual:t("Требуется ручная проверка","Manual review needed"),
  unavailable:t("Недостаточно данных для сравнения","Insufficient data to compare"),
  noPrediction:t("Нет прогноза для сравнения","No comparable prediction"),
  notTracked:t("При отправке прогноз не отслеживался","Tracking was off for this submission"),
  leftReview:t("ECN вышла из Initial Review","ECN left Initial Review"),
};
const missed=t("Пропущены","Missed");
const extra=t("Лишние","Extra");
const copy={
  subtitle:t("Согласование ECN","ECN approvals"),
  learning:sources.learned,
  intro:t("JARVIS сохраняет прогноз до твоих правок. В сравнении участвуют только подтверждённые отправки через агента. Замена сотрудника внутри отдела на результат не влияет.",
    "JARVIS records its prediction before your edits. Only verified submissions through the agent count. Changing the approver within a department does not affect the result."),
  "disabled-title":t("Обучение отключено","Learning is off"),
  settings:t("Открыть панель управления","Open Control Panel"),
  "open-approvals":t("Открыть очередь согласований","Open approval queue"),
  "monthly-title":t("Совпадения по месяцам","Monthly matches"),
  "monthly-note":t("По месяцу подтверждения отправки в UTC. Выбери месяц, чтобы увидеть сравнения.","By dispatch verification month in UTC. Select a month to see the comparisons."),
  "dept-title":t("Расхождения по отделам","Department differences"),
  "dept-note":t("Пропущенные отделы добавили при отправке, лишние убрали. Нажми на число, чтобы открыть ECN.",
    "Missed departments were added at dispatch. Extra ones were removed. Select a count to see the ECNs."),
  "ledger-title":t("Журнал прогнозов","Prediction log"),
  "forecast-column":t("Прогноз","Prediction"),
  "result-column":t("Результат","Result"),
  "detail-column":t("Сравнение отделов","Department comparison"),
  "scope-note":t("Фильтры действуют только в журнале. Показатели вверху рассчитаны по всем записям.",
    "Filters apply to the log only. The summary includes all records."),
  reset:t("Сбросить","Reset"), previous:t("Назад","Previous"), next:t("Далее","Next"),
};
for (const [key,value] of Object.entries(copy)) el(key).textContent=value;
el("totals").setAttribute("aria-label",t("Итоги по всем ECN","All ECN results"));
el("search").placeholder=t("Номер ECN, площадка или описание","ECN number, site or description");
el("search").setAttribute("aria-label",el("search").placeholder);
function options(id,label,items) {
  const select=el(id),before=select.value;
  select.setAttribute("aria-label",label);
  select.replaceChildren(new Option(label,""),...Object.entries(items).map(([value,text])=>new Option(text,value)));
  if (Object.hasOwn(items,before)) select.value=before;
}
options("source",t("Все источники","All sources"),sources);
options("status",t("Все результаты","All results"),statuses);

function node(tag,text,css) {
  const elem=document.createElement(tag);
  if (text!=null) elem.textContent=text;
  if (css) elem.className=css;
  return elem;
}
function box(css,...children) {
  const wrap=node("div",null,css);
  wrap.append(...children);
  return wrap;
}
function button(text,css,action) {
  const b=node("button",text,css);
  b.type="button"; b.onclick=action;
  return b;
}
const pageSize=12;
let rows=[],page=0,dept=null;

function metric(label,value,note,css="") {
  return box("metric "+css,node("span",label),node("strong",value),node("small",note));
}
function summary({pending,matched,changed,excluded,compared}) {
  el("totals").replaceChildren(
    metric(t("Точное совпадение","Exact match"),percent(matched,compared),
      compared ? t("Совпало ","Matched ")+fraction(matched,compared) : t("Пока нет сравнений","No comparisons yet"),"score"),
    metric(t("Маршрут изменён","Different route"),fmt(changed),t("Набор отделов отличается","Department set differed")),
    metric(t("В ожидании","Pending"),fmt(pending),t("Пока нет результата","Awaiting outcome")),
    metric(t("Исключено","Excluded"),fmt(excluded),t("Не входят в расчёт","Outside the match rate")));
}
function guide() {
  el("guide-title").textContent=t("Как появятся первые результаты","How to get your first results");
  el("steps").replaceChildren(...[
    [t("Прогноз","Prediction"),t("Когда агент подберёт отделы для новой ECN, он сохранит первый вариант.",
      "When JARVIS suggests departments for a new ECN, it saves the original list.")],
    [t("Твой выбор","Your decision"),t("Проверь отделы и выбери согласующих. Подтверди отправку в обычном порядке.",
      "Review the departments, choose approvers and confirm dispatch as usual.")],
    [t("Сравнение","Comparison"),t("После подтверждения в Smartsheet здесь появятся совпадения и расхождения по отделам.",
      "Once Smartsheet verifies the dispatch, department matches and differences will appear here.")],
  ].map(([title,note])=>{
    const li=node("li");
    li.append(node("strong",title),node("p",note));
    return li;
  }));
}

function drill(month,department) {
  reset();
  el("month").value=month;
  dept=department;
  renderLog();
  focusLog();
}
function insights(months,departments) {
  const monthRows=months.filter(m=>m.compared).sort((a,b)=>b.month.localeCompare(a.month));
  options("month",t("Все месяцы","All months"),Object.fromEntries(monthRows.map(m=>[m.month,monthName(m.month)])));
  el("monthly").replaceChildren(...monthRows.map(({month,matched,compared})=>{
    const b=button("","month-row",()=>drill(month,null));
    const bar=node("progress");
    bar.max=compared;bar.value=matched;bar.setAttribute("aria-hidden","true");
    b.append(node("span",monthName(month)),bar,node("small",fraction(matched,compared)),node("strong",percent(matched,compared)));
    return b;
  }));

  const list=el("departments");
  const sorted=departments.filter(d=>d.missed+d.extra>0)
    .sort((a,b)=>b.missed+b.extra-a.missed-a.extra || a.name.localeCompare(b.name));
  el("dept-note").hidden=!sorted.length;
  if (!sorted.length) {
    list.replaceChildren(node("p",t("Во всех сравнениях наборы отделов совпали.","Department sets matched in all comparisons."),"empty"));
    return;
  }
  list.replaceChildren(box("dept-row headings",node("span",t("Отдел","Department")),node("span",missed),node("span",extra)));
  for (const d of sorted) {
    const row=box("dept-row",node("span",d.name));
    for (const key of ["missed","extra"]) {
      if (!d[key]) { row.append(node("span","—","muted"));continue; }
      const b=button(fmt(d[key]),key,()=>drill("",{key,name:d.name}));
      b.setAttribute("aria-label",d.name+" · "+(key==="missed"?missed:extra)+" · "+fmt(d[key]));
      row.append(b);
    }
    list.append(row);
  }
}

function result(row) {
  if (row.status==="changed") {
    const tags=box("chips");
    for (const name of row.missed) tags.append(node("span","+ "+name,"chip missed"));
    for (const name of row.extra) tags.append(node("span","− "+name,"chip extra"));
    return tags;
  }
  if (row.status==="matched") return node("span",row.actual.join(", "),"same");
  const fallback=row.status==="pending" ? t("До подтверждения отправки","Awaiting dispatch confirmation") : reasons.unavailable;
  return node("span",reasons[row.reason] || fallback,"muted");
}
function route(title,at,items,difference,css,placeholder) {
  const layout=box("route",node("strong",title),node("time",date(at)));
  const chips=box("chips");
  for (const name of items) {
    const differs=difference.includes(name);
    const prefix=differs ? (css==="extra" ? "− " : "+ ") : "";
    chips.append(node("span",prefix+name, "chip"+(differs ? " "+css : "")));
  }
  if (!items.length) chips.append(node("small",placeholder));
  layout.append(chips);
  return layout;
}
function entry(r) {
  const record=node("details");
  const summary=node("summary");
  const identity=[r.type,r.site].filter(Boolean).join(" · ");
  summary.append(
    box("identity",node("strong",r.number),node("small",identity)),
    box("source",node("span",sources[r.source] || sources.none),node("time",date(r.at))),
    node("span",statuses[r.status],"badge "+r.status),result(r));
  const content=box("record");
  if (r.description) content.append(node("p",r.description,"description"));
  const before=route(t("Прогноз JARVIS","JARVIS prediction"),r.at,r.suggested,r.extra,"extra",sources.none);
  const after=route(t("Отправлено в Smartsheet","Sent to Smartsheet"),r.confirmedAt,r.actual,r.missed,"missed",
    r.confirmedAt ? t("Нет данных об отделах","No department details available") : reasons.unconfirmed);
  content.append(box("routes",before,after));
  if (r.status==="pending" && r.rowId) {
    const link=node("a",t("Открыть ECN в очереди согласований","Open ECN in approval queue"));
    link.href="/approvals?row="+encodeURIComponent(r.rowId);
    content.append(link);
  }
  if (r.status==="changed") content.append(node("small",t(
    "Знак «+» отмечает отделы, которые добавили к прогнозу при отправке. Знак «−» отмечает убранные отделы.",
    "A plus marks departments added at submission. A minus marks departments removed.")));
  record.append(summary,content);
  return record;
}

function renderLog() {
  const query=el("search").value.trim().toLowerCase();
  const status=el("status").value,source=el("source").value,month=el("month").value;
  const filtered=rows.filter(r=>{
    if (status && r.status!==status || source && r.source!==source) return false;
    if (month && (!["matched","changed"].includes(r.status) || !r.confirmedAt?.startsWith(month))) return false;
    if (dept && (r.status!=="changed" || !r[dept.key].includes(dept.name))) return false;
    return !query || [r.number,r.site,r.type,r.description].join(" ").toLowerCase().includes(query);
  });
  el("dept-filter").hidden=!dept;
  if (dept) {
    const caption=(dept.key==="missed" ? missed : extra)+" · "+dept.name;
    el("dept-filter").textContent=caption+" ×";
    el("dept-filter").setAttribute("aria-label",t("Убрать фильтр ","Remove filter ")+caption);
  }
  el("count").textContent=t("Найдено ECN · ","ECNs found · ")+fraction(filtered.length,rows.length);
  el("reset").disabled=!(query || status || source || month || dept);
  const pages=Math.ceil(filtered.length/pageSize);
  page=Math.max(0,Math.min(page,pages-1));
  const list=el("entries");
  list.replaceChildren(...filtered.slice(page*pageSize,(page+1)*pageSize).map(entry));
  if (!filtered.length) list.append(node("p",t("По этим фильтрам ECN не найдены.","No ECNs match these filters."),"empty"));
  el("pagination").hidden=pages<=1;
  el("page").textContent=fraction(page+1,pages);
  el("previous").disabled=page===0;
  el("next").disabled=page>=pages-1;
}
function focusLog() {
  el("ledger-title").focus({preventScroll:true});
  el("ledger").scrollIntoView({block:"start"});
}
function reset() {
  dept=null;page=0;
  for (const id of ["search","status","source","month"]) el(id).value="";
}
function render(data) {
  el("disabled").hidden=data.enabled;
  el("dashboard").hidden=el("mode").hidden=!data.enabled;
  if (!data.enabled) return;
  el("mode").textContent=modes[data.mode];
  rows=data.rows;
  summary(data.totals);
  const compared=data.totals.compared>0;
  el("guide").hidden=compared;
  el("insights").hidden=!compared;
  if (!compared) guide();
  insights(data.months,data.departments);
  el("ledger").hidden=el("scope-note").hidden=!rows.length;
  renderLog();
}
async function load() {
  const refresh=el("refresh"),notice=el("notice");
  if (refresh.disabled) return;
  refresh.disabled=true;
  notice.classList.remove("problem");
  notice.textContent=t("Загружаю прогнозы…","Loading predictions…");
  try {
    const response=await fetch("/api/jarvis/shadow",{cache:"no-store",signal:AbortSignal.timeout(30000)});
    const data=await response.json();
    if (!response.ok) {
      notice.classList.add("problem");
      notice.textContent=data.error || "HTTP "+response.status;
      return;
    }
    render(data);
    notice.textContent="";
  } catch {
    notice.classList.add("problem");
    notice.textContent=t("Не удалось обновить журнал. Проверь подключение и повтори попытку.",
      "Could not refresh the log. Check the connection and try again.");
  } finally {
    refresh.disabled=false;
  }
}
el("refresh").onclick=load;
el("reset").onclick=()=>{reset();renderLog();el("search").focus();};
el("dept-filter").onclick=()=>{dept=null;page=0;renderLog();el("search").focus();};
el("previous").onclick=()=>{page--;renderLog();focusLog();};
el("next").onclick=()=>{page++;renderLog();focusLog();};
el("search").oninput=el("status").onchange=el("source").onchange=el("month").onchange=()=>{page=0;renderLog();};
load();
