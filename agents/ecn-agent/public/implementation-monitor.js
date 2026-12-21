import { calendarDate, locale, switchingLanguage, t } from "./i18n.js";

const el=id=>document.getElementById(id);
const endpoint="/api/jarvis/implementation-monitor";
const title=t("Контроль исполнения","Implementation Monitor");
const ownerMissing=t("Без исполнителя","Unassigned");
const noDate=t("Без срока","No due date");
const due=t("Срок наступил","Due");
const text={
  title,sheet:t("Лист ECN","ECN sheet"),stage:t("После согласования","After approval"),
  refresh:t("Обновить","Refresh"),snapshot:t("Загрузка…","Loading…"),
  heading:t("Очередь действий","Action queue"),reset:t("Сбросить фильтры","Clear filters"),
  what:t("Действие и ответственный","Action and owner"),status:t("Статус","Status"),due:t("Срок","Due date"),
  "edit-title":t("Ответственный и срок","Owner and due date"),
  "email-label":t("Email ответственного","Owner email"),"deadline-label":t("Срок выполнения","Due date"),
  "edit-note":t("Изменения сохранятся только в JARVIS. Оставь поле пустым, чтобы вернуть автоматическое значение.",
    "Changes stay in JARVIS. Leave a field blank to use its automatic value."),
  cancel:t("Отмена","Cancel"),save:t("Сохранить","Save"),
  "draft-title":t("Черновик напоминания","Reminder draft"),
  "draft-note":t("Проверь адресата и текст перед копированием. JARVIS ничего не отправит.",
    "Check the recipient and text before copying. JARVIS will not send a message."),
  close:t("Закрыть","Close"),copy:t("Скопировать текст","Copy text"),
};
document.title="JARVIS · "+title;
for (const [id,value] of Object.entries(text)) el(id).textContent=value;
const search=el("search"), action=el("action"), owner=el("owner");
search.placeholder=t("ECN, площадка, текст или email","ECN, site, text or email");
search.setAttribute("aria-label",search.placeholder);
action.setAttribute("aria-label",t("Действие","Action"));
owner.setAttribute("aria-label",t("Ответственный","Owner"));
const phases={todo:t("К выполнению","To do"),review:t("Уточнить","Check"),waiting:t("Ждём ответа","Waiting")};
const states={
  requested:t("Запрошено","Requested"),pending:t("Ожидается","Pending"),completed:t("Выполнено","Done"),
  conflict:t("Противоречие","Conflict"),unclear:t("Уточнить","Unclear"),notRequired:t("Не требуется","Not required"),
};
const sources={
  manual:t("Вручную","Manual"),discussion:t("Обсуждение","Discussion"),note:"Comment/Updates",
  observed:t("Первое наблюдение","First observed"),field:t("Поле ECN","ECN field"),description:t("Описание","Description"),
};
const actions={
  planning:"Planning Review",purchasing:"Purchasing Review",pricing:"Pricing Review",purchasingPlanning:"Purchasing / Planning",
  customerNotification:t("Уведомление клиента","Customer notification"),drawings:t("Чертежи","Drawings"),
  costRoll:"Cost Roll",packagingSpec:t("Спецификация упаковки","Packaging specification"),sap:"SAP",
  verify:t("Проверка выполнения","Verify implementation"),close:t("Закрытие ECN","Close ECN"),
};
const groups={
  all:[t("Все действия","Open actions"),()=>true],
  overdue:[due,i=>i.overdue],
  waiting:[phases.waiting,i=>i.phase==="waiting"],
  todo:[phases.todo,i=>i.phase==="todo"],
  review:[t("Нужна проверка","Needs review"),i=>i.phase==="review"],
  unassigned:[ownerMissing,i=>!i.owner],
};
const editor=el("editor"),reminder=el("reminder"),email=el("email"),deadline=el("deadline"),draft=el("draft");
email.maxLength=254;
const initial=new URLSearchParams(location.search);
let linkedRow=initial.get("rowId") || initial.get("row"), linkedAction=initial.get("action");
let report,selected,rendered,edit,group="all",pending,saving=false,offline=false;
const key=i=>i.id+"/"+i.action;
const taskName=i=>"ECN "+i.number+" · "+(actions[i.action] || i.label);
function node(tag,value,css) {
  const element=document.createElement(tag);
  if (value!=null) element.textContent=value;
  if (css) element.className=css;
  return element;
}
function button(label,handler,css) {
  const b=node("button",label,css);
  b.type="button";b.onclick=handler;
  return b;
}
function link(label,href) {
  const a=node("a",label);
  a.href=href;
  return a;
}
function when(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? calendarDate(value) :
    new Date(value).toLocaleString(locale,{timeZone:report.timeZone,dateStyle:"short",timeStyle:"short"});
}
const age=i=>i.days+t(" раб. дн.",i.days===1 ? " business day" : " business days");
const dueLabel=i=>i.dueDate===report.today ? t("Сегодня","Due today") :
  i.dueDate<report.today ? t("Просрочено","Overdue") : due;
