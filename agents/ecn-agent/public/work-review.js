import { calendarDate, t } from "./i18n.js";
import { states } from "./guidance.js";

function el(tag,text,css) {
  const element=document.createElement(tag);
  if (text) element.textContent=text;
  if (css) element.className=css;
  return element;
}
function button(label,click,primary=false) {
  const control=el("button",label,primary ? "button primary" : "button");
  control.type="button";
  control.addEventListener("click",click);
  return control;
}

// The dialog is outside the periodically redrawn guidance panel. Only the
// explicit final button posts a request. A failed transport never retries it.
export function createReviewComposer(host,rowId,onRefresh) {
  let dialog,dirty=false,busy=false;
  const canLeave=()=>!busy && (!dirty || confirm(t("Закрыть черновик запроса без отправки?","Discard this review draft?")));
  function destroy() {
    dialog?.remove();
    dialog=null;
    dirty=busy=false;
  }
  async function open(action) {
    if (dialog) return;
    const modal=dialog=el("dialog",null,"sheet reviewDialog");
    const heading=el("h2",action==="planning" ? "Planning Review" : "Purchasing Review");
    heading.id="review-heading";
    modal.setAttribute("aria-labelledby",heading.id);
    const top=el("div",null,"panelHead between");
    const close=button(t("Закрыть","Close"),()=>{if (canLeave()) destroy();});
    top.append(heading,close);
    modal.addEventListener("cancel",event=>{event.preventDefault();if (canLeave()) destroy();});
    const body=el("div",null,"pad stack");
    const message=el("p",t("Проверяем состояние ECN…","Checking ECN status…"),"reviewNotice");
    message.setAttribute("role","status");
    const controls=el("div",null,"row wrap");
    body.append(message,controls);
    modal.append(top,body);
    host.append(modal);
    modal.showModal();
    async function request(method,input={}) {
      const path="/api/rows/"+encodeURIComponent(rowId)+"/review-requests/"+action+"/"+method;
      const res=await fetch(path,{method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},
        body:JSON.stringify(input),signal:AbortSignal.timeout(150000)});
      const result=await res.json();
      if (!res.ok) throw Object.assign(new Error(result.error || t("Проверь данные ECN.","Check the ECN data.")),{status:res.status});
      return result;
    }
    let item;
    try {item=await request("prepare");}
    catch (e) {
      message.textContent=e.status ? e.message : t("Не удалось получить черновик.","Could not load a draft.");
      return;
    }
    if (dialog!==modal) return;
    heading.textContent+=" · "+item.number;
    async function submit(method,input) {
      if (busy || dialog!==modal) return;
      busy=close.disabled=true;
      for (const b of controls.children) b.disabled=true;
      message.textContent=method==="verify" ? t("Сверяем отправку…","Verifying delivery…") : t("Сверяем ECN и отправляем запрос…","Verifying the ECN and sending…");
      try {
        const receipt=await request(method,input);
        if (dialog!==modal) return;
        controls.replaceChildren();
        dirty=false;
        if (receipt.status==="sent") {
          message.textContent=t("Запрос опубликован в обсуждении ECN. Ответ появится после синхронизации.",
            "Request posted to the ECN discussion. Replies will appear after sync.");
        } else {
          message.textContent=receipt.error || t("Отправка не подтверждена. Проверь обсуждение перед повтором.",
            "Delivery is unconfirmed. Check the discussion before retrying.");
          if (receipt.status==="uncertain" && receipt.discussionId) verifyButton();
        }
        void onRefresh();
      } catch (e) {
        if (dialog!==modal) return;
        controls.replaceChildren();
        if (e.status===400 && method==="confirm") {
          edit();
          message.textContent=e.message;
        } else {
          dirty=false;
          message.textContent=e.status ? e.message : t("Нет ответа от агента. Сверь отправку в обсуждении ECN. Автоповтора не будет.",
            "No response from the agent. Check delivery in the ECN discussion. There is no automatic retry.");
          void onRefresh();
        }
      } finally {
        if (dialog===modal) busy=close.disabled=false;
      }
    }
    function verifyButton() {
      controls.append(button(t("Сверить отправку","Verify delivery"),()=>submit("verify",{operationId:item.operationId})));
    }
    if (item.blocked) {
      message.textContent=item.blocked;
      if (item.canVerify) verifyButton();
      return;
    }
    const form=el("div",null,"stack");
    const address=el(item.restricted ? "select" : "input",null,"query");
    address.id="review-email";
    const options=item.restricted ? address : el("datalist");
    if (item.restricted) {
      const empty=el("option",t("Выбрать адресата","Select a recipient"));
      empty.value="";
      options.append(empty);
    } else {
      address.type="email";
      address.placeholder=t("Выбери или введи email","Select or enter an email");
      options.id="review-directory";
      address.setAttribute("list",options.id);
      form.append(options);
    }
    for (const c of item.contacts) {
      const title=[c.name,c.email].filter(Boolean).join(" · ");
      const option=el("option",title);
      option.value=c.email;
      options.append(option);
    }
    address.value=item.email;
    address.required=true;
    const recipient=el("label",t("Получатель","Recipient"));
    recipient.htmlFor=address.id;
    const reason=el("p",null,"small");
    const note=el("textarea");
    note.id="review-body";
    note.rows=5;
    note.maxLength=10000;
    note.value=item.text;
    const caption=el("label",t("Комментарий в Smartsheet","Smartsheet comment"));
    caption.htmlFor=note.id;
    const need=el("input");
    need.type="checkbox";
    const check=el("label",null,"row");
    check.append(need,el("span",t("Подтверждаю, что эта проверка нужна.","I confirm that this review is needed.")));
    form.append(recipient,address,reason,caption,note);
    if (item.needsConfirmation) form.append(check);
    const email=()=>address.value.trim().toLowerCase();
    let previous="@"+(item.email || "recipient");
    function changed() {
      const c=item.contacts.find(c=>c.email===email());
      reason.textContent=c?.reason || t("Проверь адрес. Однозначного назначения нет.","Verify the address. No unique assignment was found.");
      const mention="@"+(email() || "recipient");
      if (note.value.includes(previous)) {
        note.value=note.value.replace(previous,()=>mention);
        previous=mention;
      }
    }
    changed();
    address.addEventListener("input",changed);
    address.addEventListener("change",changed);
    form.addEventListener("input",()=>{dirty=true;});
    const preview=el("div",null,"stack reviewPreview");
    body.prepend(form,preview);
    function edit() {
      form.hidden=false;
      preview.hidden=true;
      message.textContent=t("Сохрани @адрес, номер ECN и название проверки в тексте.",
        "Keep the @address, ECN number and review name in the text.");
      controls.replaceChildren(button(t("Проверить запрос","Preview request"),review,true));
    }
    function review() {
      const text=note.value.trim();
      if (!address.reportValidity() || !email()) return;
      if (!text.toLowerCase().includes("@"+email()) || text.split("@").length!==3 ||
          !text.includes(item.number) || !text.toLowerCase().includes(item.department.toLowerCase()+" review")) {
        message.textContent=t("Проверь @адрес, название проверки и номер ECN.","Check the @address, review name and ECN number.");
        note.focus();
        return;
      }
      if (item.needsConfirmation && !need.checked) {
        message.textContent=t("Уточни необходимость проверки и поставь отметку.","Confirm the need for this review using the checkbox.");
        need.focus();
        return;
      }
      const input={basis:item.basis,email:email(),text,confirmed:true,needConfirmed:need.checked};
      form.hidden=true;
      preview.hidden=false;
      preview.replaceChildren(el("strong",input.email),el("p",text,"preserve"));
      message.textContent=t("После подтверждения этот комментарий появится в Smartsheet.",
        "Confirm to post this comment in Smartsheet.");
      const back=button(t("Изменить","Edit"),edit);
      controls.replaceChildren(back,button(t("Подтвердить и отправить","Confirm and send"),()=>submit("confirm",input),true));
      back.focus();
    }
    edit();
    address.focus();
  }
  function render(container,plan,enabled,{reviewDeadlines=[],reviewStatuses={}}={}) {
    const expanded=container.querySelector(".reviewOptional")?.open || false;
    const reasons=new Set([...container.querySelectorAll(".reviewReason[open]")].map(el=>el.dataset.review));
    container.replaceChildren();
    if (!plan?.workflow || plan.workflow.closed) return;
    const steps=plan.stages.flatMap(s=>s.items);
    const tracking=new Set();
    for (const action of ["planning","purchasing"]) {
      const outcome=reviewStatuses[action];
      const item=steps.find(i=>i.id===action);
      const current=reviewDeadlines.find(d=>d.action===action);
      const verify=enabled && outcome==="uncertain";
      if (!current && !outcome) continue;
      if (!verify && ["completed","notRequired"].includes(item?.status) && !item.recheck) continue;
      tracking.add(action);
      const line=el("div",null,"between wrap reviewLine");
      const content=el("div");
      content.append(el("strong",action==="planning" ? "Planning Review" : "Purchasing Review"));
      if (verify) {
        content.append(el("p",t("Нужно сверить отправку.","Delivery needs verification.")));
        line.append(content,button(t("Сверить отправку","Verify delivery"),()=>open(action)));
      } else {
        const note=current?.phase==="review" ? current.next :
          item?.conflict || item?.recheck ? t("Сверь ответ в обсуждении.","Review the reply in the discussion.") :
          outcome==="pending" ? t("Запрос отправляется…","Sending request…") :
          [t("Ждём ответ","Awaiting reply"),current?.owner,current?.dueDate &&
            (current.overdue ? t("Срок наступил ","Due since ") : t("Срок ","Due "))+calendarDate(current.dueDate)].filter(Boolean).join(" · ");
        content.append(el("p",note,current?.overdue ? "reviewDue" : ""));
        line.append(content);
        if (current) {
          const monitor=el("a",t("Проверить ответ и срок","Review reply and deadline"),"link");
          monitor.href="/jarvis/implementation-monitor?rowId="+encodeURIComponent(rowId);
          line.append(monitor);
        }
      }
      container.append(line);
    }
    if (!enabled || !plan.workflow.canRequestReview) return;
    const items=steps.filter(i=>["planning","purchasing"].includes(i.id) && !tracking.has(i.id) &&
      ["required","likely","check"].includes(i.status) && !i.recheck && !i.conflict && !i.missing && !i.waitingFor?.length);
    const optional=el("details",null,"reviewOptional");
    optional.open=expanded;
    const names=items.filter(item=>item.status!=="required").map(item=>item.id==="planning" ? "Planning" : "Purchasing");
    optional.append(el("summary",t("Уточнить необходимость проверки","Confirm whether a review is needed")+" · "+names.join(", ")));
    for (const item of items) {
      const line=el("div",null,"between wrap reviewLine");
      const label=el("div",null,"row wrap");
      label.append(el("strong",item.id==="purchasing" ? "Purchasing Review" : "Planning Review"),
        el("span",states[item.status],"flag "+(item.status==="required" ? "blue" : "orange")));
      const prepare=button(t("Подготовить запрос","Prepare request"),()=>open(item.id));
      prepare.setAttribute("aria-label",prepare.textContent+" · "+label.firstChild.textContent);
      line.append(label,prepare);
      const parent=item.status==="required" ? container : optional;
      parent.append(line);
      if (item.reason) {
        const why=el("details",null,"reviewReason small");
        why.dataset.review=item.id;
        why.open=reasons.has(item.id);
        why.append(el("summary",t("Основание для проверки","Review rationale")),el("p",item.reason));
        parent.append(why);
      }
    }
    if (names.length) container.append(optional);
  }
  return {render,canLeave,destroy,hasDraft:()=>dirty || busy};
}
