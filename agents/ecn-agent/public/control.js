import { t, locale, switchingLanguage, manualMode } from "./i18n.js";

const el=id=>document.getElementById(id);
const set=(id,value)=>{el(id).textContent=value;};
const node=(tag,text,cls)=>{
  const item=document.createElement(tag);
  if (text!==undefined) item.textContent=text;
  if (cls) item.className=cls;
  return item;
};
const datetime=new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"short"});
const when=stamp=>stamp && Number.isFinite(new Date(stamp).getTime()) ? datetime.format(new Date(stamp)) : "—";
const modes={
  shadow:t("Автоматически без отправки","Automatic dry run"),
  manual:t("Вручную","Manual"),auto:t("Автоматически","Automatic"),disabled:t("Отключено","Off"),
  confirm:t("С подтверждением","With confirmation"),advisory:t("Рекомендации","Advisory"),
  enabled:t("Включено","On"),local:t("Локально","Local only"),ai:t("С ИИ","With AI"),
  numbered:t("После нумерации","After numbering"),
};
const states={
  manual:manualMode.label,
  watching:t("Работает","Monitoring"),paused:t("Пауза","Paused"),syncing:t("Обновление","Syncing"),
  error:t("Ошибка","Sync error"),needs_token:t("Нужен токен","Token required"),stopped:t("Остановлен","Stopped"),
};
const mode=value=>value==null ? t("Из .env","Use .env") : modes[value] ?? String(value);
const state=value=>states[value] || value || "—";
function badge(value,tone) {
  const span=node("span",value,"badge");
  span.dataset.tone=tone;
  return span;
}
const paths={
  sync:"M4 6v6h6M5 10a8 8 0 1 1 1 7",
  daily:"M4 5h16v15H4zM4 10h16M8 3v4m8-4v4M8 14h2m4 0h2",
  monthly:"M4 20h16M6 16v-4m6 4V5m6 11V9",
  learning:"M12 5Q7 2 2 5v14q5-3 10 0 5-3 10 0V5q-5-3-10 0v14",
};
function icon(key) {
  const ns="http://www.w3.org/2000/svg";
  const svg=document.createElementNS(ns,"svg"),path=document.createElementNS(ns,"path");
  svg.setAttribute("viewBox","0 0 24 24");
  svg.setAttribute("aria-hidden","true");
  path.setAttribute("d",paths[key]);
  svg.append(path);
  return svg;
}

set("agents-title",t("Агенты","Agents"));
set("limits-title",t("Лимиты фоновых запросов ИИ","Background AI request limits"));
set("session-title",t("Токены OpenAI на этом устройстве","OpenAI tokens on this device"));
set("session-note",t(
  "С момента запуска агента. Учитываются ручные и фоновые запросы, для которых API вернул число токенов.",
  "Since the agent started. Includes manual and background requests with token counts returned by the API."
));
set("actions-title",t("Действия в Smartsheet","Smartsheet actions"));
set("limits-link",t("К лимитам ИИ ↓","AI limits ↓"));
set("actions-link",t("К действиям ↓","Actions ↓"));
set("devices-title",t("Устройства","Devices"));
set("errors-title",t("Последние ошибки","Recent errors"));
set("history-title",t("История настроек","Settings history"));
set("review-title",t("Проверить изменения","Review changes"));
set("reset",t("Вернуть всё к .env","Reset all to .env"));
set("discard",t("Отменить изменения","Discard edits"));
set("save",t("Проверить и сохранить","Review and save"));
set("confirm",t("Подтвердить изменения","Confirm changes"));

let data, busy=false, saving=false, stale=false, loadFailed=false;
const edits=new Map(), controls=new Map();
const globalScope=scope=>scope==="mongo" ?
  t("Настройки общие для устройств с этой MongoDB.","Settings are shared by devices connected to this MongoDB.") :
  t("Настройки действуют только на этом устройстве.","Settings apply only to this device.");
