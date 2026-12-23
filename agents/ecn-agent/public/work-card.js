import {t} from "./i18n.js";
import {icon} from "./work-icons.js";
import {esc,btn,badge,status,title,hint,switcher,av,dateText,subject,customer} from "./work-layout.js";
import {guidancePanel,hasGuidanceDraft,states} from "./guidance.js";
import {mountApprovals} from "./work-approvals.js";
import {mountDiscussion} from "./work-discussion.js";
export {mountCard};

const openPlan=t("Открыть план","View plan");
const tabLabels={overview:t("Обзор","Overview"),approvals:t("Согласование","Approvals"),plan:t("План действий","Action plan"),comments:t("Комментарии","Comments"),files:t("Вложения","Files")};
const changeTab=(tab,label)=>btn("tab:"+tab,label+icon("arrowRight",15),"link");
function summary(r,guide) {
 const assigned=r.approvals?.filter(a=>a.status||a.contacts?.length).map(a=>a.department)||[];
 const departments=assigned.length?assigned:guide?.route.departments||[];
 const plan=guide?.executionPlan;
 const items=(plan?.impactAnalysis||guide?.actions||[]).filter(i=>!["unknown","notRequired"].includes(i.status));
 const desc=guide===undefined?t("Загружаем рекомендации…","Loading guidance…"):t("Проверь маршрут вручную.","Review routing manually.");
 const detail=items.slice(0,6).map(i=>btn("tab:plan",esc(i.label)+badge(states[i.status]||states.unknown,({completed:"green",required:"blue",conflict:"red",likely:"purple"})[i.status]||"orange"),"between wide workLink")).join("");
 return `<div class="panel pad stack"><h2>${t("Что меняется","What’s changing")}</h2><p class="preserve">${esc(r.description||r.itemDescription||"—")}</p>
 <div class="divider"></div><div class="between wrap"><h3>${assigned.length?t("Согласующие","Approvers"):t("Рекомендованные отделы","Suggested departments")} · ${departments.length}</h3>${changeTab("approvals",t("Посмотреть","View"))}</div>
 <div class="row wrap">${departments.map(d=>`<span class="flag blue">${esc(d)}</span>`).join("")||`<p>${desc}</p>`}</div>
 <div class="divider"></div><h3>${t("Действия по заявке","Request actions")}</h3>
 ${detail||`<p>${esc(plan?.next?.label||t("Проверь подробности в плане заявки.","Check the action plan for details."))}</p>`}
 <div class="between wrap">${btn("fields",t("Все поля ECN","All ECN fields")+icon("chevronRight",16),"link")}${changeTab("plan",openPlan)}</div></div>`;
}
function side(r,state,item,tab,guide) {
 const plan=guide?.executionPlan;
 const next=plan?.next;
 const recommendation=tab==="approvals" && guide?.route?.reason || [next?.label,next?.reason].filter(Boolean).join(" · ") ||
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
 const $=s=>main.querySelector(s);
 const back=btn("back",icon("arrowLeft",16)+title()[ui.page],"dim gap8 back");
 main.innerHTML=`<div class="detail">${back}<div id="row-head"></div><div id="row-tabs"></div>
 <div class="split"><div class="stack" id="sections"><div class="panel pad">${t("Загрузка…","Loading…")}</div></div>
 <div class="stack" id="row-side"></div></div></div><div class="bar" hidden></div>`;
 const item=()=>ui.feed.byId.get(id);
 function footer() {
  if (!row || disposed) return;
  let cta="";
  const primary=(key,label,glyph="arrowRight")=>btn(key,esc(label)+icon(glyph,17),"button big primary");
  const waiting=ui.feed.waiting.find(i=>i.id===id);
  const approval=item()?.eligible || item()?.unconfirmed;
  if (tab==="approvals") {
   if (action) cta=btn("submit",esc(action.label)+icon("send",17),"button big primary",action.disabled?"disabled":"");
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
  $("#overview").innerHTML=summary(row,guide);
  const expanded=$("#row-side details")?.open;
  $("#row-side").innerHTML=side(row,ui.state,item(),tab,guide);
  if (expanded) $("#row-side details").open=true;
 }
 function header() {
  const r=row;
  const meta=[r.itemNumber&&icon("box",16)+t(" Материал "," Item ")+esc(r.itemNumber),esc(customer(ui.state,r)),
   r.site&&t("Площадка ","Site ")+esc(r.site),esc(r.ecnType)].filter(Boolean);
  $("#row-head").innerHTML=`<div class="between wrap"><div class="row wrap"><h1>ECN ${esc(r.ecnNumber||"#"+r.rowNumber)}</h1>${status(r)}</div>${ui.state.chatEnabled?btn("assist",icon("sparkle",17)+t("Спросить об ECN","Ask about this ECN"),"button askBtn"):""}</div>
   <h2 class="detailName">${esc(r.itemDescription||subject(r))}</h2><div class="row metaRow wrap">${meta.map(m=>`<span>${m}</span>`).join('<i class="minidot"></i>')}</div>`;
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
   if (/^initial review$/i.test(row.status?.trim()) && row.ecnNumber && !item()?.eligible && !item()?.unconfirmed) {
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
   $("#sections").innerHTML=`<div id="overview" data-tabs="overview"></div><div id="editor" class="work-editor" data-tabs="approvals"></div>
   <div id="plan" class="panel pad" data-tabs="plan"></div><div id="discussion" data-tabs="comments files"></div>`;
  }
  if (editor && original && (!/^initial review$/i.test(original.status) && !action || sent && original.status!==row.status)) {
   editor.destroy(); editor=action=null;
  }
  const version=JSON.stringify([row.modifiedAt,row.commentsRevision,row.attachmentCount,ui.state.learningStamp]);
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
 }
 async function update(force=false) {
  const preview=item()?.row;
  const key=JSON.stringify([preview,item()?.eligible,item()?.unconfirmed,ui.state.learningStamp,ui.state.commentsLoaded,ui.state.attachmentsLoaded]);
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
 return {id,switchTab,update,submit(){if (tab==="approvals"&&!action?.disabled) action?.submit();},
  fields(){return (row?.fields||[]).map(f=>`<div class="field-entry"><b>${esc(f.title)}</b><p class="preserve">${esc(f.value??"—")}</p></div>`).join("");},
  hasDraft(){return editor?.hasDraft() || hasGuidanceDraft(panel);},
  canLeave(){
   if (editor && !editor.canLeave()) return false;
   return !hasGuidanceDraft(panel) || confirm(t("Закрыть ECN без сохранения изменений плана?","Discard unsaved changes to this plan?"));
  },
  destroy(){disposed=true;discussion?.destroy();editor?.destroy();}};
}
