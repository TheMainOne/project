import { t, calendarDate } from "./i18n.js";
import { approvalForm } from "./approval-form.js";
import { rulesPanel } from "./approval-memory.js";
import { routingPanel } from "./approval-routing.js";
import { guidancePanel } from "./guidance.js";
const queue = document.querySelector("#queue");
const editor = document.querySelector("#editor");
const feedback = document.querySelector("#feedback");
let linkedRow=new URLSearchParams(location.search).get("row");
let active = null, busy = false, dirty = false, revision = 0;
function node(tag,text) { const el = document.createElement(tag); el.textContent = text || ""; return el; }
function button(label,fn) {
  const el = node("button",label); el.type = "button"; el.className = "button";
  el.addEventListener("click",fn); return el;
}
async function api(path,body) {
  const res = await fetch("/api/approvals" + path,body === undefined ? {cache:"no-store"} : {
    method:"POST",headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)
  });
  const data = await res.json();
  if (!res.ok) throw new Error(data.error || t("Не удалось прочитать результат.", "Could not read the result."));
  return data;
}
async function list() {
  const rows = await api("");
  queue.replaceChildren(...rows.map(r=>{
    const note=r.unconfirmed ? t("Сверить отправку", "Verify submission") : r.memoryStatus==="review" ? t("Пересмотреть поправку", "Review correction") : "";
    const el = button([r.number,note].filter(Boolean).join(" · "),()=>open(r)); el.title=r.description; return el;
  }));
  if (!rows.length) queue.append(node("p",t("Заявок для согласования пока нет.", "No ECNs awaiting submission.")));
  if (linkedRow) {
    const target=rows.find(row=>row.id===linkedRow);linkedRow=null;
    if(target) await open(target);else feedback.textContent=t("Эта заявка уже вышла из очереди согласования.", "This ECN has left the approval queue.");
  }
}
const ruleRegister=document.getElementById("memory-register"), ruleList=document.getElementById("memory-rules");
let registerRequest=0;
async function loadRules() {
  const request=++registerRequest;
  const data=await api("/memory");
  if (request!==registerRequest) return;
  ruleRegister.hidden=!data.enabled;
  if (data.enabled) ruleList.replaceChildren(rulesPanel(data.rules,item=>action(async()=>{
    await api("/memory",{action:"revoke",key:item.key,version:item.version});
    await loadRules();
    if (active && !dirty) render(await api("/"+active));
    await list();
    feedback.textContent=t("Правило отозвано.", "Rule revoked.");
  })));
}
ruleRegister.addEventListener("toggle",()=>{if(ruleRegister.open)loadRules().catch(e=>{feedback.textContent=e.message;});});
async function action(fn) {
  if (busy) return;
  busy=true; editor.inert=true; queue.inert=true;
  try { await fn(); }
  catch(e) { feedback.textContent=e.message; }
  finally { busy=false; editor.inert=false; queue.inert=false; }
}
async function open(row) {
  if (busy || (dirty && !confirm(t("Закрыть список без сохранения правок?", "Close the list and discard your changes?")))) return;
  const ticket=++revision; active=row.id; dirty=false; feedback.textContent="";
  editor.replaceChildren(node("p",t("Загрузка…", "Loading…")));
  if (row.unconfirmed) {
    editor.replaceChildren(node("h2",row.number),button(t("Проверить результат в Smartsheet", "Check result in Smartsheet"),()=>action(async()=>{
      await api("/"+row.id+"/verify",{}); await done();
    })),button(t("Вернуть в подготовку", "Return to preparation"),()=>action(async()=>{
      if (!confirm(t("Ты проверил в Smartsheet, что согласование не запустилось? Вернуть заявку в подготовку?", "Have you verified in Smartsheet that approval has not started? Return the request to preparation?"))) return;
      await api("/"+row.id+"/reopen",{}); await list();
      render(await api("/"+row.id)); feedback.textContent=t("Проверь список перед новым подтверждением.", "Check the list before confirming again.");
    }))); return;
  }
  try {
    const data=await api("/"+row.id);
    if (ticket === revision) render(data);
  } catch(e) { if (ticket===revision) feedback.textContent=e.message; }
}
async function done() {
  dirty=false; active=null; revision++;
  editor.replaceChildren(node("h2",t("Отправлено на согласование", "Sent for approval")));
  feedback.textContent=t("Контакты и статус Sent for Approvals подтверждены в Smartsheet.", "Smartsheet confirmed the contacts and the Sent for Approvals status.");
  await list();
}

