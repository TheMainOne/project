import {t,switchingLanguage,manualMode} from "./i18n.js";
import {icon} from "./work-icons.js";
import {esc,btn,title,rail,renderList,events,settings,searchResults,statuses,dateText} from "./work-layout.js";
import {loadFeed} from "./work-feed.js";
import {mountCard} from "./work-card.js";
import {mountChat} from "./work-chat.js";
import {mountNotifications} from "./work-notifications.js";

const $=id=>document.getElementById(id);
const basePath=new URL(".",import.meta.url).pathname;
const main=$("main"), modal=$("modal");
const choices={home:["attention","new","late","replies"],workspace:["all","active","files","unread","unassigned"],approvals:["new","waiting"],tasks:["tasks","late","replies","hold"],notifications:["sent","planned","review","paused"],analytics:["all"]};
let notifications;
const tabs=["overview","approvals","plan","comments","files"];
const ui={recent:[],showAll:false};
let card, chat, timer, inFlight, feedKey, feedTime=0, previousList, failed=false, busy=false;
const key=name=>"jarvis."+ui.state.sheetId+"."+name;
function read(name) {
  try {return localStorage.getItem(key(name));} catch {return null;}
}
function write(name,value) {
  try {localStorage.setItem(key(name),value);} catch { /* Storage can be disabled in a private window. */ }
}
function notify(message) {
  clearTimeout(timer);
  $("notice").textContent=message;
  timer=setTimeout(()=>$("notice").textContent="",4500);
}
function closeModal() {
  chat?.destroy();
  chat=null;
  if (modal.open) modal.close();
}
function dialog(heading,body,side=false) {
  closeModal();
  modal.className=side?"sheet side":"sheet";
  modal.innerHTML=`<div class="panelHead"><h2 id="sheetTitle">${esc(heading)}</h2>${btn("close",icon("x",20),"iconbtn",`aria-label="${t("Закрыть","Close")}"`)}</div><div class="pad">${body}</div>`;
  modal.showModal();
  modal.scrollTop=0;
  return modal.lastElementChild;
}
function search() {
  const label=t("Найти ECN, материал или клиента","Find an ECN, item or customer");
  dialog(t("Поиск","Search"),`<input type="search" id="query" class="wide" autofocus placeholder="${label}" aria-label="${label}"><div id="results" class="mt"></div>`);
  const input=$("query");
  const show=()=>$("results").innerHTML=searchResults(ui.state,input.value);
  input.addEventListener("input",show);
  input.addEventListener("keydown",e=>{
    if (e.key!=="Enter" || e.isComposing) return;
    e.preventDefault();
    $("results").querySelector("button")?.click();
  });
  show();
  input.focus();
}
function syncStatus(s) {
  if (failed) return t("Нет связи","Offline");
  if (s.monitor.error || s.numbering?.error) return t("Ошибка проверки","Sync error");
  if (!s.tokenConfigured) return t("Нужен токен","Token required");
  if (s.paused) return t("Пауза","Paused");
  if (s.monitor.manualOnly && !s.monitor.running) return manualMode.label;
  return s.monitor.running?t("Обновление…","Syncing…"):t("Агент активен","Agent online");
}
function health() {
  const s=ui.state;
  const locked=!s.tokenConfigured||busy;
  const manual=s.monitor.manualOnly;
  const pending=s.counts?.unavailableCommentAttachments;
  dialog(t("Синхронизация","Synchronization"),`<div class="stack" id="sync-details" data-manual="${!!manual}" data-running="${!!s.monitor.running}">
    <strong>${syncStatus(s)}</strong><p>${t("Последняя проверка","Last sync")} · ${dateText(s.lastSyncAt,true)}</p>
    ${manual ? `<p>${manualMode.hours}</p>
      <p>${t("Можно отправлять комментарии, согласовывать ECN и запускать анализ вручную.",
        "You can post comments, send ECNs for approval and run analysis manually.")}</p><p class="sub">${manualMode.hint}</p>` :
      `<p>${t("Автонумерация","Auto-numbering")} · ${s.numbering?.enabled?t("включена","on"):t("выключена","off")}<br>
      ${t("Интервал","Interval")} · ${Number(s.pollSeconds)} ${t("с","s")}</p>`}
    ${pending?`<p>${t("Вложения без доступного комментария","Files awaiting comment association")} · ${Number(pending)}</p>`:""}
    ${!manual && s.numbering?.enabled?`<p>${t("При проверке агент присваивает номера новым ECN со статусом Initial Review.","Checking the sheet assigns missing ECN numbers to new Initial Review rows.")}</p>`:""}
    <div class="row wrap">
    ${manual && !s.paused?"":btn("control:"+(s.paused?"resume":"pause"),s.paused?t("Снять паузу","Resume"):t("Пауза","Pause"),"button",locked?"disabled":"")}
    ${btn(manual?"control:refresh":"control:sync",icon("rotate",15)+(manual?manualMode.sync:t("Проверить сейчас","Check now")),"button primary",locked||s.monitor.running?"disabled":"")}</div>
    ${btn("events",t("Открыть журнал","View event log"),"link")}</div>`);
}
async function control(cmd) {
  if (busy || !["pause","resume","sync","refresh"].includes(cmd)) return;
  if (ui.state.monitor.manualOnly && cmd!=="refresh" && !(cmd==="resume" && ui.state.paused)) return health();
  busy=true;
  closeModal();
  try {
    const res=await fetch(cmd==="refresh"?"/api/sync?readOnly=1":"/api/"+cmd,{method:"POST",headers:{"X-ECN-UI":"1"},signal:AbortSignal.timeout(15000)});
    if (!res.ok) throw new Error();
    await refresh(true);
    if (cmd==="sync" || cmd==="refresh") setTimeout(()=>refresh(false),4000);
  } catch {notify(t("Не удалось выполнить команду. Проверь соединение.","Could not process the command. Check the connection."));}
  finally {busy=false;}
}

