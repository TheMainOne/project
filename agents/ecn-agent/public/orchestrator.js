import {locale,t,manualMode} from "./i18n.js";
import {guidancePanel} from "./guidance.js";

const endpoint="/api/jarvis/orchestrator";
const el=id=>document.getElementById(id);
const rows=el("rows"), report=el("report"), search=el("search");
const params=new URLSearchParams(location.search);
let selected=params.get("rowId") || params.get("row"), selectedId, filter="all";
let data,shown,offline=false,loading=false,running=false;
const labels={
  title:t("Оркестратор 2.0","Orchestrator 2.0"),sheet:t("Лист ECN","ECN sheet"),
  approvals:t("Согласования","Approvals"),control:t("Управление","Control Panel"),
  heading:t("Очередь ECN","ECN queue"),refresh:t("Обновить","Refresh"),
  reset:t("Сбросить","Reset"),snapshot:t("Загрузка…","Loading…"),
  scope:t("Проверка маршрута без отправки и записи в Smartsheet.","Route checks do not send messages or write to Smartsheet."),
};
const states={
  RUNNING:t("В работе","Running"),QUEUED:t("В очереди","Queued"),
  WAITING:t("Ожидание","Waiting"),HUMAN_REVIEW:t("Нужна проверка","Needs review"),
  BLOCKED:t("Заблокировано","Blocked"),READY:t("Маршрут готов","Route ready"),
  VERIFIED:t("Проверено","Verified"),STALE:t("Устарело","Outdated"),
  PASS:t("Пройдено","Passed"),SKIPPED:t("Пропущено","Skipped"),REVISE:t("На доработке","Needs revision"),
};
const groups=[
  ["all",t("Все ECN","All ECNs")],["RUNNING",t("В работе","In progress"),["QUEUED","RUNNING","REVISE"]],
  ["WAITING",states.WAITING],["HUMAN_REVIEW",t("Требуют внимания","Need attention"),["BLOCKED","HUMAN_REVIEW"]],
  ["READY",t("Готовы","Ready")],["VERIFIED",states.VERIFIED],["STALE",states.STALE],
];

document.title="JARVIS · "+labels.title;
for (const [id,label] of Object.entries(labels)) el(id).textContent=label;
search.placeholder=t("ECN, площадка, описание или email","ECN, site, description or email");
search.setAttribute("aria-label",search.placeholder);
el("metrics").setAttribute("aria-label",t("Фильтр по состоянию","Filter by status"));

function node(tag,text,css) {
  const n=document.createElement(tag);
  if (text!=null) n.textContent=text;
  if (css) n.className=css;
  return n;
}
function button(label,fn,css) {
  const b=node("button",label,css);
  b.type="button";
  b.onclick=fn;
  return b;
}
function line(...items) {
  const n=node("div",null,"queue-heading");
  n.append(...items);
  return n;
}
function link(label,path) {
  const a=node("a",label);
  a.href=path;
  return a;
}
const dateFormat=new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"short"});
const when=value=>Number.isFinite(Date.parse(value)) ? dateFormat.format(new Date(value)) : "";
const title=item=>item.number ? "ECN "+item.number : t("ECN без номера","Unnumbered ECN");
function tag(state) {
  const n=node("span",states[state] || state,"tag");
  n.dataset.state=state;
  return n;
}
function progress(item) {
  const bar=node("progress");
  bar.max=100;
  bar.value=Number(item.progress) || 0;
  bar.setAttribute("aria-label",title(item));
  const meter=node("span",null,"meter");
  meter.append(bar,node("span",Math.round(bar.value)+"%"));
  return meter;
}
function select(item) {
  selected=item ? String(item.rowId) : null;
  selectedId=item?.id;
  history.replaceState(null,"",location.pathname+(selected ? "?"+new URLSearchParams({rowId:selected}) : ""));
  el("notice").textContent="";
}
function setFilter(key) {
  filter=key;
  select(null);
  render();
}
for (const [key,label] of groups) {
  const b=button("",()=>setFilter(key));
  b.dataset.state=key;
  b.append(node("strong"),node("span",label));
  el("metrics").append(b);
}
search.oninput=()=>setFilter(filter);
el("reset").onclick=()=>{search.value="";setFilter("all");};

