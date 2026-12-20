import { t, locale, calendarDate } from "./i18n.js";

const el=id=>document.getElementById(id);
function node(tag,text,cls) {
  const result=document.createElement(tag);
  if (text!=null) result.textContent=text;
  if (cls) result.className=cls;
  return result;
}
const paths={
  active:"M3 13l4-9h10l4 9v7H3z M3 13h5l2 3h4l2-3h5",
  urgent:"M11 4a1.2 1.2 0 0 1 2 0l9 15a1 1 0 0 1-1 1.5H3A1 1 0 0 1 2 19z M12 9v5m0 3v.1",
  snoozed:"M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0 M12 7v5l3 2",
  dismissed:"M3 4h18v4H3z M5 8v12h14V8 M10 12h4",
  open:"M14 4h6v6 M20 4 10 14 M10 5H4v15h15v-6",
  copy:"M9 9h11v12H9z M15 6V3H4v12h2",
  restore:"M4 4v6h6 M4 10a8 8 0 1 1 1 6",
  next:"M4 12h16m-6-6 6 6-6 6",
};
function icon(name) {
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg"),path=document.createElementNS(ns,"path");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  path.setAttribute("d",paths[name]);
  svg.append(path);
  return svg;
}
function button(label,click,symbol,cls) {
  const b=node("button",label,cls);
  b.type="button";
  if (symbol) b.prepend(icon(symbol));
  b.onclick=click;
  return b;
}
function link(label,url) {
  const a=node("a",label);
  a.href=url;
  a.target="_blank";
  a.rel="noopener noreferrer";
  return a;
}
const datetime=new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"short"});
function when(stamp) {
  if (!stamp || !Number.isFinite(Date.parse(stamp))) return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(stamp) ? calendarDate(stamp) : datetime.format(new Date(stamp));
}
const states={
  active:t("Входящие","Inbox"),urgent:t("Срочные","Urgent"),
  snoozed:t("Отложенные","Snoozed"),dismissed:t("Скрытые","Dismissed"),
};
const kinds={
  approval:t("Согласования","Approvals"),reply:t("Ответы","Replies"),
  followup:t("Напоминания","Follow-ups"),closure:t("Закрытие","Closure"),
  implementation:t("Контроль исполнения","Implementation Monitor"),
  intake:t("Новые ECN","New ECNs"),task:t("Задачи","Tasks"),
};
const priorities={high:t("Срочно","Urgent"),medium:t("Средний","Medium"),low:t("Низкий","Low")};
const initial=new URLSearchParams(location.search);
let tab=initial.get("urgent")==="1" ? "urgent" : Object.hasOwn(states,initial.get("state")) ? initial.get("state") : "active";
let report, selectedId, snoozedItem, saving=false, refreshing=false, generation=0;
const category=el("kind"),search=el("search"),dialog=el("snooze");
const ecn=item=>item.number ? "ECN "+item.number : t("Без номера","Unnumbered");
const status=(message,ok=false)=>{
  el("notice").textContent=message;
  el("notice").dataset.success=String(ok);
};

el("control-link").textContent=t("Управление","Control Panel");
el("settings").textContent=t("Открыть панель управления","Open Control Panel");
el("disabled-title").textContent=t("Проактивный помощник отключён","Proactive Assistant is off");
el("back").textContent=t("↑ К списку","↑ Back to inbox");
el("snooze-title").textContent=t("Отложить уведомление","Snooze alert");
el("cancel").textContent=t("Отмена","Cancel");
el("tabs").setAttribute("aria-label",t("Статус уведомлений","Alert status"));
el("detail").setAttribute("aria-label",t("Об уведомлении","Alert details"));
search.placeholder=t("Найти ECN, отдел или текст","Find an ECN, department or text");
search.setAttribute("aria-label",search.placeholder);
category.setAttribute("aria-label",t("Категория","Category"));
category.append(new Option(t("Все категории","All categories"),""));
for (const [kind,label] of Object.entries(kinds)) category.append(new Option(label,kind));
for (const [key,label] of Object.entries(states)) {
  const choice=button(label,()=>{tab=key;render();},key);
  choice.dataset.tab=key;
  choice.append(node("strong"));
  el("tabs").append(choice);
}

function priority(item) {
  const badge=node("span",priorities[item.priority],"priority");
  badge.dataset.priority=item.priority;
  badge.title=t("Приоритет","Priority");
  return badge;
}