function chrome() {
  const {state:s,feed}=ui;
  $("rail").innerHTML=rail(ui);
  const label=syncStatus(s);
  const bad=failed || s.monitor.error || s.numbering?.error || !s.tokenConfigured;
  const manual=s.monitor.manualOnly;
  $("health").innerHTML=icon(bad?"alert":s.paused||manual?"clock":"activity",15)+label;
  $("health").classList.toggle("bad",!!bad);
  $("health").classList.toggle("manual",!!manual);
  $("health").title=manual ? [label,manualMode.hours,t("Последняя проверка","Last sync")+" · "+dateText(s.lastSyncAt,true)].join("\n") : label;
  const details=$("sync-details");
  if (modal.open && details && (details.dataset.manual!==String(!!manual) ||
    details.dataset.running!==String(!!s.monitor.running))) health();
  const hasEvents=s.events?.length && String(s.events[0].id)!==read("lastEvent");
  $("bell").innerHTML=btn(s.followupsEnabled?"nav:notifications":"events",icon("bell",20),"iconbtn"+(hasEvents?" bell":""),`aria-label="${t("Уведомления","Notifications")}"`);
  const unavailable={queue:t("согласования","approvals"),approvals:t("контроль согласований","approval monitor"),
    execution:t("исполнение","implementation"),guidance:t("планы ECN","ECN plans"),proactive:t("помощник","assistant")};
  const messages=[s.monitor.error,s.numbering?.error];
  if (bad && s.lastSyncAt) messages.push(t("Сохранённый снимок","Saved snapshot")+" · "+dateText(s.lastSyncAt,true));
  if (!s.tokenConfigured) messages.push(t("Проверь SMARTSHEET_API_TOKEN в .env.","Check SMARTSHEET_API_TOKEN in .env."));
  if (feed.unavailable.length) messages.push(t("Часть данных недоступна","Some data unavailable")+" · "+feed.unavailable.map(k=>unavailable[k]).join(", "));
  if (failed) messages.push(t("Не удалось обновить данные.","Could not refresh data."));
  const warnings=[...new Set(messages.filter(Boolean))];
  $("sync-errors").hidden=!warnings.length;
  $("sync-errors").innerHTML=warnings.map(esc).join(" · ")+" "+btn("retry",t("Повторить","Retry"),"link");
}

