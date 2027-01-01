import {t,locale} from "./i18n.js";
import {icon,logo} from "./work-icons.js";

export {esc,btn,badge,status,jump,number,img,title,hint,switcher,av,dateText,subject,customer,rail,renderList,events,settings,searchResults,quickLink,statuses};

const esc = s => String(s ?? "").replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
const btn = (action,label,cls="",attrs="") => `<button type="button" class="${cls}" data-do="${esc(action)}" ${attrs}>${label}</button>`;
const badge = (s,c="blue") => `<span class="tag ${c}">${esc(s)}</span>`;
const tone = s => /declined|rejected/i.test(s) ? "red" : /^initial review$/i.test(s) ? "blue" :
 /sent|pending/i.test(s) ? "orange" : /awaiting|notification/i.test(s) ? "purple" : /approved|completed/i.test(s) ? "green" : "gray";
const status = r => badge(r.status || t("Без статуса","No status"),tone(r.status));
const jump = (r,sub="overview") => `open:${r.id}:${sub}`;
const ref = r => r.ecnNumber || t("Строка ","Row ")+r.rowNumber;
const number = (r,sub) => btn(jump(r,sub),esc(ref(r)),"ecn");
const subject = r => r.description || r.itemDescription || r.itemNumber || ref(r);
function customer(state,r) {
 const col=state.sheet?.columns?.find(c=>c.title.trim().toLowerCase()==="customer");
 return r.gridValues?.[col?.columnId] || r.fields?.find(c=>c.title==="Customer")?.value || "";
}
function av(name="") {
 const initials=(name||"").split("@")[0].split(/[.\s_-]+/).filter(Boolean).slice(0,2).map(s=>s[0]).join("").toUpperCase();
 const color=["blue","purple","orange","green","indigo","cyan"][(initials.charCodeAt(0)||0)%6];
 return `<span class="avatar ${color}" aria-hidden="true">${esc(initials)||icon("user",15)}</span>`;
}
function dateText(value,withTime=false) {
 if (!value || !Number.isFinite(Date.parse(value))) return "—";
 return new Date(value).toLocaleString(locale,{dateStyle:"short",timeStyle:withTime?"short":undefined});
}
const img=(i,c='blue',size=19)=>`<span class="type ${c}">${icon(i,size)}</span>`
const title=()=>({home:t('Главная','Home'),workspace:t('Все ECN','All ECNs'),approvals:t('Согласования','Approvals'),tasks:t('Мои задачи','My tasks'),notifications:t("Уведомления","Notifications"),analytics:t('Аналитика','Analytics')})
function hint(heading,text,action,label){
 const wave=Array.from({length:21},(_,i)=>`<path d="M0 ${103+i} Q62 ${114-i*.9} 108 ${55+i*2} T200 ${32-i*1.85}" fill="none" stroke="#7877f6" stroke-width="1" opacity="${.14+i*.009}"/>`).join('')
 return `<div class="insight"><svg class="ribbon" viewBox="0 0 195 86" aria-hidden="true">${wave}</svg><div class="heroTitle">${icon('sparkle',21)}${heading}</div><p>${text}</p>${btn(action,label+icon('arrowRight',16),'link')}</div>`
}
const empty=()=>`<div class="pad center sub">${t('Здесь пока нет заявок','No requests here yet')}</div>`
const header=(s,desc='',right='')=>`<div class="heading"><div><h1>${s}</h1>${desc?`<p>${desc}</p>`:''}</div>${right}</div>`
const switcher=(items,current,cls='switch')=>`<div class="${cls}">${items.map(([k,label,action])=>btn(action,label,k===current?'selected':'',`aria-pressed="${k===current}"`)).join('')}</div>`