function metric(key,title,main,foot,tone) {
  const box=node("div",undefined,"metric");
  const label=node("div",undefined,"metric-title");
  label.append(icon(key),title);
  const value=node("div",main,"metric-value");
  if (tone) value.dataset.tone=tone;
  box.append(label,value,node("small",foot));
  return box;
}
function budget(d,key,title,unit) {
  const used=d.usage?.[key] ?? 0;
  const max=d.settings.find(s=>s.key===key+"Limit")?.value;
  const full=Number.isFinite(max) && used>=max;
  const footer=max===0 ? t("Фоновые запросы отключены","Background requests disabled") :
    full ? t("Лимит исчерпан","Limit reached") : unit;
  const item=metric(key,title,used,footer,full ? "warn" : "");
  item.querySelector(".metric-value").append(node("small"," / "+(max ?? "—")));
  const meter=node("progress",undefined,"meter");
  meter.setAttribute("aria-label",title);
  meter.max=max || 1;
  meter.value=max ? Math.min(used,max) : 0;
  meter.classList.toggle("full",full);
  item.lastElementChild.before(meter);
  return item;
}
function metrics(d) {
  const sync=d.paused ? "paused" : d.manualOnly && d.monitorState==="watching" ? "manual" : d.monitorState;
  const service=metric("sync","Smartsheet",state(sync),d.lastSyncAt ?
    t("Снимок · ","Snapshot · ")+when(d.lastSyncAt) : t("Нет снимка ECF","No ECF snapshot"),
    sync==="watching" ? "ok" : sync==="syncing" || sync==="manual" ? "" : "warn");
  if (d.manualOnly) service.title=manualMode.hours;
  const learn=d.learning || {};
  const card=metric("learning",t("Обучение","Learning"),
    d.learningEnabled ? (learn.proposals ?? 0)+" "+t("на проверке","for review") : mode("disabled"),
    d.learningEnabled ? t("Правил ","Rules ")+(learn.active ?? 0)+t(" · Примеров "," · Examples ")+(learn.corrections ?? 0) :
      t("Подсказки приостановлены","Guidance paused"));
  if (d.learningEnabled) {
    const link=node("a",t("Открыть обучение →","Open learning →"));
    link.href="/jarvis/learning";
    card.append(link);
  }
  el("metrics").replaceChildren(service,
    budget(d,"daily",t("ИИ за день","AI requests today"),t("Фоновые запросы · UTC","Background requests · UTC")),
    budget(d,"monthly",t("ИИ за месяц","AI requests this month"),d.aiConfigured ? d.model : t("Нет ключа OpenAI","No OpenAI key")),card);
}

function events(id,items,empty,format) {
  const list=el(id);
  const open=new Set(Array.from(list.querySelectorAll("details[open]"),d=>d.dataset.at));
  list.replaceChildren(...(items?.length ? items.map(item=>{
    const block=node("div",undefined,"event");
    format(block,item,open);
    return block;
  }) : [node("p",empty,"muted")]));
}
function activity(d) {
  const number=new Intl.NumberFormat(locale);
  events("tokens",d.sessionTokens || [],t("Данных о токенах пока нет.","No token counts reported yet."),(entry,item)=>{
    entry.append(node("strong",item.model),node("span",[
      t("Ответы","Responses")+" "+number.format(item.responses),
      t("Входящие","Input")+" "+number.format(item.input),
      t("Исходящие","Output")+" "+number.format(item.output)
    ].join(" · ")));
  });
  el("chat-link").hidden=!d.chatEnabled;
  el("proactive-link").hidden=!d.proactiveEnabled;
  el("learning-link").hidden=!d.learningEnabled;
  set("updated",t("Обновлено · ","Updated · ")+when(new Date()));
  events("devices",d.devices,t("Пока нет данных об устройствах.","No device reports yet."),(entry,item)=>{
    const title=node("div",undefined,"pair");
    title.append(node("strong",item.name || item.id),badge(item.online ? t("На связи","Online") :
      t("Нет связи","Offline"),item.online ? "ok" : ""));
    entry.append(title);
    if (item.current) entry.append(node("small",t("Это устройство","This device")));
    if (item.monitorState) entry.append(node("small","Smartsheet · "+state(item.current && d.manualOnly && item.monitorState==="watching" ? "manual" : item.monitorState)));
    if (item.lastSyncAt) entry.append(node("time",t("Снимок · ","Snapshot · ")+when(item.lastSyncAt)));
    entry.append(node("time",t("Последняя активность · ","Last seen · ")+when(item.lastSeenAt)));
  });
  events("errors",d.errors,t("Нет недавних ошибок.","No recent errors."),(entry,item)=>{
    entry.append(item.at ? node("time",when(item.at)) : node("small",t("Сейчас","Current")),node("p",item.message));
  });
  events("history",d.history,t("Изменений пока нет.","No changes yet."),(entry,item,open)=>{
    const detail=node("details"),list=node("ul");
    detail.dataset.at=item.at;
    detail.open=open.has(item.at);
    detail.append(node("summary",(item.device || "JARVIS")+" · "+when(item.at)));
    for (const change of item.changes) {
      const line=node("li");
      line.append(node("strong",change.label),node("span",mode(change.from)+" → "+mode(change.to)));
      list.append(line);
    }
    detail.append(list);
    entry.append(detail);
  });
  metrics(d);
}

