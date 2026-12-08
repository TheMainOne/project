import { memoryEditor } from "./approval-memory.js";

function node(tag, text = "") { const el = document.createElement(tag); el.textContent = text; return el; }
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
  const label=node("label","Согласующий · "+group.department);
  label.htmlFor=field.id;
  const options=[...group.options];
  if (group.current && !options.some(p=>p.email===group.current)) options.push({email:group.current});
  const pick=group.restricted ? field : node("datalist");
  if (group.restricted) pick.append(new Option("Выбери сотрудника",""));
  else {
    field.type="email"; field.placeholder="Имя из списка или email";
    pick.id="contacts-"+group.id; field.setAttribute("list",pick.id); details.append(pick);
  }
  for (const p of options) pick.append(new Option(p.name ? p.name+" · "+p.email : p.email,p.email));
  field.value=editedEmail ?? (group.current || choice?.email || "");
  details.append(label,field);
  if (group.current) details.append(node("small","В Smartsheet: "+group.current));
  if (choice) {
    if (choice.personSource) details.append(node("small","Источник контакта · "+choice.personSource));
    if (choice.email && group.current && group.current!==choice.email) details.append(node("small","Предложенный контакт: "+choice.email));
    const evidence=node("details");
    evidence.append(node("summary","Основание рекомендации"),node("p",choice.reason),node("small",choice.source));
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
  return {card,group,field,toggle};
}
export function approvalForm(data, { submitLabel, onEdit = () => {}, onSubmit,onMemory,initialContacts,onlyDepartment }) {
  const choices = new Map((data.plan?.choices || []).map(choice => [choice.department, choice]));
  const form=node("form"); form.className="approval-form";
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
    hint.textContent=missing.length ? "Выбери согласующего для "+missing.map(e=>e.group.department).join(", ")+"."
      : !included.length ? "Отметь хотя бы одно подразделение." : "";
    hint.hidden=!hint.textContent;
  }
  const remembered=data.memory?.record;
  const selection=initialContacts || (data.memory?.status!=="review" || remembered?.kind==="case" ? remembered?.contacts : undefined);
  const edited=new Map((selection || []).map(c=>[c.department,c.email]));
  const initiallyIncluded=group=>onlyDepartment ? group.department===onlyDepartment :
    (edited.has(group.department) ? Boolean(edited.get(group.department)) : Boolean(group.current || choices.has(group.department)));
  const showAll=!data.groups.some(initiallyIncluded);
  const extra=node("details"); extra.className="other-departments";
  extra.append(node("summary","Добавить подразделение"));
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
  return form;
}