function alertButton(item) {
  const b=button("",()=>{
    selectedId=item.id;
    markSelected();
    rememberView();
    detail(item);
    if (matchMedia("(max-width:820px)").matches) {
      el("detail").focus({preventScroll:true});
      el("detail").scrollIntoView({block:"start"});
    }
  },null,"alert");
  b.dataset.id=item.id;
  const header=node("span",null,"line"),meta=node("span",null,"line");
  header.append(node("strong",ecn(item)),priority(item));
  meta.append(node("small",kinds[item.kind]));
  if (item.state==="snoozed") meta.append(node("time",t("До ","Until ")+when(item.until)));
  else if (item.at) meta.append(node("time",when(item.at)));
  b.append(header,node("span",item.title,"subject"),meta);
  return b;
}
function markSelected() {
  for (const b of el("items").querySelectorAll("button")) b.setAttribute("aria-current",String(b.dataset.id===selectedId));
}
function rememberView() {
  // Language changes reload the current page. Keep the selection but avoid
  // including the user's search terms or any content from the ECN.
  const params=new URLSearchParams();
  if (tab!=="active") params.set("state",tab);
  if (selectedId) params.set("id",selectedId);
  history.replaceState(null,"",location.pathname+(params.size ? "?"+params : ""));
}

const views=new Set(["/","/jarvis","/approvals","/followups","/jarvis/approval-monitor","/jarvis/implementation-monitor"]);
function reviewUrl(item) {
  const url=new URL(item.url,location.origin);
  if (url.origin!==location.origin || !views.has(url.pathname)) return null;
  if (url.pathname==="/jarvis/approval-monitor" && item.draft && !item.blocked && item.reminderBasis) {
    // The review page retrieves the draft again and checks its evidence.
    // Never put message contents or contact information in the URL.
    url.searchParams.set("proactive",item.id);
    url.searchParams.set("basis",item.basis);
  }
  return url.href;
}
function actions(item) {
  const row=node("div",null,"buttons actions");
  const url=item.state==="active" ? reviewUrl(item) : null;
  if (url) {
    const review=link(item.actionLabel,url);
    review.className="primary";
    review.append(icon("open"));
    row.append(review);
  }
  if (item.state==="active") {
    row.append(button(t("Отложить","Snooze"),()=>{
      snoozedItem=item;
      el("snooze-target").textContent=ecn(item)+" · "+item.title;
      dialog.showModal();
    },"snoozed"));
    const dismiss=button(t("Игнорировать","Dismiss"),()=>save(item,"dismiss"),"dismissed");
    dismiss.title=t("Скрыть это уведомление до изменения исходных данных","Hide this alert until its evidence changes");
    row.append(dismiss);
  } else row.append(button(t("Вернуть во входящие","Restore to inbox"),()=>save(item,"restore"),"restore"));
  return row;
}
function draft(text) {
  const section=node("section",null,"draft"),header=node("div",null,"line");
  const body=node("p",text);
  body.dir="auto";
  const hint=node("small",t("Проверь текст и получателя перед подтверждением отправки.",
    "Check the wording and recipient before confirming delivery."));
  hint.setAttribute("role","status");
  const copy=button(t("Копировать","Copy"),async()=>{
    try {
      await navigator.clipboard.writeText(text);
      hint.textContent=t("Текст скопирован.","Text copied.");
    } catch {
      const range=document.createRange(),selection=window.getSelection();
      range.selectNodeContents(body);
      selection.removeAllRanges();
      selection.addRange(range);
      hint.textContent=t("Скопируй выделенный текст вручную.","Copy the selected text manually.");
    }
  },"copy","plain copy");
  header.append(node("h3",t("Черновик напоминания","Reminder draft")),copy);
  section.append(header,body,hint);
  return section;
}
function detail(item) {
  const box=el("content");
  box.replaceChildren();
  if (item.state!=="active") {
    const label=item.state==="snoozed" ? t("Отложено до ","Snoozed until ")+when(item.until) :
      t("Уведомление скрыто до изменения исходных данных.","Dismissed until the evidence changes.");
    const state=node("div",label,"state");
    state.prepend(icon(item.state));
    box.append(state);
  }
  const header=node("div",null,"context"),lead=node("div",null,"line");
  lead.append(link(ecn(item)+" ↗","/?row="+encodeURIComponent(item.rowId)),priority(item),node("small",kinds[item.kind]));
  header.append(lead);
  if (item.at) header.append(node("time",when(item.at)));
  box.append(header,node("h2",item.title),node("p",item.reason,"reason"));
  if (item.state==="active" && item.suggestion && item.suggestion!==item.actionLabel) {
    const idea=node("section",null,"suggestion"),label=node("h3",t("Следующий шаг","Suggested next step"));
    label.prepend(icon("next"));
    idea.append(label,node("p",item.suggestion));
    box.append(idea);
  }
  if (item.state==="active" && item.blocked && ![item.reason,report.warning].includes(item.blocked))
    box.append(node("p",item.blocked,"blocker"));
  box.append(actions(item));
  if (item.state==="active" && item.draft && !item.blocked) box.append(draft(item.draft));
  if (item.evidence?.length) {
    const section=node("section",null,"evidence"),list=node("dl");
    for (const source of item.evidence) list.append(node("dt",source.label),node("dd",source.detail));
    section.append(node("h3",t("Основания","Evidence")),list);
    box.append(section);
  }
}

