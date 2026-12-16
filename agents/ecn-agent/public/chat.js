import { t, locale } from "./i18n.js";

const el=id=>document.getElementById(id);
const node=(tag,text,cls)=>{
  const item=document.createElement(tag);
  if (text) item.textContent=text;
  if (cls) item.className=cls;
  return item;
};
function button(text,click,cls) {
  const item=node("button",text,cls);
  item.type="button";
  item.onclick=click;
  return item;
}
function label(id,text) {
  el(id).title=text;
  el(id).setAttribute("aria-label",text);
}
const when=value=>new Date(value).toLocaleString(locale,{dateStyle:"short",timeStyle:"short"});
const endpoint="/api/jarvis/chat";
const question=el("question"), log=el("transcript"), warning=el("warning");
const newChat=t("Новый чат","New chat");
const refreshLabel=t("Обновить историю","Refresh history");
const sendLabel=t("Отправить","Send");
el("new-chat").querySelector("span").textContent=newChat;
el("send").querySelector("span").textContent=sendLabel;
el("history-title").textContent=t("История","History");
el("shortcut").textContent=t("Shift + Enter для новой строки","Shift + Enter for a new line");
el("ai-control").querySelector("span").textContent=t("Разрешить ИИ","Allow AI");
label("new-chat",newChat);
label("history-toggle",el("history-title").textContent);
label("refresh",refreshLabel);
label("delete",t("Удалить чат","Delete chat"));
label("send",sendLabel);
question.placeholder=t("Спроси об ECN, материале или согласовании…","Ask about an ECN, material or approval…");
question.setAttribute("aria-label",t("Вопрос для JARVIS","Question for JARVIS"));

let data, thread, context, busy=false, retryInput;
const previousId=()=>thread?.turns.at(-1)?.requestId ?? null;
const useAi=()=>Boolean(data?.aiEnabled && el("allow-ai").checked);
try { el("allow-ai").checked=localStorage.getItem("jarvis.chat.ai")!=="off"; }
catch { el("allow-ai").checked=false; }
function privacy() {
  el("privacy").textContent=useAi() ?
    t("Для сложных вопросов JARVIS может передать в OpenAI вопрос и фрагменты данных. Чат не меняет Smartsheet.",
      "For complex questions, JARVIS may send your question and relevant excerpts to OpenAI. Chat cannot change Smartsheet.") :
    t("Поиск по сохранённым данным без запросов в OpenAI. Чат не меняет Smartsheet.",
      "Searches saved data without contacting OpenAI. Chat cannot change Smartsheet.");
}
el("allow-ai").onchange=()=>{
  try { localStorage.setItem("jarvis.chat.ai",useAi() ? "on" : "off"); } catch { /* Only this page. */ }
  privacy();
};