function current(s) {return edits.has(s.key) ? edits.get(s.key) : s.override;}
function fieldState(s) {
  const {row,input,reset}=controls.get(s.key);
  row.classList.toggle("changed",edits.has(s.key));
  if (reset) reset.disabled=saving || current(s)===null;
  input.disabled=saving || (Boolean(s.locked) && (!s.options || current(s)===null));
}
function toolbar() {
  el("changes").hidden=!edits.size;
  el("changes").classList.toggle("is-stale",stale);
  set("dirty",stale ? t("Настройки изменены на другом устройстве. Обнови страницу.","Settings changed elsewhere. Refresh before editing.") :
    t("Изменений · ","Changes · ")+edits.size);
  el("unsaved").value=edits.size ? "dirty" : "";
  el("save").disabled=saving || busy || stale || loadFailed || !edits.size;
  el("discard").disabled=saving;
  el("refresh").disabled=saving || busy;
  el("reset").disabled=saving || stale || !data?.settings.some(s=>current(s)!==null);
}
function edit(s,value) {
  if (s.override===value) edits.delete(s.key);
  else edits.set(s.key,value);
  fieldState(s);
  toolbar();
}

function renderField(s) {
  const row=node("div",undefined,"setting");
  const description=node("div");
  const title=node("div",undefined,"pair"),label=node("label",s.label);
  const control=node("div",undefined,"control-wrap");
  const input=node(s.options ? "select" : "input");
  input.dataset.immediate="";
  input.name=s.key;
  input.id="setting-"+s.key;
  label.htmlFor=input.id;
  title.append(label);
  if (s.options) {
    const tone=s.value==="disabled" ? "" : ["auto","enabled","ai"].includes(s.value) ? "ok" : "blue";
    title.append(badge(mode(s.value),tone));
  }
  description.append(title);
  const help=node("div");
  help.id=input.id+"-help";
  input.setAttribute("aria-describedby",help.id);
  if (s.description) help.append(node("small",s.description));
  for (const text of new Set([s.note,s.locked])) if (text) help.append(node("small",text,"reason"));
  description.append(help);
  const env=".env · "+mode(s.defaultValue);
  let reset;
  if (s.options) {
    input.add(new Option(env,""));
    // A second laptop may allow a mode missing from this device's options.
    // Keep that shared selection visible, but never let the client request it.
    if (s.override!==null && !s.options.includes(s.override)) {
      const remote=new Option(t("Общее · ","Shared · ")+mode(s.override),s.override);
      remote.disabled=true;
      input.add(remote);
    }
    for (const value of s.options) {
      const option=new Option(mode(value),value);
      option.disabled=Boolean(s.locked) && s.override!==value;
      input.add(option);
    }
    input.value=current(s) ?? "";
    input.addEventListener("change",()=>edit(s,input.value || null));
    control.append(input);
  } else {
    const wrap=node("div",undefined,"limit-input");
    input.type="number";
    input.min=s.min;
    input.max=s.max;
    input.step=1;
    input.placeholder=String(s.defaultValue);
    input.value=current(s) ?? "";
    input.oninput=()=>edit(s,input.value==="" && !input.validity.badInput ? null : input.valueAsNumber);
    reset=node("button",t("Из .env","Use .env"),"small-button");
    reset.type="button";
    reset.setAttribute("aria-label",s.label+" · "+reset.textContent);
    reset.onclick=()=>{input.value="";edit(s,null);};
    wrap.append(input,reset);
    control.append(wrap,node("small",env+" · "+s.min+"–"+s.max));
  }
  row.append(description,control);
  controls.set(s.key,{row,input,reset});
  fieldState(s);
  return row;
}
function renderSettings() {
  const groups=new Map([["agents","agents"],["actions","actions"],["limits","limit-fields"]]);
  controls.clear();
  for (const [group,id] of groups) {
    const fields=data.settings.filter(s=>s.group===group);
    el(id).replaceChildren(...fields.map(renderField));
    if (group!=="agents") {
      el(id).closest("section").hidden=!fields.length;
      el(group+"-link").hidden=!fields.length;
    }
  }
  set("scope",globalScope(data.storage)+" "+t(
    "Метки показывают текущие режимы на этом устройстве. Выбери .env, чтобы использовать настройки каждого устройства.",
    "Badges show current modes on this device. Choose .env to use each device’s own settings."
  ));
  set("limit-note",t(
    "Счётчики учитывают только фоновые запросы JARVIS за день и месяц по UTC. Ноль останавливает эти запросы. Очисти поле, чтобы вернуть настройку из .env.",
    "Counts cover JARVIS background requests per UTC day and month. Zero stops these requests. Clear a field to use its .env setting."
  ));
  toolbar();
}