const badge=i=>node("span",phases[i.phase],"tag "+i.phase);
const priority=i=>i.priority>1 ? t("Срочно","Urgent") : "";
async function api(body) {
  const response=await fetch(endpoint+(body ? "/assign" : ""),{
    cache:"no-store",signal:AbortSignal.timeout(30000),
    ...(body && {method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)}),
  });
  const data=await response.json();
  if (!response.ok) throw Object.assign(new Error(data.error || "HTTP "+response.status),{status:response.status});
  return data;
}
for (const [name,[label]] of Object.entries(groups)) {
  const b=button("",()=>{group=name;render(true);});
  b.dataset.group=name;
  b.append(node("strong"),node("span",label));
  el("metrics").append(b);
}
function options(select,placeholder,values) {
  const previous=select.value;
  select.replaceChildren(new Option(placeholder,""),...values.map(([id,label])=>new Option(label,id)));
  if (values.some(([id])=>previous===id)) select.value=previous;
}
function showFilters() {
  const items=report.items;
  const actionsHere=new Map(items.map(i=>[i.action,actions[i.action] || i.label]));
  options(action,t("Все действия","All actions"),[...actionsHere].sort((a,b)=>a[1].localeCompare(b[1],locale)));
  const owners=[...new Set(items.map(i=>i.owner).filter(Boolean))].sort();
  options(owner,t("Все ответственные","All owners"),owners.map(o=>[o,o]));
}
function row(i) {
  const tr=node("tr"),ecn=node("td"),step=node("td"),phase=node("td"),date=node("td");
  const open=node("button",i.number);
  open.setAttribute("aria-label",taskName(i));
  open.setAttribute("aria-current",String(key(i)===selected));
  tr.dataset.key=key(i);
  tr.classList.toggle("chosen",key(i)===selected);
  tr.onclick=()=>{
    selected=key(i);
    el("notice").textContent="";
    history.replaceState(null,"",location.pathname+"?"+new URLSearchParams({rowId:i.rowId,action:i.action}));
    for (const other of el("rows").children) {
      const current=other.dataset.key===selected;
      other.classList.toggle("chosen",current);
      other.querySelector("button").setAttribute("aria-current",String(current));
    }
    showDetail(i);
    focusDetail();
  };
  ecn.append(open,node("small",[i.site,priority(i)].filter(Boolean).join(" · ")));
  step.append(node("strong",actions[i.action] || i.label),node("small",i.owner || ownerMissing));
  phase.append(badge(i));
  if (Number.isFinite(i.days)) phase.append(node("small",age(i)));
  date.append(node("span",i.dueDate ? when(i.dueDate) : "—"));
  if (i.overdue) date.append(node("small",dueLabel(i),"due"));
  tr.append(ecn,step,phase,date);
  return tr;
}
function focusDetail() {
  if (matchMedia("(max-width:1040px)").matches && !el("detail").hidden) {
    el("detail").focus({preventScroll:true});
    el("detail").scrollIntoView({block:"start"});
  }
}
function render(reset=false) {
  if (!report) return;
  if (reset) el("notice").textContent="";
  const items=report.items;
  for (const b of el("metrics").children) {
    const id=b.dataset.group;
    b.setAttribute("aria-pressed",String(group===id));
    b.querySelector("strong").textContent=items.filter(groups[id][1]).length;
  }
  if (linkedRow && !linkedAction) search.value=items.find(i=>i.rowId===linkedRow)?.number || "";
  const query=search.value.trim().toLowerCase();
  const filtered=items.filter(i=>
    groups[group][1](i) && (!action.value || i.action===action.value) &&
    (!owner.value || i.owner===owner.value) &&
    [i.number,i.site,i.description,i.label,actions[i.action],i.owner].join(" ").toLowerCase().includes(query));
  const linked=linkedRow && filtered.find(i=>i.rowId===linkedRow && (!linkedAction || i.action===linkedAction));
  const previous=filtered.find(i=>key(i)===selected);
  const missing=!reset && ((linkedRow && !linked) || (selected && !previous));
  const current=missing ? null : linked || previous || filtered[0];
  if (missing) el("notice").textContent=t("Выбранного действия больше нет в этой очереди. Проверь фильтры и выбери действие.",
    "The selected action is no longer in this queue. Check your filters and select an action.");
  if ((reset || missing) && location.search) history.replaceState(null,"",location.pathname);
  linkedRow=null;
  selected=current && key(current);
  el("count").textContent="ECN · "+new Set(filtered.map(i=>i.rowId)).size+t("   /   Действия · ","   /   Actions · ")+filtered.length;
  el("reset").hidden=group==="all" && !query && !owner.value && !action.value;
  const rows=el("rows");
  rows.replaceChildren(...filtered.map(row));
  if (reset) el("scroll").scrollTop=0;
  const chosen=rows.querySelector(".chosen"),scroll=el("scroll");
  if (chosen) {
    const y=chosen.getBoundingClientRect().top-scroll.getBoundingClientRect().top;
    const header=scroll.querySelector("thead").offsetHeight;
    if (linked || y<header || y+chosen.offsetHeight>scroll.clientHeight) scroll.scrollTop+=y-header;
  }
  el("empty").hidden=!!filtered.length;
  el("empty").textContent=items.length ? t("Нет совпадений. Измени фильтры.","No matches. Change the filters.") :
    report.lastSyncAt ? t("Открытых действий нет.","No open actions.") : t("Ожидание первого снимка Smartsheet.","Waiting for the first Smartsheet snapshot.");
  showDetail(current);
  if (linked) focusDetail();
}
search.oninput=action.onchange=owner.onchange=()=>render(true);
el("reset").onclick=()=>{
  group="all"; search.value=action.value=owner.value="";
  render(true);
};

