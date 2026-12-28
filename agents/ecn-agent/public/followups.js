import { t as ui, locale, calendarDate } from "./i18n.js";
import { renderCommunication } from "./communication.js";

const el = id => document.getElementById(id);
el("open-center").textContent=ui("Уведомления и история отправок →","Notifications and delivery history →");
const node = (tag,text) => Object.assign(document.createElement(tag),{textContent:text});
const date = value => new Date(value).toLocaleString(locale);
let state, busy = false, loading = false, revision = 0;
const scopedRow = new URLSearchParams(location.search).get("row");
function rowLink(item) {
  const link = node("a","ECN "+item.ecn);
  link.href = "/?row="+encodeURIComponent(item.rowId);
  return link;
}
async function post(action,body) {
  const response = await fetch("/api/followups/"+action,{method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
  const data = await response.json();
  if (!response.ok) throw Error(data.error || ui("Не удалось выполнить действие.", "Could not complete the action."));
  return data;
}
function showEvidence(parent,topics) {
  const detail = document.createElement("details");
  detail.append(node("summary",ui("Посмотреть основания", "View evidence")));
  const shown = new Set();
  for (const topic of topics) for (const ref of topic.evidence) {
    const key = JSON.stringify([ref.id,ref.quote]);
    if (shown.has(key)) continue;
    shown.add(key);
    detail.append(node("small",ref.label+(ref.at ? " · "+date(ref.at) : ref.day ? " · "+calendarDate(ref.day) : "")),node("blockquote",ref.quote || ui("Комментарий без текста", "Comment without text")));
  }
  parent.append(detail);
}
async function toggleWeekly(item) {
  if (busy) return;
  const enabled = !item.enabled;
  if (enabled && !window.confirm([
    ui("Включить еженедельные напоминания по этому запросу?", "Turn on weekly reminders for this request?"),
    "ECN "+item.ecn+" · "+item.recipients.join(", "),
    item.original,
    ui("JARVIS будет сам публиковать ответ в этой ветке Smartsheet без подтверждения каждой отправки.",
      "JARVIS will post replies to this Smartsheet thread without asking for confirmation each time."),
    item.draft, state.weekly.summary, item.warning
  ].filter(Boolean).join("\n\n"))) return;
  busy=true;revision++;render();
  try {
    const {rowId,sourceId,version}=item;
    await post("weekly",{rowId,sourceId,version,enabled});
    el("message").textContent="ECN "+item.ecn+" · "+(enabled ?
      ui("Еженедельные напоминания включены.", "Weekly reminders enabled.") :
      ui("Еженедельные напоминания отключены.", "Weekly reminders turned off."));
  } catch(e) {el("message").textContent=e.message;}
  finally {busy=false;render();await refresh();}
}
async function linkWeekly(item,choice) {
  if (busy) return;
  const {rowId,sourceId,version}=item;
  const prompt=[
    choice ? ui("Связать запрос с этой записью в Comment/Updates?", "Link this request to this Comment/Updates entry?") :
      ui("Удалить ручную привязку к Comment/Updates?", "Remove the manual link to Comment/Updates?"),
    "ECN "+item.ecn+" · "+item.recipients.join(", "),item.original,
    choice?.label,
    choice && ui("Если напоминания включены, JARVIS сможет автоматически отвечать по расписанию и добавлять дату к выбранной записи.",
      "If reminders are enabled, JARVIS can automatically reply on schedule and append the date to the selected entry."),
    choice && state.weekly.summary
  ].filter(Boolean).join("\n\n");
  if (!window.confirm(prompt)) return;
  busy=true;revision++;render();
  try {
    await post("weekly-link",{rowId,sourceId,version,choiceId:choice?.id ?? null});
    el("message").textContent="ECN "+item.ecn+" · "+(choice ?
      ui("Запись привязана.", "Entry linked.") : ui("Ручная привязка удалена.", "Manual link removed."));
  } catch(e) {el("message").textContent=e.message;}
  finally {busy=false;render();await refresh();}
}
function weeklyLinkControls(card,item,previous) {
  const choices=item.choices || [];
  if (!choices.length && !item.linked) return;
  const detail=document.createElement("details");
  detail.id="weekly-link-"+item.rowId+"-"+item.sourceId;
  detail.open=previous.get(detail.id) || false;
  detail.append(node("summary",item.linked ?
    ui("Привязка к Comment/Updates", "Linked Comment/Updates entry") :
    ui("Выбрать запись в Comment/Updates", "Match a Comment/Updates entry")));
  if (item.linked) {
    const linked=choices.find(c=>c.id===item.linked);
    if (linked) detail.append(node("blockquote",linked.label));
    const unlink=node("button",ui("Отвязать запись", "Unlink entry"));
    unlink.type="button";unlink.className="button";unlink.disabled=busy;
    unlink.addEventListener("click",()=>linkWeekly(item,null));
    detail.append(unlink);
  }
  const options=choices.filter(c=>c.id!==item.linked);
  if (options.length) {
    const select=document.createElement("select"),preview=node("blockquote","");
    const save=node("button",ui("Привязать запись", "Link entry"));
    const placeholder=ui("Выбери запись", "Select an entry");
    select.className="weekly-link-select";select.disabled=busy;
    select.setAttribute("aria-label",placeholder+" · Comment/Updates · ECN "+item.ecn+" · "+item.recipients.join(", "));
    select.append(Object.assign(node("option",placeholder),{value:""}));
    for (const choice of options) select.append(Object.assign(node("option",choice.label),{value:choice.id}));
    preview.setAttribute("aria-live","polite");preview.hidden=true;
    save.type="button";save.className="button primary";save.disabled=true;
    const selected=()=>options.find(c=>c.id===select.value);
    select.addEventListener("change",()=>{
      const choice=selected();
      preview.textContent=choice?.label || "";
      preview.hidden=!choice;
      save.disabled=busy || !choice;
    });
    save.addEventListener("click",()=>{
      const choice=selected();
      if (choice) return linkWeekly(item,choice);
    });
    detail.append(select,preview,save);
  }
  card.append(detail);
}
function weeklyCard(item,previous) {
  const card=document.createElement("article"), header=node("div","");
  header.className="weekly-heading";
  const link=rowLink(item);
  link.href+="&tab=comments";
  header.append(link,node("strong",item.recipients.join(", ")));
  if (item.enabled || (item.eligible && state.weekly.mode!=="off")) {
    const label=item.enabled ? ui("Отключить", "Turn off") : ui("Напоминать еженедельно", "Remind weekly");
    const toggle=node("button",label);
    toggle.type="button";
    toggle.className=item.enabled ? "button" : "button primary";
    toggle.setAttribute("aria-label",label+" · ECN "+item.ecn+" · "+item.recipients.join(", "));
    toggle.disabled=busy || (!item.enabled && state.weekly.paused);
    toggle.addEventListener("click",()=>toggleWeekly(item));
    header.append(toggle);
  }
  const meta=[item.status];
  if (item.enabled && item.eligible && item.due && !state.weekly.paused) meta.push(ui("Следующая отправка ", "Next send ")+date(item.due));
  if (item.lastSent) meta.push(ui("Последняя отправка ", "Last sent ")+date(item.lastSent));
  if (item.count) meta.push(ui("Отправлено ", "Sent ")+item.count);
  card.append(header,node("p",meta.filter(Boolean).join(" · ")));
  if (item.warning) {
    const warning=node("p",item.warning);
    warning.className="weekly-warning";
    card.append(warning);
  }
  const detail=document.createElement("details");
  detail.id="weekly-"+item.rowId+"-"+item.sourceId;
  detail.open=previous.get(detail.id) || false;
  const summary=node("summary",ui("Запрос и текст напоминания", "Request and reminder"));
  detail.append(summary,node("blockquote",item.original));
  if (item.draft) detail.append(node("small",ui("Ответ в Smartsheet", "Smartsheet reply")),node("p",item.draft));
  const preview=node("p",item.original.length>145 ? item.original.slice(0,145)+"…" : item.original);
  preview.className="weekly-preview";
  card.append(preview,detail);
  weeklyLinkControls(card,item,previous);
  return card;
}
function renderWeeklyItems() {
  const list=el("weekly-items"), search=el("weekly-search").value.trim().toLowerCase();
  const previous=new Map([...list.querySelectorAll("details")].map(item=>[item.id,item.open]));
  const groups={issues:[],active:[],available:[],other:[]};
  for (const item of state.weekly.entries) {
    if (search && ![item.ecn,...item.recipients,item.original].join(" ").toLowerCase().includes(search)) continue;
    if (item.warning || (item.enabled && !item.eligible)) groups.issues.push(item);
    else if (item.enabled) groups.active.push(item);
    else if (item.eligible) groups.available.push(item);
    else groups.other.push(item);
  }
  groups.active.sort((a,b)=>(a.due || "z").localeCompare(b.due || "z"));
  list.replaceChildren();
  for (const [key,label] of [
    ["issues",ui("Нужно проверить", "Needs attention")],
    ["active",ui("Напоминания включены", "Reminders enabled")],
    ["available",ui("Без автоотправки", "Automatic reminders off")],
    ["other",ui("Остальные запросы", "Other requests")]
  ]) {
    const items=groups[key];
    if (!items.length) continue;
    const group=document.createElement("details");
    group.id="weekly-"+key;
    group.open=Boolean(search) || (previous.get(group.id) ?? (key==="active" || key==="issues"));
    group.append(node("summary",label+" · "+items.length));
    for (const item of items) group.append(weeklyCard(item,previous));
    list.append(group);
  }
  if (!list.childElementCount) list.append(node("p",search ? ui("Ничего не найдено.", "No matches.") :
    ui("Пока нет запросов для еженедельных напоминаний.", "No requests for weekly reminders yet.")));
}
function renderWeekly() {
  const weekly=state.weekly;
  el("weekly").hidden=el("review-title").hidden=!weekly;
  if (!weekly) return;
  el("review-title").textContent=ui("Сверка переписки с ИИ", "AI conversation review");
  el("weekly-title").textContent=ui("Еженедельные напоминания", "Weekly follow-ups");
  el("weekly-control").textContent=ui("Настройки отправки","Delivery settings");
  el("weekly-all").hidden=!scopedRow;
  el("weekly-all").textContent=ui("Все ECN", "All ECNs");
  const mode={
    off:ui("Выключены", "Off"),new:ui("Для новых запросов", "New requests"),
    all:ui("Для всех подходящих запросов", "All eligible requests"),selected:ui("Для выбранных запросов", "Selected requests")
  }[weekly.mode];
  el("weekly-mode").textContent=weekly.paused ? ui("На паузе", "Paused")+" · "+mode : mode;
  el("weekly-mode").className=weekly.paused ? "weekly-warning" : "";
  const explanation=weekly.mode!=="off" && !weekly.paused ? ui(
    "JARVIS автоматически отвечает в исходной ветке Smartsheet без подтверждения каждой отправки.",
    "JARVIS automatically replies in the original Smartsheet thread without asking for confirmation each time.") : "";
  const pending=weekly.mode!=="off" && state.waiting.length ?
    ui("ECN в ожидании сверки переписки · ","ECNs awaiting conversation review · ")+state.waiting.length : "";
  el("weekly-summary").textContent=[explanation,weekly.summary,pending].filter(Boolean).join(" ");
  const search=el("weekly-search");
  search.hidden=!weekly.entries.length && !search.value;
  search.placeholder=ui("Найти ECN, получателя или текст запроса", "Find an ECN, recipient or request");
  search.setAttribute("aria-label",search.placeholder);
  search.oninput=renderWeeklyItems;
  renderWeeklyItems();
}
async function act(item,action) {
  if (busy) return;
  if (action==="confirm" && !item.blocked && !window.confirm(ui("Отправить в обсуждение ECN ", "Post to the conversation for ECN ")+item.ecn+"?\n\n"+item.draft)) return;
  busy=true;revision++;render();
  try {
    const result=await post(action,{rowId:item.rowId,discussionId:item.discussionId,basis:item.basis,operationId:item.operationId,text:item.draft});
    el("message").textContent = result.status==="sent" ? ui("Напоминание отправлено в ECN ", "Reminder sent for ECN ")+item.ecn+"." :
      result.status==="dismissed" ? ui("Напоминание снято.", "Reminder dismissed.") : result.error || ui("Ожидается сверка отправки.", "Delivery verification pending.");
  } catch(e) {el("message").textContent=e.message;}
  finally {busy=false;render();await refresh();}
}
function render() {
  renderWeekly();
  const mode = state.auto ? ui("Сверка после обновления данных", "Check after sync") : ui("Сверка по кнопке", "Manual check");
  const sendLabel={AUTO:ui("Автоотправка в Smartsheet", "Automatic posting to Smartsheet"),CONFIRM:ui("Отправка после подтверждения", "Send after confirmation"),DISABLED:ui("Отправка выключена", "Sending disabled")};
  el("settings").textContent = state.email ? [state.email,ui("Интервал ", "Interval · ")+state.days+(state.days===1 ? ui(" дн.", " day") : ui(" дн.", " days")),mode,state.model,sendLabel[state.sendMode]].filter(Boolean).join(" · ") :
    ui("Для подбора укажи ECN_FOLLOWUP_EMAIL в .env и перезапусти агент.", "Set ECN_FOLLOWUP_EMAIL in .env and restart the agent to find follow-ups.");
  el("analyze").disabled = busy || state.running || !state.configured;
  el("reminder-heading").hidden=!state.communication;
  renderCommunication(el("communication"),state,{post,refresh,showEvidence,rowLink,scopedRow});
  el("sync").textContent = [state.running ? ui("ИИ проверяет переписку…", "AI is reviewing conversations…") : "",state.error,
    !state.configured && state.email ? ui("Для сверки укажи OPENAI_API_KEY в .env.", "Set OPENAI_API_KEY in .env to review conversations.") : "",
    state.lastSyncAt ? ui("Снимок Smartsheet от ", "Smartsheet snapshot from ")+date(state.lastSyncAt)+"." : ui("Ожидается первый полный снимок.", "Waiting for the first complete snapshot.")].filter(Boolean).join(" ");
  const queue = el("queue"); queue.replaceChildren();
  if (!state.items.length) {
    queue.append(node("p",state.waiting.length ? ui("В проверенных ECN пока нет напоминаний к подтверждению.", "No reminders awaiting confirmation in the reviewed ECNs.") : ui("Напоминаний к подтверждению пока нет.", "No reminders awaiting confirmation.")));
  }
  for (const item of state.items) {
    const card = document.createElement("article"), title = document.createElement("h2");
    title.append(rowLink(item));card.append(title,node("small",ui("Срок · ", "Due · ")+date(item.due)));
    for (const t of item.topics) card.append(node("h3",t.subject),node("p",t.reason+(t.requestCount>1 ? ui(" Просьб по теме: ", " Requests on this topic · ")+t.requestCount+"." : "")));
    showEvidence(card,item.topics);
    card.append(node("h3",ui("Последняя просьба", "Latest request")),node("blockquote",item.original),node("h3",ui("Текст для отправки", "Message to send")),node("p",item.draft));
    if (item.previousError || item.blocked) card.append(node("p",item.previousError || ui("Ожидается проверка предыдущей отправки.", "The previous submission is awaiting verification.")));
    for (const [action,label] of [["confirm",item.blocked?ui("Проверить отправку", "Verify delivery"):ui("Подтвердить и отправить", "Confirm and send")],["dismiss",ui("Снять напоминание", "Dismiss reminder")]]) {
      const button=node("button",label);button.className=action==="confirm"?"button primary":"button";
      button.disabled=busy || (action==="confirm" && !item.blocked && state.sendMode==="DISABLED");
      button.addEventListener("click",()=>act(item,action));card.append(button);
    }
    queue.append(card);
  }
  const results=el("results");results.replaceChildren();
  const audit=state.audit.filter(item=>!state.communication || !item.answer);
  el("audit-title").textContent=ui("Закрытые и неоднозначные вопросы (", "Closed and ambiguous questions (")+audit.length+")";
  for (const item of audit) {
    const card=document.createElement("article"), title=node("h3",item.subject);
    card.append(rowLink(item),title,node("small",item.status==="resolved"?ui("Закрыт", "Closed"):ui("Неоднозначно", "Ambiguous")),node("p",item.reason));
    showEvidence(card,[item]);results.append(card);
  }
  const waiting=el("waiting");waiting.replaceChildren();
  el("pending-title").textContent=ui("ECN в ожидании сверки (", "ECNs awaiting review (")+state.waiting.length+")";
  for (const item of state.waiting) {
    const p=document.createElement("p");p.append(rowLink(item)," · "+(item.reason || ui("Текущая переписка ещё не проверена.", "The current conversation has not been reviewed yet.")));waiting.append(p);
  }
}
async function refresh() {
  if (loading || busy) return;
  loading=true;
  const atStart=revision;
  try {
    const response=await fetch("/api/followups"+(scopedRow ? "?row="+encodeURIComponent(scopedRow) : ""),{cache:"no-store"});
    if (!response.ok) throw Error(ui("Очередь недоступна.", "Queue unavailable."));
    const next=await response.json();
    if (!busy && revision===atStart && JSON.stringify(next)!==JSON.stringify(state)) {state=next;render();}
  } catch(e) {el("message").textContent=e.message;}
  finally {loading=false;}
}
el("analyze").onclick=async()=>{
  if (busy || !state?.configured || state.running) return;
  busy=true;revision++;render();
  try { await post("analyze",{}); state.running=true; el("message").textContent=""; }
  catch(e) {el("message").textContent=e.message;}
  finally {busy=false;render();await refresh();}
};
setInterval(()=>{if (!document.hidden) void refresh();},3000);
void refresh();