function list() {
  if (ui.page==="notifications") {
    previousList=null;
    if (notifications) notifications.update();
    else notifications=mountNotifications(main,ui,{notify,select:filter=>go({...ui,filter},true)});
    return;
  }
  const html=renderList(ui);
  if (previousList===html) return;
  const pane=main.querySelector(".scroll,.board");
  main.innerHTML=previousList=html;
  const next=main.querySelector(".scroll,.board");
  if (pane && next && pane.className===next.className) next.scrollLeft=pane.scrollLeft;
}
function route() {
  const q=new URLSearchParams(location.search);
  const view=q.get("view");
  const page=location.pathname===basePath+"approvals" ? "approvals" : Object.hasOwn(choices,view)?view:"home";
  const filter=q.get("filter")||"";
  const valid=choices[page].includes(filter) || page==="workspace" && filter.startsWith("status:") && statuses(ui.state.rows).includes(filter.slice(7));
  const tab=q.get("tab"),id=q.get("row");
  return {page,filter:valid?filter:choices[page][0],board:q.get("mode")==="board",
    sort:["old","status","sheet"].includes(q.get("sort"))?q.get("sort"):"recent",
    id:/^[1-9]\d{0,15}$/.test(id)?id:null,
    tab:tabs.includes(tab)?tab:tab==="attachments"?"files":page==="approvals"?"approvals":"comments"};
}
function renderRoute() {
  const next=route();
  if (notifications && (next.page!=="notifications" || next.id)) {
    notifications.destroy();
    notifications=null;
  }
  if (card && card.id!==next.id) {
    card.destroy();
    card=null;
  }
  closeModal();
  $("rail").classList.remove("open");
  Object.assign(ui,next);
  if (ui.id && ui.feed.byId.has(ui.id)) {
    ui.recent=[ui.id,...ui.recent.filter(id=>id!==ui.id)].slice(0,3);
    write("recent",ui.recent.join(","));
  }
  chrome();
  document.title=(ui.feed.byId.get(ui.id)?.row.ecnNumber || title()[ui.page])+" · JARVIS";
  if (ui.id) {
    previousList=null;
    if (card) card.switchTab();
    else card=mountCard(main,ui,{refresh:()=>refresh(true),notify});
  } else list();
}
function urlFor({page,filter,board,sort,id,tab}) {
  const q=new URLSearchParams();
  if (!["home","approvals"].includes(page)) q.set("view",page);
  if (filter && filter!==choices[page][0]) q.set("filter",filter);
  if (page==="workspace" && board) q.set("mode","board");
  if (page==="workspace" && sort && sort!=="recent") q.set("sort",sort);
  if (id) {q.set("row",id);q.set("tab",tab);}
  return basePath+(page==="approvals"?"approvals":"")+(q.size?"?"+q:"");
}
function go(next,replace=false) {
  if (card && next.id!==card.id && !card.canLeave()) return;
  const url=urlFor(next);
  if (ui.page!==next.page || ui.filter!==next.filter) ui.showAll=false;
  if (!replace && !ui.id) history.replaceState({y:window.scrollY},"");
  if (url!==location.pathname+location.search) history[replace?"replaceState":"pushState"](replace?history.state:{},"",url);
  renderRoute();
  window.scrollTo(0,0);
}
function back() {
  if (history.state?.fromList) history.back();
  else go({...ui,id:null},true);
}
history.scrollRestoration="manual";
window.addEventListener("beforeunload",event=>{
  if (!switchingLanguage && card?.hasDraft()) {
    event.preventDefault();
    event.returnValue=true;
  }
});
window.addEventListener("popstate",()=>{
  if (!ui.state) return;
  if (card && route().id!==card.id && !card.canLeave()) {
    history.pushState({fromList:true},"",urlFor(ui));
    return;
  }
  renderRoute();
  window.scrollTo(0,history.state?.y||0);
});
function click(event) {
  const target=event.target.closest("[data-do]");
  if (!$("rail").contains(event.target)) $("rail").classList.remove("open");
  if (!target || event.target.closest("a")) return;
  const [cmd,arg,tab]=target.dataset.do.split(":");
  if (cmd==="retry") return void refresh(true);
  if (!ui.state) return;
  $("rail").classList.remove("open");
  switch(cmd) {
    case "menu": $("rail").classList.add("open");break;
    case "close": closeModal();break;
    case "settings": dialog(t("Настройки","Settings"),settings(ui.state),true);break;
    case "events":
      dialog(t("События","Activity"),events(ui.state,true),true);
      write("lastEvent",String(ui.state.events?.[0]?.id||""));
      $("bell").querySelector("button").classList.remove("bell");
      break;
    case "health": health();break;
    case "control": void control(arg);break;
    case "search": search();break;
    case "fields": dialog(t("Все поля ECN","All ECN fields"),card.fields());break;
    case "assist":
      if (ui.state.chatEnabled) chat=mountChat(dialog("JARVIS Chat","",true),ui.id);
      break;
    case "nav":
      if (arg==="notifications") write("lastEvent",String(ui.state.events?.[0]?.id||""));
      go({page:arg});break;
    case "queue": go({page:["new","waiting"].includes(arg)?"approvals":"tasks",filter:arg});break;
    case "open": {
      const fromList=!ui.id;
      go({...ui,id:arg,tab});
      if (fromList && ui.id===arg) history.replaceState({fromList:true},"");
      break;
    }
    case "tab": go({...ui,tab:arg},true);break;
    case "focusQuestion": {
      go({...ui,tab:"plan"},true);
      const input=Array.from(main.querySelectorAll("#plan select[data-question]")).find(s=>s.dataset.question===arg);
      if (input) {
        for (let node=input.parentElement;node && node!==main;node=node.parentElement)
          if (node.tagName==="DETAILS") node.open=true;
        input.focus({preventScroll:true});
        input.scrollIntoView({block:"center"});
      }
      break;
    }
    case "back": back();break;
    case "showAll": ui.showAll=!ui.showAll;list();break;
    case "status": go({page:"workspace",filter:"status:"+statuses(ui.state.rows)[arg]});break;
    case "view": go({...ui,board:arg==="board"},true);break;
    case "submit": card?.submit();break;
    case "intake": void card?.analyze();break;
    case "reloadApprovers": card?.reloadApprovers();break;
  }
}
document.addEventListener("click",click);
document.addEventListener("change",event=>{
  if (["filter","homeFilter","sort"].includes(event.target.id)) go({...ui,[event.target.id==="sort"?"sort":"filter"]:event.target.value},true);
});
modal.addEventListener("cancel",()=>{chat?.destroy();chat=null;});
document.addEventListener("keydown",event=>{
  if (event.key==="Escape") $("rail").classList.remove("open");
  if ((event.ctrlKey||event.metaKey) && event.code==="KeyK" && ui.state && !document.querySelector("dialog[open]")) {
    event.preventDefault();
    search();
  }
});

