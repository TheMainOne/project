import { t, language, locale } from "./i18n.js";

const el=id=>document.getElementById(id);
function node(tag,text,css) {
  const n=document.createElement(tag);
  if (text!=null) n.textContent=text;
  if (css) n.className=css;
  return n;
}
function group(css,...children) {
  const box=node("div",null,css);
  box.append(...children);
  return box;
}
function button(label,run,css) {
  const b=node("button",label,css);
  b.type="button";
  b.onclick=run;
  return b;
}
const label=(text,css="muted")=>node("p",text,css);
const tags=(values,css="")=>group("chips",...values.map(name=>node("span",name,"chip "+css)));
const fmt=n=>n.toLocaleString(locale);
const pc=(n,total)=>total ? (100*n/total).toLocaleString(locale,{maximumFractionDigits:1})+"%" : "—";
const ratio=(n,total)=>fmt(n)+" / "+fmt(total);
const date=value=>new Date(value).toLocaleString(locale,{dateStyle:"medium",timeStyle:"short"});
const axisNames={site:t("Площадка","Site"),customer:t("Заказчик","Customer"),family:t("Группа материала","Material family"),item:t("Материал","Item number")};
const scopeText=v=>Object.entries(v).map(([k,s])=>axisNames[k]+" · "+s).join(" / ") || t("Вся тема","Whole topic");
const states={approved:t("Утверждено","Approved"),existing:t("Действует","In use"),pending:t("На проверке","Pending"),
  manual:t("Ручной разбор","Manual review"),rejected:t("Отклонено","Rejected"),stale:t("Пересмотр","Revisit"),revoked:t("Отозвано","Revoked")};
const tabs={route:t("Маршрут","Route"),simulator:t("Симулятор","Simulator"),history:t("Статистика","Statistics"),matrix:t("Матрица","Matrix"),
  examples:t("Примеры","Examples"),people:t("Согласующие","Approvers"),events:t("Решения","Decisions")};
function options(select,entries,title) {
  select.replaceChildren(...Object.entries(entries).map(([value,text])=>new Option(text,value)));
  select.setAttribute("aria-label",title);
  return select;
}
const text={title:t("Центр правил согласования","Approval Rules Center"),learning:t("Обучение","Learning"),archive:t("Архив ECN","ECN Archive"),
  approvals:t("Согласования","Approvals"),refresh:t("Обновить","Refresh"),scan:t("Проанализировать архив","Analyze archive"),
  categories:t("Темы ECN","ECN topics"),cancel:t("Отмена","Cancel"),"reason-label":t("Причина решения","Decision rationale")};
for (const [key,value] of Object.entries(text)) el(key).textContent=value;
el("close").setAttribute("aria-label",text.cancel);
el("find").placeholder=t("Найти тему или отдел","Find a topic or department");
el("find").setAttribute("aria-label",el("find").placeholder);
options(el("state"),{all:t("Все темы","All topics"),pending:states.pending,approved:states.approved,existing:states.existing,
  gap:t("Расхождения","Differences"),manual:states.manual,stale:states.stale,rejected:states.rejected,revoked:states.revoked},t("Статус","Status"));
