const el = id => document.getElementById(id);
const endpoint = "/api/jarvis/approval-monitor";
const filters = {
  all:"Все", pending:"Ожидают", declined:"Отклонены", stuck:"Статус не обновлён",
  unknown:"Нужна сверка", approved:"Согласованы",
};
const labels = {
  pending:"Ожидание", declined:"Отклонено", stuck:"Статус завис", unknown:"Сверить", approved:"Согласовано",
};
let report, selected, edit, busy=false, filter="all", displayed;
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
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value.split("-").reverse().join(".");
  return new Date(value).toLocaleString("ru-RU",{dateStyle:"short",timeStyle:"short",timeZone:report.timeZone});
}
function badge(status) {
  return node("span",labels[status] || labels.unknown,"tag "+(labels[status] ? status : "unknown"));
}
async function api(path="",body) {
  const response=await fetch(endpoint+path,body===undefined ? {cache:"no-store"} : {
    method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body),
  });
  const data=await response.json();
  if (!response.ok) throw new Error(data.error || "Не удалось получить данные о согласованиях.");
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
  const open=node("button",item.number || "Без номера");
  open.setAttribute("aria-label","Открыть ECN "+item.number+" · "+(item.department || labels[item.status]));
  const chosen=tr.dataset.key===selected;
  tr.classList.toggle("chosen",chosen);
  open.setAttribute("aria-current",String(chosen));
  tr.onclick=()=>select(item);
  ecn.append(open);
  if (item.site) ecn.append(node("small",item.site));
  person.append(node("strong",item.department || "Все отделы"));
  if (item.name || item.email) person.append(node("small",item.name || item.email));
  decision.append(badge(item.status));
  if (item.canVerify) decision.append(node("small","Проверить отправку"));
  if (Number.isFinite(item.days)) {
    const age=node("span",String(item.days),"days");
    if (item.status==="pending") age.dataset.level=item.level;
    if (item.sinceSource==="observed") age.title="С момента первого наблюдения";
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
    (filter==="all" || item.status===filter) &&
    (!min || (item.status==="pending" && item.days>=min)) &&
    [item.number,item.site,item.department,item.email,item.name,item.description].join(" ").toLowerCase().includes(query));
  const current=items.find(item=>key(item)===selected) || items[0];
  selected=current && key(current);
  el("count").textContent="ECN · "+new Set(items.map(i=>i.rowId)).size+"   /   Строк · "+items.length;
  el("reset").hidden=filter==="all" && !query && !min;
  el("rows").replaceChildren(...items.map(tableRow));
  el("empty").hidden=Boolean(items.length);
  el("empty").textContent=report.items.length ? "Нет совпадений. Попробуй изменить фильтры." :
    report.lastSyncAt ? "Сейчас нет заявок на согласовании." : "Дождись первого снимка Smartsheet.";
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
  const link=node("a","ECN "+(item.number || "без номера")+" ↗");
  link.href="/?row="+encodeURIComponent(item.rowId);
  link.target="_blank";link.rel="noopener";
  const title=node("h2");
  title.append(link);heading.append(title,badge(item.status));box.append(heading);
  if (item.description) box.append(node("p",item.description,"text"));
  const fields=node("dl");
  function field(name,value) {
    if (value) fields.append(node("dt",name),node("dd",value));
  }
  field("Площадка",item.site);
  field("Подразделение",item.department);
  field("Согласующий",[item.name,item.email].filter(Boolean).join(" · "));
  field("В Smartsheet",item.rawStatus);
  const sinceLabels={observed:"Впервые замечено",dispatch:"Отправлено",log:"По журналу ECN"};
  if (item.since) field(sinceLabels[item.sinceSource] || "Начало",when(item.since));
  if (Number.isFinite(item.days)) field("Рабочих дней",String(item.days));
  if (item.lastReminderAt) field("Напоминание",when(item.lastReminderAt));
  box.append(fields);
  if (item.sinceSource==="observed") box.append(node("p","Срок отсчитан с момента первого наблюдения. Фактическое ожидание может быть дольше.","muted"));
  if (item.status==="stuck") box.append(node("p","Все назначенные отделы согласовали ECN. Проверь смену статуса в Smartsheet.","notice"));
  if (item.blocked) box.append(node("p",item.blocked,"notice"));
  if (item.canVerify && item.operationId) {
    box.append(button("Проверить отправку",()=>submit("verify",{
      rowId:item.rowId,department:item.department,operationId:item.operationId,
    })));
  }
  if (item.status==="pending" && item.draft && item.level>0) {
    if (item.blocked) {
      const draft=node("details"), text=node("textarea");
      text.value=item.draft;text.readOnly=true;text.lang="en";text.setAttribute("aria-label","Черновик напоминания");
      const copy=button("Копировать текст",async()=>{
        try { await navigator.clipboard.writeText(text.value);copy.textContent="Скопировано"; }
        catch { text.focus();text.select();copy.textContent="Текст выделен. Нажми Ctrl+C"; }
      });
      draft.append(node("summary","Показать черновик"),text,copy);
      box.append(draft);
    } else if (!item.canVerify) {
      const start=button("Подготовить напоминание",()=>compose(item,start),"primary");
      box.append(start);
    }
  }
  const history=node("section","","section");
  history.append(node("h3","Комментарии и возможные причины"));
  if (!item.comments?.length) history.append(node("p","Пояснений по этому согласованию пока нет.","muted"));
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
  const form=node("form","","compose"), label=node("label","Комментарий в Smartsheet","field");
  const text=node("textarea");
  text.lang="en";text.required=true;text.maxLength=10000;text.value=item.draft;
  label.append(text);
  const hint=node("small"), review=node("button","Проверить текст","primary");
  const back=button("Закрыть черновик",()=>{
    if (text.value!==item.draft && !confirm("Закрыть черновик без сохранения правок?")) return;
    edit=null;
    lock();
    render();
  });
  function validate() {
    const mention="@"+item.email.toLowerCase();
    const words=text.value.toLowerCase().split(/[\s,;:!?()[\]<>]+/).filter(word=>word.includes("@"));
    const present=words.length===1 && words[0].replace(/\.$/,"")===mention;
    review.disabled=edit.stale || !present;
    hint.textContent=edit.stale ? "Данные изменились. Скопируй нужный текст и закрой черновик для сверки." :
      !present ? "Оставь в тексте только одного адресата "+mention+"." : "Публикация только после подтверждения.";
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
  void submit("confirm",{rowId,department,basis,text:el("message").textContent});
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
      el("result").textContent="Отправка комментария подтверждена в Smartsheet.";
      edit=null;
    } else {
      warning=result.error || "Отправка не подтверждена. Проверь обсуждение в Smartsheet.";
      if (result.status==="uncertain") edit=null;
    }
  } catch (error) {
    warning=error.message+" Проверь обсуждение перед повторной отправкой.";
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
    const previous=el("urgency").value;
    el("urgency").replaceChildren(new Option("Все сроки",""),
      ...report.thresholds.map(d=>new Option("Ожидание от "+d+" раб. дн.",d)));
    if (report.thresholds.includes(Number(previous))) el("urgency").value=previous;
    el("system").textContent=[report.lastSyncAt ? "Снимок от "+when(report.lastSyncAt) : "Ожидание снимка",
      report.timeZone,report.paused && "Мониторинг на паузе",
      report.remindersEnabled ? "Напоминания только после подтверждения" : "Отправка отключена"].filter(Boolean).join(" · ");
    el("feedback").textContent=[warning,report.error].filter(Boolean).join(" ");
    if (edit) {
      const current=report.items.find(i=>key(i)===key(edit.item));
      if (!current || current.blocked || !current.draft || current.basis!==edit.item.basis) edit.stale=true;
      edit.validate();
    }
    el("dashboard").hidden=false;
    render();
  } catch (error) {
    if (!report) el("system").textContent="Список пока недоступен.";
    el("feedback").textContent=[warning,"Не удалось обновить список.",error.message].filter(Boolean).join(" ");
    if (edit) { edit.stale=true;edit.validate(); }
  } finally {
    busy=false;
    lock();
  }
}
el("refresh").onclick=()=>refresh();
window.addEventListener("beforeunload",e=>{
  if (edit && edit.text.value!==edit.item.draft) {e.preventDefault();e.returnValue=true;}
});
void refresh();
setInterval(()=>{if (!document.hidden && !edit) void refresh();},30000);
