import { language, t } from "../i18n.js";
import { observedActions } from "./history.js";
import { impactCatalog } from "./impact.js";
import { reportCss } from "./report.js";
import { timelineLabels, timelineSources, timelineStates } from "./timeline.js";

const esc = value => String(value ?? "").replace(/[<>"&']/g,c=>"&#"+c.charCodeAt(0)+";");
const label = (labels,id) => esc(Object.hasOwn(labels,id) ? t(...labels[id]) : id);
const actionName = id => label(timelineLabels,id);
const path = "/jarvis/action-matrix";
const primary = ["planning","purchasing","drawings","spec","packagingSpec","packagingSpecApproval",
  "customerNotificationDraft","customerNotificationApproval","customerNotification","customerSignoff"];
const stages = {
  preApproval:["Согласование","Pre-Approval"],
  implementation:["Выполнение","Implementation"],
  review:["Проверки","Reviews"],
  notification:["Уведомление","Notification"],
  closure:["Закрытие","Closure"],
};
const exclusions = {
  incomplete:["Нет номера или описания","Missing number or description"],
  duplicates:["Повторяющийся номер","Duplicate number"],
  excluded:["Статус вне выборки закрытых ECN","Status outside the closed ECN sample"],
};

function link(params,text,anchor="") {
  const query=new URLSearchParams({...params,lang:language()});
  return `<a href="${path}?${esc(query)}${anchor}">${esc(text)}</a>`;
}
const caseLink = number => link({case:number},number);
function ratio(n,total) {
  if (!total) return "—";
  const pct = Math.round(n*100/total);
  return `${esc(n)} / ${esc(total)} · ${n && !pct ? "&lt;1" : n<total && pct===100 ? "&gt;99" : pct}%`;
}
function stats(cards) {
  return '<div class="cards">'+cards.map(([n,title])=>`<div><b>${esc(n)}</b>${title}</div>`).join("")+"</div>";
}
function note() {
  return `<p>${t("В долю входят запросы, ожидание и выполненные действия. Знаменатель включает все ECN с этим фактором, даже без записи о действии. Пустое поле не означает отмену.","Shares include requests, pending work and completed actions. Every ECN with that factor counts in the denominator, even if there is no record of the action. A blank field does not establish a waiver.")}</p>
    <p class="muted">${t("Архив показывает практику. При выборе маршрута проверь действующую матрицу и решения координатора. Совместная проверка Purchasing/Planning учитывается отдельно.","The archive reflects past practice. Check the current matrix and coordinator decisions when choosing a route. The joint Purchasing/Planning review is counted separately.")}</p>`;
}

function overview(study,names) {
  const v=study.totals;
  const cols=["Planning","Purchasing",t("Чертежи","Drawings"),t("Спецификация","Spec"),"PGS",
    t("Подпись PGS","PGS sign-off"),t("Письмо клиенту","Draft letter"),t("Подпись письма","Letter sign-off"),
    t("Отправка","Send notice"),t("Согласие клиента","Customer consent")];
  const actions=observedActions.map(id=>link({action:id},t(...timelineLabels[id]))).join("");
  return stats([
    [v.rows,t("Строк архива","Archive rows")],[v.totalComments,t("Комментариев","Comments")],
    [v.eligible,t("Уникальных закрытых ECN","Unique closed ECNs")],[v.withImpacts,t("ECN с факторами","ECNs with factors")],
    [v.compound,t("Сочетают несколько факторов","Multiple factors")],[v.events,t("Событий в выборке","Events in sample")],
  ])+`<p>${t("Выбери тип изменения, чтобы увидеть маршруты и примеры. Выбери заголовок действия, чтобы сравнить его по разным типам изменений.","Choose a change factor to see routes and examples. Choose an action heading to compare it across factors.")}</p>
    <details><summary>${t("Все действия","All actions")} · ${observedActions.length}</summary><div class="body action-list">${actions}</div></details>
    <h2>${t("Как часто фиксировали действие","How often the action was recorded")}</h2>
    ${note()}
    <div class="scroll"><table class="grid"><thead><tr><th scope="col">${t("Тип изменения","Change factor")}</th><th scope="col">ECN</th>
    ${cols.map((name,i)=>`<th scope="col">${link({action:primary[i]},name)}</th>`).join("")}</tr></thead><tbody>
    ${study.actionMatrix.map(({id,total,cells})=>`<tr><th scope="row">${link({impact:id},names.get(id) || id)}</th><td>${esc(total)}</td>
    ${primary.map(key=>{
      const c=cells[key];
      if (!c) return "<td>—</td>";
      return `<td class="${c.count / total >= .5 ? "common" : ""}">${link({impact:id},c.count,"#step-"+key)}</td>`;
    }).join("")}</tr>`).join("")}
    </tbody></table></div>
    <p class="muted">${t("Ячейка показывает число ECN. Зелёная заливка означает долю от 50%. Прочерк означает отсутствие записей, ноль означает только отмены, конфликты или неясные сведения.","Each cell counts ECNs. Green indicates at least 50%. A dash means no records. Zero means only waivers, conflicts or unclear evidence.")}</p>
    <details><summary>${t("Какие заявки учтены","Sample selection")}</summary><div class="body">
    <p>${t("В каждом ряду одна закрытая ECN с уникальным номером и описанием считается один раз. Одна заявка может попасть в несколько рядов. Возможные факторы исключены.","Each row counts a closed ECN with a unique number and description once. An ECN may appear in multiple rows. Tentative factors are excluded.")}</p>
    <dl>${Object.entries(exclusions).map(([id,labels])=>`<dt>${t(...labels)}</dt><dd>${esc(v[id])}</dd>`).join("")}
    <dt>${t("Без распознанных факторов","No recognized factors")}</dt><dd>${v.eligible-v.withImpacts}</dd></dl></div></details>`;
}

function examples(numbers,title) {
  return numbers.length ? `<p>${title} · ${numbers.map(caseLink).join(" · ")}</p>` : "";
}
function cellDetail({id,total,cells},key,names,byAction) {
  const c=cells[key];
  const heading=byAction ? link({impact:id},names.get(id) || id) : link({action:key},t(...timelineLabels[key]));
  if (!c) return `<article><h3>${heading}</h3><p>${t("Нет записей во всех ECN этой группы","No records across this group")} · ${esc(total)}</p></article>`;
  const d=c.contrast;
  const difference=d ? `<div class="trend">
    <strong>${t("При сочетании с другим фактором","When factors occur together")} · ${link({impact:d.id},names.get(d.id) || d.id)}</strong>
    <p>${t("Фактор найден","Also present")} <b>${ratio(d.a,d.n)}</b> · ${t("Фактор не выявлен","Not detected")} <b>${ratio(d.b,d.m)}</b></p>
    <p>${t("Показано наибольшее различие от 25 п. п. при 6 и более ECN в каждой группе. Причина различия требует проверки.","Largest observed difference of at least 25 percentage points with at least six ECNs per group. The cause still needs verification.")}</p>
    </div>` : "";
  return `<article id="step-${esc(byAction ? id : key)}"><h3>${heading}</h3>
    <p><strong>${ratio(c.count,total)}</strong> · ${t("Выполнено","Completed")} ${esc(c.completed)} · ${t("Запрошено или ожидается","Requested or pending")} ${c.count-c.completed}</p>
    <p>${t("Не требуется","Waived")} ${esc(c.waived)} · ${t("Противоречия","Conflicts")} ${esc(c.conflicts)} · ${t("Неясно","Unclear")} ${esc(c.unclear)} · ${t("Нет записи","Missing")} ${esc(c.missing)}</p>
    ${examples(c.examples,t("Примеры действия","Action examples"))}
    ${examples(c.exceptions,t("Отмены или противоречия","Waivers or conflicts"))}
    ${examples(c.unrecorded,t("Нет записи о действии","No action record"))}
    ${difference}</article>`;
}

function factorDetail(group,names) {
  const keys=observedActions.filter(k=>group.cells[k]).sort((a,b)=>group.cells[b].count-group.cells[a].count);
  return stats([[group.total,"ECN"],[group.solo,t("Один фактор","Single factor")],
    [group.total-group.solo,t("Сочетание факторов","Multiple factors")],
    [group.routeTotal,t("Полный Pre-Approval","Complete Pre-Approval")]])+
    `<section><h2>${t("Частые маршруты Pre-Approval","Frequent Pre-Approval routes")}</h2>
    <p>${t("До трёх вариантов среди полностью согласованных заявок.","Up to three routes among fully approved cases.")}</p>
    ${group.routes.map(r=>`<p><b>${ratio(r.n,group.routeTotal)}</b> · ${esc(r.departments.join(", "))} · ${caseLink(r.example)}</p>`).join("") ||
      t("Нет полного маршрута.","No complete route.")}</section>
    <section><h2>${t("Действия с записями","Actions with records")} · ${keys.length}</h2>${note()}
    <div class="jump">${keys.map(k=>`<a href="#step-${k}">${actionName(k)}</a>`).join("")}</div>
    ${keys.map(k=>cellDetail(group,k,names,false)).join("")}</section>`;
}

function actionDetail(matrix,key,names) {
  const sorted=[...matrix].sort((a,b)=>(b.cells[key]?.count || 0)-(a.cells[key]?.count || 0));
  return `<h2>${actionName(key)}</h2>${note()}
    <p>${t("Сначала показаны группы с наибольшим числом записей об этом действии. Группы могут пересекаться.","Groups with the most documented cases of this action appear first. Groups can overlap.")}</p>
    ${sorted.map(group=>cellDetail(group,key,names,true)).join("")}`;
}

function eventList(events) {
  return `<ol class="events">${events.map(e=>`<li>
    <div>${e.at ? `<time datetime="${esc(e.at)}">${esc(e.at.slice(0,10))}${e.at.length>10 ? " · "+esc(e.at.slice(11,16))+" UTC" : ""}</time>` : ""}
    <span>${label(stages,e.stage)}</span></div>
    <div><strong>${actionName(e.action)}</strong>${e.department ? " · "+esc(e.department) : ""}
    <p class="muted">${label(timelineSources,e.source)}${e.quote ? " · "+esc(e.quote) : ""}</p></div>
    <b class="${e.state==="completed" ? "done" : "state"}">${label(timelineStates,e.state)}</b>
    </li>`).join("")}</ol>`;
}
function timeline(row,names) {
  const {events,omitted}=row.history;
  const known=events.filter(e=>e.at),undated=events.filter(e=>!e.at);
  const source=/^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=\d+$/.test(row.link)
    ? `<a href="${esc(row.link)}" target="_blank" rel="noopener noreferrer">Smartsheet ↗</a>` : "";
  const intro=row.reason ? `<p class="warning">${t("Вне расчёта","Excluded from statistics")} · ${label(exclusions,row.reason)} · ${esc(row.status)}</p>` :
    `<p>${esc(row.description)}</p>
    <div class="jump">${row.impacts.map(id=>link({impact:id},names.get(id) || id)).join("")}</div>
    ${row.possible.length ? `<p>${t("Возможные факторы","Tentative factors")} · ${row.possible.map(id=>esc(names.get(id) || id)).join(" · ")}</p>` : ""}
    <p><b>Pre-Approval</b> · ${esc(row.route.join(", ")) || t("Нет полного маршрута","No complete route")}</p>`;
  return `<section><h2>ECN ${esc(row.number)} ${source}</h2>${intro}
    <p class="muted">${t("Показаны ключевые слова источника. Отдельная подпись подтверждает решение своего отдела. Порядок внутри дня без времени неизвестен.","Source snippets show keywords. Each signature confirms its own department’s decision. Without timestamps the order within a day is unknown.")}</p>
    ${omitted ? `<p class="warning">${t("Для краткости пропущено событий","Events omitted for brevity")} · ${esc(omitted)}</p>` : ""}
    ${known.length ? eventList(known) : ""}
    ${undated.length ? `<h3>${t("Дата неизвестна","Date unknown")}</h3>${eventList(undated)}` : ""}
    ${!events.length ? t("Не удалось восстановить события.","No events could be reconstructed.") : ""}</section>`;
}

export function actionMatrixReport(study,params=new URLSearchParams()) {
  const number=(params.get("case") || "").trim();
  const impact=params.get("impact"),action=params.get("action");
  const names=new Map(impactCatalog().map(f=>[f.id,f.label]));
  let title=t("Матрица действий ECN","ECN action matrix");
  let body;
  if (number) {
    title=t("История ECN","ECN history");
    const matches=[...study.cases,...study.excluded].filter(row=>String(row.number || "").trim().toLowerCase()===number.toLowerCase());
    body=matches.length ? matches.map(row=>timeline(row,names)).join("") :
      `<p>${t("В этом снимке архива ECN с таким номером нет.","No ECN with this number in the archive snapshot.")}</p>`;
  } else if (impact) {
    const group=study.actionMatrix.find(g=>g.id===impact);
    title=names.get(impact) || title;
    body=group ? factorDetail(group,names) : t("Нет ECN с таким фактором.","No ECNs with this factor.");
  } else if (observedActions.includes(action)) {
    body=actionDetail(study.actionMatrix,action,names);
  } else {
    body=overview(study,names);
  }
  return `<!doctype html><html lang="${language()}"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width,initial-scale=1">
    <title>${esc(title)}</title><link rel="stylesheet" href="/action-matrix.css"></head><body>
    <header id="top"><a href="/jarvis?advanced=1">← Command Center</a>
    <h1>${esc(title)}</h1><p>ECN Archive · v${esc(study.version)} · ${esc(study.at?.slice(0,10))} UTC</p></header>
    <nav>${link({},t("Все факторы","All factors"))}
    <a href="/jarvis/guidance?lang=${language()}">${t("Маршруты и темы","Routes and topics")}</a>
    <form action="${path}" method="get" role="search">
    <input type="hidden" name="lang" value="${language()}">
    <input type="search" name="case" aria-label="${t("Номер ECN","ECN number")}" value="${esc(number)}" placeholder="YYYYMMDD-01" required>
    <button>${t("Найти ECN","Find ECN")}</button></form></nav>
    <main>${body}</main></body></html>`;
}

export const actionMatrixCss=reportCss+`
header,main,nav{padding-inline:max(16px,calc((100% - 1240px)/2))}
nav{align-items:center;z-index:2}
form{display:flex;gap:6px;flex-wrap:wrap;margin-left:auto}
button,input{font:inherit;padding:6px 10px;border:1px solid #91a9bb;border-radius:5px;max-width:100%}
button{background:#146487;color:#fff;cursor:pointer;border-color:#146487}
button:hover{background:#16364c}
.grid{background:white}
.grid th{font-size:13px}
.grid td{text-align:center}
.grid th[scope=row]{position:sticky;left:0;min-width:160px;max-width:210px}
.grid td a{display:block;padding:6px}
.grid td:has(a){padding:0}
.grid .common{background:#dcf4eb}
.grid tbody tr:hover>*{background:#e4eff9}
.grid .common a,.done{font-weight:700;color:#076051}
.action-list{display:grid;grid-template-columns:repeat(auto-fit,minmax(215px,1fr));gap:10px 20px;padding-top:12px}
article,.events{background:white;border-radius:8px;border:1px solid #d5e1e8;margin:12px 0;overflow-wrap:anywhere}
article{scroll-margin-top:100px;padding:14px 18px}
article:target{border-color:#087461;box-shadow:inset 4px 0 #087461}
article h3{margin:0 0 10px}
article p{margin:4px 0}
.trend{margin-top:12px}
.events{padding:0;list-style:none}
.events li{display:grid;grid-template-columns:175px 1fr auto;gap:14px;align-items:start;padding:14px 18px}
.events li+li{border-top:1px solid #dce4ea}
.events span{display:block;color:#486579;font-size:13px}
.events b{font-size:14px}
.warning,.state{color:#864b16}
main,h1{overflow-wrap:anywhere}
h2>a{font-weight:400;font-size:15px}
@media(max-width:700px){
  form{margin-left:0}
  nav{position:static}
  .events li{grid-template-columns:1fr;gap:5px}
  .events span{display:inline-block;margin-left:5px}
  .grid th[scope=row]{min-width:130px}
}
`;