async function api(suffix="",body) {
  let response,result;
  try {
    response=await fetch(endpoint+suffix,{cache:"no-store",signal:AbortSignal.timeout(body ? 150000 : 20000),
      ...(body && {method:"POST",headers:{"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify(body)})});
    result=await response.json();
  } catch {
    throw new Error(t("Нет ответа от JARVIS. Проверь подключение и повтори запрос.","No response from JARVIS. Check the connection and try again."));
  }
  if (!response.ok) throw Object.assign(new Error(result.error || t("Запрос не выполнен.","Request failed.")),{status:response.status});
  return result;
}
function controls() {
  el("send").disabled=busy || !question.value.trim();
  el("limit").textContent=question.value.length+" / "+question.maxLength;
  el("limit").hidden=question.value.length<1800;
  el("shortcut").hidden=!el("limit").hidden;
  el("new-chat").disabled=busy || !data;
  el("delete").disabled=el("refresh").disabled=el("allow-ai").disabled=el("history-toggle").disabled=busy;
  el("threads").inert=busy;
  question.readOnly=busy;
}
function alertUser(text,action,caption) {
  warning.hidden=!text;
  warning.querySelector("span").textContent=text || "";
  const retry=warning.querySelector("button");
  retry.hidden=!action;
  retry.onclick=action || null;
  retry.textContent=caption || t("Повторить","Retry");
}
async function perform(message,operation,onError) {
  if (busy) return;
  busy=true;
  controls();
  alertUser();
  el("progress").textContent=message;
  try { await operation(); }
  catch (error) { onError(error); }
  finally {
    busy=false;
    controls();
    el("progress").textContent="";
  }
}

// Only allow links back to application views, even for saved messages.
const views=new Set(["/","/approvals","/followups","/jarvis","/jarvis/approval-monitor","/jarvis/archive","/jarvis/learning"]);
function reference(text,path) {
  if (typeof path==="string" && path.startsWith("/") && !path.startsWith("//") && URL.canParse(path,location.origin)) {
    const url=new URL(path,location.origin);
    if (url.origin===location.origin && views.has(url.pathname)) {
      const link=node("a",text+" ↗");
      link.href=url.href;link.target="_blank";link.rel="noopener noreferrer";
      return link;
    }
  }
  return node("span",text);
}
function reminder(draft) {
  const block=node("section","","draft"), body=node("p",draft.text);
  body.lang="en";
  const actions=node("div");
  const copy=button(t("Копировать","Copy"),async()=>{
    try {
      await navigator.clipboard.writeText(draft.text);
      copy.textContent=t("Скопировано","Copied");
    } catch {
      window.getSelection().selectAllChildren(body);
      copy.textContent=t("Нажми Ctrl+C","Press Ctrl+C");
    }
  });
  actions.append(copy,reference(t("Проверить напоминание","Review reminder"),draft.url));
  block.append(node("strong",t("Черновик · ","Draft · ")+draft.label),body,actions);
  return block;
}
function turnView(turn) {
  const box=node("article","","turn");
  const meta=node("div","","meta");
  meta.append(node("strong","JARVIS"),node("span",turn.mode==="ai" ? "OpenAI" : t("Локальный поиск","Local search")));
  if (turn.lastSyncAt) meta.append(node("span",t("Снимок от ","Snapshot from ")+when(turn.lastSyncAt)));
  meta.append(node("time",when(turn.createdAt)));
  box.append(node("p",turn.question,"question"),meta,node("p",turn.answer,"answer"));
  if (turn.notice) box.append(node("p",turn.notice,"notice"));
  for (const draft of turn.drafts || []) box.append(reminder(draft));
  if (turn.sources?.length) {
    const refs=node("details","","sources"), list=node("ul");
    refs.open=turn.sources.length<=3;
    for (const source of turn.sources) {
      const li=node("li");
      li.append(reference(source.label,source.url));
      if (source.detail) li.append(node("small",source.detail));
      list.append(li);
    }
    refs.append(node("summary",t("Источники","Sources")+" ("+turn.sources.length+")"),list);
    box.append(refs);
  }
  return box;
}
function welcome() {
  const box=node("div","","welcome"), starters=node("div","","starters");
  const prompts=context ? [
    [t("Статус","Status"),t("Какой статус у этой ECN?","What is the status of this ECN?")],
    [t("Обсуждение","Conversation"),t("Покажи последние комментарии.","Show the latest comments.")],
    [t("Маршрут","Routing"),t("Почему предложен отдел Quality?","Why was Quality suggested?")],
    [t("Согласующие","Approvers"),t("Кто ещё должен согласовать эту ECN?","Who still needs to approve it?")],
  ] : [
    [t("Приоритеты","Priorities"),t("Какие ECN требуют моего внимания?","Which ECNs need my attention?")],
    data.monitorEnabled ? [t("Задержки","Delays"),t("Какие согласования просрочены?","Which approvals are overdue?")] :
      ["Initial Review",t("Какие ECN на этапе Initial Review?","Which ECNs are in Initial Review?")],
    [t("Завершение","Completion"),t("Какие ECN можно закрыть?","Which ECNs are ready to close?")],
    data.monitorEnabled ? [t("Напоминания","Reminders"),t("Подготовь напоминания по согласованиям, которые ждут решения больше 5 рабочих дней.",
      "Prepare reminders for approvals pending for over 5 business days.")] :
      [t("Согласования","Approvals"),t("Какие ECN ожидают согласования?","Which ECNs are awaiting approval?")],
  ];
  if (context && data.learningEnabled) prompts.push([
    t("Обучение","Learning"),t("Что ты запомнил для этой ECN?","What have you learned for this ECN?")
  ]);
  for (const [title,prompt] of prompts) {
    const choose=button("",()=>{
      if (busy || (question.value.trim() && !confirm(t("Заменить текст вопроса?","Replace your question?")))) return;
      question.value=prompt;
      controls();
      question.focus();
    },"starter");
    choose.append(node("strong",title),node("span",prompt));
    starters.append(choose);
  }
  box.append(node("h3",context?.ecnNumber ? "ECN "+context.ecnNumber :
    t("Что проверим в ECN?","What would you like to check?")),
    node("p",t("Задай вопрос на русском или английском. Выбери пример, чтобы изменить его перед отправкой.",
      "Ask in English or Russian. Pick an example to edit it before sending.")),starters);
  return box;
}

function showHistory(open) {
  document.querySelector(".chat-layout").classList.toggle("show-history",open);
  el("history-toggle").setAttribute("aria-expanded",String(open));
}
function draw({latest=false}={}) {
  const entries=data.threads.map(item=>{
    const select=button("",()=>load(item.id),"thread");
    select.setAttribute("aria-current",String(item.id===thread?.id));
    select.append(node("strong",item.title),node("time",when(item.updatedAt)));
    return select;
  });
  if (!entries.length) entries.push(node("p",t("Здесь появятся сохранённые чаты.","Saved conversations will appear here."),"muted"));
  el("threads").replaceChildren(...entries);
  el("thread-title").textContent=thread?.title || newChat;
  el("delete").hidden=!thread;
  el("snapshot").textContent=data.lastSyncAt ? t("Снимок ECF от ","ECF snapshot from ")+when(data.lastSyncAt) :
    t("Нет снимка ECF","No ECF snapshot");
  el("monitor-link").hidden=!data.monitorEnabled;
  el("followups-link").hidden=!data.followupsEnabled;
  el("ai-control").hidden=!data.aiEnabled;
  el("ask").hidden=false;
  el("context").hidden=!context;
  if (context) {
    el("context").replaceChildren(reference(context.ecnNumber ? "ECN "+context.ecnNumber :
      t("Выбранная строка","Selected row"),"/?row="+encodeURIComponent(context.rowId)));
    if (!thread) {
      const remove=button("×",()=>{if (!busy) {context=null;draw();}});
      remove.setAttribute("aria-label",t("Убрать привязку к ECN","Remove ECN context"));
      el("context").append(remove);
    }
  }
  privacy();
  showHistory(false);
  const query=thread ? "?thread="+thread.id : context ? "?rowId="+encodeURIComponent(context.rowId) : "";
  history.replaceState(null,"",location.pathname+query);
  log.replaceChildren();
  if (thread?.truncated) log.append(node("p",t("Показаны последние 40 вопросов.","Showing the last 40 questions."),"notice"));
  if (!thread) log.append(welcome());
  else {
    log.append(...thread.turns.map(turnView));
    const last=log.lastElementChild;
    if (latest && last?.firstElementChild.offsetHeight>log.clientHeight/2) last.querySelector(".meta").scrollIntoView();
    else last?.scrollIntoView({block:latest ? "start" : "end"});
  }
}
function reset() {
  question.value="";
  retryInput=null;
  thread=context=null;
  alertUser();
  draw();
  controls();
}
function canLeave() {
  return !question.value.trim() || confirm(t("Удалить неотправленный вопрос?","Discard your unsent question?"));
}
function load(id,rowId,keepQuestion=false) {
  if (busy || (!keepQuestion && !canLeave())) return;
  showHistory(false);
  void perform(t("Загрузка чатов…","Loading chats…"),async()=>{
    let overview,next;
    try {
      overview=await api(!id && rowId ? "?rowId="+encodeURIComponent(rowId) : "");
      next=id && overview.threads.some(item=>item.id===id) ? await api("/"+id) : null;
    } catch (error) {
      if ((!id && !rowId) || ![400,404].includes(error.status)) throw error;
      overview=await api();
    }
    data=overview;
    thread=next;
    context=thread?.context || (!id && data.context) || null;
    if (!keepQuestion) question.value="";
    retryInput=null;
    draw();
    if ((id && !thread) || (!id && rowId && !context))
      alertUser(t("Чат или ECN больше недоступны. Открыт новый чат.","The chat or ECN is no longer available. Started a new chat."));
  },error=>alertUser(error.message,()=>load(id,rowId,keepQuestion)));
}
function ask() {
  if (!data || busy || !question.value.trim()) return;
  const text=question.value.trim(), ai=useAi();
  // Reuse the exact request after a lost response. The server checks the
  // previous turn as well, so a stale tab cannot append to another answer.
  if (retryInput?.question!==text || retryInput.useAi!==ai || retryInput.rowId!==(thread ? undefined : context?.rowId)) {
    retryInput={threadId:thread?.id || crypto.randomUUID(),requestId:crypto.randomUUID(),
      previousRequestId:previousId(),question:text,useAi:ai,...(!thread && context && {rowId:context.rowId})};
  }
  void perform(t("Проверяю данные ECN…","Checking ECN data…"),async()=>{
    const result=await api("",retryInput);
    thread=result;
    context=result.context || null;
    const {id,title,updatedAt}=result;
    data.threads=[{id,title,updatedAt},...data.threads.filter(item=>item.id!==id)];
    data.lastSyncAt=result.turns.at(-1)?.lastSyncAt || data.lastSyncAt;
    retryInput=null;
    question.value="";
    draw({latest:true});
    question.focus({preventScroll:true});
  },error=>{
    if (error.status===409 || error.status===404) alertUser(error.message,()=>load(retryInput.threadId,null,true),refreshLabel);
    else alertUser(error.message,ask);
  });
}
el("ask").onsubmit=event=>{event.preventDefault();ask();};
question.oninput=controls;
question.onkeydown=event=>{
  if (event.key==="Enter" && !event.shiftKey && !event.isComposing) {event.preventDefault();ask();}
};
el("new-chat").onclick=()=>{if (canLeave()) {reset();question.focus();}};
el("history-toggle").onclick=()=>showHistory(el("history-toggle").getAttribute("aria-expanded")!=="true");
document.addEventListener("keydown",event=>{if (event.key==="Escape") showHistory(false);});
el("refresh").onclick=()=>load(thread?.id,context?.rowId,true);
el("delete").onclick=()=>{
  if (busy || !thread || !confirm(t("Удалить этот чат из общей истории вместе с неотправленным вопросом? Отменить удаление нельзя.",
    "Delete this conversation from shared history along with any unsent question? This cannot be undone."))) return;
  void perform(t("Удаляю чат…","Deleting chat…"),async()=>{
    await api("/"+thread.id+"/delete",{previousRequestId:previousId()});
    data.threads=data.threads.filter(item=>item.id!==thread.id);
    reset();
  },error=>alertUser(error.message,el("refresh").onclick,refreshLabel));
};
const route=new URLSearchParams(location.search);
load(route.get("thread"),route.get("rowId"));
