import { t, locale, calendarDate, switchingLanguage } from "./i18n.js";
const el = id => document.getElementById(id);
const endpoint = "/api/jarvis/approval-monitor";
const filters = {
  all:t("Все", "All"), pending:t("Ожидают", "Pending"), declined:t("Отклонены", "Declined"), stuck:t("Статус не обновлён", "Status unchanged"),
  unknown:t("Нужна сверка", "Needs review"), approved:t("Согласованы", "Approved"),
};
const labels = {
  pending:t("Ожидание", "Pending"), declined:t("Отклонено", "Declined"), stuck:t("Статус завис", "Stalled"), unknown:t("Сверить", "Check"), approved:t("Согласовано", "Approved"),
};
let report, selected, edit, busy=false, filter="all", displayed;
const queryParams=new URLSearchParams(location.search);
let linkedRow=queryParams.get("row") || queryParams.get("rowId");
const linkedDepartment=queryParams.get("department");
let handoff=queryParams.get("proactive") ? {proactiveId:queryParams.get("proactive"),proactiveBasis:queryParams.get("basis")} : null;
let pendingDraft;
const key = item => JSON.stringify([item.rowId,item.department,item.status==="stuck"]);
const node = (tag,text,cls) => {
  const element=document.createElement(tag);
  if (text) element.textContent=text;
  if (cls) element.className=cls;
  return element;
};
function button(text,click,cls) {
  const b=node("button",text,cls);
  b.type="button";
  b.addEventListener("click",click);
  return b;
}
function when(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return "—";
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return calendarDate(value);
  return new Date(value).toLocaleString(locale,{dateStyle:"short",timeStyle:"short",timeZone:report.timeZone});
}
function badge(status) {
  return node("span",labels[status] || labels.unknown,"tag "+(labels[status] ? status : "unknown"));
}
async function api(path="",body) {
  const response=await fetch(endpoint+path,body===undefined ? {cache:"no-store"} : {
    method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body),
  });
  const data=await response.json();
  if (!response.ok) throw new Error(data.error || t("Не удалось получить данные о согласованиях.", "Could not load approval data."));
  return data;
}

for (const [id,title] of Object.entries(filters)) {
  const tab=button(title,()=>{
    filter=id;
    if (id!=="pending") el("urgency").value="";
    render();
  });
  tab.dataset.filter=id;
  tab.append(node("strong"));
  el("statuses").append(tab);
}
el("search").oninput=render;
el("urgency").onchange=()=>{
  if (el("urgency").value) filter="pending";
  render();
};
el("reset").onclick=()=>{
  if (linkedRow) {
    linkedRow=null;
    history.replaceState(null,"",location.pathname);
  }
  el("search").value=el("urgency").value="";
  filter="all";
  render();
};

