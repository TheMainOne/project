import { t, calendarDate } from "./i18n.js";
import { approvalEditor, archiveReference } from "./approval-form.js";
import { routingPanel } from "./approval-routing.js";

const label=t("Проверить и отправить","Review & send");
function el(tag,text="",cls="") {
  const element=document.createElement(tag);
  if (text) element.textContent=text;
  if (cls) element.className=cls;
  return element;
}
function button(title,fn,cls="button") {
  const b=el("button",title,cls);
  b.type="button";
  b.addEventListener("click",fn);
  return b;
}
function fold(title,expanded=false) {
  const box=el("details","","wa-fold");
  box.open=expanded;
  box.append(el("summary",title));
  return box;
}

// Both tabs show the same checked proposal. Archive votes are evidence only,
// never form defaults. Use text nodes for all ECN, file and model content.
export function routeCheckPanel(check,choices) {
  const confirmed=check.status==="confirmed";
  const panel=el("section","","route-check");
  const header=el("div","","between wrap");
  const status=confirmed ? t("Маршрут проверен","Route checked") : check.status==="review" ?
    t("Нужна ручная проверка","Manual review needed") : t("Маршрут не подтверждён","Unverified route");
  header.append(el("h3",t("Предварительное согласование · Pre-Approval","Pre-Approval")),
    el("span",status,"tag "+(confirmed?"green":"orange")));
  panel.append(header);
  const list=el("div","","row wrap route-departments");
  if (confirmed || check.status==="review") for (const c of choices || []) {
    list.append(el("span",[c.department,c.email].filter(Boolean).join(" · "),"flag "+(confirmed?"blue":"orange")));
  }
  if (list.childElementCount) panel.append(list);
  if (check.reason) panel.append(el("p",check.reason,"preserve"));
  if (check.modelMismatch) panel.append(el("p",t("Предложение ИИ изменилось после проверки. Сверь основания перед отправкой.",
    "The check changed the AI proposal. Review the evidence before sending."),"route-review"));
  if (!confirmed) panel.append(el("p",t("Сверь основание и выбери получателей вручную.","Check the evidence and choose recipients manually."),"route-review"));
  const history=check.history;
  if (check.evidence?.length || history) {
    const proof=el("details");
    const text=t("Основания проверки","Verification evidence");
    const stats=history?.eligible ? t(" · ECN с подтверждённым маршрутом "," · ECNs with verified routes ")+history.confirmed+"/"+history.eligible :
      history ? t(" · Нет сопоставимых ECN"," · No similar ECNs") : "";
    proof.append(el("summary",text+stats));
    for (const line of check.evidence || []) proof.append(el("p",line));
    if (history?.routes?.length) {
      proof.append(el("strong",history.strong ? t("Маршруты похожих ECN","Routes for similar ECNs") :
        t("Архивные маршруты для сравнения","Archive routes for comparison")));
      if (history.basis) proof.append(el("p",history.basis));
      for (const route of history.routes) {
        const examples=(route.examples || []).map(n=>"ECN "+n);
        proof.append(el("p",[route.departments.join(", "),route.count,...examples].join(" · ")));
      }
    }
    panel.append(proof);
  }
  return panel;
}
async function api(path,body) {
  const res=await fetch("/api/approvals"+path,body===undefined ? {cache:"no-store"} : {
    method:"POST",headers:{"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify(body)
  });
  const data=await res.json();
  if (!res.ok) throw Object.assign(new Error(data.error || t("Проверь результат в Smartsheet.","Check the result in Smartsheet.")),{status:res.status});
  return data;
}
function heading(title,count) {
  const header=el("div","","panelHead");
  const h=el("h2",title);
  if (count) h.append(" ",count);
  header.append(h);
  return header;
}
function responses(row) {
  const items=(row.approvals||[]).filter(a=>a.status || a.contacts?.length);
  const section=el("section","","panel");
  section.append(heading(t("Ответы согласующих","Approver responses")));
  if (!items.length) section.append(el("p",t("В этой ECN нет записей о согласующих.","This ECN has no approver records."),"pad"));
  for (const a of items) {
    const item=el("div","","wa-response");
    const color=/^approved$/i.test(a.status)?"green":/declin|reject/i.test(a.status)?"red":a.status?"orange":"gray";
    const pending=/^sen[dt] for approvals?$/i.test(row.status?.trim());
    const names=el("span",a.contacts?.map(c=>c.name || c.email).join(", ") || "—");
    names.title=a.contacts?.map(c=>c.email).filter(Boolean).join(", ") || "";
    item.append(el("strong",a.department),names,
      el("span",a.status || (pending?t("Ждём ответа","Pending"):t("Нет ответа","No response")),"tag "+color));
    section.append(item);
  }
  return section;
}
function directoryName(group,value) {
  return group.options.find(p=>p.email===value)?.name || value.split("@")[0];
}
function compact(editor,data,route) {
  const {form,extra,entries}=editor;
  const count=el("span","","count");
  const intro=heading(data.plan?.routeCheck ? t("Выбранные получатели","Selected recipients") : t("Согласующие","Approvers"),count);
  intro.append(el("p",t("Проверь отделы и выбери получателей.","Check the departments and select the recipients.")));
  if (data.plan?.routeCheck) {
    const assigned=data.groups.filter(group=>group.current).map(group=>group.department);
    if (assigned.length) intro.append(el("p",t("Назначено в Smartsheet · ","Assigned in Smartsheet · ")+assigned.join(", ")));
    if (data.memory?.record && (data.memory.status!=="review" || data.memory.record.kind==="case"))
      intro.append(el("p",t("В форме учтена сохранённая поправка. Сверь её с рекомендацией.","This form includes a saved correction. Compare it with the suggestion.")));
  }
  form.prepend(intro);
  const selected=el("span","","wa-selected");
  const add=extra.querySelector("summary");
  add.replaceChildren(el("span",t("Добавить отдел","Add department")),selected);
  const palette=["blue","purple","orange","green","cyan","indigo"];
  let avatarIndex=0;
  // Keep the original controls and their handlers. Only rearrange the optional
  // explanations so the approver list is visible before the supporting evidence.
  for (const {card,field,toggle,group,details,label} of entries) {
    label.classList.add("wa-sr");
    const wrap=el("div","","wa-picker");
    const avatar=el("span","","avatar "+palette[avatarIndex++%palette.length]);
    avatar.setAttribute("aria-hidden","true");
    if (group.restricted) {
      wrap.classList.add("wa-select");
      const names=new Map(group.options.map(person=>[person.email,person.name]));
      const unique=new Map();
      for (const name of names.values()) unique.set(name,!unique.has(name));
      for (const opt of field.options) {
        const name=names.get(opt.value);
        if (name && unique.get(name)) {
          opt.textContent=name;
          opt.title=opt.value;
        }
      }
    }
    field.before(wrap);
    wrap.append(avatar,field);
    function person() {
      const name=directoryName(group,field.value).split("@")[0];
      avatar.textContent=name.split(/[\s._-]+/).filter(Boolean).slice(0,2).map(s=>s[0]).join("").toUpperCase() || "·";
      field.title=field.value;
    }
    field.addEventListener("input",person);
    person();
    const evidence=[...details.children].filter(n=>!["DATALIST","LABEL"].includes(n.tagName)&&n!==wrap);
    if (evidence.length) {
      const more=fold(group.department);
      more.append(...evidence);
      route.append(more);
    }
    if (extra.contains(card)) toggle.addEventListener("change",()=>{
      if (!toggle.checked) return;
      extra.before(card);
      extra.open=false;
      if (extra.children.length===1) extra.remove();
      field.focus();
    });
  }
  const learning=form.querySelector("details.approval-memory");
  if (learning) form.append(learning);
  const memory=form.querySelector("section.approval-memory");
  if (memory) {
    const saved=fold(memory.querySelector("h3")?.textContent || t("Поправки","Corrections"),data.memory.status==="review");
    memory.before(saved);
    saved.append(memory);
  }
  if (data.archiveSetup) {
    const note=form.querySelector(".recipient-archive");
    const archive=fold(t("История подбора получателей","Recipient history"));
    archive.append(note);
    form.append(archive);
  }
  const update=()=>{
    count.textContent=entries.filter(e=>e.toggle.checked).length;
    selected.textContent=t("Выбрано · ","Selected · ")+count.textContent;
  };
  form.addEventListener("change",update);
  update();
}

function references(items) {
  const cases=fold(t("Похожие ECN из архива","Similar ECNs in the archive")+" · "+items.length);
  for(const item of items){
    const section=el("section");
    section.append(archiveReference(item),el("small",[item.site,calendarDate(item.completed)].filter(Boolean).join(" · ")),
      el("p",item.description),el("p",item.statement));
    if (item.statement!==item.observed) section.append(el("small",item.observed));
    cases.append(section);
  }
  return cases;
}

function review(data,contacts,onConfirm) {
  const modal=el("dialog","","sheet wa-confirm");
  const title=t("Проверка перед отправкой","Review before sending");
  modal.setAttribute("aria-label",title);
  const head=heading(title),body=el("div","","wa-body");
  const cancel=button(t("Отмена","Cancel"),()=>modal.close());
  cancel.autofocus=true;
  const confirm=button(t("Подтвердить и отправить","Confirm & send"),()=>{
    confirm.disabled=true;
    modal.close();
    onConfirm();
  },"button primary");
  const actions=el("div","","wa-buttons");
  actions.append(cancel,confirm);
  const list=el("div","","wa-list");
  const removed=[];
  for (const contact of contacts) {
    const group=data.groups.find(g=>g.department===contact.department);
    if (group.current && !contact.email) removed.push(group.department+" · "+group.current);
    if (!contact.email) continue;
    const item=el("div");
    const name=group.options.find(p=>p.email===contact.email)?.name;
    item.append(el("strong",contact.department),el("span",name && name!==contact.email ? name+" · "+contact.email : contact.email));
    if (group.current && contact.email.toLowerCase()!==group.current) item.append(el("small",t("Заменит ","Replaces ")+group.current));
    list.append(item);
  }
  body.append(el("strong","ECN "+data.number),list);
  if (removed.length) body.append(el("p",t("Будут сняты назначения в Smartsheet. ","Assignments to be removed in Smartsheet. ")+removed.join(", "),"wa-warning"));
  body.append(el("p",t("Получатели будут записаны в Smartsheet. Статус изменится на Sent for Approvals.",
    "Smartsheet will save these recipients and set the status to Sent for Approvals."),"wa-note"),actions);
  modal.append(head,body);
  modal.addEventListener("close",()=>modal.remove(),{once:true});
  document.body.append(modal);
  modal.showModal();
  return modal;
}

export function mountApprovals(container,row,{onReady=()=>{},onSent=()=>{},unconfirmed=false}={}) {
  const path="/"+encodeURIComponent(row.id);
  const root=el("div","","work-approvals"),content=el("div","","wa-content"),notice=el("div","","wa-feedback");
  notice.setAttribute("role","status");
  notice.hidden=true;
  root.append(notice,content);
  container.replaceChildren(root);
  let editor,modal,refreshTimer,busy=false,dirty=false,destroyed=false,blocked=false;
  const live=()=>!destroyed && container.contains(root);
  function ready() {
    if (!live()) return;
    const current=editor;
    onReady(current ? {label,disabled:busy||blocked||current.send.disabled,submit(){
      if(live() && !busy && !blocked && editor===current) current.form.requestSubmit();
    }} : null);
  }
  function say(message="",error=false) {
    notice.replaceChildren();
    notice.hidden=!message;
    notice.classList.toggle("wa-warning",error);
    if (message) notice.append(el("span",message));
  }
  function retry() {
    notice.append(button(t("Обновить список","Reload list"),()=>{
      if (!dirty || confirm(t("Загрузить список заново и сбросить несохранённые правки?",
        "Reload the list and discard unsaved changes?"))) void run(load);
    }));
  }
  async function run(work) {
    if (busy || !live()) return;
    clearTimeout(refreshTimer);
    busy=true;
    say();
    content.inert=true;
    ready();
    try { await work(); }
    catch (error) {
      if (!live()) return;
      say(error.message,true);
      retry();
      notice.scrollIntoView({block:"nearest"});
    } finally {
      busy=false;
      content.inert=false;
      ready();
    }
  }
  function receipt(result,submitted=false) {
    if (!live()) return;
    if (result?.state!=="sent" || result.number!==row.ecnNumber) {
      blocked=true;
      throw new Error(t("Сверь результат в Smartsheet.","Verify the result in Smartsheet."));
    }
    dirty=false;
    editor=null;
    const panel=el("section","","panel pad");
    panel.append(el("h2",t("Отправлено на согласование","Sent for approval")),
      el("p",t("Smartsheet подтвердил получателей и статус Sent for Approvals.","Smartsheet confirmed the recipients and the Sent for Approvals status.")));
    content.replaceChildren(panel);
    ready();
    if (submitted) onSent();
  }
  function verifyPanel() {
    dirty=false;
    editor=null;
    const panel=el("section","","panel pad");
    panel.append(el("h2",t("Сверь отправку","Verify submission")),
      el("p",t("Результат пока не подтверждён. Проверь его без повторной отправки.",
        "The result is unconfirmed. Check it without resending.")),
      button(t("Проверить в Smartsheet","Verify in Smartsheet"),()=>run(async()=>receipt(await api(path+"/verify",{}),true)),"button primary"),
      button(t("Вернуть в подготовку","Return to preparation"),()=>{
        if (!confirm(t("Ты проверил в Smartsheet, что согласование не запустилось? Вернуть заявку в подготовку?",
          "Have you verified in Smartsheet that approval has not started? Return this ECN to preparation?"))) return;
        void run(async()=>{await api(path+"/reopen",{});await load();});
      }));
    content.replaceChildren(panel);
    ready();
  }
  async function send(data,contacts) {
    say(t("Проверяем строку и отправляем в Smartsheet…","Checking the row and sending to Smartsheet…"));
    let result;
    try { result=await api(path+"/confirm",{basis:data.basis,contacts}); }
    catch(error) {
      if (!live()) return;
      // A timeout can follow a successful write. Check the dispatch ledger
      // before offering another confirmation, even on a transport failure.
      if (![400,422].includes(error.status)) {
        blocked=true;
        const queue=await api("").catch(()=>null);
        if (live() && queue?.find(r=>r.id===row.id)?.unconfirmed) verifyPanel();
      }
      throw error;
    }
    if (live()) {say();receipt(result,true);}
  }
  async function load() {
    const data=await api(path);
    if (live()) render(data);
  }
  function render(data) {
    if (!live()) return;
    if (data.id!==row.id || data.number!==row.ecnNumber || !data.basis) throw new Error(t("Заявка изменилась. Открой её заново.","The ECN changed. Reopen it."));
    if (data.attempt?.state==="sent") return receipt(data.attempt);
    if (data.attempt?.state==="unconfirmed") return verifyPanel();
    const check=data.plan?.routeCheck;
    if (check && !["confirmed","review"].includes(check.status)) data={...data,plan:{...data.plan,choices:[]},learnedRoute:null};
    let recipientEdits=false;
    const edited=()=>{dirty=recipientEdits=true;queueMicrotask(ready);};
    const next=approvalEditor(data,{
      submitLabel:label,onEdit:edited,
      onMemory:input=>run(async()=>{
        const updated=await api(path+"/memory",{...input,revision:data.memory.revision});
        if (live()) {render(updated);say(t("Поправки обновлены.","Corrections updated."));}
      }),
      onSubmit(contacts){
        if (!live() || busy || blocked || editor!==next || modal?.open) return;
        modal=review(data,contacts,()=>run(()=>send(data,contacts)));
      }
    });
    next.send.hidden=true;
    next.form.classList.add("panel");
    const analyze=input=>{
      if (recipientEdits && !confirm(t("Заменить несохранённые изменения новым предложением?","Replace unsaved edits with a new suggestion?"))) return;
      return run(async()=>render(await api(path+"/analyze",input)));
    };
    const details=fold(check ? t("Вопросы и источники","Questions and sources") : t("Маршрут и обоснование","Route and evidence"),
      !data.plan || !!data.plan.error || !check && (!!data.plan.questions?.length ||
      ["NEEDS_HUMAN_REVIEW","BLOCKED","NEEDS_REVISION"].includes(data.plan.review?.status)));
    details.classList.add("panel");
    if (data.notice) details.append(el("p",data.notice));
    if (data.routing) details.append(routingPanel(data,{onEdit:()=>{dirty=true;},onAnalyze:analyze}));
    else {
      if (check) {
        for (const question of data.plan.questions || []) details.append(el("p",question));
      } else if (data.plan?.note) details.append(el("p",data.plan.note));
      if (!data.plan?.numberedAI && !row.intakeVersion) {
        const suggest=button(data.busy?t("Идёт анализ…","Analyzing…"):t("Подобрать по базе знаний","Suggest from knowledge base"),()=>analyze({}));
        suggest.disabled=!!(data.busy||data.notice);
        details.append(suggest);
      }
    }
    compact(next,data,details);
    if (data.precedents?.length) details.append(references(data.precedents));
    editor=next;
    dirty=blocked=false;
    content.replaceChildren(...(data.plan?[next.form,details]:[details,next.form]));
    if (check) {
      content.prepend(routeCheckPanel(check,data.plan.choices));
      if (details.childElementCount===1) details.remove();
    }
    if (data.busy) refreshTimer=setTimeout(()=>{
      if (live() && !busy && !dirty && !modal?.open && editor===next) void run(load);
    },3000);
    ready();
  }
  if (unconfirmed) verifyPanel();
  else if (!row.ecnNumber?.trim() || row.status?.trim().toLowerCase()!=="initial review") {
    content.append(responses(row));
    ready();
  } else {
    content.append(el("p",t("Загружаем список согласующих…","Loading approvers…"),"panel pad"));
    void run(load);
  }
  return {
    isBusy(){return busy || !!modal?.open;},
    hasDraft(){return dirty || !!modal?.open || Boolean(busy && editor);},
    canLeave(){
      if (busy && editor) return false;
      return !dirty || confirm(t("Выйти без сохранения правок согласования?","Discard unsaved approval changes?"));
    },
    destroy(){
      destroyed=true;
      clearTimeout(refreshTimer);
      if (modal?.open) modal.close();
      root.remove();
    }
  };
}