const hasFollowupAgent=state=>["auto","shadow"].includes(state.followupAgentMode);
function rail({page,state,feed,recent}) {
 const navs=Object.entries(title()).map(([s,label],i)=>{
  if (s==="notifications" && !state.followupsEnabled) return "";
  const n=({approvals:feed.new.length,tasks:feed.tasks.length})[s];
  return btn("nav:"+s,`${icon(["home","table","approvals","tasks","bell","chart"][i],19)}<span>${label}</span>${n?`<span class="navcount ${i===2?"hot":""}">${n}</span>`:""}`,`navitem ${s===page?"active":""}`,s===page?'aria-current="page"':"");
 }).join("");
 const pins=new Set([...recent.map(id=>feed.byId.get(id)?.row),...feed.attention.map(i=>i.row),...state.rows].filter(r=>r?.ecnNumber));
 return `<div class="brand">${logo}<div class="logo">JARVIS</div><span class="version">7.0</span></div>${navs}
 ${hasFollowupAgent(state)?`<a class="navitem" href="/jarvis/followup-agent">${icon("send",19)}Follow-up Agent</a>`:""}
 ${pins.size?`<hr><div class="caps">${t("Быстрый доступ","Quick access")}</div>`:""}
 ${[...pins].slice(0,3).map(r=>btn(jump(r),esc(r.ecnNumber),`pin ${tone(r.status)}`)).join("")}
 <div class="spacer"></div>
 ${state.chatEnabled?btn("assist",icon("sparkle",20)+t("Спросить JARVIS","Ask JARVIS"),"navitem askBtn"):""}
 ${btn("settings",icon("settings",19)+t("Настройки","Settings"),"navitem")}
 <div class="account row">${av(state.displayName)}<div class="grow"><strong class="ellipsis">${esc(state.displayName||"ECN Agent")}</strong><p class="small">${t("Координатор ECN","ECN Coordinator")}</p></div></div>`;
}

