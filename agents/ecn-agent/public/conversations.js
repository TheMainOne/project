import { calendarDate, locale, t } from "./i18n.js";

const el=id=>document.getElementById(id);
const search=el("search"), action=el("action"), threads=el("threads"), detail=el("detail");
const title=t("Разбор диалогов","Conversation Intelligence");
const labels={
  title,sheet:t("Лист ECN","ECN sheet"),monitor:t("Контроль исполнения","Implementation Monitor"),
  stage:t("Комментарии Smartsheet","Smartsheet comments"),refresh:t("Обновить","Refresh"),
  snapshot:t("Загрузка…","Loading…"),heading:t("Диалоги по ECN","ECN conversations"),
  reset:t("Сбросить фильтры","Clear filters"),
};
const states={
  all:t("Все диалоги","All conversations"),blocked:t("Препятствие","Blocked"),
  unclear:t("Уточнить","Needs review"),open:t("Без ответа","No reply"),
  pending:t("В работе","In progress"),completed:t("Выполнено","Completed"),
};
const effects={
  completed:t("В чек-листе этот пункт выполнен.","This checklist step is complete."),
  held:t("Проверь этот пункт в чек-листе.","Review this step in the checklist."),
  manual:t("В чек-листе сохранено твоё решение.","The checklist keeps your manual decision."),
};

document.title="JARVIS · "+title;
for (const [id,value] of Object.entries(labels)) el(id).textContent=value;
search.placeholder=t("ECN, площадка, текст или email","ECN, site, text or email");
search.setAttribute("aria-label",search.placeholder);
action.setAttribute("aria-label",t("Действие","Action"));
el("metrics").setAttribute("aria-label",t("Фильтр по статусу диалога","Filter by conversation status"));

const params=new URLSearchParams(location.search);
let selected={rowId:params.get("rowId"),sourceId:params.get("sourceId"),action:params.get("action")};
let report, state="all", busy=false, offline=false;
const matches=item=>(!selected.rowId || String(item.rowId)===selected.rowId) &&
  (!selected.sourceId || String(item.sourceId)===selected.sourceId) && (!selected.action || item.action===selected.action);
const rowName=item=>"ECN "+(item.number || t("без номера","unassigned"));
const when=value=>{
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? calendarDate(value) :
    new Date(value).toLocaleString(locale,{timeZone:report.timeZone,dateStyle:"short",timeStyle:"short"});
};
function node(tag,value,css) {
  const n=document.createElement(tag);
  if (value!=null) n.textContent=value;
  if (css) n.className=css;
  return n;
}
function button(label,handler) {
  const b=node("button",label);
  b.type="button";
  b.onclick=handler;
  return b;
}
function link(label,path,query) {
  const a=node("a",label);
  a.href=path+(query ? "?"+new URLSearchParams(query) : "");
  return a;
}
function badge(item) {
  const tag=node("span",states[item.state],"tag");
  tag.dataset.state=item.state;
  return tag;
}
function selectItem(item) {
  selected=item ? {rowId:String(item.rowId),sourceId:String(item.sourceId),action:item.action} : {};
  history.replaceState(null,"",location.pathname+(item ? "?"+new URLSearchParams(selected) : ""));
}
function updateFilters() {
  selectItem(null);
  render();
}
for (const [key,label] of Object.entries(states)) {
  const b=button("",()=>{state=key;updateFilters();});
  b.dataset.state=key;
  b.append(node("strong"),node("span",label));
  el("metrics").append(b);
}
search.oninput=action.onchange=updateFilters;
el("reset").onclick=()=>{
  state="all";
  search.value=action.value="";
  updateFilters();
};

function message(item,isReply) {
  const label=isReply ? t("Ответ","Reply") : t("Запрос","Request");
  const address=isReply ? item.author : item.recipient;
  const date=isReply ? item.at : item.since;
  const part=node("div",null,isReply ? "message reply" : "message");
  const header=node("header");
  header.append(node("strong",label));
  if (address) header.append(node("span",(isReply ? t("От ","From ") : t("Кому ","To "))+address,"muted"));
  const time=node("time",when(date));
  if (date) time.dateTime=date;
  header.append(time);
  part.append(header,node("blockquote",isReply ? item.reply : item.request));
  return part;
}