// Keep this optional request independent of the main workspace and its health indicator.
let agentRevision=0;
async function loadFollowupSummary({followupAgentMode:mode,lastSyncAt}) {
  const revision=++agentRevision;
  if (!["shadow","auto"].includes(mode)) {
    ui.followupAgent=undefined;
    return;
  }
  if (ui.followupAgent?.lastSyncAt!==lastSyncAt || ui.followupAgent?.mode!==mode) ui.followupAgent=undefined;
  let snapshot=null;
  try {
    const response=await fetch("/api/followup-agent?summary=1",{cache:"no-store",signal:AbortSignal.timeout(12000)});
    const data=response.ok && await response.json();
    if (data.mode===mode && data.summary && (!lastSyncAt || data.lastSyncAt===lastSyncAt)) snapshot=data;
  } catch { /* The rest of the workspace can still be used. */ }
  if (revision!==agentRevision) return;
  ui.followupAgent=snapshot;
  if (ui.page==="home" && !ui.id) list();
}

async function load(force) {
  try {
    const res=await fetch("/api/state",{cache:"no-store",signal:AbortSignal.timeout(16000)});
    if (!res.ok) throw new Error();
    const state=await res.json();
    const first=!ui.state;
    const marker=JSON.stringify([state.lastSyncAt,state.learningStamp,state.guidanceQueueStamp,state.proactive,state.events?.[0]?.id,state.paused,state.monitor.error,state.monitor.manualOnly,state.followupAgentMode]);
    const need=first || force || failed || feedKey!==marker || Date.now()-feedTime>60000;
    if (need) {
      ui.feed=await loadFeed(state);
      feedTime=Date.now();
      feedKey=ui.feed.unavailable.length?null:marker;
    }
    ui.state=state;
    if (need) void loadFollowupSummary(state);
    failed=false;
    if (first) {
      ui.recent=(read("recent")||"").split(",").filter(Boolean);
      renderRoute();
    } else {
      chrome();
      if (card) await card.update(force);
      else if (need || notifications) list();
    }
  } catch (e) {
    failed=true;
    if (ui.state) chrome();
    else main.innerHTML=`<div class="panel stack pad"><p>${t("Нет связи с агентом. Проверь подключение к базе данных.","Could not connect to the agent. Check the database connection.")}</p>${btn("retry",t("Повторить","Retry"),"button")}</div>`;
  }
}
async function refresh(force=false) {
  if (inFlight) {
    if (!force) return inFlight;
    await inFlight;
    if (inFlight) return inFlight;
  }
  inFlight=load(force).finally(()=>{inFlight=null;});
  return inFlight;
}
$("tools").innerHTML=btn("menu",icon("menu",22),"iconbtn mobile",'aria-label="Menu"')+
  btn("search",icon("search")+`<span class="ellipsis">${t("Найти ECN, материал или клиента","Find an ECN, item or customer")}</span><kbd>Ctrl K</kbd>`,"search");
void refresh();
setInterval(()=>{if (!document.hidden) void refresh();},12000);
document.addEventListener("visibilitychange",()=>{if (!document.hidden) void refresh();});