function select(item) {
  selected=key(item);
  for (const tr of el("rows").children) {
    const chosen=tr.dataset.key===selected;
    tr.classList.toggle("chosen",chosen);
    tr.querySelector("button").setAttribute("aria-current",String(chosen));
  }
  renderDetail(item);
  if (matchMedia("(max-width:1120px)").matches) el("detail").scrollIntoView({block:"start"});
}
function tableRow(item) {
  const tr=node("tr"), ecn=node("td"), person=node("td"), decision=node("td"), days=node("td");
  tr.dataset.key=key(item);
  const open=node("button",item.number || t("Без номера", "Unnumbered"));
  open.setAttribute("aria-label",t("Открыть ECN ", "Open ECN ")+item.number+" · "+(item.department || labels[item.status]));
  const chosen=tr.dataset.key===selected;
  tr.classList.toggle("chosen",chosen);
  open.setAttribute("aria-current",String(chosen));
  tr.onclick=()=>select(item);
  ecn.append(open);
  if (item.site) ecn.append(node("small",item.site));
  person.append(node("strong",item.department || t("Все отделы", "All departments")));
  if (item.name || item.email) person.append(node("small",item.name || item.email));
  decision.append(badge(item.status));
  if (item.canVerify) decision.append(node("small",t("Проверить отправку", "Verify delivery")));
  if (Number.isFinite(item.days)) {
    const age=node("span",String(item.days),"days");
    if (item.days===1) age.dataset.single="";
    if (item.status==="pending") age.dataset.level=item.level;
    if (item.sinceSource==="observed") age.title=t("С момента первого наблюдения", "Since first observed");
    days.append(age);
  } else days.textContent="—";
  tr.append(ecn,person,decision,days);
  return tr;
}
function render() {
  if (!report) return;
  for (const tab of el("statuses").children) {
    const id=tab.dataset.filter;
    tab.setAttribute("aria-pressed",String(id===filter));
    tab.querySelector("strong").textContent=id==="all" ? report.items.length : report.items.filter(i=>i.status===id).length;
  }
  const query=el("search").value.toLowerCase().trim();
  const min=Number(el("urgency").value);
  const items=report.items.filter(item=>
    (!linkedRow || (item.rowId===linkedRow && (!linkedDepartment || item.department===linkedDepartment))) &&
    (filter==="all" || item.status===filter) &&
    (!min || (item.status==="pending" && item.days>=min)) &&
    [item.number,item.site,item.department,item.email,item.name,item.description].join(" ").toLowerCase().includes(query));
  const current=items.find(item=>key(item)===selected) || items[0];
  selected=current && key(current);
  el("count").textContent="ECN · "+new Set(items.map(i=>i.rowId)).size+t("   /   Строк · ", "   /   Rows · ")+items.length;
  if (linkedRow) el("count").textContent+=" · "+(linkedDepartment || t("Выбранная ECN","Selected ECN"));
  el("reset").hidden=filter==="all" && !query && !min && !linkedRow;
  el("rows").replaceChildren(...items.map(tableRow));
  el("empty").hidden=Boolean(items.length);
  el("empty").textContent=report.items.length ? t("Нет совпадений. Попробуй изменить фильтры.", "No matches. Try changing the filters.") :
    report.lastSyncAt ? t("Сейчас нет заявок на согласовании.", "No ECNs are awaiting approval.") : t("Дождись первого снимка Smartsheet.", "Waiting for the first Smartsheet snapshot.");
  if (!edit) renderDetail(current);
}

