import { t as ui, locale } from "./i18n.js";
const el=(tag,text="")=>Object.assign(document.createElement(tag),{textContent:text});
const date=value=>new Date(value).toLocaleString(locale);
const reference=t=>({rowId:t.rowId,key:t.key,basis:t.basis});
const channels={email:"Email",teams:"Teams",phone:ui("Телефон", "Phone"),meeting:ui("Встреча", "Meeting"),other:ui("Другой канал", "Other channel")};
let fieldCount=0;

function button(label,act,primary=false) {
  const b=el("button",label);
  b.type="button"; b.className=primary?"button primary":"button";
  b.addEventListener("click",act);
  return b;
}
function field(label,input) {
  const wrap=el("label"),caption=el("span",label);
  caption.id="communication-field-"+(++fieldCount);
  input.setAttribute("aria-labelledby",caption.id);
  wrap.append(caption,input);
  return wrap;
}
function select(choices,value) {
  const input=el("select");
  for (const [id,label] of Object.entries(choices)) input.add(new Option(label,id));
  input.value=value;
  return input;
}
function dialog(title) {
  const box=el("dialog"),heading=el("h2",title),body=el("div"),message=el("p"),actions=el("footer");
  box.className="communication-dialog";
  box.setAttribute("aria-label",title);message.setAttribute("role","status");
  actions.append(button(ui("Закрыть", "Close"),()=>box.close()));
  box.append(heading,body,message,actions);document.body.append(box);
  box.addEventListener("close",()=>box.remove(),{once:true});box.showModal();
  return {box,body,message,actions};
}
function saveButton(d,label,save,refresh) {
  const b=button(label,async()=>{
    if (b.disabled) return;
    b.disabled=true;d.message.textContent="";
    try {await save();d.box.close();await refresh();}
    catch(e) {d.message.textContent=e.message;}
    finally {b.disabled=false;}
  },true);
  d.actions.append(b);
}
function recordAnswer(t,{post,refresh}) {
  const d=dialog(ui("Отметить ответ", "Mark as answered")),channel=select(channels,"email"),note=el("textarea");
  note.maxLength=1500;note.rows=3;
  d.body.append(el("p",t.subject),el("blockquote",t.anchor.quote),field(ui("Где получен ответ", "Where did you receive the answer?"),channel),field(ui("Заметка для себя (необязательно)", "Private note (optional)"),note));
  saveButton(d,ui("Ответ получен", "Answer received"),()=>post("answer",{...reference(t),channel:channel.value,note:note.value}),refresh);
}
function reopen(t,{post,refresh}) {
  const d=dialog(ui("Отменить отметку ответа", "Reopen question"));
  d.body.append(el("p",t.subject),el("p",ui("Агент снова проверит, нужен ли ответ на этот вопрос.", "The agent will check whether this question still needs an answer.")));
  saveButton(d,ui("Отменить отметку", "Undo"),()=>post("reopen",{rowId:t.rowId,key:t.key,version:t.version}),refresh);
}
function preferences(current,{post,refresh}) {
  const d=dialog(ui("Настройки переписки", "Communication settings")),tone=select({direct:ui("Прямой", "Direct"),courteous:ui("Вежливый", "Polite")},current.tone);
  const greeting=el("textarea"),closing=el("textarea");
  for (const [input,value] of [[greeting,current.greeting],[closing,current.closing]]) {
    input.rows=2;input.maxLength=160;input.value=value;
  }
  d.body.append(field(ui("Тон вопросов", "Tone of questions"),tone),field(ui("Приветствие в письмах", "Email greeting"),greeting),field(ui("Подпись в письмах", "Email signature"),closing));
  saveButton(d,ui("Сохранить", "Save"),()=>post("preferences",{tone:tone.value,greeting:greeting.value,closing:closing.value}),refresh);
}
function draft(t,{post}) {
  const d=dialog(ui("Черновик письма", "Email draft")),audience=select({colleague:ui("Коллеге", "Colleague"),supplier:ui("Поставщику", "Supplier")},"colleague");
  const to=el("input"),subject=el("input"),body=el("textarea");body.rows=7;
  const fields=el("fieldset");fields.append(field(ui("Кому", "To"),to),field(ui("Тема", "Subject"),subject),field(ui("Текст", "Body"),body));
  d.body.append(field(ui("Письмо", "Email"),audience),fields);
  let generation=0;
  const copy=button(ui("Скопировать письмо", "Copy email"),async()=>{
    copy.disabled=true;
    try {
      await post("email-draft",{...reference(t),audience:audience.value});
      const text=[...(to.value ? ["To: "+to.value] : []),"Subject: "+subject.value,"",body.value].join("\n");
      if (navigator.clipboard?.writeText) {await navigator.clipboard.writeText(text);d.message.textContent=ui("Письмо скопировано.", "Email copied.");}
      else {body.focus();body.select();d.message.textContent=ui("Текст выделен для копирования.", "Text selected for copying.");}
    } catch(e) {d.message.textContent=e.message;}
    finally {copy.disabled=fields.disabled;}
  },true);
  d.actions.append(copy);
  // Keep edits when the user switches between the two recipients in this dialog.
  const edits=new Map();let displayed;
  async function load() {
    const turn=++generation,who=audience.value;
    if (displayed) edits.set(displayed,{to:to.value,subject:subject.value,body:body.value});
    displayed=null;fields.disabled=true;copy.disabled=true;d.message.textContent="";
    to.value="";subject.value="";body.value="";
    try {
      const verified=await post("email-draft",{...reference(t),audience:who});
      if (turn!==generation) return;
      const value=edits.get(who) || verified;
      to.value=value.to;subject.value=value.subject;body.value=value.body;
      displayed=who;fields.disabled=false;copy.disabled=false;
    } catch(e) {if (turn===generation) d.message.textContent=e.message;}
  }
  audience.addEventListener("change",load);void load();
}

