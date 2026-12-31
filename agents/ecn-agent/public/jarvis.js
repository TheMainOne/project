import { t as ui, locale, calendarDate, manualMode } from "./i18n.js";
import { approvalForm } from "./approval-form.js";
import { routingPanel } from "./approval-routing.js";
import { learningPanel } from "./learning-links.js";
import { showAttention } from "./attention.js";
import { guidancePanel } from "./guidance.js";
import { checklistPanel, checklistTitle, isChecklist, requiredActions } from "./checklist.js";

const el = id => document.getElementById(id);
const labels = {
  QUEUED:ui("В очереди", "Queued"), ANALYZING:ui("Идёт анализ", "Analyzing"), WAITING_FOR_USER:ui("Ожидает решения", "Awaiting decision"),
  WAITING_FOR_EXTERNAL_RESPONSE:ui("Ожидает ответа", "Awaiting reply"), COMPLETED:ui("Завершено", "Completed"), STALE:ui("Устарело", "Outdated"),
  VERIFYING:ui("Ожидает сверки", "Awaiting verification"), BLOCKED:ui("Заблокировано", "Blocked"), FAILED:ui("Ошибка", "Error"), CANCELLED:ui("Отменено", "Canceled"),
  EXECUTING:ui("Выполняется", "In progress"), NEW:ui("Новая", "New"),
};
const statusText = status => labels[status] || status;
const analysisLabel=ui("Анализ ECN","ECN analysis");
const when = value => value ? new Date(value).toLocaleString(locale) : "—";
const taskPath = id => "/api/jarvis/tasks/" + encodeURIComponent(id);
let tasks = [], selected = null, current = null, system = {}, editing = false, busy = false;
let listTicket = 0, detailTicket = 0;
let displayedActions = "";
let lastFilter = "";
const route=new URLSearchParams(location.search);
let linkedChecklist=route.get("implementation");
let linkedTask=route.get("task"), linkedAction=route.get("action"), linkedEdit=route.get("edit");
let linkedPrepare=route.get("prepare"),linkedSources=route.get("sources")==="1";
let linkedDepartment=/^\d{1,2}$/.test(route.get("only") || "") ? Number(route.get("only")) : null;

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
  if (!response.ok) throw Object.assign(new Error(data.error || ui("Не удалось выполнить запрос.", "Request failed.")),{status:response.status});
  return data;
}
function notify(message = "") { el("feedback").textContent = message; }
function filteredTasks() {
  const filter = el("filter").value;
  return tasks.filter(task => !filter || task.status === filter ||
    (filter === "analysis" && !isChecklist(task)) ||
    (filter === "implementation" && isChecklist(task)) ||
    (filter === "approval" && task.needsConfirmation) || (filter === "verify" && task.needsVerification));
}
function selectFromQueue(task) {
  linkedChecklist=null;
  if (isChecklist(task) || new URLSearchParams(location.search).has("implementation")) {
    const query=isChecklist(task) ? "?implementation="+encodeURIComponent(task.rowId) : "?advanced=1";
    history.replaceState(null,"",location.pathname+query);
  }
  if (task) void openTask(task.id);
}
function queue() {
  const rows = filteredTasks();
  const filter=el("filter").value;
  const count=tasks.filter(isChecklist).length;
  el("queue-tools").hidden=!count && filter!=="implementation" && filter!=="analysis";
  el("analysis-filter").setAttribute("aria-pressed",String(filter==="analysis"));
  el("analysis-filter").textContent=analysisLabel+" · "+(tasks.length-count);
  el("checklist-filter").setAttribute("aria-pressed",String(filter==="implementation"));
  el("checklist-filter").textContent=requiredActions+" · "+count;
  el("count").textContent = String(rows.length);
  const items = rows.map(task => {
    const button = btn("", () => {
      if (!busy && (!editing || confirm(ui("Закрыть черновик и открыть задачу?", "Close the draft and open the task?")))) {
        selectFromQueue(task);
      }
    });
    button.className = "task-button";
    button.setAttribute("aria-current",String(task.id === selected));
    button.append(node("strong", isChecklist(task) ? checklistTitle(task) : task.description || "ECN " + task.ecnNumber),
      node("small", [(task.priority > 1 ? ui("Срочно", "Urgent") : ""), statusText(task.status),
        isChecklist(task) && task.progress ? task.progress.done+" / "+task.progress.total : "",
        isChecklist(task) && task.progress?.attention ? ui("Проверить · ","Review · ")+task.progress.attention : "",
        task.dueDate ? ui("Срок ", "Due ")+calendarDate(task.dueDate) : "", task.needsConfirmation ? ui("Ждёт подтверждения", "Awaiting confirmation") : "",
        task.needsVerification ? ui("Нужна сверка", "Needs review") : ""].filter(Boolean).join(" · ")));
    return button;
  });
  el("tasks").replaceChildren(...(items.length ? items : [node("p", el("filter").value ? ui("Подходящих задач нет.", "No matching tasks.") : ui("Задач пока нет.", "No tasks yet."))]));
}
function revealSelection() {
  const list=el("tasks");
  const button=list.querySelector('[aria-current="true"]');
  if (!button) return;
  const dy=button.getBoundingClientRect().top-list.getBoundingClientRect().top;
  if (dy<0 || dy+button.offsetHeight>list.clientHeight) list.scrollTop+=dy-(list.clientHeight-button.offsetHeight)/2;
}
function showSystem(status) {
  showAttention(status.proactive);
  el("chat-link").hidden=!status.chatEnabled;
  el("workflow-link").hidden=!status.workflowAvailable;
  el("workflow-link").textContent=ui("Оркестратор 2.0","Orchestrator 2.0");
  el("control-link").hidden=!status.controlEnabled;
  el("control-link").textContent=ui("Управление","Control Panel");
  el("learning-link").hidden=!status.learningEnabled;
  el("learning-link").textContent=ui("Обучение","Learning");
  el("rules-link").hidden=!status.rulesEnabled;
  el("guidance-link").hidden=!status.implementationEnabled;
  el("guidance-link").textContent=ui("Разбор архива","Archive findings");
  el("action-matrix-link").hidden=!status.implementationEnabled;
  el("action-matrix-link").textContent=ui("Матрица действий","Action matrix");
  el("backtest-link").hidden=!status.implementationEnabled;
  el("backtest-link").textContent=ui("Качество прогнозов","Backtesting");
  el("implementation-link").hidden=!status.implementationEnabled;
  el("implementation-link").textContent=ui("Обучение 4.0","Intelligent Learning 4.0");
  el("implementation-monitor-link").hidden=!status.implementationMonitorEnabled;
  el("conversations-link").hidden=!status.conversationIntelligenceEnabled;
  el("conversations-link").textContent=ui("Разбор диалогов","Conversation Intelligence");
  el("implementation-monitor-link").textContent=ui("Контроль исполнения","Implementation Monitor");
  el("rules-link").textContent=ui("Правила согласования","Approval Rules Center");
  el("shadow-link").hidden=!status.shadowEnabled;
  el("shadow-link").textContent=ui("Точность прогнозов","Shadow Mode");
  el("archive-link").hidden=!status.archiveEnabled;
  el("approval-monitor-link").hidden=!status.approvalMonitorEnabled;
  const monitor = {needs_token:ui("нужен токен", "token required"), error:ui("ошибка", "error"), syncing:ui("синхронизация", "syncing"), paused:ui("пауза", "paused"), watching:ui("наблюдение", "monitoring")};
  if (status.manualOnly) monitor.watching=manualMode.label;
  const scheduled=ui("по расписанию", "scheduled");
  const items = [
    "Smartsheet · " + (monitor[status.monitorState] || status.monitorState || ui("нет данных", "no data")),
    ui("Последний снимок · ", "Latest snapshot · ") + when(status.lastSyncAt),
    ...(status.manualOnly?[manualMode.hours]:[]),
    ui("Автоанализ · ", "Automatic analysis · ") + (!status.aiConfigured ? ui("нужен ключ AI","AI key required") :
      status.manualOnly && (status.autoAnalyze || status.numberedAnalysis) ? scheduled :
      status.autoAnalyze ? ui("все активные ECN","all active ECNs") :
      status.numberedAnalysis ? ui("новые ECN с номером","newly numbered ECNs") : ui("выключен","off")),
    ui("Подбор для всех Initial Review · ", "Approver suggestions for all Initial Review ECNs · ") + (status.autoApprovals ? status.manualOnly ? scheduled : ui("включён", "on") : ui("выключен", "off")),
    ui("Запись из задач · ", "Task submissions · ") + (status.actionsEnabled ? ui("после подтверждения", "after confirmation") : ui("выключена", "off")),
  ];
  const approvals=status.approvalSummary;
  const execution=status.implementationSummary;
  if (execution) items.push(ui("После согласования · ","Implementation · ")+execution.ecns+
    ui(" ECN  /  ждём ответа · "," ECNs  /  waiting · ")+execution.waiting+
    ui("  /  срок наступил · ","  /  due · ")+execution.overdue);
  if (approvals) {
    items.push(ui("Напоминания по согласованию · ", "Approval reminders · ")+(approvals.remindersEnabled ? ui("после подтверждения", "after confirmation") : ui("выключены", "off")));
    const unit=approvals.firstThreshold===1 ? ui(" раб. дн. · ", " business day · ") : ui(" раб. дн. · ", " business days · ");
    items.push(ui("Ждём решений · ", "Pending decisions · ")+approvals.pending+ui("   /   от ", "   /   at least ")+approvals.firstThreshold+unit+approvals.delayed);
    if (approvals.declined) items.push(ui("ECN с отказом · ", "ECNs with a decline · ")+approvals.declined);
    if (approvals.stuck) items.push(ui("Статус не обновлён · ", "Status unchanged · ")+approvals.stuck);
  }
  if (status.running && status.activeTaskId) items.push(ui("Анализируется задача ", "Analyzing task ") + status.activeTaskId);
  if (status.usage) items.push(ui("AI-запросы UTC · день ", "AI requests (UTC) · today ") + status.usage.daily + "/" + status.dailyLimit +
    ui(", месяц ", ", this month ") + status.usage.monthly + "/" + status.monthlyLimit);
  if (status.lastError) items.push(status.lastError);
  if (status.telegram) {
    const channel=status.telegram;
    items.push("Telegram · "+(channel.error || (channel.enabled ? status.manualOnly ? scheduled :
      channel.lastPollAt ? ui("подключён", "connected") : ui("подключается", "connecting") : ui("выключен", "off"))));
    if (channel.deliveries?.unknown) items.push(ui("Telegram · доставка не подтверждена: ", "Telegram · unconfirmed deliveries · ")+channel.deliveries.unknown);
    if (channel.deliveries?.failed) items.push(ui("Telegram · отклонено сообщений: ", "Telegram · rejected messages · ")+channel.deliveries.failed);
  }
  el("system").replaceChildren(...items.map(text => node("span", text)));
}
async function refresh(force = false) {
  if (busy) return;
  const ticket = ++listTicket;
  try {
    const [status, list] = await Promise.all([api("/api/jarvis/status"), api("/api/jarvis/tasks")]);
    if (ticket !== listTicket || busy) return;
    const flags=()=>[system.actionsEnabled,system.paused,system.learningStamp,system.chatEnabled,system.implementationEnabled,system.implementationMonitorEnabled,system.conversationIntelligenceEnabled,system.sapPlanEnabled].join();
    const previousFlags=flags();
    system = status; tasks = list;
    showSystem(status);
    const filter = el("filter");
    const previous = filter.value;
    const states = [...new Set(list.map(task => task.status))];
    filter.replaceChildren(new Option(ui("Все состояния", "All statuses"),""),new Option(ui("Действия к подтверждению", "Actions to confirm"),"approval"),
      new Option(ui("Действия к сверке", "Actions to verify"),"verify"),
      new Option(analysisLabel,"analysis"),new Option(requiredActions,"implementation"),...states.map(s=>new Option(statusText(s),s)));
    if (linkedChecklist && !linkedTask) filter.value="implementation";
    else if (["approval","verify","analysis","implementation",...states].includes(previous)) filter.value = previous;
    lastFilter = filter.value;
    queue();
    const summary = list.find(task => task.id === selected);
    const firstVisible = filteredTasks()[0];
    if (linkedTask) {
      const id=linkedTask;linkedTask=null;linkedChecklist=null;
      await openTask(id);
    } else if (linkedChecklist) {
      const match=list.find(task=>isChecklist(task) && String(task.rowId)===linkedChecklist);
      if (!match) { clearChecklist();return; }
      linkedChecklist=null;
      await openTask(match.id);
    } else if (!summary && isChecklist(current)) {
      clearChecklist();
    } else if (!selected && firstVisible) await openTask(firstVisible.id);
    else if (selected && (force || (!editing && summary && current &&
      (summary.updatedAt !== current.updatedAt || summary.status !== current.status ||
       (isChecklist(current) && current.sourceVersion!==summary.sourceVersion) ||
       previousFlags !== flags())))) await openTask(selected);
    else if (current && !isChecklist(current) && !editing) {
      const revision = detailTicket;
      const actions = await api(taskPath(selected)+"/actions");
      if (ticket === listTicket && revision === detailTicket && !editing && !busy &&
          JSON.stringify(actions) !== displayedActions) drawTask(current, actions);
    }
  } catch (error) { if (ticket === listTicket) notify(error.message); }
}
function clearChecklist() {
  ++detailTicket;
  // Keep a retired checklist from being silently replaced by another ECN on the next poll.
  linkedChecklist ||= (current || tasks.find(task=>task.id===selected))?.rowId;
  selected=null;current=null;
  el("task").replaceChildren(node("p",ui("Чек-лист для этой ECN не активен. Проверь статус заявки и дату последней синхронизации.",
    "No active checklist for this ECN. Check its status and the latest sync time.")));
}
async function openTask(id) {
  const ticket = ++detailTicket;
  const changed = id !== selected;
  selected = id; editing = false;
  if (changed) {
    current = null; notify(); queue();revealSelection();
    el("task").replaceChildren(node("p",ui("Загрузка задачи…", "Loading task…")));
  }
  try {
    const request=api(taskPath(id));
    const summary=tasks.find(task=>task.id===id) || await request;
    if (ticket !== detailTicket) return;
    const [task,actions]=await Promise.all([request,isChecklist(summary) ? [] : api(taskPath(id)+"/actions")]);
    if (ticket !== detailTicket) return;
    current = task;
    drawTask(task, actions);
  } catch (error) {
    if (ticket !== detailTicket) return;
    if (error.status===404 && (isChecklist(current) || isChecklist(tasks.find(task=>task.id===id)))) {
      clearChecklist();return;
    }
    current = null;
    el("task").replaceChildren(node("p",ui("Не удалось загрузить задачу.", "Could not load the task.")),btn(ui("Повторить", "Retry"),()=>openTask(id)));
    notify(error.message);
  }
}
function showAnalysis(result,reviewedRouting) {
  const block = section(ui("Результат анализа", "Analysis results"));
  block.id="analysis";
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
  for (const [key,title] of [["changes",ui("Изменения", "Changes")],["approvers",reviewedRouting ? ui("Предварительное мнение аналитика о согласующих", "Analyst’s initial assessment of approvers") : ui("Рекомендованные согласующие", "Recommended approvers")],
    ["questions",ui("Требуют уточнения", "Needs clarification")],["nextSteps",ui("Предлагаемые шаги", "Suggested steps")]]) {
    if (review?.[key]?.length) block.append(node("h4",title),...review[key].map(finding));
  }
  if (result.coverage?.length) {
    const list = node("ul");
    list.append(...result.coverage.map(text=>node("li",text)));
    block.append(node("h4",ui("Охват анализа", "Analysis coverage")),list);
  }
  if (sources.length) {
    const refs = details(ui("Использованные источники (", "Sources used (") + sources.length + ")");
    refs.id="analysis-sources";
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
  el("task").inert = true; el("tasks").inert = true; el("refresh").disabled = true; el("filter").disabled = true; el("queue-tools").inert=true;
  try {
    await operation();
    await openTask(selected);
  } catch (error) { notify(error.message); }
  finally { busy = false; el("task").inert = false; el("tasks").inert = false; el("refresh").disabled = false; el("filter").disabled = false; el("queue-tools").inert=false; }
  await refresh();
}
function proposal(action, task, onEdit) {
  const box = node("article",null,"proposal");
  box.id="action-"+action.id;
  const comment = action.type === "comment.send";
  box.append(node("h4", comment ? ui("Комментарий в Smartsheet", "Smartsheet comment") : ui("Отправка на согласование", "Submit for approval")),tag(action.status));
  if (comment) {
    box.append(node("p",action.payload.text,"text"));
    if (action.payload.discussionId) box.append(node("small",ui("Ответ в обсуждение ", "Reply in conversation ") + action.payload.discussionId));
  } else {
    box.append(node("p",ui("Новый статус ECN · Sent for Approvals", "New ECN status · Sent for Approvals")));
    const list = node("ul");
    for (const c of action.payload.contacts) list.append(node("li",c.department + " · " + (c.email || ui("Без согласующего", "No approver"))));
    box.append(list);
  }
  if (action.message) box.append(node("p",action.message));
  const buttons = node("div",null,"buttons");
  const apply = cmd => mutate(()=>api("/api/jarvis/actions/"+encodeURIComponent(action.id)+"/"+cmd,{version:action.version}));
  if (action.status === "WAITING_FOR_USER") {
    box.append(node("small",ui("Подтверждение действует до ", "Confirmation valid until ") + when(action.expiresAt)));
    const confirmBtn = btn(ui("Подтвердить и отправить", "Confirm and send"),()=>{
      if (confirm(ui("Отправить показанный ", "Send this ") + (comment ? ui("комментарий", "comment") : ui("список согласующих", "list of approvers")) + ui(" в Smartsheet для ECN ", " to Smartsheet for ECN ") + task.ecnNumber + "?")) void apply("confirm");
    },true);
    confirmBtn.disabled = !system.actionsEnabled || system.paused || task.status !== "COMPLETED" ||
      task.sourceVersion !== action.sourceVersion || new Date(action.expiresAt).getTime() <= Date.now();
    buttons.append(confirmBtn);
    if (!confirmBtn.disabled) buttons.append(btn(ui("Изменить", "Edit"),onEdit));
    buttons.append(btn(ui("Отклонить", "Reject"),()=>apply("reject")));
  }
  if (["EXECUTING","VERIFYING"].includes(action.status)) buttons.append(btn(ui("Сверить с Smartsheet", "Verify in Smartsheet"),()=>apply("verify")));
  if (buttons.childElementCount) box.append(buttons);
  if (action.history?.length) box.append(audit(action.history,ui("История действия", "Action history")));
  return box;
}
function composer(task,existing,prepare,departmentIndex) {
  const box = section(existing ? ui("Изменить предложение", "Edit proposal") : ui("Подготовить действие", "Prepare action"));
  box.id="action-editor";
  const toolbar = node("div",null,"buttons"), editor = node("div");
  const stage = (type,payload)=>mutate(()=>api(taskPath(task.id)+"/actions",{sourceVersion:task.sourceVersion,type,payload,
    ...(existing ? {replaces:{id:existing.id,version:existing.version}} : {})}));
  const cancel = btn(ui("Закрыть черновик", "Close draft"),()=>{ editing=false;if(existing)void openTask(task.id);else {editor.replaceChildren();toolbar.hidden=false;} });
  function edit() { editing=true;toolbar.hidden=true;notify();editor.replaceChildren(); }
  function editComment(){
    edit();
    const form=node("form",null,"compose"),label=node("label",ui("Текст комментария", "Comment text"),"field"),text=node("textarea");
    text.required=true;text.maxLength=10000;text.value=existing?.payload?.text ?? (task.result?.analysis?.draftComment || "");
    label.append(text);const save=node("button",ui("Подготовить к подтверждению", "Prepare for confirmation"),"primary");
    form.append(label,save);form.addEventListener("submit",e=>{ e.preventDefault(); if (text.value.trim()) void stage("comment.send",{text:text.value.trim(),
      ...(existing?.payload.discussionId ? {discussionId:existing.payload.discussionId} : {})}); });
    editor.append(form,cancel);text.focus();
  }
  async function editApproval(){
    edit();
    const ticket=detailTicket;
    try {
      const path="/api/approvals/"+encodeURIComponent(task.rowId);
      const data=await api(path);
      if (ticket!==detailTicket || !editing) return;
      if(existing && data.basis!==existing.payload.basis)throw new Error(ui("Заявка или справочник изменились. Подготовь новое предложение.", "The request or directory changed. Prepare a new proposal."));
      function show(version) {
        let changed=false;
        editor.replaceChildren();
        if (version.routing) editor.append(routingPanel(version,{onAnalyze:existing ? undefined : async input=>{
          if(changed && !confirm(ui("Заменить изменённых получателей новым предложением?", "Replace the edited recipients with the new suggestion?")))return;
          editor.inert=true;
          try {const next=await api(path+"/analyze",input);if(ticket===detailTicket && editing)show(next);}
          catch(error){if(ticket===detailTicket)notify(error.message);}
          finally{editor.inert=false;}
        }}));
        editor.append(approvalForm(version,{submitLabel:ui("Подготовить к подтверждению", "Prepare for confirmation"),initialContacts:existing?.payload.contacts,
          onMemory:existing ? undefined : async input=>{
            editor.inert=true;
            try {
              const next=await api(path+"/memory",{...input,revision:version.memory.revision});
              if(ticket===detailTicket && editing){departmentIndex=undefined;show(next);notify(ui("Память согласований обновлена.", "Approval memory updated."));}
            } catch(error){if(ticket===detailTicket)notify(error.message);}
            finally{editor.inert=false;}
          },
          onlyDepartment:version.groups[departmentIndex]?.department,onEdit:()=>{changed=true;},
          onSubmit:contacts=>stage("approval.dispatch",{basis:version.basis,contacts})}),cancel);
      }
      show(data);
    } catch(error) { if (ticket===detailTicket) {editor.append(cancel);notify(error.message);} }
  }
  toolbar.append(btn(ui("Комментарий", "Comment"),editComment));
  if(task.canPrepareApproval)toolbar.append(btn(ui("Согласование", "Approval"),editApproval));
  box.append(toolbar,editor);
  if(existing?.type==="comment.send")editComment();
  if(existing?.type==="approval.dispatch" || (prepare==="approval" && task.canPrepareApproval))void editApproval();
  return box;
}
function editDeadline(task) {
  const dialog=node("dialog"), heading=node("h2",ui("Срок работы с ECN ", "Due date for ECN ")+task.ecnNumber);
  heading.id="deadline-title";dialog.setAttribute("aria-labelledby",heading.id);
  const form=node("form"), label=node("label",ui("Дата", "Date"),"field"), date=node("input");
  date.type="date";date.value=task.dueDate || "";label.append(date);
  const buttons=node("div",null,"buttons");
  const save=node("button",ui("Сохранить", "Save"),"primary");save.type="submit";
  buttons.append(save,btn(ui("Отмена", "Cancel"),()=>dialog.close()));form.append(label,buttons);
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
  const checklist=isChecklist(task);
  const guide=task.rowId && task.ecnNumber && !["STALE","CANCELLED"].includes(task.status) ?
    guidancePanel(task.rowId,task.ecnNumber,{previous:el("task").querySelector(".guidance"),version:task.sourceVersion,
      expanded:!checklist}) : null;
  if (checklist) {
    linkedEdit=null;linkedAction=null;linkedPrepare=null;linkedDepartment=null;linkedSources=false;
    const open=new Set([...el("task").querySelectorAll("details[data-group][open]")].map(item=>item.dataset.group));
    const update=(action,decision)=>mutate(()=>api(taskPath(task.id)+"/checklist",{version:task.sourceVersion,action,decision}));
    el("task").replaceChildren(checklistPanel(task,system,update,open,guide));
    return;
  }
  const row=node("a",ui("Открыть строку ECN", "Open ECN row"));row.href="/?row="+encodeURIComponent(task.rowId);
  const content=[node("h2",task.description || "ECN "+task.ecnNumber),tag(task.status),
    node("p",[task.agent,ui("Обновлено ", "Updated ")+when(task.updatedAt),ui("Попыток ", "Attempts · ")+task.attempts].join(" · "),"muted"),row];
  if (system.implementationEnabled && task.status!=="STALE" && task.ecnNumber) {
    const link=node("a",ui("Дополнительные действия","Implementation Intelligence"));
    link.href="/jarvis/implementation?rowId="+encodeURIComponent(task.rowId);
    content.push(node("span"," · "),link);
  }
  if (system.chatEnabled && task.status!=="STALE") {
    const chat=node("a",ui("Спросить JARVIS об этой ECN", "Ask JARVIS about this ECN"));
    chat.href="/jarvis/chat?rowId="+encodeURIComponent(task.rowId);
    chat.target="_blank";chat.rel="noopener";
    content.push(node("span"," · "),chat);
  }
  if (guide) content.push(guide);
  if (Array.isArray(task.learningGuide)) {
    content.push(learningPanel(task.rowId,task.learningGuide,undefined,({kind})=>
      kind==="comment" ? {original:task.result?.analysis?.draftComment} : null));
  }
  if (task.dueDate) content.push(node("p",ui("Срок по задаче · ", "Task due date · ")+calendarDate(task.dueDate)));
  if (task.status!=="STALE") content.push(btn(task.dueDate ? ui("Изменить срок", "Change due date") : ui("Назначить срок", "Set due date"),()=>editDeadline(task)));
  if (task.reason) content.push(node("p",task.reason));
  if (task.availableAt > Date.now()) content.push(node("p",ui("Следующая попытка · ", "Next attempt · ")+when(task.availableAt)));
  if (task.dependencies?.length) {
    const deps=section(ui("Зависимости", "Dependencies"));
    for (const id of task.dependencies) deps.append(btn(tasks.find(t=>t.id===id)?.description || id,()=>openTask(id)));
    content.push(deps);
  }
  if (["BLOCKED","FAILED","WAITING_FOR_USER"].includes(task.status)) {
    if (!system.autoAnalyze && !task.numberedAnalysis) content.push(node("p",ui("Для ручного разбора открой строку ECN, выполни ИИ-разбор и верни задачу в очередь.", "For manual analysis, open the ECN row, run an AI review and requeue the task.")));
    content.push(btn(ui("Вернуть в очередь", "Requeue"),()=>mutate(()=>api(taskPath(task.id)+"/retry",{version:task.sourceVersion}))));
  }
  const reviewedRouting=task.canPrepareApproval && system.approvalReviewEnabled;
  if (task.result) content.push(showAnalysis(task.result,reviewedRouting));
  if (system.sapPlanEnabled && task.status!=="STALE") {
    const sap=node("a",ui("План действий в SAP", "SAP action plan"));
    sap.href="/?row="+encodeURIComponent(task.rowId)+"&tab=sap";content.push(sap);
  }
  if (system.communicationEnabled && task.status!=="STALE") {
    const link=node("a",ui("Переписка и ожидаемые ответы", "Conversations and pending replies"));
    link.href="/followups?row="+encodeURIComponent(task.rowId);content.push(link);
  }
  if (actions.length) {
    const staged=section(ui("Действия по задаче", "Task actions"));
    staged.append(...actions.map(action=>proposal(action,task,()=>{linkedEdit=action.id;drawTask(task,actions);})));content.push(staged);
  }
  const canEdit=task.status==="COMPLETED" && system.actionsEnabled && !system.paused;
  if (reviewedRouting || (system.approvalMemoryEnabled && task.canPrepareApproval)) {
    const link=node("a",ui("Открыть маршрут согласования", "Open approval route"));
    link.href="/approvals?row="+encodeURIComponent(task.rowId);content.push(link);
  }
  const existing=canEdit && linkedEdit && actions.find(a=>a.id===linkedEdit && a.status==="WAITING_FOR_USER" &&
    a.sourceVersion===task.sourceVersion && Date.parse(a.expiresAt)>Date.now());
  if(linkedEdit && !existing)notify(ui("Эта версия черновика уже недоступна для изменения.", "This draft version is no longer editable."));
  const prepare=linkedPrepare==="approval" && canEdit && task.canPrepareApproval;
  if(linkedPrepare==="approval" && !prepare)notify(ui("Редактор согласования доступен для разобранного ECN в Initial Review при включённой записи.", "To edit approvals, enable task submissions and select an analyzed ECN in Initial Review."));
  if (canEdit) content.push(composer(task,existing || null,prepare ? "approval" : null,linkedDepartment));
  content.push(audit(task.history,ui("История задачи", "Task history")));
  el("task").replaceChildren(...content);
  if(existing || prepare)el("action-editor")?.scrollIntoView({block:"center"});
  else if(linkedAction){
    const proposal=el("action-"+linkedAction);
    if(proposal)proposal.scrollIntoView({block:"center"});
    else notify(ui("Указанное предложение отсутствует в этой задаче.", "This proposal does not belong to the task."));
  } else if(linkedSources){
    const sources=el("analysis-sources");
    if(sources)sources.open=true;
    (sources || el("analysis"))?.scrollIntoView({block:"center"});
  }
  linkedEdit=null;linkedAction=null;linkedPrepare=null;linkedDepartment=null;linkedSources=false;
}

el("filter").addEventListener("change",()=>{
  const rows = filteredTasks();
  if (editing && !rows.some(task=>task.id===selected) && !confirm(ui("Закрыть черновик и изменить фильтр?", "Close the draft and change the filter?"))) {
    el("filter").value=lastFilter;
    return;
  }
  lastFilter=el("filter").value;
  linkedChecklist=null;
  queue();
  if (rows.some(task=>task.id===selected)) { revealSelection();return; }
  selectFromQueue(rows[0]);
  if (!rows.length) {
    ++detailTicket;selected=null;current=null;editing=false;notify();
    el("task").replaceChildren(node("p",ui("Подходящих задач нет.", "No matching tasks.")));
  }
});
for (const [id,value] of [["analysis-filter","analysis"],["checklist-filter","implementation"]]) {
  el(id).addEventListener("click",()=>{
    const filter=el("filter");
    filter.value=filter.value===value ? "" : value;
    filter.dispatchEvent(new Event("change"));
  });
}
el("refresh").addEventListener("click",()=>{
  if (!editing || confirm(ui("Обновить задачу и закрыть черновик?", "Refresh the task and close the draft?"))) { notify();void refresh(true); }
});
void refresh();
setInterval(()=>{ if (!document.hidden) void refresh(); },10000);