function renderDetail(item) {
  const box=el("detail");
  // A refresh of unrelated rows must not close an expanded draft or
  // reset the reader's position in a long discussion.
  const snapshot=JSON.stringify([report.timeZone,item]);
  if (displayed===snapshot) return;
  displayed=snapshot;
  box.hidden=!item;
  box.replaceChildren();
  box.scrollTop=0;
  if (!item) return;
  const heading=node("div","","queue-heading");
  const link=node("a","ECN "+(item.number || t("без номера", "without a number"))+" ↗");
  link.href="/?row="+encodeURIComponent(item.rowId);
  link.target="_blank";link.rel="noopener";
  const title=node("h2");
  title.append(link);heading.append(title,badge(item.status));box.append(heading);
  if (item.description) box.append(node("p",item.description,"text"));
  const fields=node("dl");
  function field(name,value) {
    if (value) fields.append(node("dt",name),node("dd",value));
  }
  field(t("Площадка", "Site"),item.site);
  field(t("Подразделение", "Department"),item.department);
  field(t("Согласующий", "Approver"),[item.name,item.email].filter(Boolean).join(" · "));
  field(t("В Smartsheet", "In Smartsheet"),item.rawStatus);
  const sinceLabels={observed:t("Впервые замечено", "First observed"),dispatch:t("Отправлено", "Sent"),log:t("По журналу ECN", "ECN log")};
  if (item.since) field(sinceLabels[item.sinceSource] || t("Начало", "Start"),when(item.since));
  if (Number.isFinite(item.days)) field(t("Рабочих дней", "Business days"),String(item.days));
  if (item.lastReminderAt) field(t("Напоминание", "Reminder"),when(item.lastReminderAt));
  box.append(fields);
  if (item.sinceSource==="observed") box.append(node("p",t("Срок отсчитан с момента первого наблюдения. Фактическое ожидание может быть дольше.", "Counted from when the agent first observed this assignment. The actual wait may be longer."),"muted"));
  if (item.status==="stuck") box.append(node("p",t("Все назначенные отделы согласовали ECN. Проверь смену статуса в Smartsheet.", "All assigned departments have approved this ECN. Check the status change in Smartsheet."),"notice"));
  if (item.blocked) box.append(node("p",item.blocked,"notice"));
  if (item.canVerify && item.operationId) {
    box.append(button(t("Проверить отправку", "Verify delivery"),()=>submit("verify",{
      rowId:item.rowId,department:item.department,operationId:item.operationId,
    })));
  }
  if (item.status==="pending" && item.draft && item.level>0) {
    if (item.blocked) {
      const draft=node("details"), text=node("textarea");
      text.value=item.draft;text.readOnly=true;text.lang="en";text.setAttribute("aria-label",t("Черновик напоминания", "Reminder draft"));
      const copy=button(t("Копировать текст", "Copy text"),async()=>{
        try { await navigator.clipboard.writeText(text.value);copy.textContent=t("Скопировано", "Copied"); }
        catch { text.focus();text.select();copy.textContent=t("Текст выделен. Нажми Ctrl+C", "Text selected. Press Ctrl+C"); }
      });
      draft.append(node("summary",t("Показать черновик", "Show draft")),text,copy);
      box.append(draft);
    } else if (!item.canVerify) {
      const start=button(t("Подготовить напоминание", "Draft reminder"),()=>compose(item,start),"primary");
      box.append(start);
      if (pendingDraft && pendingDraft.reminderBasis===item.basis) {
        compose({...item,draft:pendingDraft.draft,handoff},start);
        pendingDraft=null;
      }
    }
  }
  const history=node("section","","section");
  history.append(node("h3",t("Комментарии и возможные причины", "Comments and possible causes")));
  if (!item.comments?.length) history.append(node("p",t("Пояснений по этому согласованию пока нет.", "No explanations for this approval yet."),"muted"));
  for (const comment of item.comments || []) {
    const entry=node("article","","comment");
    if (comment.reason) entry.append(node("p",comment.reason,"reason"));
    entry.append(node("small",[comment.author,comment.at && when(comment.at)].filter(Boolean).join(" · ")),
      node("p",comment.text,"text"));
    history.append(entry);
  }
  box.append(history);
}

function lock() {
  el("statuses").inert=document.querySelector(".register").inert=Boolean(edit);
  el("refresh").disabled=busy;
  el("detail").inert=busy;
}
function compose(item,start) {
  const form=node("form","","compose"), label=node("label",t("Комментарий в Smartsheet", "Smartsheet comment"),"field");
  const text=node("textarea");
  text.lang="en";text.required=true;text.maxLength=10000;text.value=item.draft;
  label.append(text);
  const hint=node("small"), review=node("button",t("Проверить текст", "Review text"),"primary");
  const back=button(t("Закрыть черновик", "Close draft"),()=>{
    if (text.value!==item.draft && !confirm(t("Закрыть черновик без сохранения правок?", "Close the draft and discard your changes?"))) return;
    edit=null;
    lock();
    render();
  });
  function validate() {
    const mention="@"+item.email.toLowerCase();
    const words=text.value.toLowerCase().split(/[\s,;:!?()[\]<>]+/).filter(word=>word.includes("@"));
    const present=words.length===1 && words[0].replace(/\.$/,"")===mention;
    review.disabled=edit.stale || !present;
    hint.textContent=edit.stale ? t("Данные изменились. Скопируй нужный текст и закрой черновик для сверки.", "The data changed. Copy any text you need and close the draft to review the changes.") :
      !present ? t("Оставь в тексте только одного адресата ", "Keep only one recipient in the text · ")+mention+"." : t("Публикация только после подтверждения.", "You must confirm before posting.");
  }
  text.oninput=validate;
  const buttons=node("div","","buttons");
  buttons.append(review,back);
  form.append(label,hint,buttons);
  edit={item,text,validate,stale:false};
  displayed=undefined;
  lock();
  start.replaceWith(form);
  validate();
  form.onsubmit=event=>{
    event.preventDefault();
    if (!edit || busy || review.disabled) return;
    el("target").textContent=["ECN "+item.number,item.department,item.email].join(" · ");
    el("message").textContent=text.value.trim();
    el("preview").showModal();
  };
  text.focus();
}
el("cancel").onclick=()=>el("preview").close();
el("confirm").onclick=()=>{
  if (!edit || edit.stale || busy || !el("preview").open) return;
  el("preview").close();
  const {rowId,department,basis}=edit.item;
  void submit("confirm",{rowId,department,basis,text:el("message").textContent,...edit.item.handoff});
};

