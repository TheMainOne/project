import { t as ui, locale, calendarDate } from "./i18n.js";
import { renderCommunication } from "./communication.js";

const el = id => document.getElementById(id);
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
