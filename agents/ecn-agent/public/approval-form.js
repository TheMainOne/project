import { t, calendarDate } from "./i18n.js";
import { memoryEditor } from "./approval-memory.js";
import { learningPanel } from "./learning-links.js";

function node(tag, text = "") { const el = document.createElement(tag); el.textContent = text; return el; }

export function archiveReference({number,link}) {
  const label="ECN "+number;
  let url;
  try { url=new URL(link); } catch { return node("strong",label); }
  if (url.origin!=="https://app.smartsheet.com" || url.username || url.password) return node("strong",label);
  const anchor=node("a",label);
  anchor.href=url.href; anchor.target="_blank"; anchor.rel="noopener noreferrer";
  return anchor;
}

function archiveEvidence({total,message,candidates,examples},field,suggestion) {
  const block=node("div"); block.className="recipient-archive";
  const summary=node("div");
  function describeSelection() {
    const selected=field.value.trim().toLowerCase();
    summary.textContent=selected && selected!==suggestion ?
      t("Выбран другой контакт. История согласований доступна для сравнения.", "You selected a different contact. Use the approval history to compare.") : message;
  }
  describeSelection();
  field.addEventListener("input",describeSelection);
  block.append(summary);
  const history=node("details");
  history.append(node("summary",t("История согласований · ", "Approval history · ")+total+" ECN"));
  if (candidates.length) {
    const counts=node("ul"); counts.className="archive-counts";
    for (const {name,email,count} of candidates) {
      const item=node("li");
      item.append(node("span",name && name!==email ? name+" · "+email : email),node("strong",count+t(" из ", " of ")+total));
      counts.append(item);
    }
    history.append(counts);
  }
  if (examples.length) {
    const list=node("ul"); list.className="archive-examples";
    if (examples.length<total) history.append(node("div",t("Примеры · ", "Examples · ")+examples.length+t(" из ", " of ")+total));
    for (const example of examples) {
      const item=node("li");
      const meta=[calendarDate(example.date),example.site && t("Площадка ", "Site ")+example.site,example.itemNumber && t("Материал ", "Material ")+example.itemNumber];
      item.append(archiveReference(example),node("span",meta.filter(Boolean).join(" · ")));
      if (example.description) item.append(node("div",example.description));
      item.append(node("div",example.email || t("Адрес не установлен", "No email found")));
      list.append(item);
    }
    history.append(list);
  }
  block.append(history);
  return block;
}

function departmentEditor(group, choice, onEdit, editedEmail, included) {
  const card=node("div"); card.className="approval-department";
  const toggle=node("input"); toggle.type="checkbox";
  toggle.checked=included;
  const heading=node("label"); heading.className="department-toggle";
  heading.append(toggle,node("strong",group.department));
  card.append(heading);

  const details=node("div"); details.className="recipient-details";
  const field=node(group.restricted ? "select" : "input");
  field.id="recipient-"+group.id;
  const label=node("label",t("Согласующий · ", "Approver · ")+group.department);
  label.htmlFor=field.id;
  const options=[...group.options];
  if (group.current && !options.some(p=>p.email===group.current)) options.push({email:group.current});
  const pick=group.restricted ? field : node("datalist");
  if (group.restricted) pick.append(new Option(t("Выбери сотрудника", "Select an employee"),""));
  else {
    field.type="email"; field.placeholder=t("Имя из списка или email", "Name from the list or email");
    pick.id="contacts-"+group.id; field.setAttribute("list",pick.id); details.append(pick);
  }
  for (const p of options) pick.append(new Option(p.name ? p.name+" · "+p.email : p.email,p.email));
  field.value=editedEmail ?? (group.current || choice?.email || "");
  details.append(label,field);
  if (group.current) details.append(node("small",t("В Smartsheet: ", "In Smartsheet · ")+group.current));
  if (choice) {
    if (choice.archiveEvidence) details.append(archiveEvidence(choice.archiveEvidence,field,choice.email));
    else if (choice.personSource) details.append(node("small",t("Источник контакта · ", "Contact source · ")+choice.personSource));
    if (choice.email && group.current && group.current!==choice.email) details.append(node("small",t("Предложенный контакт: ", "Suggested contact · ")+choice.email));
    const evidence=node("details");
    evidence.append(node("summary",t("Основание рекомендации", "Why this approver")),node("p",choice.reason),node("small",choice.source));
    details.append(evidence);
  }
  card.append(details);
  function update() {
    details.hidden=!toggle.checked;
    field.required=toggle.checked;
    field.disabled=!toggle.checked;
    card.classList.toggle("included",toggle.checked);
  }
  toggle.addEventListener("change",()=>{update();onEdit();});
  field.addEventListener("input",onEdit);
  update();
  return {card,group,field,toggle,details,label};
}
export function approvalForm(data, options) {
  return approvalEditor(data,options).form;
}