function queueItem(item,current) {
  const b=button("",()=>{
    select(item);
    rows.querySelector("[aria-current=true]")?.removeAttribute("aria-current");
    b.setAttribute("aria-current","true");
    showDetail(item);
    if (matchMedia("(max-width: 810px)").matches) el("detail").focus();
  },"task-button");
  if (item===current) b.setAttribute("aria-current","true");
  b.dataset.state=item.state;
  const top=node("span",null,"queue-heading");
  top.append(node("strong",title(item)),tag(item.state));
  b.append(top);
  if (item.description) b.append(node("span",item.description,"preview"));
  b.append(node("small",[item.site,item.current].filter(Boolean).join(" · ")),progress(item));
  return b;
}

function render() {
  if (!data) return;
  const q=search.value.trim().toLowerCase();
  const found=data.items.filter(i=>!q || [i.number,i.site,i.status,i.current,i.description,i.reason,
    ...(i.choices || []).flatMap(c=>[c.department,c.email])].join(" ").toLowerCase().includes(q));
  let visible=found;
  groups.forEach(([key,,included=[key]],index)=>{
    const b=el("metrics").children[index];
    const items=key==="all" ? found : found.filter(i=>included.includes(i.state));
    b.firstChild.textContent=items.length;
    b.setAttribute("aria-pressed",String(filter===key));
    if (filter===key) visible=items;
  });
  const current=selected ? visible.find(i=>String(i.rowId)===selected && i.id===selectedId) ||
    visible.find(i=>String(i.rowId)===selected) : visible[0];
  const focused=rows.contains(document.activeElement);
  rows.replaceChildren(...visible.map(i=>queueItem(i,current)));
  el("count").textContent=t("Показано ","Showing ")+visible.length+t(" из "," of ")+data.items.length;
  const active=rows.querySelector("[aria-current=true]");
  if (active) {
    if (focused) active.focus({preventScroll:true});
    const box=active.getBoundingClientRect(),frame=rows.getBoundingClientRect();
    if (box.top<frame.top || box.bottom>frame.bottom) rows.scrollTop+=box.top-frame.top-4;
  }
  showDetail(current);
}

function route(item) {
  const section=node("section",null,"section");
  section.append(node("h3",t("Предложенный маршрут","Proposed route")));
  const people=node("dl",null,"route");
  for (const person of item.choices || []) {
    people.append(node("dt",person.department),node("dd",person.email || t("Уточни исполнителя","Select an approver")));
  }
  if (people.children.length) section.append(people);
  else section.append(node("p",t("Пока нет предложенных согласующих.","No suggested approvers yet."),"muted"));
  if (item.comparison) {
    const {matched,added,removed}=item.comparison;
    const comparison=node("div",null,"comparison");
    comparison.dataset.state=matched ? "PASS" : "HUMAN_REVIEW";
    comparison.append(node("strong",matched ?
      t("Маршрут совпал с назначениями в Smartsheet.","The route matches the Smartsheet assignments.") :
      t("Маршрут отличается от назначений в Smartsheet.","The route differs from the Smartsheet assignments.")));
    if (added?.length) comparison.append(node("p",t("Добавлены в Smartsheet · ","Added in Smartsheet · ")+added.join(", ")));
    if (removed?.length) comparison.append(node("p",t("Только в предложении · ","Only in the proposal · ")+removed.join(", ")));
    section.append(comparison);
  }
  return section;
}

function timeline(steps) {
  const section=node("section",null,"section");
  section.append(node("h3",t("Этапы проверки","Workflow steps")));
  const list=node("ol",null,"steps");
  for (const [index,step] of steps.entries()) {
    const li=node("li");
    li.dataset.state=step.state;
    const marker=node("span",step.state==="PASS" ? "✓" : index+1,"marker");
    marker.setAttribute("aria-hidden","true");
    const content=node("div",null,"step");
    content.append(line(node("h4",step.label),tag(step.state)));
    if (step.summary) content.append(node("p",step.summary,"text"));
    const foot=node("div",null,"step-meta");
    if (step.attempts) foot.append(node("small",t("Попыток · ","Attempts · ")+step.attempts));
    if (step.at) foot.append(node("time",when(step.at)));
    if (foot.children.length) content.append(foot);
    if (step.evidence?.length) {
      const refs=node("details");
      refs.dataset.key="step-"+step.id;
      const evidence=node("ul");
      for (const quote of step.evidence) evidence.append(node("li",quote,"text"));
      refs.append(node("summary",t("Основания","Evidence")+" · "+step.evidence.length),evidence);
      content.append(refs);
    }
    li.append(marker,content);
    list.append(li);
  }
  section.append(list);
  return section;
}