function warning() {
  if (offline) return t("Не удалось обновить диалоги. Сверь данные с листом ECN.",
    "Could not refresh conversations. Check the ECN sheet for updates.");
  if (report.paused) return [t("Мониторинг на паузе.","Monitoring is paused."),report.warning].filter(Boolean).join(" ");
  if (report.warning) return report.warning;
  if (!report.lastSyncAt || !report.commentsAvailable) return t("Комментарии пока недоступны.",
    "Comments are currently unavailable.");
  return "";
}

function showDetail(item) {
  detail.hidden=!item;
  detail.replaceChildren();
  if (!item) return;
  const back=button(t("К списку диалогов","Back to conversations"),()=>{
    threads.querySelector("[aria-current=true]")?.focus();
  });
  back.id="back";
  const heading=node("div",null,"queue-heading");
  const subject=node("h2",item.label);
  subject.id="subject";
  heading.append(subject,badge(item));
  const context=node("div",null,"context");
  context.append(node("strong",rowName(item)));
  if (item.site) context.append(node("span",t("Площадка ","Site ")+item.site));
  if (item.status) context.append(node("span",item.status));
  detail.append(back,heading,context);
  if (item.description) detail.append(node("p",item.description,"text"));
  const dialogue=node("div",null,"dialogue section");
  dialogue.append(message(item,false));
  if (item.reply) dialogue.append(message(item,true));
  else if (report.commentsAvailable) dialogue.append(node("p",t("В этом диалоге ответ пока не найден.",
    "No reply found in this conversation yet."),"muted"));
  detail.append(dialogue);
  const links=node("div",null,"buttons section");
  links.append(link(t("Комментарии ECN","ECN comments"),"/",{row:item.rowId,tab:"comments"}));
  if (!warning()) {
    const analysis=node("div",null,"analysis section");
    analysis.append(node("h3",t("Почему такой статус","Why this status")),node("p",item.reason));
    if (item.checklistActive && effects[item.effect]) analysis.append(node("p",effects[item.effect],"muted"));
    detail.append(analysis);
    if (item.next) {
      const next=node("div",null,"next");
      next.append(node("strong",t("Следующий шаг","Next step")),node("p",item.next));
      detail.append(next);
    }
    if (item.checklistActive && item.action!=="other") {
      links.append(link(t("Открыть чек-лист","Open checklist"),"/jarvis",{implementation:item.rowId}));
      if (report.monitorEnabled && item.monitorActive!==false && item.effect!=="completed") {
        links.append(link(labels.monitor,"/jarvis/implementation-monitor",{rowId:item.rowId,action:item.action}));
      }
    }
  }
  detail.append(links);
}