function showDetail(i) {
  const detail=el("detail");
  const snapshot=JSON.stringify([i,report.today,report.timeZone,report.paused,offline]);
  if (rendered===snapshot) return;
  rendered=snapshot;
  detail.hidden=!i;
  detail.replaceChildren();
  if (!i) return;
  detail.scrollTop=0;
  const rowId=encodeURIComponent(i.rowId);
  const heading=node("div",null,"queue-heading");
  heading.append(node("span","ECN "+i.number+(i.site ? "  ·  "+i.site : ""),"eyebrow"),badge(i));
  const step=node("h2",i.label);step.id="step";
  const back=button(t("↑ К очереди","↑ Back to queue"),()=>el("heading").focus(),"back");
  const links=node("div",null,"buttons");
  links.append(link(t("Чек-лист","Checklist"),"/jarvis?implementation="+rowId),
    link(t("Карточка ECN","ECN details"),"/?row="+rowId));
  if (i.ruleKey) links.append(link(t("Правило из архива","Archive rule"),"/jarvis/implementation?key="+encodeURIComponent(i.ruleKey)));
  if (report.conversationIntelligenceEnabled && i.conversationState)
    links.append(link(t("Запрос и ответ","Request and reply"),"/jarvis/conversations?rowId="+rowId+
      "&sourceId="+encodeURIComponent(i.commentId)+"&action="+encodeURIComponent(i.action)));
  detail.append(back,heading,step,links);
  if (i.next) detail.append(node("p",i.next,"next"));
  const facts=node("dl");
  function field(name,value,hint,css) {
    const dd=node("dd",value,css);
    if (hint) dd.append(node("small",hint));
    facts.append(node("dt",name),dd);
  }
  field(t("Ответственный","Owner"),i.owner || ownerMissing,i.owner && sources[i.ownerSource]);
  field(text.due,i.dueDate ? when(i.dueDate) : noDate,
    [i.overdue && dueLabel(i),i.customDueDate ? sources.manual : i.dueDate && t("Автоматически","Automatic")].filter(Boolean).join(" · "),i.overdue ? "due" : "");
  if (i.since) field(t("Начало ожидания","Waiting since"),when(i.since),
    [sources[i.sinceSource],Number.isFinite(i.days) && age(i)].filter(Boolean).join(" · "));
  detail.append(facts);
  if (i.sinceSource==="observed") detail.append(node("p",t("Фактическое ожидание может быть дольше.",
    "The actual wait may be longer."),"muted"));
  const tools=node("div",null,"buttons");
  if (i.draft && !report.paused && !offline) tools.append(button(text["draft-title"],()=>openDraft(i),"primary"));
  const editButton=button(t("Изменить ответственного и срок","Edit owner and due date"),()=>openEditor(i));
  editButton.disabled=offline;
  tools.append(editButton);
  detail.append(tools);
  if (i.reason && i.reason!==i.next) detail.append(node("p",i.reason,"reason"));
  if (i.evidence?.length) {
    const evidence=node("details");
    evidence.append(node("summary",t("Источники · ","Evidence · ")+i.evidence.length));
    for (const entry of [...i.evidence].reverse()) {
      const block=node("div",null,"check-evidence");
      const stamp=[sources[entry.source],entry.at && when(entry.at),states[entry.state]].filter(Boolean);
      block.append(node("small",stamp.join(" · ")),node("blockquote",entry.quote));
      evidence.append(block);
    }
    detail.append(evidence);
  }
  if (i.description) {
    const description=node("details");
    description.append(node("summary",t("Описание ECN","ECN description")),node("p",i.description,"text"));
    detail.append(description);
  }
}