function events(state,full=false) {
 const items=state.events||[];
 let list=full?items:items.filter(evt=>evt.rowId).slice(0,4);
 if (!list.length) list=items.slice(0,3);
 return `<div class="${full?"":"panel pad"} wEvents"><div class="between"><h2>${full?t("Журнал работы","Event log"):t("Последние события","Recent activity")}</h2>
 ${full?"":btn("events",t("Все","All"),"link")}</div>
 ${list.map(e=>{
  const r=state.rows.find(row=>String(row.id)===String(e.rowId));
  const key=/comment/i.test(e.kind)?"comment":/attach/i.test(e.kind)?"paperclip":/error/i.test(e.kind)?"alert":"activity";
  return `<div class="event">${img(key,key==="alert"?"red":"blue",16)}<div class="grow"><p>${esc(e.message)}</p><div class="times">${r?number(r,key==="comment"?"comments":key==="paperclip"?"files":"overview"):""} ${dateText(e.at,true)}</div></div></div>`;
 }).join("")||empty()}</div>`;
}
function quickLink(item,cls="link",extra="") {
 const label=esc(item.label)+extra;
 return item.href && /^\/(jarvis|followups)[/?]/.test(item.href)?
  `<a href="${esc(item.href)}" class="${cls}">${label}</a>`:btn(jump(item.row,item.tab),label,cls);
}
function planDetail({plan,deadline,late}) {
 if (!plan) return "";
 const date=deadline?.dueDate;
 const due=date ? t("Срок ","Due ")+dateText(date+"T12:00:00") : "";
 const source=plan.sources?.filter(Boolean).join(", ");
 const info=[deadline?.other,due,deadline?.owner,plan.stageLabel,source].filter(Boolean).join(" · ");
 const title=[info,plan.reason].filter(Boolean).join(" — ");
 return info ? `<div class="line2"><span class="${late?"red ":""}ellipsis" title="${esc(title)}">${esc(info)}</span></div>` : "";
}
function line(item,k,items) {
 const {row:r,kind,late,reason}=item;
 const [ic,color]=late?["alert","red"]:({new:["approvals","blue"],waiting:["clock","orange"],hold:["clock","gray"],reply:["comment","purple"],task:["tasks","green"]})[kind]||["alert","orange"];
 const primary=kind==="new" && k===items.findIndex(i=>i.kind==="new");
 return `<div class="actionrow" data-do="${esc(jump(r,item.plan?"plan":"overview"))}">${img(ic,color,20)}<div class="grow">
 <div class="proseTitle" title="${esc(subject(r))}">${esc(subject(r))}</div><div class="line2">${number(r,item.plan?"plan":"overview")}<i class="minidot"></i><span class="${color} ellipsis" title="${esc(reason)}">${esc(reason)}</span></div>${planDetail(item)}</div>
 ${quickLink(item,"button "+(primary?"primary":""),primary?icon("arrowRight",15):"")}</div>`;
}
const select=(id,choices,selected,label)=>`<select id="${id}" aria-label="${label}">${choices.map(([s,name])=>`<option value="${esc(s)}" ${s===selected?"selected":""}>${esc(name)}</option>`).join("")}</select>`;
function followupSummary(state,agent) {
 if (!hasFollowupAgent(state)) return "";
 const data=agent?.summary;
 const warning=agent?.warning || (agent===null ? t("Сводка недоступна","Summary unavailable") : "");
 const counters=[[t("Нужно решение","Needs a decision"),data?.review],
   [t("Под наблюдением","Monitoring"),data?.watching],
   ...(data?.analyzing ? [[t("На разборе у ИИ","In AI review"),data.analyzing]] : []),
   [t("Ждём ответа","Waiting"),data?.waiting],
   [t("Отправлено сегодня","Sent today"),data?.sentToday]];
 return `<a class="panel agent-summary" href="/jarvis/followup-agent">
  <div class="between"><h2 class="inline">${icon("send",17)}Follow-up Agent</h2>${icon("arrowRight",16)}</div>
  <div class="sub small">${state.followupAgentMode==="auto"?t("Автоматический режим","Automatic"):t("Наблюдение без отправки","Shadow mode · no sending")}</div>
  ${warning?`<p class="mt8">${esc(warning)}</p>`:data?counters.map(([label,n])=>`<div class="between mt8"><span>${label}</span><b class="count">${esc(n??"—")}</b></div>`).join(""):`<p aria-busy="true">${t("Загрузка…","Loading…")}</p>`}
 </a>`;
}
function home({state,feed,filter,showAll,followupAgent}) {
 const cards=[["approvals","blue","new",t("Новые ECN","New ECNs"),"queue:new"],["clock","orange","waiting",t("Ждём решения","Awaiting approval"),"queue:waiting"],["tasks","purple","tasks",t("К исполнению","Ready for work"),"queue:tasks"],["alert","red","late",t("Срок наступил","Due now"),"queue:late"]];
 const choices=[["attention",t("Все","All")],["new",t("Новые","New")],["late",t("Срок наступил","Due now")],["replies",t("Ответы","Replies")]];
 const items=feed[filter];
 const now=new Date(),hour=now.getHours();
 const greeting=hour<6?t("Доброй ночи","Hello"):hour<12?t("Доброе утро","Good morning"):hour<18?t("Добрый день","Good afternoon"):t("Добрый вечер","Good evening");
 const name=state.displayName?.trim().split(/\s/)[0];
 const first=state.proactive?.first;
 const suggestion=first?.number && feed.attention.find(i=>i.row.ecnNumber===first.number && i.kind==="reply" && first.kind==="reply");
 const pick=suggestion||items[0]||feed.tasks[0];
 const insight=pick?hint(t("Подсказка JARVIS","JARVIS insight"),`ECN ${esc(ref(pick.row))} · ${esc(suggestion?[first.title,first.reason].filter(Boolean).join(". "):pick.reason)}`,
   jump(pick.row,suggestion && first.kind==="reply"?"comments":pick.tab),t("Открыть ECN","Open ECN")):
   hint(t("Подсказка JARVIS","JARVIS insight"),t("Открой список ECN, чтобы найти заявку по статусу или проверить план работ.","Browse ECNs to check statuses and review action plans."),"nav:workspace",title().workspace);
 return header(greeting+(name?", "+esc(name):"")+"!",t("Вот что требует твоего внимания сегодня.","Here’s what needs your attention today."),`<div class="inline date">${icon("calendar")}${now.toLocaleDateString(locale,{dateStyle:"full"})}</div>`)+
 `<div class="stats">${cards.map(([ic,c,key,caption,act])=>btn(act,`${img(ic,c,23)}<div><b class="num">${feed[key].length}</b><span>${caption}</span></div>${icon("chevronRight",16)}`,"stat")).join("")}</div>
 <div class="split"><div class="panel"><div class="panelHead"><div class="row"><h2>${t("Требуют внимания","Needs attention")}</h2><span class="count">${items.length}</span></div>
 <div class="inline gap4">${icon("filter",15)}${select("homeFilter",choices,filter,t("Фильтр","Filter"))}</div></div>
 ${items.slice(0,showAll?items.length:6).map(line).join("")||empty()}
 ${items.length>6?`<div class="cardfoot">${btn("showAll",showAll?t("Свернуть","Show less"):t("Показать все","Show all")+` (${items.length})`+icon("arrowRight",15),"link")}</div>`:""}</div>
 <div class="stack gap16">${followupSummary(state,followupAgent)}${insight}${events(state)}</div></div>`;
}

