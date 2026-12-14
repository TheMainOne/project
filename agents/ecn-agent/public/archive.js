const el = id => document.getElementById(id);
const node = (tag,text) => {const item=document.createElement(tag); if (text!==undefined) item.textContent=text; return item;};
const states={draft:"На проверке",published:"Опубликован",rejected:"Отклонён",revoked:"Отозван",stale:"Требует нового разбора"};
const events={analyzed:"Первый разбор",reanalyzed:"Повторный разбор",edited:"Правка координатора",published:"Публикация",
  rejected:"Предложение отклонено",revoked:"Публикация отозвана",restored:"Возврат на проверку",source_changed:"Источник изменился"};
const selected=new Map();
let current=null, dirty=false, busy=false, page=1, filters={};

async function api(path="", body) {
  const response=await fetch("/api/jarvis/archive"+path,body===undefined ? {cache:"no-store"} :
    {method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok) throw new Error(result.error || "Операция не завершена.");
  return result;
}
function button(label,fn) { const b=node("button",label); b.type="button"; b.addEventListener("click",fn);return b; }
function source(row) {
  const a=node(row.link ? "a" : "strong","ECN "+row.number);
  if(row.link){a.href=row.link;a.target="_blank";a.rel="noopener noreferrer";} return a;
}
function section(title) {const s=node("section");s.className="section";s.append(node("h3",title));return s;}
function info(text,css="muted") {const p=node("p",text);p.className=css;return p;}
function updatePublish() {
  el("publish").disabled=dirty || !selected.size;
  el("publish").textContent="Опубликовать выбранное"+(selected.size ? " ("+selected.size+")" : "");
}
function canLeave() { return !dirty || confirm("Закрыть несохранённую правку?"); }
async function perform(fn,progress="") {
  if(busy)return;
  busy=true; const containers=[el("scan"),document.querySelector(".workspace")];
  containers.forEach(c=>{c.inert=true;c.setAttribute("aria-busy","true");});
  el("feedback").textContent=progress;
  try {await fn();} catch(e){el("feedback").textContent=e.message;}
  finally {busy=false;containers.forEach(c=>{c.inert=false;c.removeAttribute("aria-busy");});}
}
async function list() {
  const query=new URLSearchParams({...filters,state:el("state").value,q:el("query").value,page:String(page)});
  const result=await api("?"+query);
  page=result.page;
  el("count").textContent=result.total;
  el("all-scopes").hidden=!Object.values(filters).some(Boolean);
  el("scan").querySelector("button").disabled=!result.hasKnowledge;
  const run=result.last;
  el("last").textContent=!result.hasKnowledge ? "Для сравнения опубликуй исходные процедуры в базе знаний." : run ?
    "Последний разбор "+new Date(run.at).toLocaleString("ru-RU")+" · "+[run.filters.site || "все площадки",
      [run.filters.from,run.filters.to].filter(Boolean).join(" — ") || "все даты","подошло "+run.matched,
      "разобрано "+run.analyzed,"без изменений "+run.unchanged,
      (run.filters.from || run.filters.to) && run.undated ? "пропущено без даты завершения "+run.undated : ""].filter(Boolean).join(" · ") : "Разбор запускается вручную по закрытым ECN.";
  el("cases").replaceChildren(...result.items.map(row=>{
    const line=node("div");line.className="record";
    const check=node("input");check.type="checkbox";check.setAttribute("aria-label","Выбрать ECN "+row.number);
    if(selected.has(row.id) && (selected.get(row.id).revision!==row.revision || row.displayState!=="draft")) selected.delete(row.id);
    check.disabled=row.displayState!=="draft";check.checked=selected.has(row.id);
    check.onchange=()=>{if(check.checked)selected.set(row.id,{id:row.id,revision:row.revision,number:row.number});else selected.delete(row.id);updatePublish();};
    const b=button("",()=>{if(canLeave())perform(()=>open(row.id));});b.className="task-button";
    b.dataset.id=row.id;b.setAttribute("aria-current",String(current?.id===row.id));
    b.append(node("strong",row.number+" · "+states[row.displayState]),node("small",[row.site,row.description].filter(Boolean).join(" · ")));
    line.append(check,b);return line;
  }));
  if(!result.items.length)el("cases").append(info(run ? "Для этих фильтров предложений нет." : "Здесь появятся результаты первого разбора."));
  el("paging").hidden=result.pages<=1;el("page").textContent=page+" / "+result.pages;
  el("prev").disabled=page<=1;el("next").disabled=page>=result.pages;updatePublish();
}
function evidence(row) {
  const s=section("Решения в архиве");
  if(!row.decisions.length){s.append(info("Результаты по отделам не заполнены."));return s;}
  const table=node("table");table.className="evidence-table";
  const head=table.createTHead().insertRow();
  for(const title of ["Этап","Отдел","Решение","Контакт","Дата"])head.append(node("th",title));
  const body=table.createTBody();
  for(const item of row.decisions) {
    const tr=body.insertRow();
    const contact=[item.contact,item.contactEmail].filter(Boolean).join(" · ");
    for(const text of [item.stage,item.department,item.decision || "Не указано",contact || "—",item.date || "—"])tr.insertCell().textContent=text;
  }
  const wrap=node("div");wrap.className="scroll-table";wrap.append(table);s.append(wrap);
  return s;
}
function rulePanel(data,editable,markDirty) {
  const s=section("Сравнение с процедурой"), select=node("select");
  const label=node("label","Пункт для сравнения");label.className="field";label.append(select);
  select.append(new Option("Подходящий пункт не определён",""));
  for(const r of data.references)select.append(new Option(r.label,r.id));
  select.value=data.referenceId;select.disabled=!editable;
  const content=node("div");
  function show(){
    content.replaceChildren();
    const r=data.references.find(item=>item.id===select.value);
    if(!r) {content.append(info(data.references.length ? "Можно выбрать один из найденных разделов после сверки." : "Подходящих разделов по тексту заявки не найдено."));return;}
    if(data.referenceMethod==="candidate" && select.value===data.referenceId)
      content.append(info("Пункт предложен по описанию. Сверь условия и комментарии архивной ECN.","callout"));
    const quote=info(r.text,"source-quote");content.append(quote);
    if(select.value!==data.referenceId){content.append(info("Сохрани правку, чтобы обновить сравнение."));return;}
    const c=data.comparison;
    if(c) {
      content.append(info("Pre-Approval по источнику · "+(c.expected.join(", ") || "нет назначений")));
      if(c.confirmed.length)content.append(info("Согласовали · "+c.confirmed.join(", ")));
      if(c.unverified.length)content.append(info("Нет отметки Approved у ожидаемых отделов · "+c.unverified.join(", "),"callout"));
      if(c.additional.length)content.append(info("Дополнительно согласовали · "+c.additional.join(", "),"callout"));
    } else content.append(info("Текст процедуры требует оценки координатора."));
  }
  select.onchange=()=>{markDirty();show();};show();s.append(label,content);
  if(data.references.length>1){const refs=node("details");refs.append(node("summary","Другие найденные разделы"));
    for(const r of data.references.filter(r=>r.id!==data.referenceId)){const part=node("details");part.append(node("summary",r.label),info(r.text,"source-quote"));refs.append(part);}s.append(refs);}
  return {panel:s,select};
}
async function open(id) {
  const d=await api("/"+id);current=d;dirty=false;updatePublish();
  document.querySelectorAll(".task-button").forEach(b=>b.setAttribute("aria-current",String(b.dataset.id===id)));
  const editable=d.state==="draft" && d.currentBase;
  const head=node("div");head.className="record-head";head.append(node("h2","ECN "+d.row.number));
  if(d.row.link){const original=source(d.row);original.textContent="Открыть в Smartsheet";head.append(original);}
  const meta=[d.row.site,d.row.ecnType,d.row.completed,d.row.status,states[d.state]].filter(Boolean).join(" · ");
  const box=el("detail");box.replaceChildren(head,info(meta),node("p",d.row.description));
  if(d.row.itemNumber || d.row.itemDescription)box.append(info([d.row.itemNumber,d.row.itemDescription].filter(Boolean).join(" · ")));
  if(!d.currentBase || d.state==="stale")box.append(info("Источник или редакция процедур изменились. Проведи новый разбор.","callout"));
  if(d.row.notes.length){const notes=node("details");notes.append(node("summary","Комментарии в полях архива"),...d.row.notes.map(text=>info(text,"text")));box.append(notes);}
  box.append(evidence(d.row));
  const markDirty=()=>{dirty=true;updatePublish();};
  const rule=rulePanel(d,editable,markDirty);box.append(rule.panel);
  const examples=section("Сопоставимые ECN");
  if(!d.examples.length)examples.append(info("Среди разобранных заявок пока нет сопоставимых примеров."));
  for(const r of d.examples){const line=node("div");line.className="example";line.append(source(r),node("small",[r.site,r.different ? "иной результат" : "сходный результат"].filter(Boolean).join(" · ")),node("p",r.description),info(r.statement));examples.append(line);}
  box.append(examples);
  const note=section("Вывод для базы знаний");const statement=node("textarea");statement.maxLength=1800;statement.value=d.statement;
  statement.setAttribute("aria-label","Текст прецедента");statement.readOnly=!editable;statement.oninput=markDirty;note.append(statement);
  const actions=node("div");actions.className="buttons";
  function decide(action,extra={}) {return perform(async()=>{
    await api("/"+action,{id,revision:d.revision,...extra});selected.delete(id);await open(id);await list();
    el("feedback").textContent=({edit:"Правка сохранена.",reject:"Предложение отклонено.",restore:"Предложение возвращено на проверку.",revoke:"Прецедент отозван из базы знаний."})[action];
  });}
  if(editable){
    actions.append(button("Сохранить правку",()=>decide("edit",{statement:statement.value,referenceId:rule.select.value})),
      button("Отклонить",()=>{if(confirm("Отклонить предложение для ECN "+d.row.number+"?"))decide("reject");}));
  }
  if(d.state==="published")actions.append(button("Отозвать из базы",()=>{if(confirm("Отозвать прецедент ECN "+d.row.number+" из базы знаний?"))decide("revoke");}));
  if(d.currentBase && ["rejected","revoked"].includes(d.state))actions.append(button("Вернуть на проверку",()=>decide("restore")));
  note.append(actions);box.append(note);
  const history=node("details");history.append(node("summary","История версий ("+d.history.length+")"));
  const log=node("ol");log.className="history";for(const h of d.history){const item=node("li");
    item.append(node("strong","v"+h.revision+" · "+events[h.action]),info(new Date(h.at).toLocaleString("ru-RU")),node("p",h.statement));log.append(item);}
  history.append(log);box.append(history);
}
el("scan").onsubmit=e=>{e.preventDefault();if(!canLeave())return;
  const next={site:el("site").value,from:el("from").value,to:el("to").value};
  perform(async()=>{await api("/analyze",next);filters=next;selected.clear();current=null;dirty=false;page=1;
    el("state").value="";el("query").value="";el("detail").replaceChildren(info("Выбери ECN, чтобы сверить решения и источники."));
    await list();el("feedback").textContent="Разбор завершён.";},"Читаю архив и сверяю решения с процедурами…");};
el("find").onsubmit=e=>{e.preventDefault();page=1;perform(list);};
el("state").onchange=()=>{page=1;perform(list);};
el("all-scopes").onclick=()=>{filters={};page=1;perform(list);};
el("prev").onclick=()=>{page--;perform(list);};el("next").onclick=()=>{page++;perform(list);};
el("publish").onclick=()=>{
  const items=[...selected.values()];
  if(dirty || !items.length || !confirm("Опубликовать в базе знаний примеры ECN "+items.map(i=>i.number).join(", ")+"? Подтверждённые назначения будут доступны для подбора согласующих."))return;
  perform(async()=>{const result=await api("/publish",{items:items.map(({id,revision})=>({id,revision}))});
    selected.clear();if(current)await open(current.id);await list();el("feedback").textContent="Опубликовано прецедентов · "+result.published;
  },"Сверяю версии перед публикацией…");
};
perform(list);