options(el("sort"),{size:t("По числу ECN","Most cases"),agreement:t("По совпадению","Most agreement"),name:t("По названию","Name")},t("Сортировка","Sort"));
const badge=status=>node("span",states[status],"badge "+status);
const stateOf=s=>s.mode==="review" ? s.status : s.mode;
const sample=()=>({query:"",filter:"",page:0});
let data,topic,detail,scope={},search=sample(),tab="route",action,busy=false,trial;
const isSame=event=>Object.keys(axisNames).every(k=>scope[k]===event.scope[k]);
const existing=()=>detail.decisions.find(isSame);
function message(text="",error=false) {
  el("notice").textContent=text;
  el("notice").classList.toggle("problem",error);
}
async function api(method="",payload) {
  const response=await fetch("/api/jarvis/rules"+method,{cache:"no-store",signal:AbortSignal.timeout(method==="/scan" ? 260000 : 45000),
    ...(payload && {method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(payload)})});
  const result=await response.json();
  if (!response.ok) throw new Error(result.error || "HTTP "+response.status);
  return result;
}
async function work(job,progress="") {
  if (busy) return;
  busy=true;
  message(progress);
  el("error").textContent="";
  el("desk").inert=true;
  for (const id of ["refresh","scan","submit"]) el(id).disabled=true;
  try { await job(); if (el("notice").textContent===progress) message(); }
  catch (e) {
    const msg=e.name==="TimeoutError" ? t("Время ожидания истекло. Обнови данные перед повтором.","Request timed out. Refresh before retrying.") : e.message;
    if (el("decision").open) el("error").textContent=msg;
    else message(msg,true);
  } finally {
    busy=false;
    el("desk").inert=false;
    el("refresh").disabled=false;
    el("scan").disabled=!data;
    el("submit").disabled=false;
  }
}
function metric(value,title,caption) {
  return group("metric",node("small",title),node("strong",fmt(value)),node("small",caption));
}
function stats() {
  const a=data.totals;
  el("source").textContent="ECN Archive · v"+data.version+"  /  "+date(data.at)+"  /  Pre-Approval";
  el("stats").replaceChildren(
    metric(a.closed,t("Закрытые ECN","Closed ECNs"),t("Всего строк в архиве · ","Total archive rows · ")+fmt(a.raw)),
    metric(a.valid,t("Проверенные маршруты","Verified routes"),t("Повторы · ","Duplicates · ")+a.duplicates+t("  /  Неполные · ","  /  Incomplete · ")+a.unresolved),
    metric(data.topics.length,t("Темы для анализа","Topics analyzed"),fmt(a.unclassified)+t(" ECN без точной темы"," ECNs without a precise topic")),
    metric(data.approved,t("Утверждено здесь","Approved here"),t("Действуют после подтверждения","Requires your confirmation")));
}
function topics() {
  const q=el("find").value.trim().toLowerCase(), state=el("state").value;
  const list=data.topics.filter(s=>{
    if (state==="gap" ? !s.differs : state!=="all" && stateOf(s)!==state) return false;
    return [s.type,s.id,s.title.ru,s.title.en,...s.lines,...(s.top?.departments || [])].join(" ").toLowerCase().includes(q);
  });
  const score=r=>(r.top?.count || 0)/(r.valid || 1);
  list.sort((a,b)=>(el("sort").value==="agreement" ? score(b)-score(a) :
    el("sort").value==="name" ? a.title[language].localeCompare(b.title[language],locale) : 0) || b.valid-a.valid);
  el("total").textContent=ratio(list.length,data.topics.length);
  const container=el("topics");
  container.replaceChildren();
  if (!list.length) container.append(label(t("Совпадений нет","No matches"),"empty"));
  for (const s of list) {
    const b=button("",()=>work(()=>select(s,{},sample(),"route")));
    b.dataset.topic=s.id;
    b.setAttribute("aria-current",String(s.id===topic?.id));
    b.append(group("line",node("span",s.title[language]),node("span",fmt(s.valid),"amount")),
      node("small",[s.type,states[stateOf(s)],pc(s.top?.count || 0,s.valid),s.differs ? "Δ DWKID" : ""].filter(Boolean).join(" · ")));
    container.append(b);
  }
}
async function select(item,filters={},examples=sample(),target=tab) {
  const result=await api("/inspect",{token:data.token,id:item.id,scope:filters,...examples});
  if (topic?.id!==item.id || trial?.token!==data.token) trial=undefined;
  else if (trial && Object.keys(axisNames).some(k=>scope[k]!==filters[k])) {
    if (target!=="simulator") trial=undefined;
    else trial={token:data.token,departments:trial.departments};
  }
  topic=item; scope=filters; search=examples; detail=result; tab=target;
  history.replaceState(null,"","#"+topic.id);
  for (const b of el("topics").children) b.setAttribute("aria-current",String(b.dataset.topic===topic.id));
  render();
}
async function load(result) {
  const next=result || await api();
  data=next;
  el("desk").hidden=el("stats").hidden=!data.ready;
  if (!data.ready) {
    el("source").textContent="";
    message(data.refreshRequired ? t("База знаний изменилась. Повтори анализ перед проверкой правил.","Knowledge changed. Analyze the archive again to review rules.") :
      t("Запусти анализ архива. Агент прочитает закрытые ECN и подготовит предложения.","Analyze the archive to generate suggestions from closed ECNs."));
    return;
  }
  stats();
  topic=data.topics.find(s=>s.id===location.hash.slice(1)) || data.topics.find(s=>s.id==="mro") || data.topics[0];
  topics();
  el("panel").hidden=true;
  await select(topic,scope);
  el("panel").hidden=false;
  const target=el("topics").querySelector('[aria-current="true"]');
  if (target) el("topics").scrollTop=target.offsetTop-el("topics").offsetTop-70;
}
function render() {
  const actions=group("buttons");
  const current=existing();
  const approved=current?.status==="approved";
  if (topic.mode==="review") {
    if (approved) actions.append(button(t("Отозвать","Revoke"),()=>edit("revoke"),"danger"));
    else if (detail.valid && current?.status!=="rejected") actions.append(button(t("Отклонить","Reject"),()=>edit("reject")));
    if (tab!=="simulator" && detail.single) actions.append(button(approved ? t("Изменить правило","Edit rule") : t("Проверить и утвердить","Review and approve"),()=>edit("approve"),"primary"));
  }
  const status=topic.mode==="review" ? (current?.status || (detail.single ? "pending":"manual")) : topic.mode;
  const title=group("",group("chips",node("span",topic.type,"eyebrow"),badge(status)),node("h2",topic.title[language]),
    node("small",t("Проверено · ","Verified · ")+fmt(detail.valid)+t("  /  Несколько условий · ","  /  Multiple conditions · ")+fmt(detail.valid-detail.single)+
      t("  /  Исключено · ","  /  Excluded · ")+fmt(detail.excluded)));
  el("heading").replaceChildren(group("line",title,actions));
  const box=el("scope");box.replaceChildren();
  for (const [key,title] of Object.entries(axisNames)) {
    const field=node("label",title), control=node("select");
    control.dataset.axis=key;
    const f=detail.facets[key];
    control.add(new Option(f.values.length ? t("Все","All")+" · "+fmt(f.total) : t("Нет данных","No data"),""));
    control.title=t("Заполнено в архиве · ","Recorded in the archive · ")+ratio(f.total-f.missing,f.total);
    for (const choice of f.values) control.add(new Option(choice.value+" · "+choice.count,choice.value));
    control.value=scope[key] || "";
    control.disabled=!f.values.length;
    control.onchange=()=>{
      const next={...scope};
      if (control.value) next[key]=control.value;else delete next[key];
      control.value=scope[key] || "";
      work(()=>select(topic,next));
    };
    field.append(control);box.append(field);
  }
  const reset=button(t("Сбросить","Reset"),()=>work(()=>select(topic)));
  reset.disabled=!Object.keys(scope).length;
  box.append(reset);
  el("tabs").replaceChildren(...Object.entries(tabs).map(([key,name])=>{
    const b=button(name,()=>{tab=key;render();});
    b.dataset.tab=key;b.setAttribute("aria-pressed",String(tab===key));
    return b;
  }));
  el("content").replaceChildren();
  ({route,simulator,history:statistics,matrix,people,examples,events})[tab]();
}
function section(title,caption) {
  const box=node("section");
  if (title) box.append(node("h3",title));
  if (caption) box.append(label(caption));
  el("content").append(box);
  return box;
}
function openExamples(filter) {
  return ()=>work(()=>select(topic,scope,{...sample(),filter},"examples"));
}
function route() {
  const top=detail.variants[0],current=existing();
  const head=section();
  if (detail.existing || current?.status==="approved") {
    head.append(node("h3",t("Действующая рекомендация","Active recommendation")),
      tags(detail.existing || current.departments,"good"),label(current?.reason || t("Сохраняется прежнее правило координатора.","The existing coordinator rule remains in effect."),"foot"));
  }
  if (top) {
    head.append(group("score",group("",node("strong",pc(top.count,detail.valid)),node("small",ratio(top.count,detail.valid)+" ECN")),
      group("",node("b",t("Самый частый маршрут в архиве","Most frequent archive route")),tags(top.departments))));
  } else head.append(label(t("Нет проверенных маршрутов для этой выборки.","No verified routes in this sample.")));
  if (topic.mode==="manual" || (!detail.single && topic.mode==="review")) head.append(label(
    t("Здесь требуется ручная проверка. Нет однозначных примеров для применения правила.","Manual review required. No unambiguous examples for a reusable rule."),"callout warn"));
  if (topic.mode==="review" && detail.single) head.append(label(
    t("Правило можно применить только к запросам без дополнительных условий. Таких примеров · ",
      "Only requests without additional conditions can use this rule. Eligible examples · ")+detail.single,"foot"));
  const links=group("buttons");
  if (top) links.append(button(testLabel,()=>openSimulator()));
  if (top && top.count<detail.valid) links.append(button(t("Другие маршруты","Other routes")+" · "+(detail.valid-top.count),openExamples("exceptions")));
  if (detail.excluded) links.append(button(t("Исключённые ECN","Excluded ECNs")+" · "+detail.excluded,openExamples("excluded")));
  if (detail.matrix.length) links.append(button("Δ DWKID-7206 · "+detail.matrixDifferences,()=>{tab="matrix";render();}));
  head.append(links);
  if (!top) return;
  const body=section(t("Участие отделов","Department participation"),
    t("Частота показывает прошлые решения. Обязательные отделы ты определяешь при утверждении.",
      "Frequency describes past decisions. You choose the required departments when confirming."));
  const list=group("entries");
  for (const d of detail.breakdown.filter(d=>d.count).sort((a,b)=>b.count-a.count)) {
    const full=d.count===detail.valid;
    const bar=node("progress",null,full ? "full" : "");
    bar.max=detail.valid;bar.value=d.count;bar.setAttribute("aria-label",d.name);
    list.append(group("entry",node("b",d.name),bar,node("span",fmt(d.count)+" · "+pc(d.count,detail.valid),"number"),
      node("span",full ? t("Во всех","Always") : t("Иногда","Sometimes"),"badge "+(full ? "approved" : ""))));
  }
  body.append(list);
}

