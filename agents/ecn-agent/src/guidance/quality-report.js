import { language, t } from "../i18n.js";
import { topicById } from "../rules/topics.js";
import { observedActions } from "./history.js";
import { timelineLabels } from "./timeline.js";
import { reportCss } from "./report.js";

const path="/jarvis/backtest";
const pageSize=15;
const esc=value=>String(value??"").replace(/[<>"&']/g,c=>"&#"+c.charCodeAt(0)+";");
const actionName=id=>t(...timelineLabels[id]);
const topicName=id=>topicById(id)?.title[language()] || t("Без темы","Unclassified");
const typeName=id=>id ? id[0].toUpperCase()+id.slice(1) : t("Тип не указан","Unknown type");
const statuses={
  hit:["Предсказано","Predicted"],
  flagged:["Предложено уточнить","Flagged for review"],
  missed:["Пропущено","Missed"],
  extra:["Предсказано при явной отмене","Predicted despite a waiver"],
  unknown:["Прогноз без подтверждения","Unverified prediction"],
  match:["Маршрут совпал","Matching route"],
  different:["Маршрут отличается","Different route"],
  manual:["Ручной выбор маршрута","Manual routing"],
  incomplete:["Нет полного маршрута","Incomplete route"],
};
const statusName=id=>t(...statuses[id]);
const list=(items,fn=String)=>items.map(v=>esc(fn(v))).join(", ") || "—";
const count=(rows,key)=>rows.reduce((n,r)=>n+r[key].length,0);
const ratio=(n,d)=>{
  if (!d) return "—";
  const pct=Math.round(n*100/d);
  return (pct===100 && n<d ? "&gt;99" : pct===0 && n ? "&lt;1" : pct)+"%";
};
function link(filters,label,anchor="") {
  const query=new URLSearchParams({lang:language()});
  for (const [k,v] of Object.entries(filters)) if (v) query.set(k,v);
  return '<a href="'+path+'?'+esc(query)+anchor+'">'+esc(label)+'</a>';
}
const history=number=>'<a href="/jarvis/action-matrix?case='+esc(encodeURIComponent(number))+'&amp;lang='+language()+'">'+esc(number)+' ↗</a>';

function routeDifference(row,route) {
  if (!route.length) return {route:"incomplete"};
  if (row.manual || !row.proposed.length) return {route:"manual"};
  const merged=row.proposed.includes("Production/Operations");
  const actual=new Set(route.map(d=>merged && ["Production","Operations","Production Auto-Pack"].includes(d)
    ? "Production/Operations" : d));
  const missing=[...actual].filter(d=>!row.proposed.includes(d));
  const additional=row.proposed.filter(d=>!actual.has(d));
  return {route:missing.length || additional.length ? "different" : "match",missing,additional};
}

// No negative label is inferred from a missing event. Count one outcome per
// action per ECN, even if the action was requested repeatedly.
function compare(row,archived,action) {
  const focus=ids=>[...new Set(ids)].filter(id=>observedActions.includes(id) && (!action || action===id));
  const predicted=focus(row.predicted);
  const check=focus(row.check).filter(id=>!predicted.includes(id));
  const actual=focus(row.actual);
  const waived=focus(row.waived);
  return {row,archived,...routeDifference(row,archived.route),actual,
    hit:actual.filter(id=>predicted.includes(id)),
    flagged:actual.filter(id=>check.includes(id)),
    missed:actual.filter(id=>!predicted.includes(id) && !check.includes(id)),
    extra:predicted.filter(id=>waived.includes(id)),
    unknown:predicted.filter(id=>!actual.includes(id) && !waived.includes(id))};
}

function summary(rows) {
  const result={total:rows.length};
  for (const key of ["actual","hit","flagged","missed","extra","unknown"]) result[key]=count(rows,key);
  for (const key of ["match","different","manual","incomplete"]) result[key]=rows.filter(r=>r.route===key).length;
  return result;
}
function metrics(s) {
  const card=(title,n,d,caption)=>'<div><span>'+title+'</span><b>'+ratio(n,d)+'</b>'+n+' / '+d+' · '+caption+'</div>';
  return '<div class="cards">'+
    card(t("Точность прогнозов","Precision"),s.hit,s.hit+s.extra,t("с известным исходом","known outcomes")+
      "<br>"+t("Без подтверждения · ","Unverified · ")+s.unknown)+
    card(t("Полнота прогнозов","Recall"),s.hit,s.actual,t("зафиксированных действий","documented actions"))+
    card(t("С учётом уточнений","Including review flags"),s.hit+s.flagged,s.actual,t("действий замечено","actions identified"))+
    card(t("Совпадение Pre-Approval","Pre-Approval match"),s.match,s.match+s.different,t("сравнимых маршрутов","comparable routes")+
      "<br>"+t("Вне сравнения · ","Excluded · ")+(s.manual+s.incomplete))+
    '</div>';
}
function numberLink(f,key,n) {
  return n ? link({...f,result:key},n,"#cases") : "0";
}
function grid(headers,body) {
  return '<div class="scroll"><table><thead><tr>'+headers.map(h=>'<th scope="col">'+h+'</th>').join("")+
    '</tr></thead><tbody>'+body+'</tbody></table></div>';
}
function actionRows(rows,filters) {
  const stats=observedActions.filter(id=>!filters.action || filters.action===id).map(id=>{
    const result={id};
    for (const key of ["actual","hit","flagged","missed","extra","unknown"])
      result[key]=rows.filter(r=>r[key].includes(id)).length;
    return result;
  }).filter(s=>s.actual || s.extra || s.unknown).sort((a,b)=>b.missed-a.missed || b.actual-a.actual);
  if (!stats.length) return '<p>'+t("Нет прогнозов или наблюдений для сравнения.","No predictions or observations to compare.")+'</p>';
  return grid([t("Действие","Action"),t("В архиве","Recorded"),statusName("hit"),t("Уточнить","Flagged"),statusName("missed"),
    t("Лишние","Extra"),t("Неизвестно","Unknown"),t("Точность","Precision"),t("Полнота","Recall")],stats.map(s=>{
    const f={...filters,action:s.id};
    return '<tr><th scope="row">'+link(f,actionName(s.id))+'</th><td>'+s.actual+'</td>'+
      ["hit","flagged","missed","extra","unknown"].map(k=>'<td class="'+k+'">'+numberLink(f,k,s[k])+'</td>').join("")+
      '<td>'+ratio(s.hit,s.hit+s.extra)+'</td><td>'+ratio(s.hit,s.actual)+'</td></tr>';
  }).join(""));
}
function groupRows(rows,key,filters) {
  const groups=Object.entries(Object.groupBy(rows,r=>r.archived[key])).map(([id,group])=>({id,...summary(group)}))
    .sort((a,b)=>b.missed-a.missed || b.total-a.total);
  const byType=key==="type";
  return grid([byType ? t("Тип ECN","ECN type") : t("Тема","Topic"),"ECN",t("Действия","Actions"),
    t("Прогноз / факт","Hits / actual"),t("Уточнить","Flagged"),statusName("missed"),t("Лишние","Extra"),
    t("Маршрут совпал","Route match"),t("Ручной выбор","Manual")],groups.map(s=>{
    const f=byType ? {...filters,type:s.id || "_"} : {...filters,topic:s.id};
    const title=byType ? typeName(s.id) : topicName(s.id);
    return '<tr><th scope="row">'+link(f,title)+'</th><td>'+s.total+'</td><td>'+s.actual+'</td><td>'+s.hit+' / '+s.actual+
      '</td><td>'+numberLink(f,"flagged",s.flagged)+'</td><td class="missed">'+numberLink(f,"missed",s.missed)+
      '</td><td class="extra">'+numberLink(f,"extra",s.extra)+'</td><td>'+s.match+' / '+(s.match+s.different)+
      '</td><td>'+numberLink(f,"manual",s.manual)+'</td></tr>';
  }).join(""));
}

const reviewPrompts={
  planning:["Проверь сроки перехода, остатки и открытые производственные заказы.","Check changeover dates, stock and open production orders."],
  purchasing:["Сравни поставщиков, условия закупки и открытые PO.","Compare suppliers, sourcing terms and open POs."],
  drawings:["Проверь, указан ли изменённый элемент на действующем чертеже.","Check whether the drawing identifies the changed element."],
  packagingSpec:["Сравни габариты, количество в коробке и состав упаковки с PGS.","Compare the dimensions, case quantity and packaging components against the PGS."],
  packagingSpecApproval:["Проверь, меняется ли ревизия PGS и кто её подписывает.","Check whether the PGS revision changes and who signs it."],
  customerNotification:["Сверь требования клиента и решение PM о письме.","Verify customer requirements and the PM’s notification decision."],
  sap:["Определи, какие поля SAP менялись в похожих заявках.","Identify the SAP fields changed in similar cases."],
};
function ideas(rows,filters) {
  const groups=new Map();
  for (const r of rows) for (const action of r.missed) {
    const topic=r.archived.id,key=topic+"|"+action;
    if (!groups.has(key)) groups.set(key,{topic,action,n:0});
    groups.get(key).n++;
  }
  const top=[...groups.values()].filter(g=>g.n>=2).sort((a,b)=>b.n-a.n).slice(0,3);
  if (!top.length) return "";
  return '<aside class="trend"><strong>'+t("Какие правила проверить","Rules worth reviewing")+'</strong><p>'+
    t("Повторяющиеся пропуски по теме. Открой примеры и проверь, какое условие стоит уточнять при создании заявки.",
      "Repeated misses within a topic. Open the examples to identify a question to ask at intake.")+'</p><ul>'+
    top.map(({topic,action,n})=>{
      const total=rows.filter(r=>r.archived.id===topic && r.actual.includes(action)).length;
      const prompt=reviewPrompts[action];
      return '<li>'+link({...filters,topic,action,result:"missed"},topicName(topic)+" · "+actionName(action),"#cases")+
        " · "+n+" / "+total+" "+t("пропущено","missed")+(prompt ? ". "+t(...prompt) : "")+'</li>';
    }).join("")+'</ul></aside>';
}

function select(name,labels,selected,all) {
  return '<select name="'+name+'" aria-label="'+all+'"><option value="">'+all+'</option>'+
    labels.map(([id,label])=>'<option value="'+esc(id)+'"'+(id===selected ? " selected" : "")+'>'+esc(label)+'</option>').join("")+
    '</select>';
}
function examples(rows,filters,params) {
  const result=Object.hasOwn(statuses,params.get("result")) ? params.get("result") : "";
  const q=(params.get("q") || "").trim().slice(0,80);
  const found=rows.filter(r=>(!result || r.route===result || r[result]?.length) && r.row.number.toLowerCase().includes(q.toLowerCase()));
  const pages=Math.ceil(found.length/pageSize);
  const page=Math.max(1,Math.min(Number.parseInt(params.get("page"),10) || 1,pages));
  const args={...filters,result,q};
  const cards=found.slice((page-1)*pageSize,page*pageSize).map(r=>{
    const {row,archived}=r;
    const field=(name,value)=>'<dt>'+name+'</dt><dd>'+value+'</dd>';
    const actions=(key,ids)=>ids.length ? field(statusName(key),list(ids,actionName)) : "";
    return '<details><summary><strong>'+esc(row.number)+'</strong> · '+esc(topicName(archived.id))+
      '<span>'+statusName(r.route)+' · '+t("Пропусков","Missed")+' '+r.missed.length+'</span></summary>'+
      '<div class="body"><p>'+esc(archived.description)+'</p><p>'+history(row.number)+' · '+esc(row.start || t("Дата неизвестна","Unknown date"))+
      (row.dateSource==="number" ? t(" по номеру"," from number") : "")+' · '+t("Ранее закрыто","Previously closed")+' '+esc(row.prior)+'</p><dl>'+
      field(t("Маршрут в прогнозе","Proposed route"),list(row.proposed))+
      field(t("Маршрут в архиве","Archived route"),list(archived.route))+
      (r.missing?.length ? field(t("В прогнозе пропущены","Missing departments"),list(r.missing)) : "")+
      (r.additional?.length ? field(t("Только в прогнозе","Additional departments"),list(r.additional)) : "")+
      field(t("Прогноз действий","Action predictions"),list(row.predicted))+
      field(t("Предложено уточнить","Suggested checks"),list(row.check))+
      field(t("Явно исключено в прогнозе","Explicitly excluded in prediction"),list(row.absent))+
      field(t("Зафиксировано в архиве","Archive evidence"),list(row.actual))+
      field(t("Явные отмены","Explicit waivers"),list(row.waived))+
      field(t("Неясные записи","Unclear evidence"),list(row.unclear))+
      actions("missed",r.missed)+actions("extra",r.extra)+actions("unknown",r.unknown)+
      '</dl></div></details>';
  }).join("");
  const pager=pages>1 ? '<div class="pager">'+(page>1 ? link({...args,page:page-1},t("← Назад","← Previous"),"#cases") : "")+
    ' '+page+' / '+pages+' '+(page<pages ? link({...args,page:page+1},t("Далее →","Next →"),"#cases") : "")+'</div>' : "";
  return '<section id="cases"><h2>'+t("Разбор ECN","Case review")+' · '+found.length+'</h2><form method="get" action="'+path+'#cases">'+
    Object.entries({...filters,lang:language()}).map(([k,v])=>'<input type="hidden" name="'+k+'" value="'+esc(v)+'">').join("")+
    select("result",Object.keys(statuses).map(k=>[k,statusName(k)]),result,t("Все результаты","All results"))+
    '<input type="search" name="q" aria-label="'+t("Номер ECN","ECN number")+'" value="'+esc(q)+'" maxlength="80" placeholder="YYYYMMDD-01">'+
    '<button>'+t("Найти","Search")+'</button>'+link(filters,t("Сбросить поиск","Clear search"),"#cases")+'</form>'+
    (cards || '<p>'+t("Подходящих ECN нет.","No matching ECNs.")+'</p>')+pager+'</section>';
}

function method(rows) {
  return '<details><summary>'+t("Как читать результаты","How to read these results")+'</summary><div class="body"><p>'+
    t("Восстанавливаем условия подачи по доступным полям и описанию архива. Исходный текст мог измениться. Применяем базу знаний и правила координатора на дату анализа. Некоторые правила основаны на опыте из этого же архива. Согласующие, ответы и переписка проверяемой ECN скрыты.",
      "Intake is reconstructed from archived fields and descriptions that may have changed. Predictions use guidance and coordinator rules available at scan time. Some rules reflect experience from this same archive. Assignments, decisions and discussions for the evaluated ECN are hidden.")+'</p><p>'+
    t("Для сравнения доступны только ECN, закрытые до дня подачи. Если дата неизвестна, архивные примеры исключаются.",
      "Only ECNs closed before the intake day can serve as examples. Unknown intake dates use no archive examples.")+" "+
    t("Дата по номеру","Date from ECN number")+" · "+rows.filter(r=>r.row.dateSource==="number").length+" · "+
    t("Дата неизвестна","Unknown date")+" · "+rows.filter(r=>!r.row.start).length+" · "+
    t("Без ранних примеров","No earlier cases")+" · "+rows.filter(r=>!r.row.prior).length+'</p><p>'+
    t("Точность показывает долю подтверждённых прогнозов среди проверяемых прогнозов. Полнота показывает, какую долю зафиксированных действий предсказали. «Уточнить» учитывается отдельно. Пропуск означает, что действие не предложили даже для уточнения.",
      "Precision counts confirmed predictions among predictions with a known outcome. Recall counts predictions among all documented actions. Review flags are tracked separately. Misses are documented actions absent even from suggested checks.")+'</p><p>'+
    t("В маршруте сравниваем наборы отделов. Если предложена общая роль Production/Operations, учитываем её как объединённую. Ручной выбор и неполные маршруты исключены из доли совпадений.",
      "Routes compare department sets. A proposed Production/Operations role groups the production departments. Manual routes and incomplete records are excluded from the match rate.")+'</p></div></details>';
}

export function qualityReport(study,params=new URLSearchParams()) {
  const title=t("Проверка прогнозов ECN","ECN backtesting");
  const head='<!doctype html><html lang="'+language()+'"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
    '<title>'+title+'</title><link rel="stylesheet" href="/quality.css"></head><body><header><a href="/jarvis?advanced=1">← Command Center</a><h1>'+title+'</h1>'+
    '<p>ECN Archive · v'+esc(study.version)+' · '+esc(study.backtest?.at?.slice(0,10))+' UTC</p></header>';
  const refresh='<a href="/jarvis/implementation">'+t("Обновить через анализ архива","Refresh via archive scan")+'</a>';
  const tail='</main></body></html>';
  if (!study.backtest?.cases?.length) return head+'<main><p>'+t("Результаты ещё не рассчитаны.","No results available.")+'</p>'+refresh+tail;
  const archive=new Map(study.cases.map(c=>[c.number,c]));
  const types=[...new Set(study.cases.map(c=>c.type))].sort().map(id=>[id || "_",typeName(id)]);
  const topics=[...new Set(study.cases.map(c=>c.id))].sort().map(id=>[id,topicName(id)]);
  const actions=observedActions.map(id=>[id,actionName(id)]);
  const valid=(key,choices)=>choices.find(([id])=>id===params.get(key))?.[0] || "";
  const filters={type:valid("type",types),topic:valid("topic",topics),action:valid("action",actions)};
  const rows=[];
  for (const row of study.backtest.cases) {
    const c=archive.get(row.number);
    if (!c || filters.type && filters.type!==(c.type || "_") || filters.topic && filters.topic!==c.id) continue;
    rows.push(compare(row,c,filters.action));
  }
  const s=summary(rows);
  const nav='<nav><a href="#actions">'+t("Действия","Actions")+'</a><a href="#routes">Pre-Approval</a><a href="#groups">'+t("Темы и типы","Topics and types")+
    '</a><a href="#cases">'+t("Разбор ECN","Case review")+'</a><a href="/jarvis/action-matrix?lang='+language()+'">'+t("Матрица действий","Action matrix")+'</a>'+refresh+'</nav>';
  return head+nav+'<main><form method="get" action="'+path+'"><input type="hidden" name="lang" value="'+language()+'">'+
    select("type",types,filters.type,t("Все типы","All types"))+select("topic",topics,filters.topic,t("Все темы","All topics"))+
    select("action",actions,filters.action,t("Все действия","All actions"))+
    '<button>'+t("Применить","Apply")+'</button>'+link({},t("Сбросить","Reset"))+'</form>'+
    '<h2>'+t("Проверено ECN","ECNs evaluated")+' · '+s.total+'</h2>'+
    (filters.action ? '<p>'+t("Фильтр действия меняет только показатели действий.","Action filters affect only action metrics.")+'</p>' : "")+
    metrics(s)+method(rows)+
    '<section id="actions"><h2>'+t("Действия","Actions")+' · '+s.actual+'</h2><p>'+
    t("Сравниваем прогнозы «Требуется» и «Вероятно» с запросами и результатами в полях, заметках и обсуждениях. Лишние прогнозы считаем только при явной отмене. Прогнозы без записи или с противоречием исключены из расчёта точности.",
      "Required and likely predictions are compared with requests and results in fields, notes and discussions. Only explicit waivers count as extra predictions. Missing or conflicting evidence is excluded from precision.")+'</p>'+
    '<div class="counts">'+["hit","flagged","missed","extra","unknown"].map(k=>'<span class="'+k+'">'+statusName(k)+' '+numberLink(filters,k,s[k])+'</span>').join("")+'</div>'+
    ideas(rows,filters)+'<p class="muted">'+t("Нажми число для перехода к заявкам. В одной ECN может быть несколько действий.",
      "Select a count to review the cases. One ECN may have multiple actions.")+'</p>'+actionRows(rows,filters)+'</section>'+
    '<section id="routes"><h2>Pre-Approval</h2><div class="counts">'+
    ["match","different","manual","incomplete"].map(k=>'<span>'+statusName(k)+' '+numberLink(filters,k,s[k])+'</span>').join("")+'</div></section>'+
    '<section id="groups"><h2>'+t("По типу ECN","By ECN type")+'</h2>'+groupRows(rows,"type",filters)+
    '<details><summary>'+t("По теме изменения","By change topic")+'</summary>'+groupRows(rows,"id",filters)+'</details></section>'+
    examples(rows,filters,params)+tail;
}

export const qualityCss=reportCss+' '+[
  'header,main,nav{padding-inline:max(16px,calc((100% - 1240px)/2))}',
  'nav{z-index:2}nav a:last-child{margin-left:auto}',
  'form,.counts,.pager{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin:16px 0}',
  'select,input,button{font:inherit;font-size:14px;border:1px solid #91a9bb;border-radius:5px;padding:8px 10px;max-width:100%;background:white;color:#16364c}',
  'select{max-width:min(285px,100%)}button{background:#126884;border-color:#126884;color:white;cursor:pointer}button:hover{background:#16364c}',
  '.cards div{background:#fff;border:1px solid #d2e1ec;border-top:3px solid #148071}.cards div:last-child{border-top-color:#3866ab}',
  '.cards span{font-size:14px;font-weight:600}.cards b{font-size:30px;font-variant-numeric:tabular-nums}',
  '.counts span{background:#e5edf4;padding:8px 12px;border-radius:6px;font-size:14px}.counts a{font-weight:700}',
  '.counts .hit{background:#dff3ec}.counts .flagged{background:#fff0d6}.counts .missed,.counts .extra{background:#fde6df}',
  '.missed a,.extra a{color:#973c20;font-weight:600}.hit a{color:#096959;font-weight:600}',
  '.trend ul{margin:5px 0;padding-left:20px}.trend li{margin-block:5px}',
  'table{font-variant-numeric:tabular-nums;background:white}th[scope=row]{position:sticky;left:0;min-width:155px;max-width:218px;background:white}',
  'td,th[scope=col]:not(:first-child){text-align:right}tr:hover>*{background:#ebf4fa}',
  '.pager{justify-content:center}.scroll{border-radius:6px;border:1px solid #d5e1e8}',
  '@media(max-width:760px){nav{position:static}nav a:last-child{margin:0}form select{width:100%;max-width:100%}th[scope=row]{min-width:118px;max-width:145px}}',
].join("\n");