function itemButton(item,current) {
  const b=button("",()=>{
    selectItem(item);
    threads.querySelector("[aria-current=true]")?.removeAttribute("aria-current");
    b.setAttribute("aria-current","true");
    showDetail(item);
    if (matchMedia("(max-width:800px)").matches) detail.focus();
  });
  const top=node("span",null,"queue-heading");
  top.append(node("span",item.label),badge(item));
  b.append(top,node("small",item.request,"preview"),
    node("small",[when(item.at || item.since),item.recipient].filter(Boolean).join(" · ")));
  if (current) b.setAttribute("aria-current","true");
  return b;
}
function render() {
  const q=search.value.trim().toLowerCase();
  const subset=report.items.filter(i=>(!action.value || i.action===action.value) &&
    (!q || [i.number,i.site,i.status,i.label,i.recipient,i.author,i.description,i.request,i.reply]
      .join(" ").toLowerCase().includes(q)));
  for (const b of el("metrics").children) {
    const key=b.dataset.state;
    b.setAttribute("aria-pressed",String(key===state));
    b.firstChild.textContent=key==="all" ? subset.length : subset.filter(i=>i.state===key).length;
  }
  const items=subset.filter(i=>state==="all" || i.state===state);
  const current=items.find(matches);
  const focusInList=threads.contains(document.activeElement);
  const sections=new Map();
  threads.replaceChildren();
  for (const item of items) {
    if (!sections.has(item.rowId)) {
      const section=node("section");
      const group=node("h3",rowName(item));
      if (item.site) group.append(node("small"," · "+t("Площадка ","Site ")+item.site));
      section.append(group);
      sections.set(item.rowId,section);
      threads.append(section);
    }
    sections.get(item.rowId).append(itemButton(item,item===current));
  }
  el("count").textContent=t("Диалоги","Conversations")+" · "+items.length+" / ECN · "+sections.size;
  if (!items.length && report.commentsAvailable) threads.append(node("p",report.items.length ?
    t("По этим фильтрам диалогов нет.","No conversations match these filters.") :
    t("Нет диалогов для разбора.","No conversations to analyze."),"muted"));
  showDetail(current);
  if (!current && (selected.rowId || selected.sourceId)) {
    detail.hidden=false;
    const subject=node("h2",t("Диалог не найден","Conversation not found"));
    subject.id="subject";
    detail.append(subject,node("p",t("В текущем снимке для этой ссылки нет диалога. Выбери другой диалог в списке.",
      "This conversation is missing from the current snapshot. Select another conversation from the list.")));
    if (selected.rowId) detail.append(link(t("Комментарии ECN","ECN comments"),"/",{row:selected.rowId,tab:"comments"}));
  }
  const active=threads.querySelector("[aria-current=true]");
  if (focusInList) active?.focus({preventScroll:true});
  if (active) {
    const box=active.getBoundingClientRect(), frame=threads.getBoundingClientRect();
    if (box.top<frame.top || box.bottom>frame.bottom) threads.scrollTop+=box.top-frame.top-40;
  }
}

async function refresh() {
  if (busy) return;
  busy=true;
  el("refresh").disabled=true;
  try {
    const response=await fetch("/api/jarvis/conversations",{cache:"no-store",signal:AbortSignal.timeout(30000)});
    if (response.status===404) {
      report=null;
      threads.replaceChildren();
      detail.replaceChildren();
      el("dashboard").hidden=el("monitor").hidden=true;
      el("snapshot").textContent=t("Разбор диалогов отключён.","Conversation Intelligence is disabled.");
      el("feedback").replaceChildren(link(t("Открыть панель управления","Open Control Panel"),"/jarvis/control"));
      return;
    }
    if (!response.ok) throw new Error();
    const next=await response.json();
    if (!Array.isArray(next.items)) throw new Error();
    const changed=offline || JSON.stringify(next.items)!==JSON.stringify(report?.items) ||
      next.warning!==report?.warning || next.paused!==report?.paused ||
      next.commentsAvailable!==report?.commentsAvailable || next.monitorEnabled!==report?.monitorEnabled ||
      next.timeZone!==report?.timeZone || Boolean(next.lastSyncAt)!==Boolean(report?.lastSyncAt);
    report=next;
    offline=false;
    el("snapshot").textContent=report.lastSyncAt ? t("Снимок от ","Snapshot from ")+when(report.lastSyncAt) :
      t("Ожидание снимка","Waiting for snapshot");
    el("feedback").textContent=warning();
    el("monitor").hidden=!report.monitorEnabled;
    if (changed) {
      const choices=new Map(report.items.map(i=>[i.action,i.label]));
      const previous=action.value;
      action.replaceChildren(new Option(t("Все действия","All actions"),""),
        ...[...choices].map(([id,label])=>new Option(label,id)));
      if (choices.has(previous)) action.value=previous;
      el("dashboard").hidden=!report.commentsAvailable;
      render();
    }
  } catch {
    offline=true;
    if (!report) el("snapshot").textContent=t("Данные пока недоступны.","Data unavailable.");
    el("feedback").textContent=warning();
    if (report) render();
  } finally {
    busy=false;
    el("refresh").disabled=false;
  }
}
el("refresh").onclick=refresh;
void refresh();
setInterval(()=>{if (!document.hidden) void refresh();},30000);