export function renderCommunication(root,state,api) {
  root.hidden=!state.communication;root.replaceChildren();
  if (root.hidden) return;
  const header=el("header");header.append(el("h2",ui("Ожидаемые ответы", "Awaiting replies")));
  if (api.scopedRow) {const all=el("a",ui("Все ECN", "All ECNs"));all.href="/followups";header.append(all);}
  if (state.email) header.append(button(ui("Настройки переписки", "Communication settings"),()=>preferences(state.style,api)));
  root.append(header);
  if (!state.requests.length) root.append(el("p",ui("Открытых вопросов в проверенной переписке пока нет.", "No open questions in the reviewed conversations yet.")));
  for (const [index,t] of state.requests.entries()) {
    const card=el("article"),meta=[...t.recipients,ui("Напоминание с ", "Reminder from ")+date(t.due)];
    card.append(api.rowLink(t),el("h3",(api.scopedRow ? ui("Вопрос ", "Question ")+(index+1)+". " : "")+t.subject),el("small",meta.join(" · ")),el("blockquote",t.anchor.quote));
    if (t.status==="uncertain") card.append(el("p",t.reason));
    api.showEvidence(card,[t]);
    const mark=button(ui("Отметить ответ", "Mark as answered"),()=>recordAnswer(t,api));mark.disabled=Boolean(t.ambiguous);
    card.append(mark);
    if (t.status==="open") card.append(button(ui("Черновик письма", "Email draft"),()=>draft(t,api)));
    root.append(card);
  }
  const completed=el("details");
  completed.append(el("summary",ui("Ответы вне Smartsheet (", "Answers outside Smartsheet (")+state.answers.length+")"));
  for (const x of state.answers) {
    const card=el("article");
    card.append(api.rowLink(x),el("h3",x.subject),el("small",x.channelLabel+" · "+date(x.at)),el("blockquote",x.anchor.quote));
    if (x.note) card.append(el("p",x.note));
    card.append(button(ui("Отменить отметку", "Undo"),()=>reopen(x,api)));completed.append(card);
  }
  root.append(completed);
}