function empty(filtered) {
  const title=filtered ? t("Совпадений нет","No matching alerts") :
    !report.lastSyncAt ? t("Ожидаем данные ECN","Waiting for ECN data") :
    ({
      active:t("Нет активных уведомлений","No active alerts"),
      urgent:t("Нет срочных уведомлений","No urgent alerts"),
      snoozed:t("Нет отложенных уведомлений","Nothing snoozed"),
      dismissed:t("Нет скрытых уведомлений","Nothing dismissed"),
    })[tab];
  const empty=node("div",null,"empty");
  empty.append(icon(tab),node("h2",title));
  if (filtered) empty.append(node("p",t("Измени поисковый запрос или сбрось фильтры.","Try a different search or reset the filters.")));
  else if (tab==="active") empty.append(node("p",t("Список обновляется автоматически, пока эта вкладка открыта.",
    "The inbox refreshes automatically while this tab is visible.")));
  el("content").replaceChildren(empty);
}

function visible(item,query) {
  if (tab==="urgent" ? item.state!=="active" || item.priority!=="high" : tab!==item.state) return false;
  if (category.value && item.kind!==category.value) return false;
  return !query || [ecn(item),item.title,item.department,item.reason,item.suggestion,
    ...item.evidence.flatMap(s=>[s.label,s.detail])].join(" ").toLowerCase().includes(query);
}
function render(keepSelection=false) {
  for (const b of el("tabs").children) {
    const key=b.dataset.tab, count=report.summary[key];
    b.setAttribute("aria-pressed",String(tab===key));
    b.dataset.alert=String(key==="urgent" && count>0);
    b.querySelector("strong").textContent=count;
  }
  const query=search.value.trim().toLowerCase();
  const rows=report.items.filter(item=>visible(item,query));
  // Never substitute a different actionable alert when a deep link has
  // expired or the selected item disappeared during a background refresh.
  const current=rows.find(item=>item.id===selectedId) || (keepSelection && selectedId!==undefined ? null : rows[0]);
  selectedId=current ? current.id : rows.length ? null : undefined;
  if (!keepSelection) rememberView();
  el("reset").hidden=!query && !category.value;
  el("queue-title").textContent=t("Уведомления","Alerts")+" · "+rows.length;
  const list=el("items"),top=list.scrollTop;
  const focusedInList=list.contains(document.activeElement);
  list.replaceChildren(...rows.map(alertButton));
  if (current) {
    markSelected();
    list.scrollTop=top;
    const chosen=list.querySelector("[aria-current=true]");
    if (focusedInList) chosen.focus({preventScroll:true});
    const rect=chosen.getBoundingClientRect(),bounds=list.getBoundingClientRect();
    if (rect.top<bounds.top || rect.bottom>bounds.bottom) list.scrollTop+=rect.top-bounds.top;
    detail(current);
  } else if (rows.length) {
    const placeholder=node("div",null,"empty");
    placeholder.append(icon(tab),node("h2",t("Уведомление больше не доступно в этом списке","Alert no longer in this view")),
      node("p",t("Выбери другое уведомление для проверки.","Choose another alert to review.")));
    el("content").replaceChildren(placeholder);
  } else {
    list.append(node("p",t("Нет уведомлений","No alerts"),"empty"));
    empty(!el("reset").hidden);
  }
}

