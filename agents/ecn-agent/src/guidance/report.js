import { language, t } from "../i18n.js";
import { topicById } from "../rules/topics.js";
import { actionLabels } from "./actions.js";
import { matrixCatalog } from "./matrix.js";
import { actionStats, rankedRoutes } from "./similar.js";

const esc = text => String(text ?? "").replace(/[<>"&']/g,c=>"&#"+c.charCodeAt(0)+";");
function ratio(n,total) {
  if (!total) return "—";
  const pct=Math.round(n*100/total);
  const label=n && pct===0 ? "&lt;1" : n<total && pct===100 ? "&gt;99" : pct;
  return `${n} / ${total} · ${label}%`;
}
const actionName = id => t(...actionLabels[id]);
function topicName(id) {
  const topic = topicById(id);
  return topic ? topic.type+" · "+topic.title[language()] : t("Без темы","Unclassified");
}
function reference(row) {
  const text = esc(row.number);
  return /^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=\d+$/.test(row.link)
    ? `<a target="_blank" rel="noopener noreferrer" href="${esc(row.link)}">${text}</a>` : text;
}
function routes(rows) {
  const list=rankedRoutes(rows);
  const n=list[0]?.total || 0;
  return `<h4>Pre-Approval · ${n} / ${rows.length}</h4>`+
    list.slice(0,3).map(v=>`<p><b>${ratio(v.count,n)}</b> · ${esc(v.departments.join(", "))} · ${reference(v.rows[0])}</p>`).join("")+
    (rows.length>n ? `<p class="muted">${t("Не подтверждён весь маршрут","Incomplete route")} · ${rows.length-n}</p>` : "");
}

const ids=Object.keys(actionLabels);
function stats(rows) {
  return ids.map(id=>actionStats(rows,id));
}
function evidence(s) {
  const done=s.support.filter(c=>c.actions[s.id].state==="completed");
  const example=done[0] || s.support[0];
  const sets=actionStats(done,s.id).groups.slice(0,3);
  return (sets.length ? `<p>${t("Отделы при выполнении","Departments at completion")} · ${sets.map(([name,count])=>esc(name)+" × "+count).join(" · ")}</p>` : "")+
    (example ? `<p>${reference(example)} · ${done.length ? t("Выполнено","Completed") : t("Запрос или ожидание","Requested or pending")} · ${esc(example.actions[s.id].quote)}</p>` : "");
}
function table(rows) {
  const signals=stats(rows).filter(s=>s.count || s.waived || s.conflicts);
  if (!signals.length) return `<p>${t("Нет подтверждающих записей.","No supporting records.")}</p>`;
  return `<div class="scroll"><table><thead><tr><th>${t("Действие","Action")}</th><th>${t("Зафиксировано","Documented")}</th><th>${t("Выполнено","Done")}</th><th>${t("Не нужно","Waived")}</th><th>${t("Конфликт","Conflict")}</th></tr></thead><tbody>`+
    signals.map(s=>`<tr><td>${esc(actionName(s.id))}</td><td>${ratio(s.count,s.total)}</td><td>${s.completed}</td><td>${s.waived}</td><td>${s.conflicts}</td></tr>`+
      (s.support.length && /Approval$/.test(s.id) ? `<tr><td colspan="5">${evidence(s)}</td></tr>` : "")).join("")+
    "</tbody></table></div>";
}
function group(rows) {
  if (!rows.length) return `<p>${t("В архиве нет таких примеров.","No matching archive examples.")}</p>`;
  return routes(rows)+table(rows);
}
function matrixEntry(m,rows) {
  const exact=rows.filter(c=>c.exact.includes(m.line));
  const possible=rows.filter(c=>c.lines.includes(m.line) && !c.exact.includes(m.line));
  const roles=[["Pre-Approval",m.pre],["Implementation Review",m.implementation],["Completion Notification",m.completion]];
  const label=t("Точные","Exact"), other=t("Возможные","Possible");
  return `<details><summary><strong>${esc(m.line)} · ${esc(m.title)}</strong>
    <span>${label} ${exact.length} · ${other} ${possible.length}</span></summary>
    <div class="body"><dl>${roles.map(([stage,names])=>`<dt>${stage}</dt><dd>${esc(names.join(", ")) || t("Нет отметок YES","No YES marks")}</dd>`).join("")}</dl>
    <h3>${label} · ${exact.length}</h3>${group(exact)}
    ${possible.length ? `<details><summary>${other} · ${possible.length}</summary>${group(possible)}</details>` : ""}
    </div></details>`;
}
function actionEntry(s,topics) {
  const matches=topics.map(([topic,rows])=>({...actionStats(rows,s.id),topic}))
    .filter(a=>a.count>0).sort((a,b)=>b.count-a.count);
  const recurring=topics.map(([topic,rows])=>({...actionStats(rows.filter(c=>!c.mixed && !c.manual),s.id),topic}))
    .filter(a=>a.likely).sort((a,b)=>b.count-a.count);
  return `<details id="step-${esc(s.id)}"><summary><strong>${esc(actionName(s.id))}</strong><span><meter aria-hidden="true" value="${s.count}" max="${s.total || 1}"></meter>${ratio(s.count,s.total)} · ${t("Выполнено","Done")} ${s.completed}</span></summary>
    <div class="body">
    <p>${t("Запрошено или ожидается","Requested or pending")} · ${s.count-s.completed} &nbsp; ${t("Не требуется","Waived")} · ${s.waived} &nbsp; ${t("Противоречия","Conflicts")} · ${s.conflicts}
    &nbsp; ${t("Неясно или нет записи","Unclear or missing")} · ${s.total-s.count-s.waived-s.conflicts}</p>
    ${evidence(s)}
    ${recurring.length ? `<div class="trend"><strong>${t("Часто встречалось в однотипных ECN","Frequent in single-scope ECNs")}</strong>
    <p>${t("Без смешанных и ручных случаев. Минимум 6 ECN, доля от 80%, выполнение от 70%, без отказов и конфликтов.","Excludes mixed and manual cases. At least 6 ECNs, 80% documented and 70% completed or higher, no waivers or conflicts.")}</p>
    ${recurring.map(a=>`<p>${esc(topicName(a.topic))} · <b>${ratio(a.count,a.total)}</b> · ${reference(a.support[0])}</p>`).join("")}</div>` : ""}
    ${matches.length ? `<h4>${t("В каких случаях встречалось","Where this action appeared")}</h4>
    <div class="scroll"><table><thead><tr><th>${t("Тема","Topic")}</th><th>${t("Зафиксировано","Documented")}</th><th>${t("Выполнено","Done")}</th><th>ECN</th></tr></thead>
    <tbody>${matches.map(a=>`<tr><td>${esc(topicName(a.topic))}</td><td>${ratio(a.count,a.total)}</td><td>${a.completed}</td><td>${reference(a.support[0])}</td></tr>`).join("")}</tbody></table></div>` : ""}
    </div></details>`;
}

export function guidanceReport(study,sections) {
  const {cases:rows,totals:v}=study;
  const matrix=matrixCatalog(sections);
  const topics=[...Map.groupBy(rows,c=>c.id)].sort((a,b)=>b[1].length-a[1].length);
  const title=t("Маршруты и действия по архиву ECN","ECN archive routes and actions");
  const cards=[
    [v.rows,t("Строк архива","Archive rows")],[v.totalComments,t("Комментариев","Comments")],
    [v.eligible,t("Уникальных закрытых ECN","Unique closed ECNs")],[v.routes,t("Полных маршрутов","Complete routes")],
    [v.withActions,t("ECN с действиями","ECNs with actions")],[v.exactMatrix,t("Точных совпадений с матрицей","Exact matrix matches")],
  ];
  const actions=t("Действия","Actions"), rules=t("Матрица","Matrix"), types=t("Темы","Topics");
  const gaps=[
    [v.closed,t("Закрытые строки","Closed rows")],[v.excluded,t("Другие статусы","Other statuses")],
    [v.duplicates,t("Строки с повторяющимся номером","Duplicate number rows")],[v.incomplete,t("Без номера или описания","Missing number or description")],
    [v.eligible-v.routes,t("Без полного Pre-Approval","Incomplete Pre-Approval")],
    [v.eligible-v.withSite,t("Без площадки","Missing site")],
    [rows.filter(c=>c.mixed).length,t("Смешанные запросы","Mixed requests")],
    [rows.filter(c=>c.id.startsWith("other-")).length,t("Тема не определена","Unclassified")],
    [v.matchedMatrix-v.exactMatrix,t("Только возможное совпадение","Possible matches only")],
    [v.eligible-v.matchedMatrix,t("Нет совпадения с матрицей","No matrix match")],
  ];
  return `<!doctype html><html lang="${language()}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
  <title>${title}</title><link rel="stylesheet" href="/guidance-report.css"></head><body>
  <header id="top"><a href="/jarvis?advanced=1">← Command Center</a>
  <h1>${title}</h1><p>ECN Archive · v${esc(study.version)} · ${esc(study.at?.slice(0,10))} UTC</p></header>
  <nav><a href="#top">↑ ${t("Сводка","Overview")}</a><a href="#actions">${actions}</a><a href="#matrix">${rules}</a><a href="#topics">${types}</a></nav>
  <main><div class="cards">${cards.map(([n,label])=>`<div><b>${esc(n)}</b>${label}</div>`).join("")}</div>
  <details><summary>${t("Отбор и пробелы в данных","Selection and data gaps")}</summary>
  <div class="body"><p>${t("В расчёт вошли закрытые ECN с уникальным номером и описанием. Показатели полноты могут пересекаться.","Counts use closed ECNs with a unique number and a description. Data gaps can overlap.")}</p>
  <dl>${gaps.map(([n,name])=>`<dt>${name}</dt><dd>${esc(n)}</dd>`).join("")}</dl></div></details>
  <p>${t("В каждой группе ECN учитывается один раз. Показаны до трёх самых частых маршрутов среди полностью согласованных. Матрица и решения координатора имеют приоритет над примерами.","Each ECN counts once per group. Up to three routes are shown among fully approved cases. The matrix and coordinator decisions take precedence over examples.")}</p>
  <section id="actions"><h2>${actions} · ${ids.length}</h2>
  <div class="jump"><a href="#step-planning">Planning</a><a href="#step-purchasing">Purchasing</a><a href="#step-spec">Specs</a><a href="#step-packagingSpec">Packaging specs</a><a href="#step-customerNotificationDraft">Customer notification</a></div>
  <p>${t("Раскрой действие для просмотра тем. В долю входят запросы, ожидание и выполнение. Пустое поле не означает отказ. Объединённая отметка Purchasing/Planning учитывается отдельно. Состав подписантов в архиве может быть неполным.","Open an action to compare topics. Shares include requests, pending work and completions. A blank field is not a waiver. The combined Purchasing/Planning flag is counted separately. Signatory lists may be incomplete.")}</p>
  ${stats(rows).map(s=>actionEntry(s,topics)).join("")}</section>
  <section id="matrix"><h2>${rules} DWKID-7206 · ${matrix.length}</h2>
  <p>${t("Точность относится к совпадению текста с условием. Одна ECN может подходить под несколько строк. Completion Notification обозначает внутреннее уведомление.","Exact refers to the match between the text and a condition. One ECN may match several rows. Completion Notification means internal notification.")}</p>
  ${matrix.map(m=>matrixEntry(m,rows)).join("")}</section>
  <section id="topics"><h2>${types} · ${topics.length}</h2>
  ${topics.map(([id,list])=>`<details><summary><strong>${esc(topicName(id))}</strong><span>${list.length} ECN · ${t("Смешанные","Mixed")} ${list.filter(c=>c.mixed).length}</span></summary><div class="body">${group(list)}</div></details>`).join("")}</section>
  </main></body></html>`;
}

export const reportCss=`
*{box-sizing:border-box}
body{margin:0;background:#f2f6f9;color:#20394b;font:15px/1.48 "Segoe UI",Arial,sans-serif;font-variant-numeric:tabular-nums}
header,main,nav{padding:22px max(16px,calc((100% - 1060px)/2))}
header{background:#16364c;color:white}
a{color:#005f91;text-underline-offset:3px}
header a{color:#bde5f9}
header p{margin:0;color:#d2e5f2}
h1,h2,h3,h4{line-height:1.25;margin:15px 0 10px}
h1{font-size:clamp(23px,4vw,32px)}
nav{display:flex;gap:8px 18px;flex-wrap:wrap;background:white;position:sticky;top:0;border-bottom:1px solid #cddbe4;padding-block:12px;font-weight:600;font-size:14px}
section,details{scroll-margin-top:85px}
section{margin:30px 0}
.jump{display:flex;flex-wrap:wrap;gap:4px 15px;font-size:14px}
details:target{border-color:#196f90}
.trend{background:#e6f5f0;border-left:3px solid #148071;padding:10px 14px;color:#125454}
.trend p{margin:4px 0 0}
.cards{display:grid;grid-template-columns:repeat(auto-fit,minmax(140px,1fr));gap:9px;margin-bottom:14px}
.cards div{background:#deedf4;padding:12px;color:#164561;border-radius:8px;font-size:13px}
.cards b{display:block;font-size:25px}
details{border:1px solid #d5e1e8;border-radius:6px;background:white;margin:6px 0;overflow-wrap:anywhere}
summary{cursor:pointer;padding:11px 15px;color:#16496b}
summary:hover,details[open]>summary{background:#e7f4fb}
summary span{color:#3a636a;font-weight:600;float:right;font-size:14px}
meter{width:7em;height:1em;margin-right:9px;vertical-align:middle}
meter::-webkit-meter-bar{border:none;background:#d9e5eb}
meter::-webkit-meter-optimum-value{background:#148071}
.body{padding:0 16px 12px}
dl{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,2fr);gap:6px}
dt{font-weight:600}dd{margin:0}
.scroll{overflow-x:auto}
table{border-collapse:collapse;width:100%;font-size:14px}
td,th{padding:7px 10px;text-align:left;border-bottom:1px solid #dce4ea}
td:not(:first-child){white-space:nowrap}
th{background:#eef3f6;color:#31536b}
td p,.muted{font-size:13px;color:#526a76;margin:4px 0}
@media(max-width:1060px){summary span{float:none;display:block;margin-left:16px}.body{padding-inline:10px}dl{grid-template-columns:1fr}dd{margin-bottom:6px}}
@media(max-width:540px){meter{display:block;width:100%}nav{gap:5px 10px;font-size:13px}}
`;
