import { approvalForm } from "./approval-form.js";

const el = id => document.getElementById(id);
const labels = {
  QUEUED:"В очереди", ANALYZING:"Идёт анализ", WAITING_FOR_USER:"Ожидает решения",
  WAITING_FOR_EXTERNAL_RESPONSE:"Ожидает ответа", COMPLETED:"Завершено", STALE:"Устарело",
  VERIFYING:"Ожидает сверки", BLOCKED:"Заблокировано", FAILED:"Ошибка", CANCELLED:"Отменено",
  EXECUTING:"Выполняется", NEW:"Новая",
};
const statusText = status => labels[status] || status;
const when = value => value ? new Date(value).toLocaleString("ru-RU") : "—";
const taskPath = id => "/api/jarvis/tasks/" + encodeURIComponent(id);
let tasks = [], selected = null, current = null, system = {}, editing = false, busy = false;
let listTicket = 0, detailTicket = 0;
let displayedActions = "";
let lastFilter = "";

function node(tag, text, className) {
  const item = document.createElement(tag);
  if (text != null) item.textContent = text;
  if (className) item.className = className;
  return item;
}
function btn(label, handler, primary = false) {
  const item = node("button", label, primary ? "primary" : "");
  item.type = "button";
  item.addEventListener("click", handler);
  return item;
}
function tag(status) {
  const badge = node("span", statusText(status), "tag");
  badge.dataset.status = status;
  return badge;
}
function section(title) {
  const block = node("section", null, "section");
  block.append(node("h3", title));
  return block;
}
function details(title) {
  const block = node("details");
  block.append(node("summary", title));
  return block;
}
async function api(path, body) {
  const response = await fetch(path, body === undefined ? {cache:"no-store"} : {
    method:"POST", headers:{"Content-Type":"application/json","X-ECN-UI":"1"}, body:JSON.stringify(body),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Не удалось выполнить запрос.");
  return data;
}
function notify(message = "") { el("feedback").textContent = message; }
function filteredTasks() {
  const filter = el("filter").value;
  return tasks.filter(task => !filter || task.status === filter ||
    (filter === "approval" && task.needsConfirmation) || (filter === "verify" && task.needsVerification));
}
function queue() {
  const rows = filteredTasks();
  el("count").textContent = String(rows.length);
  const items = rows.map(task => {
    const button = btn("", () => {
      if (!busy && (!editing || confirm("Закрыть черновик и открыть задачу?"))) void openTask(task.id);
    });
    button.className = "task-button";
    button.setAttribute("aria-current",String(task.id === selected));
    button.append(node("strong", task.description || "ECN " + task.ecnNumber),
      node("small", [(task.priority > 1 ? "Срочно" : ""), statusText(task.status),
        task.dueDate ? "Срок "+task.dueDate : "", task.needsConfirmation ? "Ждёт подтверждения" : "",
        task.needsVerification ? "Нужна сверка" : ""].filter(Boolean).join(" · ")));
    return button;
  });
  el("tasks").replaceChildren(...(items.length ? items : [node("p", el("filter").value ? "Подходящих задач нет." : "Задач пока нет.")]));
}
function showSystem(status) {
  const monitor = {needs_token:"нужен токен", error:"ошибка", syncing:"синхронизация", paused:"пауза", watching:"наблюдение"};
  const items = [
    "Smartsheet · " + (monitor[status.monitorState] || status.monitorState || "нет данных"),
    "Последний снимок · " + when(status.lastSyncAt),
    "Автоанализ · " + (status.autoAnalyze ? (status.aiConfigured ? "включён" : "нужен ключ AI") : "выключен"),
    "Подбор для всех Initial Review · " + (status.autoApprovals ? "включён" : "выключен"),
    "Запись в Smartsheet · " + (status.actionsEnabled ? "после подтверждения" : "выключена"),
  ];
  if (status.running && status.activeTaskId) items.push("Анализируется задача " + status.activeTaskId);
  if (status.usage) items.push("AI-запросы UTC · день " + status.usage.daily + "/" + status.dailyLimit +
    ", месяц " + status.usage.monthly + "/" + status.monthlyLimit);
  if (status.lastError) items.push(status.lastError);
  el("system").replaceChildren(...items.map(text => node("span", text)));
}
async function refresh(force = false) {
  if (busy) return;
  const ticket = ++listTicket;
  try {
    const [status, list] = await Promise.all([api("/api/jarvis/status"), api("/api/jarvis/tasks")]);
    if (ticket !== listTicket || busy) return;
    const previousFlags = [system.actionsEnabled,system.paused].join();
    system = status; tasks = list;
    showSystem(status);
    const filter = el("filter");
    const previous = filter.value;
    const states = [...new Set(list.map(task => task.status))];
    filter.replaceChildren(new Option("Все состояния",""),new Option("Действия к подтверждению","approval"),
      new Option("Действия к сверке","verify"),...states.map(s=>new Option(statusText(s),s)));
    if (["approval","verify",...states].includes(previous)) filter.value = previous;
    lastFilter = filter.value;
    queue();
    const summary = list.find(task => task.id === selected);
    const firstVisible = filteredTasks()[0];
    if (!selected && firstVisible) await openTask(firstVisible.id);
    else if (selected && (force || (!editing && summary && current &&
      (summary.updatedAt !== current.updatedAt || summary.status !== current.status ||
       previousFlags !== [system.actionsEnabled,system.paused].join())))) await openTask(selected);
    else if (current && !editing) {
      const revision = detailTicket;
      const actions = await api(taskPath(selected)+"/actions");
      if (ticket === listTicket && revision === detailTicket && !editing && !busy &&
          JSON.stringify(actions) !== displayedActions) drawTask(current, actions);
    }
  } catch (error) { if (ticket === listTicket) notify(error.message); }
}
async function openTask(id) {
  const ticket = ++detailTicket;
  const changed = id !== selected;
  selected = id; editing = false;
  if (changed) {
    current = null; notify(); queue();
    el("task").replaceChildren(node("p","Загрузка задачи…"));
  }
  try {
    const [task, actions] = await Promise.all([api(taskPath(id)),api(taskPath(id)+"/actions")]);
    if (ticket !== detailTicket) return;
    current = task;
    drawTask(task, actions);
  } catch (error) {
    if (ticket !== detailTicket) return;
    current = null;
    el("task").replaceChildren(node("p","Не удалось загрузить задачу."),btn("Повторить",()=>openTask(id)));
    notify(error.message);
  }
}
function showAnalysis(result) {
  const block = section("Результат анализа");
  const sources = result.sources || [];
  const names = new Map(sources.map(s=>[s.id,s.label || s.id]));
  const review = result.analysis;
  function finding(item) {
    const entry = node("div");
    entry.append(node("p",item.text,"text"));
    if (item.sources?.length) entry.append(node("small",item.sources.map(id=>names.get(id) || id).join(" · ")));
    return entry;
  }
  if (review?.summary) block.append(finding(review.summary));
  for (const [key,title] of [["changes","Изменения"],["approvers","Рекомендованные согласующие"],
    ["questions","Требуют уточнения"],["nextSteps","Предлагаемые шаги"]]) {
    if (review?.[key]?.length) block.append(node("h4",title),...review[key].map(finding));
  }
  if (result.coverage?.length) {
    const list = node("ul");
    list.append(...result.coverage.map(text=>node("li",text)));
    block.append(node("h4","Охват анализа"),list);
  }
  if (sources.length) {
    const refs = details("Использованные источники (" + sources.length + ")");
    for (const source of sources) refs.append(node("strong",source.label || source.id),node("p",source.text,"text"));
    block.append(refs);
  }
  block.append(node("small",[result.model,when(result.createdAt)].filter(Boolean).join(" · ")));
  return block;
}
function audit(entries, heading) {
  const history = details(heading);
  const list = node("ol");
  for (const event of entries || []) {
    list.append(node("li",[when(event.at),statusText(event.status),event.reason || event.message].filter(Boolean).join(" · ")));
  }
  history.append(list);
  return history;
}
async function mutate(operation) {
  if (busy) return;
  busy = true; ++listTicket; ++detailTicket; notify();
  el("task").inert = true; el("tasks").inert = true; el("refresh").disabled = true; el("filter").disabled = true;
  try {
    await operation();
    await openTask(selected);
  } catch (error) { notify(error.message); }
  finally { busy = false; el("task").inert = false; el("tasks").inert = false; el("refresh").disabled = false; el("filter").disabled = false; }
  await refresh();
}
function proposal(action, task) {
  const box = node("article",null,"proposal");
  const comment = action.type === "comment.send";
  box.append(node("h4", comment ? "Комментарий в Smartsheet" : "Отправка на согласование"),tag(action.status));
  if (comment) {
    box.append(node("p",action.payload.text,"text"));
    if (action.payload.discussionId) box.append(node("small","Ответ в обсуждение " + action.payload.discussionId));
  } else {
    box.append(node("p","Новый статус ECN · Sent for Approvals"));
    const list = node("ul");
    for (const c of action.payload.contacts) list.append(node("li",c.department + " · " + (c.email || "Без согласующего")));
    box.append(list);
  }
  if (action.message) box.append(node("p",action.message));
  const buttons = node("div",null,"buttons");
  const apply = cmd => mutate(()=>api("/api/jarvis/actions/"+encodeURIComponent(action.id)+"/"+cmd,{version:action.version}));
  if (action.status === "WAITING_FOR_USER") {
    box.append(node("small","Подтверждение действует до " + when(action.expiresAt)));
    const confirmBtn = btn("Подтвердить и отправить",()=>{
      if (confirm("Отправить показанный " + (comment ? "комментарий" : "список согласующих") + " в Smartsheet для ECN " + task.ecnNumber + "?")) void apply("confirm");
    },true);
    confirmBtn.disabled = !system.actionsEnabled || system.paused || task.status !== "COMPLETED" ||
      task.sourceVersion !== action.sourceVersion || new Date(action.expiresAt).getTime() <= Date.now();
    buttons.append(confirmBtn,btn("Отклонить",()=>apply("reject")));
  }
  if (["EXECUTING","VERIFYING"].includes(action.status)) buttons.append(btn("Сверить с Smartsheet",()=>apply("verify")));
  if (buttons.childElementCount) box.append(buttons);
  if (action.history?.length) box.append(audit(action.history,"История действия"));
  return box;
}
function composer(task) {
  const box = section("Подготовить действие");
  const toolbar = node("div",null,"buttons"), editor = node("div");
  const stage = (type,payload)=>mutate(()=>api(taskPath(task.id)+"/actions",{sourceVersion:task.sourceVersion,type,payload}));
  const cancel = btn("Закрыть черновик",()=>{ editing=false;editor.replaceChildren();toolbar.hidden=false; });
  function edit() { editing=true;toolbar.hidden=true;notify();editor.replaceChildren(); }
  toolbar.append(btn("Комментарий",()=>{
    edit();
    const form=node("form",null,"compose"),label=node("label","Текст комментария","field"),text=node("textarea");
    text.required=true;text.maxLength=10000;text.value=task.result?.analysis?.draftComment || "";
    label.append(text);const save=node("button","Подготовить к подтверждению","primary");
    form.append(label,save);form.addEventListener("submit",e=>{ e.preventDefault(); if (text.value.trim()) void stage("comment.send",{text:text.value.trim()}); });
    editor.append(form,cancel);text.focus();
  }));
  if (task.canPrepareApproval) toolbar.append(btn("Согласование",async()=>{
    edit();
    const ticket=detailTicket;
    try {
      const data=await api("/api/approvals/"+encodeURIComponent(task.rowId));
      if (ticket!==detailTicket || !editing) return;
      editor.append(approvalForm(data,{submitLabel:"Подготовить к подтверждению",
        onSubmit:contacts=>stage("approval.dispatch",{basis:data.basis,contacts})}),cancel);
    } catch(error) { if (ticket===detailTicket) {editor.append(cancel);notify(error.message);} }
  }));
  box.append(toolbar,editor);
  return box;
}
function editDeadline(task) {
  const dialog=node("dialog"), heading=node("h2","Срок работы с ECN "+task.ecnNumber);
  heading.id="deadline-title";dialog.setAttribute("aria-labelledby",heading.id);
  const form=node("form"), label=node("label","Дата","field"), date=node("input");
  date.type="date";date.value=task.dueDate || "";label.append(date);
  const buttons=node("div",null,"buttons");
  const save=node("button","Сохранить","primary");save.type="submit";
  buttons.append(save,btn("Отмена",()=>dialog.close()));form.append(label,buttons);
  form.addEventListener("submit",event=>{
    event.preventDefault();
    const dueDate=date.value || null;
    dialog.close();
    if (dueDate!==task.dueDate) void mutate(()=>api(taskPath(task.id)+"/deadline",
      {version:task.sourceVersion,previousDueDate:task.dueDate,dueDate}));
  });
  dialog.append(heading,form);document.body.append(dialog);
  dialog.addEventListener("close",()=>dialog.remove(),{once:true});
  dialog.showModal();
}
function drawTask(task, actions) {
  displayedActions = JSON.stringify(actions);
  const row=node("a","Открыть строку ECN");row.href="/?row="+encodeURIComponent(task.rowId);
  const content=[node("h2",task.description || "ECN "+task.ecnNumber),tag(task.status),
    node("p",[task.agent,"Обновлено "+when(task.updatedAt),"Попыток "+task.attempts].join(" · "),"muted"),row];
  if (task.dueDate) content.push(node("p","Срок по задаче · "+task.dueDate));
  if (task.status!=="STALE") content.push(btn(task.dueDate ? "Изменить срок" : "Назначить срок",()=>editDeadline(task)));
  if (task.reason) content.push(node("p",task.reason));
  if (task.availableAt > Date.now()) content.push(node("p","Следующая попытка · "+when(task.availableAt)));
  if (task.dependencies?.length) {
    const deps=section("Зависимости");
    for (const id of task.dependencies) deps.append(btn(tasks.find(t=>t.id===id)?.description || id,()=>openTask(id)));
    content.push(deps);
  }
  if (["BLOCKED","FAILED","WAITING_FOR_USER"].includes(task.status)) {
    if (!system.autoAnalyze) content.push(node("p","Для ручного разбора открой строку ECN, выполни ИИ-разбор и верни задачу в очередь."));
    content.push(btn("Вернуть в очередь",()=>mutate(()=>api(taskPath(task.id)+"/retry",{version:task.sourceVersion}))));
  }
  if (task.result) content.push(showAnalysis(task.result));
  if (actions.length) {
    const staged=section("Действия по задаче");
    staged.append(...actions.map(action=>proposal(action,task)));content.push(staged);
  }
  if (task.status==="COMPLETED" && system.actionsEnabled && !system.paused) content.push(composer(task));
  content.push(audit(task.history,"История задачи"));
  el("task").replaceChildren(...content);
}

el("filter").addEventListener("change",()=>{
  const rows = filteredTasks();
  if (editing && !rows.some(task=>task.id===selected) && !confirm("Закрыть черновик и изменить фильтр?")) {
    el("filter").value=lastFilter;
    return;
  }
  lastFilter=el("filter").value;
  queue();
  if (rows.some(task=>task.id===selected)) return;
  if (rows.length) void openTask(rows[0].id);
  else {
    ++detailTicket;selected=null;current=null;editing=false;notify();
    el("task").replaceChildren(node("p","Подходящих задач нет."));
  }
});
el("refresh").addEventListener("click",()=>{
  if (!editing || confirm("Обновить задачу и закрыть черновик?")) { notify();void refresh(true); }
});
void refresh();
setInterval(()=>{ if (!document.hidden) void refresh(); },10000);