function accept(next,keepSelection=true) {
  el("disabled").hidden=true;
  el("dashboard").hidden=false;
  el("warning").textContent=next.warning || "";
  el("snapshot").textContent=next.lastSyncAt ? t("Снимок от ","Snapshot from ")+when(next.lastSyncAt)
    : t("Нет снимка","No snapshot yet");
  if (!report) {
    const params=new URLSearchParams(location.search);
    const id=params.get("id"),row=params.get("rowId");
    const linked=id ? next.items.find(i=>i.id===id) : next.items.find(i=>i.rowId===row);
    if (linked) {
      selectedId=linked.id;
      if (!(tab==="urgent" && linked.state==="active" && linked.priority==="high")) tab=linked.state;
    } else if (id || row) selectedId=null;
  }
  const changed=JSON.stringify(report?.items)!==JSON.stringify(next.items);
  report=next;
  if (changed) render(keepSelection);
}
async function request(body) {
  const response=await fetch("/api/jarvis/proactive",{
    cache:"no-store",signal:AbortSignal.timeout(20000),
    ...(body && {method:"POST",body:JSON.stringify(body),headers:{"Content-Type":"application/json","X-ECN-UI":"1"}}),
  });
  const result=await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error),{status:response.status});
  return result;
}
function handleError(error) {
  if (error.status===403) {
    dialog.close();
    report=null;
    selectedId=undefined;
    el("dashboard").hidden=true;
    el("disabled").hidden=false;
    el("content").replaceChildren();
    el("items").replaceChildren();
    for (const id of ["snapshot","warning","error","notice"]) el(id).textContent="";
    return;
  }
  el("error").textContent=error.status ? error.message :
    t("Нет ответа от JARVIS. Обнови список, прежде чем повторить действие.",
      "No response from JARVIS. Refresh the inbox before retrying.");
}
async function refresh(background=false) {
  if (saving || refreshing || dialog.open) return;
  const ticket=generation;
  refreshing=el("refresh").disabled=true;
  if (!background) status(t("Обновляю уведомления…","Refreshing alerts…"));
  try {
    const next=await request();
    if (ticket!==generation) return;
    if (!background) status("");
    if (dialog.open) return;
    el("error").textContent="";
    accept(next);
  } catch (error) {
    if (ticket===generation) {
      if (!background) status("");
      handleError(error);
    }
  } finally {
    refreshing=false;
    el("refresh").disabled=saving;
  }
}

async function save(item,action,hours) {
  if (saving) return;
  // A response from an earlier background poll must never overwrite a decision.
  generation++;
  saving=el("dashboard").inert=el("refresh").disabled=true;
  status(t("Сохраняю…","Saving…"));
  el("error").textContent="";
  try {
    const next=await request({id:item.id,basis:item.basis,action,...(hours && {hours})});
    if (action==="restore") tab="active";
    accept(next,false);
    const message={
      snooze:t("Уведомление отложено.","Alert snoozed."),
      dismiss:t("Уведомление перенесено в скрытые.","Alert dismissed."),
      restore:t("Уведомление возвращено во входящие.","Alert restored to inbox."),
    };
    status(ecn(item)+" · "+message[action],true);
  } catch (error) {
    status("");
    if (error.status===409) {
      status(t("Уведомление изменилось. Проверь обновлённые данные, прежде чем повторить действие.",
        "The alert changed. Review the latest details before trying again."));
      try { accept(await request()); } catch (failure) { handleError(failure); }
    } else handleError(error);
  } finally {
    saving=el("dashboard").inert=false;
    el("refresh").disabled=refreshing;
    el("items").querySelector("[aria-current=true]")?.focus({preventScroll:true});
    el(el("error").textContent ? "error" : "notice").scrollIntoView({block:"nearest"});
  }
}
for (const [hours,label] of [[4,t("4 часа","4 hours")],[24,t("1 день","1 day")],[72,t("3 дня","3 days")]]) {
  el("options").append(button(label,()=>{
    dialog.close();
    void save(snoozedItem,"snooze",hours);
  }));
}
el("cancel").onclick=()=>dialog.close();
el("back").onclick=()=>{
  el("items").querySelector("[aria-current=true]")?.focus({preventScroll:true});
  el("queue").scrollIntoView({block:"start"});
};
search.oninput=category.onchange=()=>render();
el("reset").onclick=()=>{
  search.value=category.value="";
  render();
  search.focus();
};
el("refresh").onclick=()=>void refresh();
document.addEventListener("visibilitychange",()=>{if (!document.hidden) void refresh(true);});
setInterval(()=>{if (!document.hidden) void refresh(true);},30000);
void refresh();