function openEditor(i) {
  // A background read started before this edit cannot replace the result of saving it.
  pending=null;
  el("refresh").disabled=false;
  edit=i;
  el("edit-task").textContent=taskName(i);
  email.value=i.assignedOwner || "";
  deadline.value=i.customDueDate || "";
  email.placeholder=i.ownerSource==="manual" ? "name@example.com" : i.owner || "name@example.com";
  el("email-hint").textContent=i.ownerSource!=="manual" && i.owner ? t("Определено автоматически · ","Detected · ")+i.owner :
    t("Один адрес или пустое поле.","One address or leave blank.");
  el("deadline-hint").textContent=i.dueDate && !i.customDueDate ? t("Автоматический срок · ","Automatic due date · ")+when(i.dueDate) :
    t("Автоматический срок доступен для запросов с известной датой.","Automatic dates require a dated request.");
  el("edit-error").textContent="";
  el("save").disabled=false;
  editor.showModal();
}
el("cancel").onclick=()=>editor.close();
editor.oncancel=e=>{if (saving) e.preventDefault();};
editor.onclose=()=>{
  edit=null;
  if (el("edit-error").textContent) void refresh();
};
el("assignment").onsubmit=async event=>{
  event.preventDefault();
  if (saving || !edit || el("save").disabled) return;
  saving=true;
  el("assignment").inert=true;
  el("edit-error").textContent="";
  el("notice").textContent="";
  try {
    const {id,version,action}=edit;
    const answer=await api({id,version,action,owner:email.value.trim(),dueDate:deadline.value || null});
    if (!answer.ok) throw new Error(t("Изменения не подтверждены.","Save was not confirmed."));
    el("notice").textContent=taskName(edit)+t(" · Сохранено в JARVIS."," · Saved in JARVIS.");
    editor.close();
  } catch (e) {
    if (e.status===409 || e.status===404) {
      el("edit-error").textContent=t("Действие изменилось. Закрой окно и проверь обновлённую очередь.",
        "This action changed. Close this window and check the refreshed queue.");
      el("save").disabled=true;
    } else el("edit-error").textContent=e.message;
  } finally {
    saving=false;
    el("assignment").inert=false;
  }
  if (!editor.open) await refresh();
};
function openDraft(i) {
  el("draft-task").textContent=[taskName(i),i.owner].filter(Boolean).join(" · ");
  draft.value=draft.defaultValue=i.draft;
  draft.oninput();
  reminder.showModal();
}
el("close").onclick=()=>reminder.close();
draft.oninput=()=>{
  el("copy-result").textContent="";
  el("copy").disabled=!draft.value.trim();
};
el("copy").onclick=async()=>{
  const value=draft.value;
  try {
    await navigator.clipboard.writeText(value);
    if (draft.value===value) el("copy-result").textContent=t("Скопировано.","Copied.");
  } catch {
    draft.focus(); draft.select();
    el("copy-result").textContent=t("Текст выделен. Скопируй его вручную.","Text selected. Copy it manually.");
  }
};
window.addEventListener("beforeunload",e=>{
  if (switchingLanguage) return;
  if (saving || (reminder.open && draft.value!==draft.defaultValue) ||
      (editor.open && edit && (email.value!==(edit.assignedOwner || "") || deadline.value!==(edit.customDueDate || "")))) {
    e.preventDefault();e.returnValue=true;
  }
});

