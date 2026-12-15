import { t, locale, calendarDate } from "./i18n.js";
const el = id => document.getElementById(id);
const node = (tag,text) => {const item=document.createElement(tag); if (text!==undefined) item.textContent=text; return item;};
const states={draft:t("На проверке", "In review"),published:t("Опубликован", "Published"),rejected:t("Отклонён", "Rejected"),revoked:t("Отозван", "Withdrawn"),stale:t("Требует нового разбора", "Needs new analysis")};
const events={analyzed:t("Первый разбор", "Initial analysis"),reanalyzed:t("Повторный разбор", "Reanalysis"),edited:t("Правка координатора", "Coordinator edit"),published:t("Публикация", "Publication"),
  rejected:t("Предложение отклонено", "Proposal rejected"),revoked:t("Публикация отозвана", "Publication withdrawn"),restored:t("Возврат на проверку", "Returned for review"),source_changed:t("Источник изменился", "Source changed")};
const selected=new Map();
let current=null, dirty=false, busy=false, page=1, filters={};

async function api(path="", body) {
  const response=await fetch("/api/jarvis/archive"+path,body===undefined ? {cache:"no-store"} :
    {method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
  const result=await response.json();
  if(!response.ok) throw new Error(result.error || t("Операция не завершена.", "Operation incomplete."));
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
  el("publish").textContent=t("Опубликовать выбранное", "Publish selected")+(selected.size ? " ("+selected.size+")" : "");
}
function canLeave() { return !dirty || confirm(t("Закрыть несохранённую правку?", "Discard the unsaved edit?")); }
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
  el("last").textContent=!result.hasKnowledge ? t("Для сравнения опубликуй исходные процедуры в базе знаний.", "Publish the source procedures in the knowledge base to compare cases.") : run ?
    t("Последний разбор ", "Last analysis ")+new Date(run.at).toLocaleString(locale)+" · "+[run.filters.site || t("все площадки", "all sites"),
      [run.filters.from,run.filters.to].filter(Boolean).map(calendarDate).join(" — ") || t("все даты", "all dates"),t("подошло ", "matched ")+run.matched,
      t("разобрано ", "analyzed ")+run.analyzed,t("без изменений ", "unchanged ")+run.unchanged,
      (run.filters.from || run.filters.to) && run.undated ? t("пропущено без даты завершения ", "skipped due to missing completion date ")+run.undated : ""].filter(Boolean).join(" · ") : t("Разбор запускается вручную по закрытым ECN.", "Run the analysis manually on closed ECNs.");
  el("cases").replaceChildren(...result.items.map(row=>{
    const line=node("div");line.className="record";
    const check=node("input");check.type="checkbox";check.setAttribute("aria-label",t("Выбрать ECN ", "Select ECN ")+row.number);
    if(selected.has(row.id) && (selected.get(row.id).revision!==row.revision || row.displayState!=="draft")) selected.delete(row.id);
    check.disabled=row.displayState!=="draft";check.checked=selected.has(row.id);
    check.onchange=()=>{if(check.checked)selected.set(row.id,{id:row.id,revision:row.revision,number:row.number});else selected.delete(row.id);updatePublish();};
    const b=button("",()=>{if(canLeave())perform(()=>open(row.id));});b.className="task-button";
    b.dataset.id=row.id;b.setAttribute("aria-current",String(current?.id===row.id));
    b.append(node("strong",row.number+" · "+states[row.displayState]),node("small",[row.site,row.description].filter(Boolean).join(" · ")));
    line.append(check,b);return line;
  }));
  if(!result.items.length)el("cases").append(info(run ? t("Для этих фильтров предложений нет.", "No proposals match these filters.") : t("Здесь появятся результаты первого разбора.", "The first analysis results will appear here.")));
  el("paging").hidden=result.pages<=1;el("page").textContent=page+" / "+result.pages;
  el("prev").disabled=page<=1;el("next").disabled=page>=result.pages;updatePublish();
}
function evidence(row) {
  const s=section(t("Решения в архиве", "Archived decisions"));
  if(!row.decisions.length){s.append(info(t("Результаты по отделам не заполнены.", "No departmental decisions recorded.")));return s;}
  const table=node("table");table.className="evidence-table";
  const head=table.createTHead().insertRow();
  for(const title of [t("Этап", "Stage"),t("Отдел", "Department"),t("Решение", "Decision"),t("Контакт", "Contact"),t("Дата", "Date")])head.append(node("th",title));
  const body=table.createTBody();
  for(const item of row.decisions) {
    const tr=body.insertRow();
    const contact=[item.contact,item.contactEmail].filter(Boolean).join(" · ");
    for(const text of [item.stage,item.department,item.decision || t("Не указано", "Unspecified"),contact || "—",calendarDate(item.date) || "—"])tr.insertCell().textContent=text;
  }
  const wrap=node("div");wrap.className="scroll-table";wrap.append(table);s.append(wrap);
  return s;
}
function rulePanel(data,editable,markDirty) {
  const s=section(t("Сравнение с процедурой", "Comparison with procedure")), select=node("select");
  const label=node("label",t("Пункт для сравнения", "Section to compare"));label.className="field";label.append(select);
  select.append(new Option(t("Подходящий пункт не определён", "No matching section identified"),""));
  for(const r of data.references)select.append(new Option(r.label,r.id));
  select.value=data.referenceId;select.disabled=!editable;
  const content=node("div");
  function show(){
    content.replaceChildren();
    const r=data.references.find(item=>item.id===select.value);
    if(!r) {content.append(info(data.references.length ? t("Можно выбрать один из найденных разделов после сверки.", "Review the suggested sections and select one.") : t("Подходящих разделов по тексту заявки не найдено.", "No sections matched the request text.")));return;}
    if(data.referenceMethod==="candidate" && select.value===data.referenceId)
      content.append(info(t("Пункт предложен по описанию. Сверь условия и комментарии архивной ECN.", "The description suggests this section. Check the conditions and comments on the archived ECN."),"callout"));
    const quote=info(r.text,"source-quote");content.append(quote);
    if(select.value!==data.referenceId){content.append(info(t("Сохрани правку, чтобы обновить сравнение.", "Save your edit to update the comparison.")));return;}
    const c=data.comparison;
    if(c) {
      content.append(info(t("Pre-Approval по источнику · ", "Pre-Approval in source · ")+(c.expected.join(", ") || t("нет назначений", "no assignments"))));
      if(c.confirmed.length)content.append(info(t("Согласовали · ", "Approved by · ")+c.confirmed.join(", ")));
      if(c.unverified.length)content.append(info(t("Нет отметки Approved у ожидаемых отделов · ", "Expected departments without an Approved decision · ")+c.unverified.join(", "),"callout"));
      if(c.additional.length)content.append(info(t("Дополнительно согласовали · ", "Additional approvals · ")+c.additional.join(", "),"callout"));
    } else content.append(info(t("Текст процедуры требует оценки координатора.", "The coordinator needs to assess the procedure text.")));
  }
  select.onchange=()=>{markDirty();show();};show();s.append(label,content);
  if(data.references.length>1){const refs=node("details");refs.append(node("summary",t("Другие найденные разделы", "Other matching sections")));
    for(const r of data.references.filter(r=>r.id!==data.referenceId)){const part=node("details");part.append(node("summary",r.label),info(r.text,"source-quote"));refs.append(part);}s.append(refs);}
  return {panel:s,select};
}
async function open(id) {
  const d=await api("/"+id);current=d;dirty=false;updatePublish();
  document.querySelectorAll(".task-button").forEach(b=>b.setAttribute("aria-current",String(b.dataset.id===id)));
  const editable=d.state==="draft" && d.currentBase;
  const head=node("div");head.className="record-head";head.append(node("h2","ECN "+d.row.number));
  if(d.row.link){const original=source(d.row);original.textContent=t("Открыть в Smartsheet", "Open in Smartsheet");head.append(original);}
  const meta=[d.row.site,d.row.ecnType,calendarDate(d.row.completed),d.row.status,states[d.state]].filter(Boolean).join(" · ");
  const box=el("detail");box.replaceChildren(head,info(meta),node("p",d.row.description));
  if(d.row.itemNumber || d.row.itemDescription)box.append(info([d.row.itemNumber,d.row.itemDescription].filter(Boolean).join(" · ")));
  if(!d.currentBase || d.state==="stale")box.append(info(t("Источник или редакция процедур изменились. Проведи новый разбор.", "The source or procedure version changed. Run the analysis again."),"callout"));
  if(d.row.notes.length){const notes=node("details");notes.append(node("summary",t("Комментарии в полях архива", "Comments in archive fields")),...d.row.notes.map(text=>info(text,"text")));box.append(notes);}
  box.append(evidence(d.row));
  const markDirty=()=>{dirty=true;updatePublish();};
  const rule=rulePanel(d,editable,markDirty);box.append(rule.panel);
  const examples=section(t("Сопоставимые ECN", "Comparable ECNs"));
  if(!d.examples.length)examples.append(info(t("Среди разобранных заявок пока нет сопоставимых примеров.", "No comparable cases among the analyzed requests yet.")));
  for(const r of d.examples){const line=node("div");line.className="example";line.append(source(r),node("small",[r.site,r.different ? t("иной результат", "different outcome") : t("сходный результат", "similar outcome")].filter(Boolean).join(" · ")),node("p",r.description),info(r.statement));examples.append(line);}
  box.append(examples);
  const note=section(t("Вывод для базы знаний", "Knowledge base finding"));const statement=node("textarea");statement.maxLength=1800;statement.value=d.statement;
  statement.setAttribute("aria-label",t("Текст прецедента", "Case summary"));statement.readOnly=!editable;statement.oninput=markDirty;note.append(statement);
  const actions=node("div");actions.className="buttons";
  function decide(action,extra={}) {return perform(async()=>{
    await api("/"+action,{id,revision:d.revision,...extra});selected.delete(id);await open(id);await list();
    el("feedback").textContent=({edit:t("Правка сохранена.", "Changes saved."),reject:t("Предложение отклонено.", "Proposal rejected."),restore:t("Предложение возвращено на проверку.", "Proposal returned for review."),revoke:t("Прецедент отозван из базы знаний.", "Case withdrawn from the knowledge base.")})[action];
  });}
  if(editable){
    actions.append(button(t("Сохранить правку", "Save changes"),()=>decide("edit",{statement:statement.value,referenceId:rule.select.value})),
      button(t("Отклонить", "Reject"),()=>{if(confirm(t("Отклонить предложение для ECN ", "Reject the proposal for ECN ")+d.row.number+"?"))decide("reject");}));
  }
  if(d.state==="published")actions.append(button(t("Отозвать из базы", "Withdraw from knowledge base"),()=>{if(confirm(t("Отозвать прецедент ECN ", "Withdraw ECN ")+d.row.number+t(" из базы знаний?", " from the knowledge base?")))decide("revoke");}));
  if(d.currentBase && ["rejected","revoked"].includes(d.state))actions.append(button(t("Вернуть на проверку", "Return for review"),()=>decide("restore")));
  note.append(actions);box.append(note);
  const history=node("details");history.append(node("summary",t("История версий (", "Version history (")+d.history.length+")"));
  const log=node("ol");log.className="history";for(const h of d.history){const item=node("li");
    item.append(node("strong","v"+h.revision+" · "+events[h.action]),info(new Date(h.at).toLocaleString(locale)),node("p",h.statement));log.append(item);}
  history.append(log);box.append(history);
}
el("scan").onsubmit=e=>{e.preventDefault();if(!canLeave())return;
  const next={site:el("site").value,from:el("from").value,to:el("to").value};
  perform(async()=>{await api("/analyze",next);filters=next;selected.clear();current=null;dirty=false;page=1;
    el("state").value="";el("query").value="";el("detail").replaceChildren(info(t("Выбери ECN, чтобы сверить решения и источники.", "Select an ECN to compare decisions and sources.")));
    await list();el("feedback").textContent=t("Разбор завершён.", "Analysis complete.");},t("Читаю архив и сверяю решения с процедурами…", "Reading the archive and comparing decisions with procedures…"));};
el("find").onsubmit=e=>{e.preventDefault();page=1;perform(list);};
el("state").onchange=()=>{page=1;perform(list);};
el("all-scopes").onclick=()=>{filters={};page=1;perform(list);};
el("prev").onclick=()=>{page--;perform(list);};el("next").onclick=()=>{page++;perform(list);};
el("publish").onclick=()=>{
  const items=[...selected.values()];
  if(dirty || !items.length || !confirm(t("Опубликовать в базе знаний примеры ECN ", "Publish these ECN examples to the knowledge base · ")+items.map(i=>i.number).join(", ")+t("? Подтверждённые назначения будут доступны для подбора согласующих.", "? Confirmed assignments will inform approver suggestions.")))return;
  perform(async()=>{const result=await api("/publish",{items:items.map(({id,revision})=>({id,revision}))});
    selected.clear();if(current)await open(current.id);await list();el("feedback").textContent=t("Опубликовано прецедентов · ", "Cases published · ")+result.published;
  },t("Сверяю версии перед публикацией…", "Checking versions before publication…"));
};
el("query").value=(new URLSearchParams(location.search).get("q") || "").slice(0,el("query").maxLength);
perform(list);