async function submit(action,body) {
  if (busy) return;
  busy=true;
  lock();
  el("result").textContent=el("feedback").textContent="";
  let warning="";
  try {
    const result=await api("/"+action,body);
    if (result.status==="sent") {
      el("result").textContent=t("Отправка комментария подтверждена в Smartsheet.", "Smartsheet confirmed that the comment was posted.");
      edit=null;
    } else {
      warning=result.error || t("Отправка не подтверждена. Проверь обсуждение в Smartsheet.", "Delivery unconfirmed. Check the conversation in Smartsheet.");
      if (result.status==="uncertain") edit=null;
    }
  } catch (error) {
    warning=error.message+t(" Проверь обсуждение перед повторной отправкой.", " Check the conversation before retrying.");
    if (edit) { edit.stale=true;edit.validate(); }
  } finally {
    busy=false;
    if (!edit) el("dashboard").hidden=true;
    lock();
    await refresh(warning);
  }
}

async function refresh(warning="") {
  if (busy || el("preview").open) return;
  busy=true;
  lock();
  try {
    report=await api();
    if (handoff) {
      const item=report.items.find(i=>i.rowId===linkedRow && i.department===linkedDepartment);
      try {
        const response=await fetch("/api/jarvis/proactive",{cache:"no-store"});
        if (response.ok && item?.draft && !item.blocked && !item.canVerify) {
          pendingDraft=(await response.json()).items.find(a=>a.id===handoff.proactiveId && a.basis===handoff.proactiveBasis &&
            a.rowId===item.rowId && a.department===item.department && a.state==="active" &&
            a.reminderBasis===item.basis && !a.blocked && a.draft);
        }
      } catch { /* Fall back to the ordinary review without prefilling any text. */ }
      if (!pendingDraft) warning=t("Уведомление изменилось. Проверь актуальное согласование.",
        "The alert has changed. Review the current approval.");
    }
    const previous=el("urgency").value;
    el("urgency").replaceChildren(new Option(t("Все сроки", "All wait times"),""),
      ...report.thresholds.map(d=>new Option(t("Ожидание от ", "Waiting at least ")+d+(d===1 ? t(" раб. дн.", " business day") : t(" раб. дн.", " business days")),d)));
    if (report.thresholds.includes(Number(previous))) el("urgency").value=previous;
    el("system").textContent=[report.lastSyncAt ? t("Снимок от ", "Snapshot from ")+when(report.lastSyncAt) : t("Ожидание снимка", "Waiting for snapshot"),
      report.timeZone,report.paused && t("Мониторинг на паузе", "Monitoring paused"),
      report.remindersEnabled ? t("Напоминания только после подтверждения", "Reminders require confirmation") : t("Отправка отключена", "Sending disabled")].filter(Boolean).join(" · ");
    el("feedback").textContent=[warning,report.error].filter(Boolean).join(" ");
    if (edit) {
      const current=report.items.find(i=>key(i)===key(edit.item));
      if (!current || current.blocked || !current.draft || current.basis!==edit.item.basis) edit.stale=true;
      edit.validate();
    }
    el("dashboard").hidden=false;
    render();
    pendingDraft=handoff=null;
  } catch (error) {
    if (!report) el("system").textContent=t("Список пока недоступен.", "List unavailable.");
    el("feedback").textContent=[warning,t("Не удалось обновить список.", "Could not refresh the list."),error.message].filter(Boolean).join(" ");
    if (edit) { edit.stale=true;edit.validate(); }
  } finally {
    busy=false;
    lock();
  }
}
el("refresh").onclick=()=>refresh();
window.addEventListener("beforeunload",e=>{
  if (!switchingLanguage && edit && edit.text.value!==edit.item.draft) {e.preventDefault();e.returnValue=true;}
});
void refresh();
setInterval(()=>{if (!document.hidden && !edit) void refresh();},30000);