async function refresh() {
  if (pending || saving || editor.open || reminder.open) return;
  const request=api();
  pending=request;
  el("refresh").disabled=true;
  try {
    const next=await request;
    // Keep focus, expanded sources and scroll position when the data is unchanged.
    if (request!==pending || reminder.open) return;
    const changed=offline || next.today!==report?.today || JSON.stringify(next.items)!==JSON.stringify(report?.items) ||
      next.paused!==report?.paused || next.timeZone!==report?.timeZone;
    offline=false;
    report=next;
    el("snapshot").textContent=[
      report.lastSyncAt ? t("Снимок от ","Snapshot from ")+when(report.lastSyncAt) : t("Ожидание снимка","Waiting for snapshot"),
      report.timeZone,
      report.thresholds?.length && t("Срок по умолчанию · ","Default wait · ")+age({days:report.thresholds[0]}),
    ].filter(Boolean).join(" · ");
    el("feedback").textContent=[
      report.paused && t("Мониторинг на паузе. Сроки рассчитаны по последнему снимку.",
        "Monitoring is paused. Dates reflect the last snapshot."),
      report.error,report.warning,
    ].filter(Boolean).join(" ");
    if (changed) {
      el("dashboard").hidden=false;
      showFilters();
      render();
    }
  } catch (error) {
    if (request!==pending) return;
    if (!report) el("snapshot").textContent=t("Данные пока недоступны.","Data unavailable.");
    el("feedback").textContent=t("Не удалось обновить очередь. ","Could not refresh the queue. ")+error.message;
    offline=true;
    if (report) render();
  } finally {
    if (request===pending) {
      pending=null;
      el("refresh").disabled=false;
    }
  }
}
el("refresh").onclick=()=>refresh();
void refresh();
setInterval(()=>{if (!document.hidden) void refresh();},30000);