function historyPanel(events) {
  const details=node("details",null,"section");
  details.dataset.key="history";
  details.append(node("summary",t("Журнал решений","Decision log")+" · "+events.length));
  const entries=node("ol",null,"events");
  for (const event of [...events].reverse()) {
    const entry=node("li");
    entry.append(line(node("strong",event.label),tag(event.state)),node("time",when(event.at)));
    if (event.message) entry.append(node("p",event.message,"text"));
    entries.append(entry);
  }
  details.append(entries);
  return details;
}

function allowRun(item) {
  return data.enabled && data.mode!=="disabled" && !data.paused && !data.warning && !offline && !item.runPending &&
    !["RUNNING","VERIFIED","STALE"].includes(item.state) && !!item.version;
}
function showDetail(item) {
  shown=item;
  const same=item && report.dataset.id===String(item.id);
  const expanded=same ? [...report.querySelectorAll("details[data-key][open]")].map(d=>d.dataset.key) : [];
  const previous=same ? report.querySelector(".guidance") : null;
  report.replaceChildren();
  report.dataset.id=item ? String(item.id) : "";
  if (!item) {
    const emptyMessage=selected ? t("Для этой ECN нет проверки в списке.","No check for this ECN in the list.") :
      data.items.length ? t("Нет результатов. Сбрось фильтры.","No matches. Try clearing the filters.") :
        t("В очереди пока нет заявок.","The queue is empty.");
    const h=node("h2",emptyMessage);h.id="subject";report.append(h);
    if (selected) report.append(link(t("Открыть ECN","View ECN"),"/?row="+encodeURIComponent(selected)));
    return;
  }
  const back=button(t("↑ К очереди","↑ Back to queue"),()=>rows.querySelector("[aria-current=true]")?.focus(),"back");
  const h=node("h2",title(item));h.id="subject";
  report.append(back,line(h,tag(item.state)));
  report.append(node("p",[item.site,item.status,when(item.updatedAt)].filter(Boolean).join(" · "),"muted"));
  if (item.description) report.append(node("p",item.description,"text"));
  const current=node("div",null,"current");
  current.dataset.state=item.state;
  current.append(node("strong",item.current || states[item.state]),progress(item));
  if (item.reason) current.append(node("p",item.reason,"text"));
  else if (item.runPending) current.append(node("p",t("Запрос принят и ожидает запуска.","The requested check is queued.")));
  else if (item.state==="QUEUED" && (data.mode==="manual" || data.manualOnly) && !item.runPending)
    current.append(node("p",t("Запусти проверку маршрута для этой ECN.","Run a route check for this ECN.")));
  report.append(current);
  const actions=node("div",null,"buttons");
  const run=button(item.steps?.some(s=>s.attempts>0) ? t("Проверить снова","Run again") : t("Запустить проверку","Run check"),
    ()=>runCheck(item),"primary");
  run.id="run";
  if (item.runPending) run.textContent=states.QUEUED;
  else if (item.state==="RUNNING") run.textContent=t("Идёт проверка…","Checking…");
  run.disabled=running || !allowRun(item);
  const row=encodeURIComponent(item.rowId);
  if (!["VERIFIED","STALE"].includes(item.state)) actions.append(run);
  actions.append(link(t("Открыть ECN","View ECN"),"/?row="+row));
  if (!["VERIFIED","STALE"].includes(item.state) && item.number)
    actions.append(link(t("Перейти к согласованиям","Review approvals"),"/approvals?row="+row));
  report.append(actions);
  if (!["VERIFIED","STALE"].includes(item.state) && item.steps?.some(s=>s.id==="attachments" && s.needsReview)) {
    const files=node("div",null,"file-review");
    files.append(node("p",t("Проверь файлы, на которые ссылается ECN. Их можно выбрать в ИИ-разборе.",
      "Check the files referenced by this ECN. You can select them in AI Review.")));
    const links=node("div",null,"buttons");
    links.append(link(t("Открыть вложения","View attachments"),"/?row="+row+"&tab=attachments"),
      link(t("Открыть ИИ-разбор","Open AI Review"),"/?row="+row+"&tab=ai"));
    files.append(links);
    report.append(files);
  }
  if (item.choices?.length || item.comparison || ["READY","HUMAN_REVIEW","VERIFIED"].includes(item.state))
    report.append(route(item));
  if (item.number && !["VERIFIED","STALE"].includes(item.state))
    report.append(guidancePanel(item.rowId,item.number,{previous,version:item.version}));
  if (item.steps?.length) report.append(timeline(item.steps));
  if (item.history?.length) report.append(historyPanel(item.history));
  for (const detail of report.querySelectorAll("details[data-key]")) detail.open=expanded.includes(detail.dataset.key);
}

