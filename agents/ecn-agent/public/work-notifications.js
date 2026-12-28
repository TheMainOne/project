import {t,locale} from "./i18n.js";
import {esc,btn,badge,av} from "./work-layout.js";
import {icon} from "./work-icons.js";

const zones={timeZone:"America/New_York"};
const dayFormat=new Intl.DateTimeFormat("en-CA",{...zones,year:"numeric",month:"2-digit",day:"2-digit"});
const dateFormat=new Intl.DateTimeFormat(locale,{...zones,year:"numeric",month:"short",day:"numeric"});
const timeFormat=new Intl.DateTimeFormat(locale,{...zones,hour:"2-digit",minute:"2-digit",hourCycle:"h23"});
const exactTime=new Intl.DateTimeFormat(locale,{...zones,hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"});
const day=at=>Number.isFinite(Date.parse(at)) ? dayFormat.format(new Date(at)) : "";
const date=at=>day(at) ? dateFormat.format(new Date(at)) : "—";
const time=(at,full=false)=>day(at) ? (full?exactTime:timeFormat).format(new Date(at)) : "—";
const stamp=at=>day(at) ? date(at)+" · "+time(at,true) : "—";
const address=item=>item.recipients?.join(", ") || item.department || t("Адресат недоступен","Recipient unavailable");
const category={weekly:t("Еженедельное","Weekly"),followup:t("Разовое","One-time"),approval:t("Согласование","Approval")};
const sections={
  sent:[t("Отправлено","Sent"),"send","green"],
  planned:[t("Запланировано","Scheduled"),"calendar","blue"],
  review:[t("Нужно проверить","Needs review"),"alert","orange"],
  paused:[t("На паузе","Paused"),"pause","purple"],
};
const issue={
  pending:t("Ожидаем подтверждения Smartsheet","Awaiting confirmation from Smartsheet"),
  rejected:t("Отправка отклонена","Delivery rejected"),
  uncertain:t("Отправка не подтверждена","Delivery unconfirmed"),
  manual:t("Нужно подтверждение","Confirmation required"),
};
const sourceKey=item=>[item.rowId,item.discussionId,item.sourceId].join("/");
const shortTitle=item=>item.ecn ? "ECN "+item.ecn : t("Строка ","Row ")+item.rowId;
const actions=(key,label,cls="button",attrs="")=>`<button type="button" data-nc="${esc(key)}" class="${cls}" ${attrs}>${label}</button>`;
const iconButton=(key,name,label)=>actions(key,icon(name,17),"iconbtn",`title="${esc(label)}" aria-label="${esc(label)}"`);
const safeRow=item=>/^[1-9]\d{0,15}$/.test(item.rowId);
const reviewLink=item=>{
  const approval=item.kind==="approval";
  const path=approval?"/jarvis/approval-monitor":"/followups"+(safeRow(item)?"?row="+encodeURIComponent(item.rowId):"");
  const label=approval?t("Контроль согласований","Approval monitor"):t("Проверить Follow-up","Review follow-up");
  return `<a class="button" href="${path}">${label} ${icon("external",14)}</a>`;
};

export function notificationGroups(data) {
  const groups={sent:[],planned:[],review:[],paused:[]};
  const bySource=new Map();
  for (const entry of data.weekly?.entries || []) {
    const section=!entry.enabled ? "paused" : !entry.eligible || entry.warning || !entry.due ? "review" :
      data.weekly.paused ? "paused" : "planned";
    const item={...entry,section,key:"w/"+sourceKey(entry),kind:"weekly",queue:true,
      text:entry.draft,at:section==="planned"?entry.due:null};
    groups[section].push(item);
    bySource.set(sourceKey(entry),item);
  }
  const receipts=new Set(),resolved=new Set();
  const newest=(a,b)=>(b.at||"").localeCompare(a.at||"");
  for (const record of [...(data.history || [])].sort(newest)) {
    const sent=record.status==="sent";
    const section=sent?"sent":"review";
    const key=record.sourceId && sourceKey(record);
    const request=key && bySource.get(key);
    receipts.add(record.id);
    // A confirmed retry for this exact request resolves older rejections only.
    if (key && sent) resolved.add(key);
    if (key && record.status==="rejected" && resolved.has(key)) continue;
    // Keep each real receipt, even after the question has left the active queue.
    const item={...record,section,key:"r/"+record.id,receipt:true,request:request||null};
    if (!sent && request && request.section==="review") {
      // Keep the current hold actionable without counting the same issue twice.
      request.attempt??=record;
      continue;
    }
    groups[section].push(item);
  }
  for (const manual of data.manual || []) {
    const request=bySource.get(sourceKey(manual));
    if (request) request.hasManual=true;
    if (receipts.has(manual.operationId) || request) continue;
    groups.review.push({...manual,section:"review",key:"m/"+manual.operationId,kind:"followup",
      status:manual.blocked||"manual",warning:manual.previousError,text:manual.draft,manual:true});
  }
  groups.planned.sort((a,b)=>a.due.localeCompare(b.due));
  const rank=x=>x.receipt||x.attempt?0:x.manual?1:x.choices?.length?2:3;
  groups.review.sort((a,b)=>rank(a)-rank(b)||(b.ecn||"").localeCompare(a.ecn||""));
  return groups;
}

export function filterNotifications(items,{query="",kind="",period=""},now=new Date()) {
  const words=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const today=Date.parse(dayFormat.format(now));
  return items.filter(item=>{
    if (kind && item.kind!==kind) return false;
    if (period) {
      const delta=(today-Date.parse(day(item.at)))/86400000;
      if (!(delta>=0 && delta<Number(period))) return false;
    }
    const haystack=[item.ecn,shortTitle(item),address(item),item.department,item.text,item.original,item.warning,
      item.error,category[item.kind],day(item.at),stamp(item.at)].join(" ").toLowerCase();
    return words.every(word=>haystack.includes(word));
  });
}

function statusLabel(item) {
  if (item.section==="review" && issue[item.status]) return issue[item.status];
  return sections[item.section][0];
}

export function notificationCsv(items) {
  const quote=value=>{
    const text=String(value??"");
    const safe=/^\s*[=+@-]|^[\t\r\n]/.test(text) ? "'"+text : text;
    return '"'+safe.replaceAll('"','""')+'"';
  };
  const headers=["ECN",t("Статус","Status"),t("Тип","Type"),t("Дата и время (Нью-Йорк)","Date and time (New York)"),
    t("Получатели","Recipients"),t("Текст","Message"),"Comment/Updates",t("Примечание","Notes")];
  const rows=items.map(item=>[item.ecn,statusLabel(item),category[item.kind],day(item.at)?day(item.at)+" "+time(item.at,true):"",
    address(item),item.text,item.dateLogged===true?t("Дата записана","Date logged"):item.dateLogged===false?t("Проверить дату","Check date"):"",
    item.error||item.warning||item.attempt?.error]);
  return "\uFEFF"+[headers,...rows].map(row=>row.map(quote).join(",")).join("\r\n");
}

function stats(groups,filter) {
  return Object.entries(sections).map(([key,[label,name,color]])=>
    actions("tab:"+key,`<span class="type ${color}">${icon(name,21)}</span><span class="notify-metric"><b>${groups[key].length}</b>${label}</span>`,
      "notify-tab",`aria-pressed="${key===filter}"`)).join("");
}
function receiptList(items,pick) {
  let group="";
  return items.map((item,i)=>{
    const current=day(item.at);
    const heading=current && current!==group ?
      `<div class="notify-day">${current===dayFormat.format(new Date())?t("Сегодня · ","Today · "):""}${date(item.at)}</div>`:"";
    group=current;
    const note=item.receipt && item.status!=="sent" ? statusLabel(item) :
      item.section==="review" ? item.warning||statusLabel(item) : item.original||item.text||item.department||category[item.kind];
    const right=item.at ? time(item.at) : item.choices?.length ? t("Привязать","Match") : "";
    return heading+actions("pick:"+i,`${av(address(item))}<span class="notify-snippet">
      <span class="between"><b class="ellipsis">${esc(shortTitle(item))}</b><span>${right}</span></span>
      <span class="ellipsis">${esc(address(item))}</span><span class="ellipsis">${esc(note)}</span>
      </span>${icon("chevronRight",16)}`,"notify-item",`aria-pressed="${item.key===pick}"`);
  }).join("");
}
function infoLine(name,label,body,color="") {
  return `<div class="notify-line ${color}">${icon(name,16)}<span>${label}</span><strong>${body}</strong></div>`;
}
function assignment(item) {
  const options=item.choices||[];
  const linked=options.find(opt=>opt.id===item.linked);
  if (item.linked) return `<div class="notify-bind"><strong>Comment/Updates</strong>
    <p>${esc(linked?.label||t("Проверь привязанную запись.","Check the linked entry."))}</p>
    ${actions("unlink",t("Отвязать запись","Unlink entry"),"link")}</div>`;
  if (!options.length) return "";
  return `<div class="notify-bind"><strong>${t("Выбери запись в Comment/Updates","Match the Comment/Updates entry")}</strong>
    <select data-field="choice" aria-label="Comment/Updates"><option value="">${t("Выбери исходную запись","Choose the original entry")}</option>
    ${options.map((o,i)=>`<option value="${i}">${esc(o.label)}</option>`).join("")}</select>
    <p data-field="preview" hidden></p>${actions("link",t("Привязать запись","Link entry"),"button primary","disabled")}</div>`;
}

function details(item,ui) {
  const sent=item.section==="sent", queue=item.queue, original=item.original || item.request?.original;
  const planned=item.section==="planned" ? item : item.request?.section==="planned"?item.request:null;
  const warning=item.error||item.attempt?.error||item.warning||item.request?.warning;
  const recipient=address(item);
  const thread=safeRow(item) && ui.state.rows.some(r=>r.id===item.rowId && (!item.ecn || r.ecnNumber===item.ecn));
  const lines=[];
  if (item.receipt) lines.push(infoLine("clock",sent?t("Отправлено","Sent"):t("Попытка","Attempt"),stamp(item.at)));
  if (item.attempt) lines.push(infoLine("alert",issue[item.attempt.status],stamp(item.attempt.at),"orange"));
  if (sent && item.kind==="weekly") {
    const ok=item.dateLogged===true;
    lines.push(infoLine(ok?"circleCheck":"info","Comment/Updates",ok?t("Дата добавлена","Date logged"):
      item.dateLogged===false?t("Проверь дату","Check date"):t("Нет подтверждения","Not verified"),ok?"green":"orange"));
  }
  if (queue && item.lastSent) lines.push(infoLine("clock",t("Последняя отправка","Last sent"),stamp(item.lastSent)));
  if (planned) lines.push(infoLine("calendar",t("Следующая отправка","Next send"),stamp(planned.due),"blue"));
  if (item.manual) lines.push(infoLine("clock",t("Срок","Due"),stamp(item.due)));
  const stateColor=item.receipt && !sent?"red":sections[item.section][2];
  const message=item.receipt ? sent?t("Отправленное сообщение","Sent message"):t("Сообщение","Message") :
    t("Текст напоминания","Reminder preview");
  return `<div class="notify-detail-head">
      ${actions("back",icon("arrowLeft",17)+t("К списку","Back to list"),"link notify-back")}
      <div class="between wrap"><h2>${esc(shortTitle(item))}</h2>${badge(statusLabel(item),stateColor)}</div>
      <p>${category[item.kind]}${item.kind!=="approval"?t(" напоминание"," reminder"):""}${item.department?" · "+esc(item.department):""} · Smartsheet</p>
    </div>
    <div class="notify-content">
      <div class="row">${av(recipient)}<div class="grow"><p class="small">${t("Получатель","To")}</p><strong>${esc(recipient)}</strong></div></div>
      ${warning?`<div class="notify-warning">${icon("alert",17)}<span>${esc(warning)}</span></div>`:""}
      ${original?`<div><p class="notify-label">${t("Исходный запрос","Original request")}</p><p class="notify-copy">${esc(original)}</p></div>`:""}
      <div class="notify-message"><div class="between"><strong>${message}</strong>${item.text?iconButton("copy","copy",t("Скопировать текст","Copy message")):""}</div>
        <p class="notify-copy">${esc(item.text||t("Текст недоступен в текущем снимке.","Message unavailable in the current snapshot."))}</p>
      </div>
      ${lines.length?`<div class="notify-lines">${lines.join("")}</div>`:""}
      ${queue?assignment(item):""}
      <div class="row wrap">
        ${thread?btn("open:"+item.rowId+":comments",icon("comment",16)+t("Открыть обсуждение","Open conversation"),"button primary"):""}
        ${queue&&(item.enabled||item.eligible)?actions("toggle",item.enabled?icon("pause",15)+t("Приостановить","Pause"):icon("rotate",15)+t("Возобновить","Resume"),"button"):""}
        ${item.hasManual||item.attempt||(!sent && !queue)?reviewLink(item):""}
        ${sent&&item.request?actions("request",t("К запросу","View request")+icon("arrowRight",15),"link"):""}
      </div>
    </div>`;
}

function schedule(data,ui) {
  const weekly=data.weekly, enabled=weekly?.mode==="all" && !weekly.paused;
  const mode=enabled?t("Активно","Active"):weekly?.paused?t("На паузе","Paused"):t("Выключено","Off");
  return `<div class="panel notify-schedule"><div class="between wrap">
    <strong>${icon("clock",16)} ${t("Еженедельная отправка","Weekly schedule")}</strong>${badge(mode,enabled?"green":"gray")}</div>
    <p>${esc(weekly?.summary||t("Автоматические напоминания отключены.","Automatic reminders are off."))}</p>
    <div class="between wrap">${ui.state.controlEnabled?`<a href="/jarvis/control" class="link">${icon("settings",14)}${t("Настройки","Settings")}</a>`:""}
    <a href="/followups" class="link">${t("Сверка переписки","Review conversations")} ${icon("arrowRight",14)}</a></div>
  </div>`;
}

function download(items) {
  const url=URL.createObjectURL(new Blob([notificationCsv(items)],{type:"text/csv;charset=utf-8"}));
  const a=document.createElement("a");
  a.href=url;
  a.download="JARVIS-notifications-"+dayFormat.format(new Date())+".csv";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function frame() {
  const search=t("Найти ECN, адресата или текст","Search ECN, recipient or text");
  return `<section class="notifications">
    <div class="heading"><div><h1>${t("Уведомления","Notifications")}</h1>
      <p>${t("Напоминания по ECN в Smartsheet","ECN reminders in Smartsheet")} <span>·</span> ${t("Время Нью-Йорка","New York time")}</p>
    </div><div class="row wrap">
      ${btn("events",icon("activity",16)+t("Журнал работы","Activity log"),"button")}
      ${actions("refresh",icon("rotate",16)+t("Обновить","Refresh"))}
    </div></div>
    <div class="notify-error" role="alert" hidden></div>
    <div class="notify-tabs" aria-label="${t("Отбор по статусу","Filter by status")}"></div>
    <div class="notify-body">
      <div class="notify-inbox">
        <div class="panel">
          <div class="notify-tools">
            <label>${icon("search",17)}<input type="search" data-field="query" placeholder="${search}" aria-label="${search}"></label>
            ${actions("filters",icon("filter",15)+t("Фильтр","Filter"),"button",'aria-expanded="false"')}
            ${iconButton("export","download",t("Скачать список CSV","Download list as CSV"))}
          </div>
          <div class="notify-filters" hidden>
            <select data-field="kind" aria-label="${t("Тип напоминания","Reminder type")}">
              <option value="">${t("Все типы","All types")}</option>
              ${Object.entries(category).map(([value,label])=>`<option value="${value}">${label}</option>`).join("")}
            </select>
            <select data-field="period" aria-label="${t("За период","Time period")}">
              <option value="">${t("Всё время","All time")}</option>
              <option value="1">${t("Сегодня","Today")}</option>
              <option value="7">${t("За 7 дней","Past 7 days")}</option>
              <option value="30">${t("За 30 дней","Past 30 days")}</option>
            </select>
            ${actions("clear",t("Сбросить","Clear"),"link")}
          </div>
          <div class="notify-count" aria-live="polite"></div>
          <div class="notify-list"><p class="pad" aria-busy="true">${t("Загружаю напоминания…","Loading reminders…")}</p></div>
        </div>
        <div class="notify-side"></div>
      </div>
      <section class="panel notify-detail" tabindex="-1" hidden></section>
    </div>
    <div class="notify-footer"></div>
  </section>`;
}

export function mountNotifications(main,ui,{select,notify}) {
  main.innerHTML=frame();
  const root=main.querySelector(".notifications");
  const get=selector=>root.querySelector(selector);
  const field=name=>get('[data-field="'+name+'"]');
  const control=name=>get('[data-nc="'+name+'"]');
  const panel=get(".notify-detail"),list=get(".notify-list"),filters=get(".notify-filters"),err=get(".notify-error");
  const lifetime=new AbortController();
  const view=ui.notificationView??={query:"",kind:"",period:"",selection:{},scroll:{}};
  const empty={
    sent:t("Пока нет подтверждённых отправок.","No confirmed deliveries yet."),
    planned:t("Нет запланированных напоминаний.","No scheduled reminders."),
    review:t("Нет напоминаний, требующих проверки.","No reminders need review."),
    paused:t("Нет приостановленных напоминаний.","No reminders are paused."),
  };
  let data,groups,filtered=[],active,loading=false,saving=false,tab=ui.filter,choice=null,offline=false;
  let detailHtml="",reload=false;
  function changeFilters() {
    for (const name of ["query","kind","period"]) field(name).value=view[name];
    field("period").hidden=tab!=="sent";
    filters.hidden=!(view.kind||view.period);
    control("filters").setAttribute("aria-expanded",String(!filters.hidden));
  }
  function updateSelection() {
    const selected="pick:"+filtered.indexOf(active);
    for (const button of list.querySelectorAll(".notify-item"))
      button.setAttribute("aria-pressed",String(button.dataset.nc===selected));
    panel.hidden=!active;
    if (!active) {
      root.classList.remove("peek");
      panel.replaceChildren();
      detailHtml="";
      return;
    }
    const html=details(active,ui);
    if (panel.dataset.key!==active.key || panel.dataset.mark!==(active.version||"") || detailHtml!==html) {
      panel.innerHTML=html;
      detailHtml=html;
      panel.dataset.key=active.key;
      panel.dataset.mark=active.version||"";
      if (choice && active.version===choice.version && active.key===choice.key && field("choice")) {
        const index=active.choices?.findIndex(c=>c.id===choice.id);
        if (index>=0) {
          field("choice").value=String(index);
          choose();
        }
      }
    }
    const paused=data.weekly?.paused;
    if (control("toggle")) control("toggle").disabled=saving||offline||(!active.enabled && paused);
    if (control("unlink")) control("unlink").disabled=saving||offline;
    if (field("choice")) {
      field("choice").disabled=saving||offline||paused;
      choose();
    }
  }
  function render() {
    if (!data) return;
    const scroll=view.scroll[tab]||0;
    get(".notify-tabs").innerHTML=stats(groups,tab);
    const items=groups[tab];
    filtered=filterNotifications(items,{...view,period:tab==="sent"?view.period:""});
    const reduced=items.length!==filtered.length;
    active=filtered.find(x=>x.key===view.selection[tab])||filtered[0];
    if (active) view.selection[tab]=active.key;
    control("export").disabled=!filtered.length;
    control("filters").classList.toggle("used",Boolean(view.kind||view.period));
    get(".notify-count").textContent=sections[tab][0]+" · "+filtered.length+(reduced?" / "+items.length:"");
    list.innerHTML=receiptList(filtered,active?.key) || `<div class="notify-empty">${icon(reduced?"search":sections[tab][1],24)}<p>
      ${reduced?t("Ничего не найдено","No matches"):empty[tab]}</p>
      ${reduced?actions("clear",t("Сбросить фильтры","Clear filters"),"link"):""}</div>`;
    list.scrollTop=scroll;
    get(".notify-side").innerHTML=schedule(data,ui);
    const waiting=data.waiting?.length;
    get(".notify-footer").innerHTML=`<span>${t("Последняя проверка","Last sync")} · ${stamp(data.lastSyncAt)}</span>${waiting?
      `<a href="/followups">${t("ECN ожидают сверки","ECNs awaiting review")} · ${Number(waiting)} ${icon("arrowRight",13)}</a>`:""}`;
    updateSelection();
  }
  function choose() {
    const val=field("choice").value;
    const option=val!=="" && active.choices[Number(val)];
    choice=option ? {key:active.key,id:option.id,version:active.version} : null;
    field("preview").hidden=!option;
    field("preview").textContent=option?.label||"";
    control("link").disabled=!option || saving || offline || data.weekly.paused;
  }
  function warn(text) {
    err.hidden=!text;
    err.textContent=text||"";
  }
  async function load(force=false) {
    if (saving || lifetime.signal.aborted) return;
    if (loading) {reload||=force;return;}
    loading=true;
    control("refresh").disabled=true;
    try {
      const r=await fetch("/api/notifications",{cache:"no-store",signal:AbortSignal.any([lifetime.signal,AbortSignal.timeout(18000)])});
      if (!r.ok) throw Error();
      const next=await r.json();
      if (lifetime.signal.aborted || saving || reload) return;
      const changed=offline||force||JSON.stringify(data)!==JSON.stringify(next);
      offline=false;
      warn(next.error);
      if (changed) {
        data=next;
        groups=notificationGroups(data);
        render();
      }
    } catch {
      if (lifetime.signal.aborted) return;
      offline=true;
      warn(t("Не удалось обновить уведомления. Проверь соединение и повтори загрузку.","Notifications could not be refreshed. Check the connection and retry."));
      if (!data) list.innerHTML=`<div class="notify-empty">${actions("refresh",t("Повторить","Retry"))}</div>`;
      else updateSelection();
    } finally {
      loading=false;
      control("refresh").disabled=false;
      if (reload) {reload=false;void load(true);}
    }
  }
  async function save(action) {
    if (!active?.queue || saving || offline) return;
    const {rowId,sourceId,version}=active;
    const toggle=action==="toggle";
    const entry=action==="link" && active.choices?.find(o=>o.id===choice?.id);
    if (action==="link" && (!entry||choice.key!==active.key||choice.version!==version)) return;
    const prompt=toggle ? (active.enabled?t("Приостановить напоминания по этому запросу?","Pause reminders for this request?"):
      t("Возобновить автоматическую отправку по этому запросу?","Resume automatic reminders for this request?")) :
      entry?t("Связать запрос с записью в Comment/Updates?","Link this request to the Comment/Updates entry?"):
      t("Снять привязку к записи?","Remove the link to this entry?");
    const allow=toggle ? !active.enabled : active.enabled;
    if (!window.confirm([prompt,shortTitle(active)+" · "+address(active),active.original,entry?.label,
        allow && t("После проверки JARVIS сможет автоматически отправить напоминание по расписанию.","After checks, JARVIS can automatically send the scheduled reminder."),
        allow && active.draft,allow && data.weekly.summary].filter(Boolean).join("\n\n"))) return;
    saving=true;
    updateSelection();
    try {
      const r=await fetch(toggle?"/api/followups/weekly":"/api/followups/weekly-link",{
        method:"POST",headers:{"X-ECN-UI":"1","Content-Type":"application/json"},
        body:JSON.stringify({rowId,sourceId,version,...(toggle?{enabled:!active.enabled}:{choiceId:entry?.id||null})}),
        signal:AbortSignal.timeout(15000),
      });
      const result=await r.json();
      if (!r.ok) throw new Error(result.error);
      notify(t("Настройки запроса сохранены","Request settings saved"));
    } catch (error) {
      notify(error.message||t("Проверь состояние запроса.","Check the request status."));
    } finally {
      saving=false;
      await load(true);
    }
  }
  function reset() {
    Object.assign(view,{query:"",kind:"",period:""});
    view.scroll[tab]=0;
    changeFilters();
  }
  root.addEventListener("click",async event=>{
    const target=event.target.closest("[data-nc]");
    if (!target || saving) return;
    const [cmd,arg]=target.dataset.nc.split(":");
    if (cmd==="refresh") return load(true);
    if (!data) return;
    if (cmd==="tab" || cmd==="request") {
      const next=cmd==="tab"?arg:active.request.section;
      if (cmd==="request") view.selection[next]=active.request.key;
      if (next!==tab) select(next);
      if (cmd==="request") {
        root.classList.add("peek");
        if (matchMedia("(max-width:850px)").matches) panel.scrollIntoView({block:"start"});
        else list.querySelector('[aria-pressed="true"]')?.scrollIntoView({block:"nearest"});
      }
    } else if (cmd==="pick") {
      active=filtered[Number(arg)];
      view.selection[tab]=active.key;
      updateSelection();
      root.classList.add("peek");
      if (matchMedia("(max-width:850px)").matches) {panel.focus({preventScroll:true});panel.scrollIntoView({block:"start"});}
    } else if (cmd==="back") {
      root.classList.remove("peek");
      list.querySelector('[aria-pressed="true"]')?.focus();
    } else if (cmd==="filters") {
      filters.hidden=!filters.hidden;
      target.setAttribute("aria-expanded",String(!filters.hidden));
    } else if (cmd==="clear") {
      reset();render();
    } else if (cmd==="export") download(filtered);
    else if (cmd==="copy") {
      try {await navigator.clipboard.writeText(active.text);notify(t("Текст скопирован","Message copied"));}
      catch {notify(t("Выдели текст и скопируй вручную.","Select the text to copy it manually."));}
    } else if (["toggle","link","unlink"].includes(cmd)) await save(cmd);
  });
  field("query").addEventListener("input",()=>{
    view.query=field("query").value;view.scroll[tab]=0;render();
  });
  for (const name of ["kind","period"]) field(name).addEventListener("change",()=>{
    view[name]=field(name).value;view.scroll[tab]=0;render();
  });
  root.addEventListener("change",e=>{if (e.target===field("choice")) choose();});
  list.addEventListener("scroll",()=>{view.scroll[tab]=list.scrollTop;});
  changeFilters();
  void load();
  return {
    update(){
      if (tab!==ui.filter) {
        tab=ui.filter;
        root.classList.remove("peek");
        reset();
        render();
      } else void load();
    },
    destroy(){lifetime.abort();}
  };
}