function render(data) {
  const id=data.id, ticket=++revision;
  let recipientEdits=false;
  const guide=guidancePanel(id,data.number,{previous:editor.querySelector(".guidance"),version:data.basis});
  editor.replaceChildren(node("h2","ECN "+data.number),node("p",data.description),guide);
  if (data.precedents?.length) {
    const cases=node("details"); cases.className="approval-memory";
    cases.append(node("summary",t("Похожие случаи из архива (", "Similar archived cases (")+data.precedents.length+")"));
    for (const item of data.precedents) {
      const example=node("section");
      const source=node(item.link ? "a" : "strong","ECN "+item.number);
      if (item.link) { source.href=item.link; source.target="_blank"; source.rel="noopener noreferrer"; }
      example.append(source,node("small",[item.site,calendarDate(item.completed)].filter(Boolean).join(" · ")),
        node("p",item.description),node("p",item.statement));
      if (item.statement!==item.observed) example.append(node("small",item.observed));
      cases.append(example);
    }
    editor.append(cases);
  }
  const choices=new Map((data.plan?.choices || []).map(choice=>[choice.department,choice]));
  const applied=["case","rule"].includes(data.memory?.status);
  const learned=data.learnedRoute && !data.learnedRoute.conflicts;
  const recommended=applied ? data.memory.record.contacts.filter(c=>c.email).map(c=>c.department) :
    learned ? data.learnedRoute.departments : [...choices.keys()];
  if (recommended.length) {
    const recommendation=node("div"); recommendation.className="approval-recommendation";
    const title=learned ? t("Подтверждённое правило обучения","Reviewed learning rule") :
      applied ? (data.memory.status==="case" ? t("Учтена твоя поправка", "Your correction was applied") : t("Учтено твоё правило", "Your rule was applied")) :
      data.memory?.record ? t("Исходная рекомендация агента", "Original agent recommendation") : data.routing ? t("Рекомендовано для Pre-Approval", "Recommended for Pre-Approval") : t("Рекомендовано для согласования", "Recommended for approval");
    recommendation.append(node("small",title),node("strong",recommended.join(", ")));
    editor.append(recommendation);
  }
  let analysis=editor;
  if (data.memory?.record) {
    analysis=node("details");
    analysis.append(node("summary",t("Исходная рекомендация и разбор по базе знаний", "Original recommendation and knowledge base analysis")));
    editor.append(analysis);
  }
  if (data.notice) analysis.append(node("p",data.notice));
  if (data.routing) {
    analysis.append(routingPanel(data,{onEdit:()=>{dirty=true;},onAnalyze:input=>action(async()=>{
      if (recipientEdits && !confirm(t("Заменить изменённых получателей новым предложением?", "Replace the edited recipients with the new suggestion?"))) return;
      const next=await api("/"+id+"/analyze",input);dirty=false;render(next);
    })}));
  } else {
    if (data.plan?.note) analysis.append(node("p",data.plan.note));
    const analyze=button(data.busy ? t("ИИ готовит предложение…", "AI is preparing a suggestion…") : t("Подобрать по базе знаний", "Suggest from knowledge base"),()=>action(async()=>{
      if (dirty && !confirm(t("Заменить правки результатом анализа?", "Replace your changes with the analysis results?"))) return;
      const next=await api("/"+id+"/analyze",{}); dirty=false; render(next);
    }));
    analyze.disabled=Boolean(data.busy || data.notice); analysis.append(analyze);
  }
  if (data.busy) setTimeout(async()=>{
    if (revision!==ticket || busy || dirty) return;
    try {const next=await api("/"+id); if (revision===ticket && !dirty && !busy) render(next);}
    catch(e){if (revision===ticket) feedback.textContent=e.message;}
  },3000);
  editor.append(approvalForm(data, {
    submitLabel: t("Подтвердить и отправить", "Confirm and send"),
    onMemory: input=>action(async()=>{
      const next=await api("/"+id+"/memory",{...input,revision:data.memory.revision});
      dirty=false; render(next);
      feedback.textContent=({save:t("Поправка сохранена.", "Correction saved."),forget:t("Поправка отменена.", "Correction undone."),publish:t("Правило подтверждено.", "Rule confirmed.")})[input.action];
      await list();
      if (ruleRegister.open) await loadRules();
    }),
    onEdit: () => { dirty = true; recipientEdits=true; },
    onSubmit(contacts) {
      const chosen = contacts.filter(contact => contact.email);
      if (!confirm(["ECN "+data.number+" → Sent for Approvals",...chosen.map(c=>c.department+" · "+c.email)].join("\n"))) return;
      void action(async()=>{
        try { await api("/"+id+"/confirm",{basis:data.basis,contacts}); await done(); }
        catch(e) { await list(); throw e; }
      });
    },
  }));
}
list().catch(e=>{feedback.textContent=e.message;});
loadRules().catch(e=>{feedback.textContent=e.message;});
setInterval(()=>{if (!document.hidden && !busy) list().catch(e=>{feedback.textContent=e.message;});},15000);