function statistics() {
  const rows=section(t("По году ECN","By ECN year"),
    t("Для каждого года показан самый частый состав отделов и его доля.","Each year shows the most frequent combination and its share."));
  const list=group("variants");
  for (const {year,count,top} of detail.periods)
    list.append(group("record",group("",node("b",year+" · "+pc(top.count,count)),node("div",ratio(top.count,count),"muted")),tags(top.departments)));
  rows.append(list);
  const differences=section(t("Когда менялся состав отделов","When department participation differed"),
    t("Сравнение с остальными ECN по заполненным полям. Показаны различия от 20 процентных пунктов при наличии хотя бы 5 ECN с каждой стороны. Это повод проверить примеры.",
      "Comparison with other ECNs where this field is populated. Differences of at least 20 percentage points with at least 5 ECNs on each side flag cases worth reviewing."));
  if (!detail.variations.length) differences.append(label(t("Для этой выборки таких различий нет или данных мало.","No such differences or too few records in this sample."),"foot"));
  for (const v of detail.variations) {
    const filter=button(axisNames[v.axis]+" · "+v.value,()=>work(()=>select(topic,{...scope,[v.axis]:v.value})));
    differences.append(group("record",group("line",node("b",v.department),filter),
      label(pc(v.count,v.n)+" ("+ratio(v.count,v.n)+")  /  "+t("остальные","others")+" · "+pc(v.other,v.rest)+" ("+ratio(v.other,v.rest)+")")));
  }
  const coverage=section(t("Полнота данных","Data coverage"),t("Для каждого поля показана доля доступных значений с учётом остальных фильтров. Группа определяется по Item Description. В фильтр материала входят отдельные номера с цифрами.",
    "Coverage for each field reflects the other filters. Family is inferred from Item Description. The item filter includes individual codes with digits."));
  for (const [key,title] of Object.entries(axisNames)) {
    const f=detail.facets[key];
    coverage.append(group("line",node("b",title),node("span",ratio(f.total-f.missing,f.total)+" · "+pc(f.total-f.missing,f.total),"muted")));
  }
  const all=section(t("Все варианты маршрута","All route variants")+" · "+detail.variants.length);
  const variants=group("variants");
  for (const v of detail.variants)
    variants.append(group("record",node("b",v.count+" · "+pc(v.count,detail.valid)),tags(v.departments)));
  all.append(variants);
}
function matrix() {
  const box=section("DWKID-7206 · Pre-Approval",t("Для сверки выбраны возможные строки матрицы. Уточни тип изделия и применимость строки. Production или Operations учитываются как альтернативы.",
    "These are possible matrix rows. Verify the product type and which row applies. Production and Operations are alternatives."));
  if (!detail.matrix.length) {
    box.append(label(t("Прямое соответствие строке не установлено. Открой примеры и проверь процедуру вручную.",
      "No direct row match. Review the examples and check the procedure manually."),"callout"));
    return;
  }
  const winner=detail.variants[0];
  if (winner) box.append(label(t("Сравнение с самым частым маршрутом","Compared with the most frequent route"),"foot"),tags(winner.departments));
  for (const m of detail.matrix) {
    const card=group("record",node("b","№ "+m.line+" · "+m.title),tags(m.departments));
    if (winner) {
      if (m.missing.length) card.append(label(t("Отсутствуют в частом маршруте","Missing from frequent route")),tags(m.missing,"warning"));
      if (m.extra.length) card.append(label(t("Добавлены в частом маршруте","Additional in frequent route")),tags(m.extra,"warning"));
      if (!m.missing.length && !m.extra.length) card.append(label(t("Состав совпадает","Departments match")));
    }
    box.append(card);
  }
  if (detail.matrixDifferences) box.append(button(t("Расхождения с одной или несколькими строками","Differences from one or more rows")+" · "+detail.matrixDifferences,openExamples("matrix")));
}
function people() {
  const box=section(t("Согласующие по истории","Historical approvers"),
    t("Учитываются только подтверждённые решения с адресом из последнего справочника отдела в ECF. Сотрудника для новой ECN ты выбираешь сам.",
      "Only approved decisions with addresses in the latest ECF department directory appear here. You choose the person for each new ECN."));
  if (!detail.hasDirectory) box.append(label(t("Справочник ECF недоступен или поиск контактов отключён.","The ECF directory is unavailable or contact matching is disabled."),"callout warn"));
  for (const d of detail.breakdown.filter(d=>d.count)) {
    const card=group("record",group("line",node("b",d.name),node("small",d.count+" ECN")));
    for (const p of d.people) card.append(group("line",group("",node("b",p.name),label((p.email===p.name ? "" : p.email+" · ")+"ECN "+p.latest)),
      node("span",ratio(p.count,d.count)+" · "+pc(p.count,d.count),"chip good")));
    if (d.unresolved) card.append(label(t("Нет однозначного совпадения · ","Unmatched or ambiguous · ")+d.unresolved));
    box.append(card);
  }
}
function examples() {
  const box=section(t("Архивные ECN","Archive ECNs")+" · "+fmt(detail.total),t("Поиск меняет список примеров. Частоты и область действия правила остаются прежними.",
    "Search filters these examples only. Route statistics and rule scope stay the same."));
  const query=node("input");query.type="search";query.maxLength=200;query.value=search.query;
  query.placeholder=t("Номер ECN, описание, заказчик…","ECN number, description, customer…");query.setAttribute("aria-label",query.placeholder);
  const filter=options(node("select"),{"":t("Все примеры","All examples"),single:t("Без дополнительных условий","Single requests"),
    exceptions:t("Другой маршрут","Other routes"),excluded:t("Исключённые записи","Excluded records"),matrix:t("Расхождения с матрицей","Matrix differences")},t("Вид примеров","Example type"));
  filter.value=search.filter;
  const run=()=>work(()=>select(topic,scope,{page:0,query:query.value,filter:filter.value}));
  const controls=group("",query,filter,button(t("Найти","Search"),run));controls.id="example-tools";
  filter.onchange=run;query.onkeydown=e=>{if (e.key==="Enter") run();};
  box.append(controls);
  for (const r of detail.examples) {
    const name=node(r.link ? "a":"b","ECN "+r.number+(r.link ? " ↗" : ""));
    if (r.link) {name.href=r.link;name.target="_blank";name.rel="noopener noreferrer";}
    const meta=[r.completed,r.site,r.customer,r.item,r.itemDescription].filter(Boolean).join(" · ");
    const signals=[];
    if (r.reason) signals.push(r.reason==="duplicates" ? t("Повтор номера","Duplicate number") : t("Неполное согласование","Incomplete approval"));
    if (r.mixed) signals.push(t("Доп. условия","Additional conditions"));
    if (r.different) signals.push(t("Другой маршрут","Other route"));
    if (r.matrixDiff) signals.push("Δ DWKID");
    const card=group("record",group("line",name,tags(signals,"warning")),label(meta),node("p",r.description));
    if (r.route.length) card.append(tags(r.route));
    box.append(card);
  }
  if (!detail.total) box.append(label(t("Примеров по этому запросу нет.","No examples match your search."),"empty"));
  if (detail.total>detail.size) {
    const move=delta=>()=>work(async()=>{
      await select(topic,scope,{...search,page:detail.page+delta});
      el("tabs").scrollIntoView({block:"nearest"});
    });
    const prev=button(t("Назад","Previous"),move(-1)), next=button(t("Далее","Next"),move(1));
    prev.disabled=!detail.page;next.disabled=(detail.page+1)*detail.size>=detail.total;
    box.append(group("line",prev,node("b",ratio(detail.page+1,Math.ceil(detail.total/detail.size))),next));
  }
}
function events() {
  const box=section(t("Решения по теме","Topic decisions"),t("Выбери сохранённое условие, чтобы изменить состав отделов или отозвать рекомендацию.",
    "Choose a saved scope to edit the departments or revoke a recommendation."));
  if (!detail.history.length) box.append(label(t("Здесь ещё нет решений по этой теме.","No decisions recorded here for this topic."),"empty"));
  for (const e of detail.history) {
    const card=group("record",group("line",group("chips",badge(e.status),node("b","v"+e.version+" · "+scopeText(e.scope))),node("small",date(e.at))),
      node("p",e.reason),tags(e.departments),label("ECN Archive v"+e.sourceVersion+" · "+e.count+" ECN"));
    if (detail.decisions.some(d=>d.version===e.version) && !isSame(e)) card.append(button(t("Открыть выборку","Open scope"),()=>work(()=>select(topic,e.scope,sample(),"route"))));
    box.append(card);
  }
}
const testLabel=t("Проверить правило на архиве","Test rule against archive");
const reasons={
  mixed:t("Несколько условий","Mixed requests"),manual:t("Ручной разбор","Manual review"),
  additional:t("Дополнительная работа","Additional tasks"),conflict:t("Пересечение правил","Overlapping rules"),
  narrower:t("Более узкое правило","More specific rule"),
};
const outcomes={differences:t("Все расхождения","All differences"),missed:t("Пропущены отделы","Missing departments"),
  extra:t("Лишние отделы","Extra departments"),matched:t("Совпадения","Matches"),all:t("Все примеры","All examples")};