function searchResults(state,q) {
 const words=q.trim().toLowerCase().split(/\s+/);
 const list=state.rows.filter(r=>{
  const text=[r.ecnNumber,r.itemNumber,r.itemDescription,r.description,r.requestedBy,r.site,customer(state,r)].join(" ").toLowerCase();
  return words.every(word=>text.includes(word));
 }).reverse();
 return list.map(r=>btn(jump(r),`<strong class="ecn">${esc(ref(r))}</strong><span class="ellipsis">${esc(subject(r))}</span>`,"search-result wide")).join("")||empty();
}
const statuses=rows=>[...new Set(rows.map(r=>r.status||""))].sort((a,b)=>a.localeCompare(b));
const statusLabel=s=>s||t("Без статуса","No status");
const gridLink=()=>`<a class="link" href="/sheet">${icon("grid",15)}${t("Полный лист","Full sheet")}</a>`;
function workspace({state,feed,filter,sort,board}) {
 const states=statuses(state.rows);
 const list=state.rows.filter(r=>filter==="all"||filter==="active"&&r.active||filter==="unread"&&r.unreadCommentCount||filter==="files"&&r.attachmentCount||
   filter==="unassigned"&&!r.ecnNumber||filter==="status:"+(r.status||""));
 list.sort((a,b)=>sort==="status"?(a.status||"").localeCompare(b.status||""):sort==="sheet"?a.rowNumber-b.rowNumber:
   (sort==="old"?1:-1)*(String(a.createdAt||"").localeCompare(String(b.createdAt||""))||a.rowNumber-b.rowNumber));
 const meta=r=>esc([r.itemNumber,customer(state,r),r.ecnType].filter(Boolean).join(" · "));
 const counter=(r,tab,key,n,label)=>btn(jump(r,tab),icon(key,15)+Number(n||0),"dim gap4 "+(tab==="comments"&&r.unreadCommentCount?"link":""),`aria-label="${label} · ${Number(n||0)}"`);
 const table=()=>`<div class="scroll"><table><thead><tr>${["ECN",t("Описание изменения","Change description"),t("Статус","Status"),t("Автор","Requester"),t("Действие","Action"),""].map(x=>`<th>${x}</th>`).join("")}</tr></thead><tbody>${list.map(r=>
  `<tr data-do="${esc(jump(r))}" class="trow"><td>${number(r)}</td>
  <td><div class="proseTitle" title="${esc(subject(r))}">${esc(subject(r))}</div><div class="line2 ellipsis">${meta(r)}</div></td>
  <td>${status(r)}</td><td><div class="inline gap8">${av(r.requestedBy)}<span class="ellipsis">${esc(r.requestedBy||"—")}</span></div></td>
  <td>${quickLink(feed.byId.get(String(r.id)))}</td><td>${counter(r,"files","paperclip",r.attachmentCount,t("Вложения","Files"))}${counter(r,"comments","comment",r.commentCount,t("Комментарии","Comments"))}</td></tr>`
 ).join("")}</tbody></table></div>`;
 const kanban=()=>`<div class="board">${statuses(list).map(s=>{
  const subset=list.filter(r=>(r.status||"")===s);
  return `<section><div class="row">${badge(statusLabel(s),tone(s))}<b class="muted">${subset.length}</b></div>${subset.map(r=>btn(jump(r),`<div class="between"><span class="ecn">${esc(ref(r))}</span>${icon("chevronRight",15)}</div><div class="proseTitle">${esc(subject(r))}</div><p class="small ellipsis">${meta(r)}</p><div class="between">${av(r.requestedBy)}<span class="dim">${icon("paperclip",15)}${Number(r.attachmentCount||0)}${icon("comment",15)}${Number(r.commentCount||0)}</span></div>`,"kanbanItem panel")).join("")}</section>`;
 }).join("")}</div>`;
 const filters=[["all",t("Все статусы","All statuses")],["active",t("Активные ECN","Active ECNs")],["unread",t("Непрочитанные","Unread")],["files",t("С вложениями","With attachments")],["unassigned",t("Без номера","Unnumbered")],...states.map(s=>["status:"+s,statusLabel(s)])];
 return header(title().workspace,t("Все заявки и их текущий статус.","All requests and their current status."),`<div class="row wrap">${gridLink()}${switcher([[false,icon("table",17)+t("Таблица","Table"),"view:table"],[true,icon("columns",17)+t("Карточки","Cards"),"view:board"]],board)}</div>`)+
 `<div class="${board?"":"panel"}"><div class="toolrow between wrap"><div class="row">${icon("filter",17)}${select("filter",filters,filter,t("Статус","Status"))}<span class="count">${list.length}</span></div>
 <div class="inline">${icon("sort",16)}${select("sort",[["recent",t("Сначала новые","Newest first")],["old",t("Сначала старые","Oldest first")],["status",t("По статусу","By status")],["sheet",t("Порядок листа","Sheet order")]],sort,t("Порядок","Order"))}</div></div>${list.length?(board?kanban():table()):empty()}</div>`;
}
function links(items) {
 return items.filter(([enabled])=>enabled).map(([,href,label])=>`<a class="between tool-link" href="${href}">${label}${icon("chevronRight",15)}</a>`).join("");
}
function monitors(s) {
 return [[s.approvalMonitorEnabled,"/jarvis/approval-monitor",t("Контроль согласований","Approval monitor")],
  [s.implementationMonitorEnabled,"/jarvis/implementation-monitor",t("Контроль исполнения","Implementation monitor")],
  [s.followupsEnabled,"/followups","Follow-up"],
  [hasFollowupAgent(s),"/jarvis/followup-agent","Follow-up Agent"],
  [s.proactive,"/jarvis/proactive",t("Помощник","Assistant")],
  [s.conversationIntelligenceEnabled,"/jarvis/conversations",t("Разбор диалогов","Conversations")]];
}
function reports(s) {
 return [[s.implementationEnabled,"/jarvis/guidance",t("Разбор архива","Archive analysis")],
  [s.implementationEnabled,"/jarvis/action-matrix",t("Матрица действий","Action matrix")],
  [s.implementationEnabled,"/jarvis/backtest",t("Качество прогнозов","Forecast quality")],
  [s.shadowEnabled,"/jarvis/shadow",t("Точность прогнозов","Prediction accuracy")]];
}
function settings(s) {
 const href=s.sheet?.permalink;
 const smartsheet=/^https:\/\/app\.smartsheet\.com\//.test(href)?`<a target="_blank" rel="noopener noreferrer" class="link" href="${esc(href)}">Smartsheet ${icon("external",14)}</a>`:"";
 return `<div class="stack"><div class="between">${gridLink()}${smartsheet}</div>
 ${btn("health",icon("activity")+t("Синхронизация и журнал","Sync and event log"),"button")}
 ${links([[s.controlEnabled,"/jarvis/control",t("Управление агентами","Agent controls")],[s.jarvisEnabled,"/jarvis?advanced=1","Command Center"],
 [s.chatEnabled,"/jarvis/chat","JARVIS Chat"],[s.workflowEnabled,"/jarvis/orchestrator",t("Оркестратор","Orchestrator")],
 [s.approvalsEnabled,"/approvals?classic=1",t("Расширенная форма согласования","Advanced approval form")]])}
 ${[[t("Мониторинг","Monitoring"),monitors(s)],[t("Обучение и аналитика","Learning and analytics"),[
 [s.learningEnabled,"/jarvis/learning",t("Обучение","Learning")],[s.implementationEnabled,"/jarvis/implementation",t("Обучение 4.0","Learning 4.0")],
 [s.rulesEnabled,"/jarvis/rules",t("Правила согласования","Approval rules")],[s.archiveEnabled,"/jarvis/archive",t("Архив ECN","ECN archive")],...reports(s)]]].map(([heading,entries])=>{
  const items=links(entries);
  return items?`<details><summary>${heading}</summary>${items}</details>`:"";
 }).join("")}</div>`;
}
function queues({page,state,feed,filter}) {
 const approval=page==="approvals";
 const choices=approval?[["new",t("Отправить на согласование","Ready to send")],["waiting",t("Ждём решения","Awaiting approval")]]:
 [["tasks",t("К исполнению","Ready for work")],["late",t("Срок наступил","Due now")],["replies",t("Ответы","Replies")],["hold",t("На паузе","On hold")]];
 const controls=choices.map(([key,label])=>[key,`${label} · ${feed[key].length}`,"queue:"+key]);
 const hint=filter==="hold" ? t("Сопровождение приостановлено. Открой план, чтобы проверить условия возобновления.","Tracking is paused. Open a plan to check how to resume.") :
   t("Для каждой ECN показан следующий шаг. Открой план, чтобы проверить детали.","Each ECN shows its next step. Open the plan to review details.");
 const weekly=!approval && state.followupsEnabled && !hasFollowupAgent(state)?`<a class="button" href="/?view=notifications">${icon("bell",16)}${t("Еженедельные напоминания","Weekly follow-ups")}</a>`:"";
 const tools=monitors(state).filter(([,href])=>href!=="/followups");
 return header(title()[page],approval?t("Проверь получателей или посмотри, кто ещё не ответил.","Review the recipients or see who has yet to respond."):hint,weekly)+
 `<div class="panel"><div class="panelHead wrap">${switcher(controls,filter)}</div>${feed[filter].map(line).join("")||empty()}</div>
 <div class="row mt wrap">${links(approval?tools.slice(0,1):tools.slice(1))}</div>`;
}
function analytics({state}) {
 const rows=state.rows, stats=links(reports(state));
 return header(title().analytics,t("Сводка по текущему листу ECN.","Summary of the current ECN sheet."))+
 `<div class="split"><div class="panel pad stack"><h2>${t("Статус заявок","Request status")} · ${rows.length}</h2>${statuses(rows).map((s,i)=>{
  const count=rows.filter(r=>(r.status||"")===s).length;
  return btn("status:"+i,`${badge(statusLabel(s),tone(s))}<progress max="${rows.length}" value="${count}"></progress><b>${count}</b>${icon("chevronRight",15)}`,"row wide score "+tone(s));
 }).join("")||empty()}</div><div class="stack">${hint(t("Как читать сводку","Using this summary"),t("Выбери статус, чтобы увидеть соответствующие ECN в таблице.","Select a status to see matching ECNs in the table."),"nav:workspace",title().workspace)}
 ${stats?`<div class="panel stack pad">${stats}</div>`:""}</div></div>`;
}
function renderList(ui) {
 return ({home,workspace,approvals:queues,tasks:queues,analytics})[ui.page](ui);
}