function availability() {
  el("refresh").disabled=running || loading;
  const run=el("run");
  if (run) run.disabled=running || loading || !allowRun(shown);
}
async function runCheck(item) {
  if (running || loading || !allowRun(item)) return;
  running=true;
  availability();
  el("notice").textContent=t("Передаём запрос…","Requesting a check…");
  try {
    const r=await fetch(endpoint+"/run",{method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},
      body:JSON.stringify({rowId:item.rowId,version:item.version}),signal:AbortSignal.timeout(30000)});
    const result=await r.json();
    if (r.status===409) {
      el("notice").textContent=t("Версия ECN изменилась. Сверь обновлённые данные.","The ECN changed. Review the latest version.");
    } else if (r.ok && result.ok) {
      search.value="";
      filter="all";
      select(item);
      el("notice").textContent=t("Запрос на проверку принят.","Check requested.");
    } else {
      el("notice").textContent=result.error || t("Проверка не запущена.","Check could not start.");
    }
  } catch {
    el("notice").textContent=t("Не удалось подтвердить запуск. Сверь журнал перед повторной попыткой.",
      "Could not confirm the request. Check the log before trying again.");
  } finally {
    running=false;
    await refresh();
  }
}
async function refresh() {
  if (loading || running) return;
  loading=true;
  availability();
  try {
    const response=await fetch(endpoint,{cache:"no-store",signal:AbortSignal.timeout(30000)});
    const next=response.ok ? await response.json() : null;
    if ([403,404].includes(response.status) || next?.enabled===false || next?.mode==="disabled") {
      el("dashboard").hidden=true;
      el("snapshot").textContent=t("Оркестратор отключён. Проверь настройки в панели управления.",
        "Orchestrator is disabled. Check the Control Panel.");
      el("feedback").textContent="";
      el("notice").textContent="";
      rows.replaceChildren();
      report.replaceChildren();
      shown=null;
      data=null;
      return;
    }
    if (!Array.isArray(next?.items)) throw new Error();
    const changed=offline || next.mode!==data?.mode || next.manualOnly!==data?.manualOnly || JSON.stringify(next.items)!==JSON.stringify(data?.items);
    data=next;
    offline=false;
    el("refresh").textContent=data.manualOnly ? manualMode.sync : labels.refresh;
    el("dashboard").hidden=false;
    el("snapshot").replaceChildren(
      node("span",data.paused ? t("Приостановлено","Paused") : data.running ? t("Идёт проверка","Checking") :
        t("Нет активной проверки","Idle")),
      node("span",data.storage==="mongo" ? "MongoDB" : t("Локальное хранение","Local storage")),
      node("span",data.filesEnabled ? t("ИИ и разбор файлов","AI and file analysis") :
        data.aiEnabled ? t("ИИ-проверка включена","AI routing enabled") : t("Без новых запросов к ИИ","No new model calls")),
      node("span",data.lastSyncAt ? t("Снимок от ","Snapshot from ")+when(data.lastSyncAt) :
        t("Ожидание снимка Smartsheet","Waiting for a Smartsheet snapshot")));
    el("mode").textContent=data.mode==="manual" || data.manualOnly ? t("По запросу","On demand") : t("Теневой режим","Shadow mode");
    el("feedback").textContent=data.warning || "";
    if (changed) render();
  } catch {
    offline=true;
    el("feedback").textContent=t("Не удалось обновить данные. Проверь подключение и обнови страницу.",
      "Could not refresh data. Check the connection and refresh the page.");
  } finally {
    loading=false;
    availability();
  }
}
el("refresh").onclick=async()=>{
  if (running || loading) return;
  if (!data?.manualOnly) return refresh();
  // A stale snapshot blocks route checks. Only an explicit click refreshes Smartsheet.
  running=true;
  availability();
  try {
    const response=await fetch("/api/sync?readOnly=1",{method:"POST",headers:{"X-ECN-UI":"1"},signal:AbortSignal.timeout(15000)});
    if (!response.ok) throw new Error();
    el("notice").textContent=t("Запрошено обновление из Smartsheet.","Smartsheet refresh requested.");
  } catch {
    el("notice").textContent=t("Не удалось запросить обновление из Smartsheet.","Could not request a Smartsheet refresh.");
  } finally {
    running=false;
    await refresh();
  }
};
void refresh();
setInterval(()=>{if (!document.hidden) void refresh();},10000);
