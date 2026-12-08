import { approvalForm } from "./approval-form.js";
import { rulesPanel } from "./approval-memory.js";
import { routingPanel } from "./approval-routing.js";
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
  if (!res.ok) throw new Error(data.error || "Не удалось прочитать результат.");
  return data;
}
async function list() {
  const rows = await api("");
  queue.replaceChildren(...rows.map(r=>{
    const note=r.unconfirmed ? "Сверить отправку" : r.memoryStatus==="review" ? "Пересмотреть поправку" : "";
    const el = button([r.number,note].filter(Boolean).join(" · "),()=>open(r)); el.title=r.description; return el;
  }));
  if (!rows.length) queue.append(node("p","Заявок для согласования пока нет."));
  if (linkedRow) {
    const target=rows.find(row=>row.id===linkedRow);linkedRow=null;
    if(target) await open(target);else feedback.textContent="Эта заявка уже вышла из очереди согласования.";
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
    feedback.textContent="Правило отозвано.";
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
  if (busy || (dirty && !confirm("Закрыть список без сохранения правок?"))) return;
  const ticket=++revision; active=row.id; dirty=false; feedback.textContent="";
  editor.replaceChildren(node("p","Загрузка…"));
  if (row.unconfirmed) {
    editor.replaceChildren(node("h2",row.number),button("Проверить результат в Smartsheet",()=>action(async()=>{
      await api("/"+row.id+"/verify",{}); await done();
    })),button("Вернуть в подготовку",()=>action(async()=>{
      if (!confirm("Ты проверил в Smartsheet, что согласование не запустилось? Вернуть заявку в подготовку?")) return;
      await api("/"+row.id+"/reopen",{}); await list();
      render(await api("/"+row.id)); feedback.textContent="Проверь список перед новым подтверждением.";
    }))); return;
  }
  try {
    const data=await api("/"+row.id);
    if (ticket === revision) render(data);
  } catch(e) { if (ticket===revision) feedback.textContent=e.message; }
}
async function done() {
  dirty=false; active=null; revision++;
  editor.replaceChildren(node("h2","Отправлено на согласование"));
  feedback.textContent="Контакты и статус Sent for Approvals подтверждены в Smartsheet.";
  await list();
}

function render(data) {
  const id=data.id, ticket=++revision;
  let recipientEdits=false;
  editor.replaceChildren(node("h2","ECN "+data.number),node("p",data.description));
  if (data.precedents?.length) {
    const cases=node("details"); cases.className="approval-memory";
    cases.append(node("summary","Похожие случаи из архива ("+data.precedents.length+")"));
    for (const item of data.precedents) {
      const example=node("section");
      const source=node(item.link ? "a" : "strong","ECN "+item.number);
      if (item.link) { source.href=item.link; source.target="_blank"; source.rel="noopener noreferrer"; }
      example.append(source,node("small",[item.site,item.completed].filter(Boolean).join(" · ")),
        node("p",item.description),node("p",item.statement));
      if (item.statement!==item.observed) example.append(node("small",item.observed));
      cases.append(example);
    }
    editor.append(cases);
  }
  const choices=new Map((data.plan?.choices || []).map(choice=>[choice.department,choice]));
  const applied=["case","rule"].includes(data.memory?.status);
  const recommended=applied ? data.memory.record.contacts.filter(c=>c.email).map(c=>c.department) : [...choices.keys()];
  if (recommended.length) {
    const recommendation=node("div"); recommendation.className="approval-recommendation";
    const title=applied ? (data.memory.status==="case" ? "Учтена твоя поправка" : "Учтено твоё правило") :
      data.memory?.record ? "Исходная рекомендация агента" : data.routing ? "Рекомендовано для Pre-Approval" : "Рекомендовано для согласования";
    recommendation.append(node("small",title),node("strong",recommended.join(", ")));
    editor.append(recommendation);
  }
  let analysis=editor;
  if (data.memory?.record) {
    analysis=node("details");
    analysis.append(node("summary","Исходная рекомендация и разбор по базе знаний"));
    editor.append(analysis);
  }
  if (data.notice) analysis.append(node("p",data.notice));
  if (data.routing) {
    analysis.append(routingPanel(data,{onEdit:()=>{dirty=true;},onAnalyze:input=>action(async()=>{
      if (recipientEdits && !confirm("Заменить изменённых получателей новым предложением?")) return;
      const next=await api("/"+id+"/analyze",input);dirty=false;render(next);
    })}));
  } else {
    if (data.plan?.note) analysis.append(node("p",data.plan.note));
    const analyze=button(data.busy ? "ИИ готовит предложение…" : "Подобрать по базе знаний",()=>action(async()=>{
      if (dirty && !confirm("Заменить правки результатом анализа?")) return;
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
    submitLabel: "Подтвердить и отправить",
    onMemory: input=>action(async()=>{
      const next=await api("/"+id+"/memory",{...input,revision:data.memory.revision});
      dirty=false; render(next);
      feedback.textContent=({save:"Поправка сохранена.",forget:"Поправка отменена.",publish:"Правило подтверждено."})[input.action];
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