function departmentChoices(id,initial) {
  const choices=group("department-choices");choices.id=id;
  for (const d of detail.breakdown) {
    const field=node("label"),input=node("input");
    input.type="checkbox";input.checked=initial.includes(d.name);input.value=d.name;
    field.append(input,node("span",d.name));choices.append(field);
  }
  return choices;
}
function openSimulator(draft) {
  if (draft) trial=draft;
  tab="simulator";
  render();
  if (trial.departments.length) runTrial();
  el("tabs").scrollIntoView({block:"nearest"});
}
function simulator() {
  const current=existing(),routes=detail.singleRoutes.length ? detail.singleRoutes : detail.variants;
  const leading=routes[0]?.count!==routes[1]?.count ? routes[0]?.departments : [];
  const initial=detail.existing || (current?.status==="approved" ? current.departments : leading);
  trial ??={token:data.token,departments:initial};
  trial.sample ??=topic.mode==="manual" || !detail.single ? "all":"eligible";
  const controls=section(t("Симулятор согласования","Approval Simulator"),
    t("Выбери отделы для сравнения с архивными Pre-Approval. Проверка не меняет правила и не отправляет ECN.",
      "Choose departments to compare with archived Pre-Approvals. Testing never changes rules or sends an ECN."));
  const choices=departmentChoices("simulate-choices",trial.departments);
  const selection=options(node("select"),{eligible:t("Подходящие под правило","Eligible cases"),
    single:t("Без смешанных запросов","Single-topic requests"),
    all:t("Все проверенные по фильтрам","All verified in scope")},t("Выборка для сравнения","Comparison sample"));
  selection.id="simulate-sample";selection.value=trial.sample;
  const run=button(testLabel,()=>runTrial(),"primary");run.id="simulate-run";run.disabled=!trial.departments.length;
  const result=node("section");result.id="simulation";result.setAttribute("aria-live","polite");
  controls.append(choices,group("line",selection,run));
  el("content").append(result);
  choices.onchange=selection.onchange=()=>{
    trial.departments=[...choices.querySelectorAll("input:checked")].map(c=>c.value);
    trial.sample=selection.value;
    trial.result=null;result.replaceChildren();
    run.disabled=!trial.departments.length;
  };
  if (trial.result) showTrial(trial.result);
}
function runTrial(options={}) {
  return work(async()=>{
    trial.result=await api("/simulate",{token:trial.token,id:topic.id,scope,departments:trial.departments,
      sample:trial.sample,...options});
    showTrial(trial.result);
    el(options.filter ? "trial-examples":"simulation").scrollIntoView({block:"nearest"});
  },t("Сравниваю маршрут с архивом…","Comparing the route with archived ECNs…"));
}
const yearLabel=value=>value==="unknown" ? t("Год неизвестен","Unknown year") : value;
function showTrial(result) {
  const {summary:s,years,benchmark,proposal,exceptions}=result;
  const container=el("simulation");
  const scopeInfo=t("Подходит под правило · ","Eligible · ")+ratio(result.eligible,result.valid)+
    t("  /  Неполные или повторы · ","  /  Incomplete or duplicate · ")+result.excluded;
  const header=group("line",node("h3",t("Сравнение с архивом","Archive comparison")),node("small","ECN Archive · v"+result.version));
  if (topic.mode==="review" && detail.single) {
    const review=button(t("Перейти к утверждению","Review for approval"),()=>edit("approve",trial));
    review.id="simulate-edit";
    header.append(review);
  }
  container.replaceChildren(header,tags(proposal,"good"),label(scopeInfo,"foot"));
  const warnings=Object.entries(exceptions).filter(([,n])=>n).map(([key,n])=>reasons[key]+" · "+n);
  if (warnings.length) container.append(tags(warnings,"warning"));
  const explanation={
    all:t("Ниже учтены все проверенные ECN по фильтрам, включая запросы, к которым правило не применяется.",
      "Results below include all verified ECNs in scope, even those the rule would skip."),
    single:t("Из проверенных ECN исключены только смешанные запросы. Так можно повторить исходное сравнение без проверки приоритета правил.",
      "Only mixed requests are excluded from verified cases. This reproduces the original comparison without rule priority checks."),
    eligible:t("Применимость оценена по полям заявки и текущим правилам. Исходные обсуждения и назначения не восстанавливаются.",
      "Eligibility uses request fields and current rules. Original conversations and assignments cannot be reconstructed."),
  };
  container.append(label(explanation[result.sample],"foot"));
  if (topic.mode==="review" && result.single>result.eligible) {
    const matches=singleMatches(proposal);
    container.append(label(t(
      "Окно утверждения показывает "+ratio(matches,result.single)+" совпадений по заявкам с одной темой. Под правило подходит "+fmt(result.eligible)+" ECN. При проверке применимости исключаются заявки с дополнительными заданиями, более узкими или пересекающимися правилами.",
      "The approval dialog shows "+ratio(matches,result.single)+" matches among all single-topic requests. Only "+fmt(result.eligible)+" ECNs are eligible after excluding additional tasks, more specific rules or overlapping rules."),"callout warn"));
  }
  if (!s.count) {
    container.append(label(t("Подходящих примеров нет. Выбери все проверенные ECN или измени фильтры.",
      "No qualifying examples. Try all verified ECNs or change the scope."),"callout warn"));
    return;
  }
  container.append(group("simulation-counts",
    metric(pc(s.matched,s.count),t("Совпали отделы","Exact matches"),ratio(s.matched,s.count)+" ECN"),
    metric(s.missed,t("С пропусками","With omissions"),pc(s.missed,s.count)+" ECN"),
    metric(s.extra,t("С лишними","With extras"),pc(s.extra,s.count)+" ECN")),
    label(t("Один ECN может содержать оба вида расхождений. Совпадение с архивом не гарантирует правильность маршрута.",
      "One ECN may have both kinds of differences. Archive agreement does not guarantee a correct route."),"foot"));
  if (s.departments.length) {
    const errors=group("simulation-errors");
    for (const [key,title] of [["missed",t("В архиве участвовали","Missing from proposal")],["extra",t("Лишние в предложении","Extra in proposal")]]) {
      const entries=s.departments.filter(d=>d[key]).sort((a,b)=>b[key]-a[key]).map(d=>d.name+" · "+d[key]);
      if (entries.length) errors.append(group("",node("b",title),tags(entries,key==="missed" ? "warning" : "")));
    }
    container.append(errors);
  }
  const table=node("table",null,"simulation-years");
  table.append(node("caption",t("Совпадения по году ECN","Agreement by ECN year")));
  const headings=table.createTHead().insertRow();
  for (const col of [t("Год","Year"),t("Совпали","Matched"),t("Доля","Share"),t("Пропуски","Missed"),t("Лишние","Extra")])
    headings.append(node("th",col));
  const rows=table.createTBody();
  for (const y of years) {
    const row=rows.insertRow();
    row.append(node("th",yearLabel(y.year)),node("td",ratio(y.matched,y.count)),node("td",pc(y.matched,y.count)),
      node("td",y.missed),node("td",y.extra));
  }
  container.append(table);
  if (benchmark) {
    const {year,older,latest,departments,matched,frequency}=benchmark;
    const card=group("simulation-reference",node("b",t("Отдельная проверка по прошлым годам","Prior-year comparison")));
    if (departments) {
      card.append(label(t("Самый частый маршрут до "+year+" года","Most frequent route before "+year)+" · "+ratio(frequency,older)),tags(departments));
    } else card.append(label(older ? t("За прошлые годы несколько маршрутов одинаково часты.","Several prior routes are tied.") :
      t("Нет примеров за предыдущие годы.","No examples in previous years.")));
    if (!latest) card.append(label(t("За "+year+" год нет примеров в этой выборке.","No cases in this sample for "+year+".")));
    if (matched!==null) card.append(node("b",t("Совпадения в ","Matches in ")+year+" · "+ratio(matched,latest)+" ECN ("+pc(matched,latest)+")"));
    container.append(card);
  }
  container.append(simulationExamples(result));
}
function simulationExamples(result) {
  const {years,filter,year,page,size,total}=result;
  const box=group("");box.id="trial-examples";
  const type=options(node("select"),outcomes,t("Результат проверки","Outcome"));
  const period=options(node("select"),{"":t("Все годы","All years")},t("Год ECN","ECN year"));
  for (const y of years) period.add(new Option(yearLabel(y.year),y.year));
  period.value=year;type.value=filter;
  const loadPage=page=>runTrial({page,filter:type.value,year:period.value});
  period.onchange=type.onchange=()=>loadPage(0);
  box.append(group("line",node("h3",t("Примеры","Examples")+" · "+total),group("buttons",type,period)));
  for (const row of result.examples) {
    const link=node(row.link ? "a":"b","ECN "+row.number+(row.link ? " ↗" : ""));
    if (row.link) {link.href=row.link;link.rel="noopener noreferrer";link.target="_blank";}
    const card=group("record",group("line",link,node("small",reasons[row.exception] || "")),node("p",row.description),
      group("chips",node("small",t("В архиве","Archived")),tags(row.route)));
    if (row.missed.length) card.append(group("chips",node("small",t("Пропущены","Missed")),tags(row.missed,"warning")));
    if (row.extra.length) card.append(group("chips",node("small",t("Лишние","Extra")),tags(row.extra)));
    box.append(card);
  }
  if (!total) box.append(label(t("Для выбранного результата и года примеров нет.","No cases for this outcome and year."),"foot"));
  if (total>size) {
    const prev=button(t("Назад","Previous"),()=>loadPage(page-1)),next=button(t("Далее","Next"),()=>loadPage(page+1));
    prev.disabled=!page;next.disabled=(page+1)*size>=total;
    box.append(group("line",prev,node("b",ratio(page+1,Math.ceil(total/size))),next));
  }
  return box;
}
function singleMatches(selected) {
  return detail.singleRoutes.find(v=>v.departments.join("|")===selected.join("|"))?.count || 0;
}
function edit(mode,draft) {
  action=mode;
  const current=existing();
  const names={approve:t("Утвердить рекомендацию","Approve recommendation"),revoke:t("Отозвать правило","Revoke rule"),reject:t("Отклонить предложение","Reject proposal")};
  el("decision-title").textContent=names[mode];
  el("submit").textContent=names[mode];
  el("reason").value=draft?.reason ?? (mode==="approve" && current?.status==="approved" ? current.reason : "");
  el("error").textContent="";
  const box=el("decision-body");
  box.replaceChildren(node("b",topic.type+" · "+topic.title[language]),label(scopeText(scope)));
  if (mode==="approve") {
    const common=detail.singleRoutes[0];
    const initial=draft?.departments ?? (current?.status==="approved" ? current.departments :
      (common.count*2<=detail.single ? [] : common.departments));
    box.append(label(t("Выбери обязательные отделы для рекомендаций по запросам без дополнительных условий. Более узкое правило имеет приоритет.",
      "Choose required departments for suggestions on single requests. A more specific rule takes priority.")));
    const choices=departmentChoices("choices",initial);
    const test=button(testLabel,()=>{
      if (busy) return;
      const departments=selection(),reason=el("reason").value;
      el("decision").close();
      openSimulator({token:data.token,departments,reason});
    });
    test.id="simulate-draft";
    const evidence=group(""), note=group("");
    function update() {
      const selected=selection();
      test.disabled=!selected.length;
      const matched=singleMatches(selected);
      evidence.replaceChildren(label(t("Точное совпадение в простых запросах · ","Exact matches among single requests · ")+ratio(matched,detail.single),
        matched && matched>detail.single/2 ? "callout":"callout warn"));
      note.replaceChildren();
      for (const m of detail.matrix) {
        const missing=m.departments.filter((_,i)=>!m.alternatives[i].some(d=>selected.includes(d)));
        const extra=selected.filter(d=>!m.alternatives.some(names=>names.includes(d)));
        if (missing.length || extra.length) note.append(label(["DWKID-7206 № "+m.line,
          missing.length ? t("не включены ","missing ")+missing.join(", ") : "",
          extra.length ? t("добавлены ","additional ")+extra.join(", ") : ""].filter(Boolean).join(" · "),"foot"));
      }
      if (note.childElementCount) {
        const field=node("label"),check=node("input");check.type="checkbox";check.required=true;check.id="ack";
        field.append(check,node("span",t("Я проверил отличия от матрицы","I reviewed the differences from the matrix")));note.append(field);
      }
    }
    choices.onchange=update;
    box.append(choices,test,evidence,note);
    update();
  }
  box.append(label(t("Решение сохранится в MongoDB. Отправка ECN и выбор сотрудников остаются за тобой.",
    "This saves a decision in MongoDB. You still choose approvers and confirm dispatch."),"foot"));
  el("decision").showModal();
}
function selection() { return [...document.querySelectorAll("#choices input:checked")].map(input=>input.value); }
el("editor").onsubmit=e=>{
  e.preventDefault();
  const reason=el("reason").value.trim();
  if (!reason || (action==="approve" && !selection().length)) {
    el("error").textContent=t("Укажи причину и выбери хотя бы один отдел для утверждения.","Give a reason and choose at least one department to approve.");
    return;
  }
  work(async()=>{
    const result=await api("/decide",{token:data.token,id:topic.id,scope,action,confirmed:true,reason,departments:selection(),matrixAcknowledged:!!el("ack")?.checked});
    el("decision").close();
    tab="route";
    await load(result.overview);
    message(t("Решение сохранено · ","Decision saved · ")+states[result.event.status]+" · v"+result.event.version);
  });
};
el("decision").oncancel=e=>{if (busy) e.preventDefault();};
el("close").onclick=el("cancel").onclick=()=>{if (!busy) el("decision").close();};
el("scan").onclick=()=>work(async()=>{
  scope={};
  await load(await api("/scan",{token:data.token}));
  message(t("Анализ завершён. Проверь предложения и отметки пересмотра.","Analysis complete. Check the suggestions and any rules marked for review."));
},t("Читаю ECN Archive и сверяю решения с матрицей…","Reading ECN Archive and checking approvals against the matrix…"));
el("find").oninput=el("state").onchange=el("sort").onchange=()=>{if (data?.ready) topics();};
el("refresh").onclick=()=>work(()=>load(),t("Загружаю данные…","Loading data…"));
el("refresh").click();
