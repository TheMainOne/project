import {t} from "./i18n.js";
import {icon} from "./work-icons.js";
import {esc,btn,badge,status,title,hint,switcher,av,dateText,subject,customer} from "./work-layout.js";
import {guidancePanel,hasGuidanceDraft,states} from "./guidance.js";
import {mountApprovals,routeCheckPanel} from "./work-approvals.js";
import {mountDiscussion} from "./work-discussion.js";
import {createReviewComposer} from "./work-review.js";
export {mountCard};

const openPlan=t("Открыть план","View plan");
const tabLabels={overview:t("Обзор","Overview"),approvals:t("Согласование","Approvals"),plan:t("План действий","Action plan"),comments:t("Комментарии","Comments"),files:t("Вложения","Files")};
const changeTab=(tab,label)=>btn("tab:"+tab,label+icon("arrowRight",15),"link");
const reviewing=r=>r?.numberedAI?.enabled && !r.numberedAI.deferred && ["QUEUED","ANALYZING"].includes(r.numberedAI.status);
const reviewStamp=r=>{
 const state=r?.numberedAI, intake=state?.result?.intake;
 return JSON.stringify([state?.sourceVersion,state?.status,state?.result?.id,intake?.resolution,intake?.routeCheck,intake?.choices,state?.enabled,state?.deferred]);
};
function reviewButton(r,pending) {
 if (!r.intakeVersion) return "";
 const running=pending || reviewing(r);
 const label=running ? t("Идёт разбор…","Analyzing…") : r.numberedAI?.result ?
  t("Повторить разбор OpenAI","Rerun OpenAI analysis") : t("Подобрать согласующих с OpenAI","Suggest approvers with OpenAI");
 return btn("intake",icon("sparkle",17)+label,"button intakeButton"+(r.numberedAI?.result?"":" primary"),running?"disabled":"");
}
function intakeSummary(r) {
 const state=r.numberedAI;
 if (!state) return "";
 const result=state.result;
 const heading=t("ИИ-разбор ECN","AI analysis");
 if (!result) {
  const status=state.status;
  const label=!state.enabled?t("Автоанализ на паузе","Auto-analysis paused"):
   status==="ANALYZING"?t("Проверяю заявку и вложения…","Reviewing request and files…"):
   state.deferred?t("В очереди на рабочее время","Queued for business hours"):
   status==="QUEUED"?t("В очереди","Queued"):t("Ожидает проверки","Review needed");
  return `<div class="panel pad stack"><div class="between wrap"><h2>${heading}</h2>${badge(label,"orange")}</div>
   ${state.reason?`<p>${esc(state.reason)}</p>`:""}
   ${state.id?`<a class="link start" href="/jarvis?task=${encodeURIComponent(state.id)}">${t("Открыть задачу","View task")}</a>`:""}</div>`;
 }
 const {analysis,intake}=result;
 const lines=[...result.coverage,...analysis.questions.map(q=>q.text)];
 const refs=new Map(result.sources.map(s=>[s.id,s.label]));
 const details=intake.observations.map(f=>`<p><strong>${esc(refs.get(f.id))}</strong> · ${esc(f.text)}</p>`);
 const check=intake.routeCheck;
 if (check) {
  const findings=items=>items.map(a=>`<p>${esc(a.text)}<br><span class="sub">${a.sources.map(id=>esc(refs.get(id))).join(" · ")}</span></p>`).join("");
  const later=analysis.approvers.filter(a=>!/^Pre-Approval\s*·/i.test(a.text));
  return `<div class="panel pad stack">
   <div class="between wrap"><h2>${heading}</h2>${changeTab("approvals",t("Проверить список","Review list"))}</div>
   ${routeCheckPanel(check,intake.choices).outerHTML}
   ${analysis.changes?.length?`<section class="review-notes"><h3>${t("Суть изменения","Change scope")}</h3>${findings(analysis.changes)}</section>`:""}
   <div class="sub">OpenAI · ${esc(result.model)} · ${t("Разделов базы","KB sections")} ${Number(intake.sections)} · ${t("Прочитано файлов","Files read")} ${intake.observations.filter(f=>f.readable).length}/${Number(intake.total)}</div>
   ${lines.length?`<details class="review-notes"><summary>${t("Вопросы и ограничения","Questions and limitations")} · ${lines.length}</summary>
    ${lines.map(line=>`<p class="preserve">${esc(line)}</p>`).join("")}</details>`:""}
   ${later.length?`<details class="review-notes"><summary>${t("После Pre-Approval · проверка исполнения и уведомления","After Pre-Approval · implementation review and notifications")}</summary>${findings(later)}</details>`:""}
   ${analysis.nextSteps.length?`<details class="review-notes"><summary>${t("Исходные предложения OpenAI","Original OpenAI suggestions")}</summary>${findings(analysis.nextSteps)}</details>`:""}
   <details class="review-notes"><summary>${t("Итог проверки и данные из файлов","Verification summary and attachment findings")}</summary>
    <p class="preserve">${esc(analysis.summary.text)}</p><p class="sub">${analysis.summary.sources.map(id=>esc(refs.get(id))).join(" · ")}</p>
    ${details.join("")}
   </details></div>`;
 }
 const choices=intake.choices.map(c=>`<div><strong>${esc(c.department)}</strong> · ${esc(c.email || t("Выбери сотрудника","Select a person"))}
  <p class="sub">${esc(c.reason)}</p></div>`).join("");
 return `<div class="panel pad stack">
  <div class="between wrap"><h2>${heading}</h2>${badge(intake.manual?t("Уточнить","Check"):t("Готово","Ready"),intake.manual?"orange":"green")}</div>
  <p class="preserve">${esc(analysis.summary.text)}</p>
  <div class="between wrap"><h3>${intake.resolution?t("Согласующие с учётом правил JARVIS","JARVIS rule-based suggestions"):t("Согласующие по версии OpenAI","OpenAI suggestions")}</h3>${changeTab("approvals",t("Проверить список","Review list"))}</div>
  ${choices || `<p>${t("Недостаточно данных для выбора отделов. Проверь маршрут вручную.","Insufficient evidence to select departments. Check the route manually.")}</p>`}
  <div class="sub">OpenAI · ${esc(result.model)} · ${t("Разделов базы","KB sections")} ${intake.sections} · ${t("Прочитано файлов","Files read")} ${intake.observations.filter(f=>f.readable).length}/${intake.total}</div>
  ${lines.map(line=>`<p class="preserve">${esc(line)}</p>`).join("")}
  <details><summary>${t("Основания решения","Decision evidence")}</summary><div class="stack mt">
   <p class="sub">${analysis.summary.sources.map(id=>esc(refs.get(id))).join(" · ")}</p>
   ${details.join("")}${[...analysis.approvers,...analysis.nextSteps].map(a=>`<p>${esc(a.text)}<br><span class="sub">${a.sources.map(id=>esc(refs.get(id))).join(" · ")}</span></p>`).join("")}
  </div></details></div>`;
}
function summary(r,guide) {
 const checked=r.numberedAI?.result?.intake?.routeCheck;
 const assigned=r.approvals?.filter(a=>a.status||a.contacts?.length).map(a=>a.department)||[];
 const departments=assigned.length?assigned:guide?.route.departments||[];
 const contacts=guide?.route.contacts || [];
 const plan=guide?.executionPlan;
 const priority={conflict:0,required:1,pending:2,likely:3,check:4,blocked:5,completed:6};
 const items=(plan?.impactAnalysis||guide?.actions||[]).filter(i=>Object.hasOwn(priority,i.status))
   .sort((a,b)=>priority[a.status]-priority[b.status]);
 const desc=guide===undefined?t("Загружаем рекомендации…","Loading guidance…"):t("Проверь маршрут вручную.","Review routing manually.");
 const steps=new Map(plan?.stages?.flatMap(s=>s.items.map(i=>[i.id,i])));
 const focus=plan?.editable && plan.workflow?.stage!=="hold" ?
   (plan.questions || []).filter(q=>q.rank && !q.value).sort((a,b)=>a.rank-b.rank) : [];
 const prompt=focus.length ? `<div class="workQuestions">
   <strong>${t("Уточни план","Refine the plan")}</strong>
   ${focus.map(q=>btn("focusQuestion:"+q.id,esc(q.label)+icon("arrowRight",15),"between wide workLink")).join("")}
 </div>` : "";
 const visible=items.filter(i=>i.id===plan?.next?.id || ["conflict","required","likely","pending"].includes(i.status) ||
   (i.status==="check" && ["planning","purchasing"].includes(i.id) && !focus.some(q=>q.targets?.includes(i.id))));
 const remaining=items.filter(i=>!visible.includes(i));
 const renderItem=i=>{
   const step=steps.get(i.id);
   const wait=step?.waitingFor?.includes("preApproval") ? t(" · после Pre-Approval"," · after Pre-Approval") : "";
   const sample=i.status==="likely" && i.total ? `<small class="sub">${t("В архиве","In archive")} · ${Number(i.count)}/${Number(i.total)}</small>` : "";
   return btn("tab:plan","<span>"+esc(i.label+wait)+sample+"</span>"+badge(states[i.status],({completed:"green",required:"blue",pending:"gray",conflict:"red",likely:"purple"})[i.status]||"orange"),"between wide workLink");
 };
 const detail=visible.map(renderItem).join("") + prompt + (remaining.length ?
   `<details class="review-notes"><summary>${t("Остальные шаги","Other steps")} · ${remaining.length}</summary>
    <div class="stack mt">${remaining.map(renderItem).join("")}</div></details>` : "");
 return `<div class="panel pad stack"><h2>${t("Что меняется","What’s changing")}</h2><p class="preserve">${esc(r.description||r.itemDescription||"—")}</p>
 ${!assigned.length && (checked || !/^initial review$/i.test(r.status?.trim())) ? "" : `<div class="divider"></div><div class="between wrap"><h3>${assigned.length?t("Назначено в Smartsheet","Assigned in Smartsheet"):t("Рекомендованные отделы","Suggested departments")} · ${departments.length}</h3>${changeTab("approvals",t("Посмотреть","View"))}</div>
 <div class="row wrap">${departments.map(d=>{
   const contact=assigned.length?r.approvals.find(a=>a.department===d)?.contacts?.[0]:contacts.find(c=>c.department===d);
   return `<span class="flag blue">${esc([d,contact?.name||contact?.email].filter(Boolean).join(" · "))}</span>`;
 }).join("")||`<p>${desc}</p>`}</div>`}
 <div class="divider"></div><h3>${t("Действия по заявке","Request actions")}</h3>
 ${detail||`<p>${esc(plan?.next?.label||t("Проверь подробности в плане заявки.","Check the action plan for details."))}</p>`}
 <div class="between wrap">${btn("fields",t("Все поля ECN","All ECN fields")+icon("chevronRight",16),"link")}${changeTab("plan",openPlan)}</div></div>`;
}
function side(r,state,item,tab,guide) {
 const plan=guide?.executionPlan;
 const next=plan?.next;
 const recommendation=tab==="approvals" && /^initial review$/i.test(r.status?.trim()) && (r.numberedAI?.result?.intake?.routeCheck?.reason || guide?.route?.reason) || [next?.label,next?.reason].filter(Boolean).join(" · ") ||
   item?.reason || t("Сверь изменения с описанием и вложениями.","Check the scope against the description and attachments.");
 const tip=hint(t("Рекомендация JARVIS","JARVIS guidance"),esc(recommendation),tab==="plan"?"fields":"tab:plan",tab==="plan"?t("Все поля ECN","All ECN fields"):openPlan);
 const id=encodeURIComponent(r.id);
 const link=(path,text)=>`<a class="link start" href="${path}">${text}${icon("chevronRight",15)}</a>`;
 return `${tip}<div class="panel pad stack"><h2>${t("О заявке","Request details")}</h2>
 <div class="between"><span class="sub">${t("Автор","Requester")}</span><span class="inline gap8">${av(r.requestedBy)}${esc(r.requestedBy||"—")}</span></div>
 <div class="between"><span class="sub">${t("Приоритет","Priority")}</span>${badge(r.priority||"—",/^urgent$/i.test(r.priority)?"red":"gray")}</div>
 <div class="between"><span class="sub">${t("Создана","Created")}</span><b>${dateText(r.createdAt)}</b></div>
 ${plan?.total?`<div class="divider"></div><div class="between"><strong>${tabLabels.plan}</strong><span class="sub">${Number(plan.completed)} / ${Number(plan.total)}</span></div><progress aria-label="${tabLabels.plan}" max="${Number(plan.total)}" value="${Number(plan.completed)}"></progress>`:""}
 ${tab!=="plan"?changeTab("plan",t("Посмотреть план","View action plan")):""}</div>
 <details class="panel pad"><summary>${t("Другие действия","More actions")}</summary><div class="stack mt">
 ${link("/sheet?row="+id,t("Открыть в листе","Open in full sheet"))}
 ${state.jarvisEnabled?link("/sheet?row="+id+"&amp;tab=ai",t("ИИ-разбор","AI analysis")):""}
 ${state.sapPlanEnabled?link("/sheet?row="+id+"&amp;tab=sap","SAP"):""}
 ${state.followupsEnabled?link("/followups?row="+id,"Follow-up"):""}
 ${state.implementationEnabled?link("/jarvis?implementation="+id,t("Сопровождение","Implementation")):""}
 </div></details>`;
}
function mountCard(main,ui,{refresh,notify}) {
 const id=ui.id;
 let tab, row, guide, panel, editor, discussion, action, disposed=false, sent=false, seq=0, signature;
 let requesting=false,reviewTimer,reviewError="",editorOutdated=false;
 const $=s=>main.querySelector(s);
 const back=btn("back",icon("arrowLeft",16)+title()[ui.page],"dim gap8 back");
 main.innerHTML=`<div class="detail">${back}<div id="row-head"></div><div id="row-tabs"></div>
 <div class="split"><div class="stack" id="sections"><div class="panel pad">${t("Загрузка…","Loading…")}</div></div>
 <div class="stack" id="row-side"></div></div></div><div class="bar" hidden></div>`;
 const item=()=>ui.feed.byId.get(id);
 const requests=createReviewComposer(main,id,()=>{if (!disposed) void refresh(true);});
 function footer() {
  if (!row || disposed) return;
  let cta="";
  const primary=(key,label,glyph="arrowRight")=>btn(key,esc(label)+icon(glyph,17),"button big primary");
  const waiting=ui.feed.waiting.find(i=>i.id===id);
  const approval=item()?.eligible || item()?.unconfirmed;
  if (tab==="approvals") {
   if (action) cta=btn("submit",esc(action.label)+icon("send",17),"button big primary",action.disabled||requesting||editorOutdated?"disabled":"");
   else if (waiting && ui.state.approvalMonitorEnabled) cta=`<a class="button big primary" href="/jarvis/approval-monitor?row=${encodeURIComponent(id)}">${t("Проверить ответы","Review replies")}${icon("arrowRight",16)}</a>`;
  } else if (approval || waiting) cta=primary("tab:approvals",waiting?t("Проверить ответы","View responses"):escLabel());
  if (!cta && tab!=="plan") cta=primary("tab:plan",openPlan);
  const bar=$(".bar");
  bar.hidden=false;
  bar.innerHTML=`<div class="row muted">${icon("info",16)}<span>${tab==="approvals"&&action?t("Отправка в Smartsheet только после подтверждения.","Sending to Smartsheet requires confirmation."):t("Последняя проверка","Last sync")+" · "+dateText(ui.state.lastSyncAt,true)}</span></div>
   <div class="row">${btn("back",t("Назад","Back"),"button big")}${cta}</div>`;
  function escLabel() {return item().unconfirmed?t("Сверить отправку","Verify dispatch"):t("На согласование","Review approvals");}
 }
 function context() {
  const opened=Array.from(main.querySelectorAll("#overview details"),d=>[d.querySelector("summary")?.textContent,d.open]);
  const notice=guide?.analysisOutdated ? `<p class="workQuestions" role="status">${t(
    "Ответы изменились. План уже обновлён, а разбор OpenAI ниже сделан до этих изменений.",
    "Your answers changed. The plan is up to date. The OpenAI analysis below predates those changes.")}</p>` : "";
  $("#overview").innerHTML=notice+intakeSummary(row)+summary(row,guide);
  requests.render($("#review-requests"),guide?.executionPlan,ui.state.reviewRequestsEnabled,row);
  for (const details of main.querySelectorAll("#overview details")) {
   const previous=opened.find(([title])=>title===details.querySelector("summary")?.textContent);
   if (previous) details.open=previous[1];
  }
  const expanded=$("#row-side details")?.open;
  $("#row-side").innerHTML=side(row,ui.state,item(),tab,guide);
  if (expanded) $("#row-side details").open=true;
 }
 function header() {
  const r=row;
  const meta=[r.itemNumber&&icon("box",16)+t(" Материал "," Item ")+esc(r.itemNumber),esc(customer(ui.state,r)),
   r.site&&t("Площадка ","Site ")+esc(r.site),esc(r.ecnType)].filter(Boolean);
  $("#row-head").innerHTML=`<div class="between wrap"><div class="row wrap"><h1>ECN ${esc(r.ecnNumber||"#"+r.rowNumber)}</h1>${status(r)}</div>
   <div class="row wrap">${sent || item()?.unconfirmed?"":reviewButton(r,requesting)}${ui.state.chatEnabled?btn("assist",icon("sparkle",17)+t("Спросить об ECN","Ask about this ECN"),"button askBtn"):""}</div></div>
   <h2 class="detailName">${esc(r.itemDescription||subject(r))}</h2><div class="row metaRow wrap">${meta.map(m=>`<span>${m}</span>`).join('<i class="minidot"></i>')}</div>
   ${reviewError?`<p class="intakeError" role="alert">${esc(reviewError)}</p>`:""}
   ${editorOutdated?`<p role="status">${t("Разбор изменился. Правки пока сохранены в форме.","Analysis updated. Your edits are still in the form.")} ${btn("reloadApprovers",t("Загрузить новый список","Load new list"),"link")}</p>`:""}`;
  const counts={comments:r.commentCount,files:r.attachmentCount};
  $("#row-tabs").innerHTML=switcher(Object.entries(tabLabels).map(([key,label])=>[key,label+(counts[key]?`<span class="count">${Number(counts[key])}</span>`:""),"tab:"+key]),tab,"tabs");
  const tabs=$(".tabs"), selected=tabs.querySelector(".selected");
  if (selected && selected.offsetLeft+selected.offsetWidth>tabs.clientWidth)
   tabs.scrollLeft=selected.offsetLeft+selected.offsetWidth-tabs.clientWidth+20;
  context();
  footer();
 }
 function switchTab() {
  if (!row || disposed) return;
  if (tab!==ui.tab) {
   discussion?.destroy();
   discussion=null;
   tab=ui.tab;
  }
  for (const section of $("#sections").children) section.hidden=!section.dataset.tabs.split(" ").includes(tab);
  if (tab==="approvals" && !editor) {
   const el=$("#editor");
   if (reviewing(row) && !item()?.unconfirmed) {
    el.innerHTML=`<div class="panel pad" role="status">${t("OpenAI проверяет ECN, вложения и базу знаний. Список обновится автоматически.","OpenAI is checking the ECN, attachments and knowledge base. This list will refresh automatically.")}</div>`;
   } else if (/^initial review$/i.test(row.status?.trim()) && row.ecnNumber && !item()?.eligible && !item()?.unconfirmed) {
    el.innerHTML=`<div class="panel pad">${sent?t("Отправлено. Ждём обновления листа.","Sent. Waiting for the sheet to refresh."):t("Заявка пока недоступна для отправки. Проверь очередь согласований.","This ECN is not available to send. Check the approvals queue.")}</div>`;
   } else {
    el.replaceChildren();
    editor=mountApprovals(el,row,{unconfirmed:item()?.unconfirmed,onReady(next){action=next;footer();},
     onSent(){sent=true;notify(t("Отправлено на согласование","Sent for approval"));void refresh();}});
   }
  }
  if (["comments","files"].includes(tab) && !discussion) {
   const container=$("#discussion");
   container.replaceChildren();
   discussion=mountDiscussion(container,row,{tab,state:ui.state,onRefresh:refresh});
  }
  header();
 }
 function show(next) {
  const original=row;
  row=next;
  if (!original) {
   $("#sections").innerHTML=`<div id="review-requests" class="panel" data-tabs="overview plan"></div><div id="overview" class="stack" data-tabs="overview"></div><div id="editor" class="work-editor" data-tabs="approvals"></div>
   <div id="plan" class="panel pad" data-tabs="plan"></div><div id="discussion" data-tabs="comments files"></div>`;
  }
  if (editor && original && reviewStamp(row)!==reviewStamp(original)) {
   if (editor.hasDraft()) editorOutdated=true;
   else resetEditor();
  }
  if (editor && original && (!/^initial review$/i.test(original.status) && !action || sent && original.status!==row.status)) resetEditor();
  if (original && reviewing(original) && row.numberedAI?.result) notify(t("Разбор OpenAI готов. Проверь согласующих.","OpenAI analysis ready. Review the approvers."));
  if (reviewing(original) && !row.numberedAI && original.numberedAI.requested && row.intakeVersion)
    reviewError=t("Во время разбора заявка изменилась. Проверь данные и запусти разбор ещё раз.",
      "The ECN changed during analysis. Review the changes and run it again.");
  if (!row.intakeVersion) reviewError="";
  const version=JSON.stringify([row.status,row.modifiedAt,row.commentsRevision,row.attachmentCount,row.commentsLoaded,row.attachmentsLoaded,ui.state.learningStamp,reviewStamp(row)]);
  if (row.ecnNumber) {
   const updated=guidancePanel(id,row.ecnNumber,{version,previous:panel,compact:true,onData(data,source){
    if (disposed || source!==panel) return;
    guide=data; context();
   }});
   if (panel!==updated) {panel=updated;guide=undefined;$("#plan").replaceChildren(panel);}
  } else {
   guide=panel=null;
   $("#plan").textContent=t("План появится после присвоения номера ECN.","The plan will appear after an ECN number is assigned.");
  }
  discussion?.update(row,ui.state);
  switchTab();
  clearTimeout(reviewTimer);
  if (reviewing(row)) reviewTimer=setTimeout(()=>{if (!disposed && !document.hidden) void update(true);},4000);
 }
 function resetEditor() {
  editor?.destroy();
  editor=action=null;
  editorOutdated=false;
 }
 async function analyze() {
  if (!row?.intakeVersion || requesting || reviewing(row) || sent || item()?.unconfirmed || disposed) return;
  if (editor?.isBusy()) return notify(t("Дождись завершения операции в форме.","Wait for the approval form to finish."));
  const version=row.intakeVersion;
  const count=row.attachments?.length || 0;
  const budget=row.intakeBudget;
  const message=t(
   "Подобрать согласующих для ECN "+row.ecnNumber+" через OpenAI?\n\nБудут отправлены поля ECN, комментарии, доступные файлы (всего вложений — "+count+"), база знаний, примеры из архива и варианты контактов. Данные в Smartsheet не изменятся.",
   "Ask OpenAI to suggest approvers for ECN "+row.ecnNumber+"?\n\nThis sends ECN fields, comments, supported files ("+count+" attachments in total), knowledge, archive examples and contact options. Smartsheet will remain unchanged.")+
   t("\n\nРазбор расходует один или несколько запросов.","\n\nThis uses one or more requests.")+
   (budget?t("\nИспользовано за день ","\nUsed today ")+budget.daily+"/"+budget.dailyLimit+t(", за месяц ",", this month ")+budget.monthly+"/"+budget.monthlyLimit+" (UTC).":"");
  if (!confirm(message+(editor?.hasDraft()?t("\n\nНесохранённые правки согласующих будут заменены.","\n\nUnsaved approver edits will be replaced."):""))) return;
  requesting=true;
  reviewError="";
  $("#editor").inert=true;
  header();
  try {
   const response=await fetch("/api/jarvis/intake/"+encodeURIComponent(id),{
    method:"POST",headers:{"X-ECN-UI":"1","Content-Type":"application/json"},
    body:JSON.stringify({version,confirmed:true}),signal:AbortSignal.timeout(30000)
   });
   const data=await response.json();
   if (disposed) return;
   if (!response.ok) {
    reviewError=data.error || t("Не удалось запустить разбор.","Unable to start analysis.");
    if (response.status===409) await update(true);
    return;
   }
   resetEditor();
   show({...row,intakeVersion:data.sourceVersion,numberedAI:{...data,enabled:true,requested:true}});
   await update(true);
  } catch {
   if (disposed) return;
   reviewError=t("Проверь состояние разбора перед повтором. Ответ от агента не получен.","No reply from the agent. Check analysis status before retrying.");
   await update(true);
  } finally {
   requesting=false;
   if (!disposed) {$("#editor").inert=false;header();}
  }
 }
 async function update(force=false) {
  const preview=ui.state.rows.find(r=>r.id===id) || item()?.row;
  const key=JSON.stringify([preview,item()?.eligible,item()?.unconfirmed,ui.state.learningStamp,ui.state.commentsLoaded,ui.state.attachmentsLoaded,ui.state.lastSyncAt,ui.state.monitor?.manualOnly]);
  if (!force && signature===key && row) {footer();return;}
  const ticket=++seq;
  try {
   const res=await fetch("/api/rows/"+encodeURIComponent(id),{cache:"no-store",signal:AbortSignal.timeout(15000)});
   if (disposed || ticket!==seq) return;
   if (!res.ok) throw new Error();
   const next=await res.json();
   if (disposed || ticket!==seq) return;
   if (String(next.id)!==id) throw new Error();
   signature=key;
   show(next);
  } catch (error) {
   if (disposed || ticket!==seq) return;
   signature=null;
   const message=t("Не удалось обновить ECN. Проверь, есть ли она в листе.","Unable to refresh this ECN. Check whether it is still on the sheet.");
   if (!row) $("#sections").innerHTML=`<div class="panel stack pad">${message}${btn("retry",t("Повторить","Retry"),"button")}</div>`;
   else notify(message);
  }
 }
 void update();
 return {id,switchTab,update,analyze,submit(){if (tab==="approvals"&&!requesting&&!editorOutdated&&!action?.disabled) action?.submit();},
  reloadApprovers(){if (editor?.canLeave()) {resetEditor();switchTab();}},
  fields(){return (row?.fields||[]).map(f=>`<div class="field-entry"><b>${esc(f.title)}</b><p class="preserve">${esc(f.value??"—")}</p></div>`).join("");},
  hasDraft(){return requests.hasDraft() || editor?.hasDraft() || hasGuidanceDraft(panel);},
  canLeave(){
   if (!requests.canLeave()) return false;
   if (editor && !editor.canLeave()) return false;
   return !hasGuidanceDraft(panel) || confirm(t("Закрыть ECN без сохранения изменений плана?","Discard unsaved changes to this plan?"));
  },
  destroy(){disposed=true;clearTimeout(reviewTimer);requests.destroy();discussion?.destroy();editor?.destroy();}};
}