// The sheet and workspace use the same directory, selection and validation.
// Expose handles so the workspace can attach its footer and compact layout.
export function approvalEditor(data, { submitLabel, onEdit = () => {}, onSubmit,onMemory,initialContacts,onlyDepartment }) {
  const choices = new Map((data.plan?.choices || []).map(choice => [choice.department, choice]));
  const review=data.plan?.routeCheck && data.plan.routeCheck.status!=="confirmed";
  const route=review ? null : data.learnedRoute;
  const suggested=route && !route.conflicts && !onlyDepartment && !initialContacts ? route.departments : [];
  const form=node("form"); form.className="approval-form";
  if (data.archiveSetup) {
    const intro=node("div",t("Для подбора сотрудников пока нет опубликованных примеров с подтверждённым контактом. ", "No published examples with a verified contact are available yet. "));
    intro.className="recipient-archive";
    const link=node("a",t("Проверить примеры в архиве ECN", "Review examples in the ECN archive"));
    link.href="/jarvis/archive"; link.target="_blank"; link.rel="noopener";
    intro.append(link); form.append(intro);
  }
  const entries=[];
  let memory;
  const getContacts=()=>entries.map(({group,field,toggle})=>({department:group.department,email:toggle.checked ? field.value.trim() : ""}));
  const send=node("button",submitLabel); send.className="button primary";send.type="submit";
  const hint=node("p"); hint.className="selection-hint"; hint.setAttribute("role","status");
  function updateSelection() {
    const included=entries.filter(e=>e.toggle.checked);
    const missing=included.filter(e=>!e.field.value.trim() || !e.field.validity.valid);
    const ready=Boolean(included.length) && !missing.length;
    send.disabled=!ready || data.memory?.status==="review";
    memory?.update(ready);
    hint.textContent=missing.length ? t("Выбери согласующего для ", "Select an approver for ")+missing.map(e=>e.group.department).join(", ")+"."
      : !included.length ? t("Отметь хотя бы одно подразделение.", "Select at least one department.") : "";
    hint.hidden=!hint.textContent;
  }
  const remembered=data.memory?.record;
  const selection=initialContacts || (data.memory?.status!=="review" || remembered?.kind==="case" ? remembered?.contacts : undefined);
  const edited=new Map((selection || []).map(c=>[c.department,c.email]));
  const initiallyIncluded=group=>onlyDepartment ? group.department===onlyDepartment :
    (edited.has(group.department) ? Boolean(edited.get(group.department)) :
      Boolean(group.current || !review && choices.has(group.department) || suggested.includes(group.department)));
  const showAll=!data.groups.some(initiallyIncluded);
  const extra=node("details"); extra.className="other-departments";
  if (Array.isArray(data.learningGuide)) {
    const describe=contacts=>contacts.map(c=>[c.department,c.email].filter(Boolean).join(" · ")).join("\n");
    const guidance=data.plan?.review?.method==="coordinator" ? data.learningGuide.filter(item=>!item.coordinator) : data.learningGuide;
    form.append(learningPanel(data.id,guidance,["approval"],()=>{
      const original=describe(data.plan?.choices || []) || suggested.join(", ");
      const departments=entries.filter(e=>e.toggle.checked).map(e=>e.group.department);
      const text=describe(getContacts().filter(c=>departments.includes(c.department)));
      return {original,text:original!==text ? text : undefined,departments};
    }));
  }
  if (route && !initialContacts && !onlyDepartment) {
    const note=node("p",route.conflicts ?
      t("У правила обучения есть расхождения с текущим маршрутом. Проверь отделы вручную.",
        "The learned pattern conflicts with the current route. Review the departments manually.") :
      t("По подтверждённому правилу отмечены отделы. Проверь список и выбери сотрудников.",
        "Departments selected by a reviewed rule. Check the list and choose the people."));
    note.className="recipient-archive";
    note.append(node("strong"," "+route.departments.join(", ")));
    form.append(note);
  }
  extra.append(node("summary",t("Добавить подразделение", "Add department")));
  for (const group of data.groups) {
    const entry=departmentEditor(group,choices.get(group.department),()=>{onEdit();updateSelection();},edited.get(group.department),initiallyIncluded(group));
    entries.push(entry);
    if (showAll || initiallyIncluded(group)) form.append(entry.card);
    else extra.append(entry.card);
  }
  if (extra.children.length>1) form.append(extra);
  if (data.memory) {
    memory=memoryEditor(data,{getContacts,onEdit,onMemory});
    form.append(memory.panel);
  }
  form.append(hint,send); updateSelection();
  form.addEventListener("submit",event=>{
    event.preventDefault();
    updateSelection();
    if (send.disabled) return;
    onSubmit(getContacts());
  });
  return {form,entries,extra,hint,send,getContacts};
}