function reviewValue(s,choice) {
  if (choice!==null) return mode(choice);
  return ".env ("+mode(s.defaultValue)+")";
}
el("settings").onsubmit=event=>{
  event.preventDefault();
  if (busy || stale || saving || loadFailed || !edits.size) return;
  const changes=data.settings.filter(s=>edits.has(s.key));
  set("target",globalScope(data.storage)+" "+t(
    "Режим .env вернёт каждому устройству его собственные настройки.",
    "Choosing .env restores each device’s own settings."
  ));
  el("diff").replaceChildren(...changes.map(s=>{
    const change=node("li");
    change.append(node("strong",s.label),node("span",reviewValue(s,s.override)+" → "+reviewValue(s,current(s))));
    if (s.note) change.append(node("small",s.note));
    return change;
  }));
  set("impact",changes.some(s=>s.risk || s.group==="actions") ? t(
    "Эти настройки могут изменить автоматические действия или разрешения на запись. Проверь выбранные режимы перед подтверждением.",
    "These settings can change automation or write permissions. Review the selected modes before confirming."
  ) : "");
  el("review").showModal();
};
el("cancel").onclick=()=>el("review").close();
el("reset").onclick=()=>{
  for (const s of data.settings) {
    if (s.override===null) edits.delete(s.key);
    else edits.set(s.key,null);
  }
  renderSettings();
};
el("discard").onclick=()=>{
  if (stale) {void load(false,true);return;}
  edits.clear();
  renderSettings();
};

function status(message="",success=false) {
  set("status",message);
  el("status").classList.toggle("success",success);
}
function error(message="",focus=false) {
  set("error",message);
  if (focus) el("error").focus();
}
async function api(body) {
  let response,result;
  try {
    response=await fetch("/api/jarvis/control",{cache:"no-store",signal:AbortSignal.timeout(20000),
      ...(body && {method:"POST",body:JSON.stringify(body),headers:{"Content-Type":"application/json","X-ECN-UI":"1"}})});
    result=await response.json();
  } catch {
    throw new Error(t("Не удалось получить ответ от JARVIS. Проверь подключение и обнови панель.",
      "JARVIS did not respond. Check your connection and refresh the panel."));
  }
  if (!response.ok) throw Object.assign(new Error(result.error || t("Ошибка панели.","Control panel error.")),{status:response.status});
  return result;
}
function accept(next) {
  edits.clear();
  data=next;
  stale=loadFailed=false;
  renderSettings();
  activity(next);
  el("dashboard").hidden=false;
  error();
}

const conflict=t("Настройки изменились. Обнови панель и проверь новые режимы перед сохранением.",
  "Settings changed. Refresh the panel and review the latest modes before saving.");
async function load(background=false,discard=false) {
  if (busy || saving || el("review").open) return;
  if (!discard && !background && stale && edits.size) {
    if (!confirm(t("Обновить настройки и отменить несохранённые правки?",
      "Load current settings and discard your unsaved edits?"))) return;
    discard=true;
  }
  busy=true;
  if (discard) el("settings").inert=true;
  toolbar();
  if (!background) status(t("Обновляю панель…","Refreshing panel…"));
  try {
    const next=await api();
    if (discard || !data || !edits.size) {
      // A poll with no settings changes should not interrupt an open select.
      if (background && data && data.version===next.version &&
          JSON.stringify(data.settings)===JSON.stringify(next.settings)) {
        loadFailed=false;
        activity(next);
        error();
      } else accept(next);
    } else {
      // Keep the original version and edits together until the user reloads.
      loadFailed=false;
      stale=data.version!==next.version;
      activity(next);
      error(stale ? conflict : "");
    }
    status();
  } catch (err) {
    loadFailed=true;
    status();
    error(err.message,!background);
  } finally {
    busy=false;
    el("settings").inert=false;
    toolbar();
  }
}

el("confirm").onclick=async()=>{
  if (saving || busy || stale || !edits.size || !el("review").open) return;
  const body={version:data.version,changes:Object.fromEntries(edits),confirmed:true};
  saving=true;
  el("review").close();
  toolbar();
  for (const s of data.settings) fieldState(s);
  status(t("Сохраняю изменения…","Saving changes…"));
  error();
  try {
    const next=await api(body);
    accept(next);
    status(t("Настройки сохранены.","Settings saved."),true);
    el("status").scrollIntoView({block:"nearest"});
  } catch (err) {
    stale=err.status===409;
    loadFailed=!err.status || err.status>=500;
    status();
    error(stale ? conflict : err.message,true);
  } finally {
    saving=false;
    for (const s of data.settings) fieldState(s);
    toolbar();
  }
};
el("refresh").onclick=()=>void load();
window.addEventListener("beforeunload",event=>{
  if (!switchingLanguage && edits.size) {
    event.preventDefault();
    event.returnValue=true;
  }
});
document.addEventListener("visibilitychange",()=>{
  if (!document.hidden && !stale) void load(true);
});
setInterval(()=>{if (!document.hidden && !stale) void load(true);},30000);
void load();
