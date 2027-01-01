import { t, locale, calendarDate } from "./i18n.js";
import { esc, img } from "./work-layout.js";
import { icon, logo } from "./work-icons.js";

const endpoint = "/api/followup-agent";
const modes = {
  shadow: t("Наблюдение без отправки","Shadow · no sending"),
  auto: t("Автоматический режим","Automatic"),
  disabled: t("Выключен","Disabled"),
};
const states = {
  review: [t("Нужно решение","Needs a decision"),"orange"],
  watching: [t("Под наблюдением","Monitoring"),"indigo"],
  analyzing: [t("На разборе у ИИ","In AI review"),"indigo"],
  ready: [t("Готово к отправке","Ready to send"),"blue"],
  waiting: [t("Ожидание","Waiting"),"purple"],
  held: [t("Приостановлено","On hold"),"gray"],
  resolved: [t("Завершено","Resolved"),"green"],
  skipped: [t("Пропущено","Skipped"),"gray"],
  sent: [t("Отправлено","Sent"),"green"],
  rejected: [t("Отклонено","Rejected"),"red"],
  uncertain: [t("Доставка не подтверждена","Delivery unconfirmed"),"red"],
  updated: [t("Обновлено","Updated"),"blue"],
};
const stages = {
  pending:t("В очереди на разбор","Queued for analysis"),
  watching:t("Ждём новых данных","Waiting for new evidence"),
  investigated:t("Ожидает независимой проверки","Awaiting independent review"),
  verified:t("Проверка завершена","Review complete"),
  disputed:t("Выводы расходятся","Assessments differ"),
  unavailable:t("Разбор недоступен","Analysis unavailable"),
};
const roleLabels = {
  assignee:t("Исполнитель","Assignee"),
  cc:t("В копии","Copied"),
  answered:t("Ответ получен","Replied"),
  uncertain:t("Роль неясна","Role unclear"),
};
const topics = {
  drawings:t("Чертежи","Drawings"), planning:"Planning", purchasing:"Purchasing",
  drawingSignoff:t("Согласование чертежей клиентом","Customer drawing sign-off"),
  purchasingPlanning:t("Проверки Planning и Purchasing","Planning and Purchasing reviews"),
  customerNotification:t("Уведомление клиента","Customer notification"),
  stock:t("Остатки","Inventory"), other:t("Запрос","Request"), pricing:"Pricing", packagingSpec:t("Спецификация упаковки","Packaging specification"),
  sap:"SAP", costRoll:"Cost Roll", general:t("Запрос","Request"),
};
const actions = {
  send:t("Проверить и отправить","Review and send"),
  skip:t("Не напоминать","Skip reminder"),
  snooze:t("Отложить на 7 дней","Snooze for 7 days"),
  restore:t("Возобновить","Resume"),
};
const creator = key => key==="susan" ? "Susan" : key==="mine" ? t("Я","Me") : "—";
const analyzing = item => item.status==="analyzing";
const watching = item => item.status==="watching" || item.ai?.stage==="watching";
const mentions = item => Array.isArray(item.ai?.mentions) ? item.ai.mentions : [];
const recipientLabel = item => item.recipient || (analyzing(item) ? t("Адресат проверяется","Checking recipient") :
  mentions(item).length ? t("Адресат не подтверждён","Recipient unconfirmed") : t("Нет адресата","No recipient"));
const name = item => "ECN " + (item.ecn || "—");
const topic = item => Object.hasOwn(topics,item.topic) ? topics[item.topic] : item.topic || topics.general;
const localTime = new Intl.DateTimeFormat(locale,{dateStyle:"short",timeStyle:"short",timeZone:"America/New_York"});
const date = value => {
  if (!value || !Number.isFinite(new Date(value).valueOf())) return "—";
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? calendarDate(value) : localTime.format(new Date(value));
};
const badge = key => {
  const [label,color]=Object.hasOwn(states,key) ? states[key] : [key || "—","gray"];
  return `<span class="tag ${color}">${esc(label)}</span>`;
};
const options = entries => entries.map(([value,text])=>`<option value="${esc(value)}">${esc(text)}</option>`).join("");
const uncertain = t("Доставка не подтверждена. Проверь обсуждение и журнал перед повторной отправкой.",
  "Delivery is unconfirmed. Check the discussion and history before trying again.");
const reloadNeeded = t("Не удалось проверить актуальность данных. Обнови страницу перед действием.",
  "Could not verify that the data is current. Refresh before taking action.");

// Never derive a recipient from the comment text or from a display name.
export function allowed(report,item,offline=false) {
  if (offline || report.warning || !["shadow","auto"].includes(report.mode) || !item?.id || !item.version) return [];
  if (["skipped","waiting"].includes(item.status) && item.customized===true) return ["restore"];
  if (!["review","ready","watching"].includes(item.status)) return [];
  const send=!watching(item) && report.mode==="auto" && item.canSend===true && item.recipient && item.draft;
  return send ? ["send","snooze","skip"] : ["snooze","skip"];
}

export function filterItems(entries,{initiator,status,query}) {
  const terms=query.trim().toLowerCase().split(/\s+/);
  return entries.filter(item=>{
    if (initiator!=="all" && initiator!==item.initiator) return false;
    if (status!=="all" && status!==item.status) return false;
    const text=[item.ecn,item.recipient,topic(item),item.original,item.reason,item.reply,
      item.ai?.reason,...mentions(item),...(item.ai?.roles || []).map(role=>role.email)].join(" ").toLowerCase();
    return terms.every(term=>text.includes(term));
  });
}

export function metrics(summary,selected) {
  const entries=[
    ["review","alert","orange",states.review[0]],["watching","activity","indigo",states.watching[0]],
    ["waiting","clock","purple",states.waiting[0]],
    ["ready","send","blue",states.ready[0]],["sentToday","circleCheck","green",t("Отправлено сегодня","Sent today")],
  ];
  return entries.map(([key,glyph,color,label])=>{
    const content=img(glyph,color,21)+`<div><b class="num">${esc(summary[key]??"—")}</b><span>${label}</span></div>`;
    if (key==="sentToday") return `<div class="stat">${content}</div>`;
    return `<button data-filter="${key}" class="stat ${key===selected?"selected":""}" aria-pressed="${key===selected}">${content}</button>`;
  }).join("");
}
// The model budget counts API requests. The progress bar counts ECNs, while
// the queue filter and the other summary counts refer to individual requests.
export function aiProgress({ai,summary,warning},selected,offline=false) {
  const pending=summary.analyzing ?? ai?.pendingRequests ?? 0;
  if (!ai && !pending) return "";
  const total=ai?.total, processed=ai?.processed;
  const progress=Number.isSafeInteger(total) && total>0 && Number.isSafeInteger(processed) && processed>=0 && processed<=total;
  const budget=Number.isSafeInteger(ai?.limit) && Number.isSafeInteger(ai?.used);
  const monthly=Number.isSafeInteger(ai?.monthlyLimit) && Number.isSafeInteger(ai?.monthly);
  const monthFull=monthly && ai.monthly>=ai.monthlyLimit;
  const exhausted=(monthFull || (budget && ai.used>=ai.limit)) && (pending>0 || ai.pending>0) && !ai.running && ai.enabled;
  const heading=ai?.enabled===false ? t("Разбор с ИИ выключен","AI review off") :
    ai?.running ? t("ИИ разбирает переписку","AI review in progress") : t("Разбор переписки","Conversation analysis");
  const label=t("Разобрано ECN","ECNs reviewed");
  const hint=ai?.message || (exhausted ? monthFull ?
    t("Очередь ждёт обновления месячного лимита.","Waiting for the monthly limit to reset.") :
    t("Очередь ждёт обновления дневного лимита.","Waiting for the daily limit to reset.") : "");
  const usage=[budget && t(`за день ${ai.used} / ${ai.limit}`,`Daily ${ai.used} / ${ai.limit}`),
    monthly && t(`за месяц ${ai.monthly} / ${ai.monthlyLimit}`,`Monthly ${ai.monthly} / ${ai.monthlyLimit}`)].filter(Boolean);
  const retry=ai?.enabled && ai.failed>0;
  return `<div class="ai-counts">
    <strong class="inline">${icon("sparkle",17)}${heading}</strong>
    ${progress?`<span>${label} · <b>${processed} / ${total}</b></span>`:""}
    ${ai?.pending?`<span>${t("ECN в очереди","ECNs queued")} · ${esc(ai.pending)}</span>`:""}
    ${ai?.rechecking?`<span>${t("Из них на повторной сверке","Of these, rechecking")} · ${esc(ai.rechecking)}</span>`:""}
    ${ai?.failed?`<span class="warn">${t("ECN с ошибкой","ECNs with errors")} · ${esc(ai.failed)}</span>`:""}
    ${usage.length?`<span class="${exhausted?"warn":""}">${t("Запросы ИИ во всём JARVIS","AI calls across JARVIS")}${usage.map(unit=>` <span class="inline">· ${unit}</span>`).join("")}</span>`:""}
  </div>
  ${progress?`<progress value="${processed}" max="${total}" aria-label="${label}"></progress>`:""}
  ${hint?`<p class="${exhausted?"warn":""}">${esc(hint)}</p>`:""}
  ${ai?.enabled || pending || selected==="analyzing" ? `<div class="ai-actions">
    <button class="button" data-filter="analyzing" aria-pressed="${selected==="analyzing"}">
      ${t("Поручения на разборе","Requests in AI review")} · ${esc(pending)}</button>
    ${retry?`<button class="button" id="retry-ai" aria-describedby="retry-note" ${offline || warning ? "disabled":""}>
      ${icon("rotate",15)}${t("Повторить разбор","Retry analysis")}</button>`:""}</div>`:""}
  ${retry?`<p id="retry-note">${t("Повторный разбор вернёт ECN с ошибками в очередь. Действует общий лимит запросов.",
    "Retrying requeues ECNs with errors. The shared request limit still applies.")}</p>`:""}`;
}
function agentInfo(report) {
  const {limits,summary}=report;
  const limitText=limits ? t(`До ${limits.perRecipient} на человека и ${limits.total} всего за день`,
    `Up to ${limits.perRecipient} per recipient and ${limits.total} total per day`) : "";
  const historic=report.susanConfigured ? "Susan · "+(summary.susan??0) :
    t("Для Susan нужны адрес и последний день работы в настройках сервера.","Set Susan’s email and last working day on the server.");
  return `<span class="inline">${icon("user",15)}${t("Мои","Mine")} · ${esc(summary.mine??0)}</span>
    <span class="inline ${report.susanConfigured?"":"warn"}">${icon("users",15)}${esc(historic)}</span>
    <span class="inline">${icon("circleCheck",15)}${states.resolved[0]} · ${esc(summary.resolved??0)}</span>
    <span class="inline">${icon("clock",15)}${states.held[0]} · ${esc(summary.held??0)}</span>
    ${limitText?`<span class="inline">${icon("send",15)}${esc(limitText)}</span>`:""}`;
}
function line(item,i,selected,history) {
  const when=history ? date(item.at) : watching(item) ? date(item.sourceAt) : item.due ? date(item.due) : "";
  return `<button data-item="${i}" aria-pressed="${selected}">
    <span class="between wrap"><strong>${esc(name(item))}</strong>${badge(item.status)}</span>
    <span class="subject">${history?"":esc(topic(item))+" · "}${esc(recipientLabel(item))}</span>
    <span class="line2 wrap">${esc(creator(item.initiator))}${when?`<i class="minidot"></i>${esc(when)}`:""}</span>
    </button>`;
}
function analysisDetail(item) {
  const info=item.ai;
  if (!info || !Object.hasOwn(stages,info.stage)) return "";
  const roles=(info.roles || []).map(({email,role})=>
    `<li><span class="sub">${Object.hasOwn(roleLabels,role)?roleLabels[role]:roleLabels.uncertain}</span> ${esc(email)}</li>`).join("");
  const evidence=info.evidence || [];
  const recentFirst=watching(item) ? [...evidence].sort((a,b)=>(Date.parse(b.at)||0)-(Date.parse(a.at)||0)) : evidence;
  const excerpts=recentFirst.map(({text,at,author})=>
    `<li><span>${esc([author,at && date(at)].filter(Boolean).join(" · "))}</span><p>${esc(text)}</p></li>`).join("");
  return `<section class="ai-detail">
    <div class="between wrap gap6"><h3 class="inline">${icon("sparkle",16)}${stages[info.stage]}</h3>
      ${info.grouped>0 ? `<span class="small sub">${t("Найдено повторов","Duplicate requests")} · ${esc(info.grouped)}</span>`:""}</div>
    ${info.reason && info.reason!==item.reason ? `<p class="mt8">${esc(info.reason)}</p>`:""}
    ${roles?`<ul class="roles">${roles}</ul>`:""}
    ${excerpts?`<details ${item.status==="review" || watching(item)?"open":""}><summary>${t("На чём основан вывод","Evidence for this assessment")} · ${evidence.length}</summary>
      <ul class="evidence">${excerpts}</ul></details>`:""}
  </section>`;
}
export function detail(report,item,{history=false,offline=false,unconfirmed=false}={}) {
  const thread= /^\d+$/.test(item.rowId) ? `<a class="link" href="/?row=${item.rowId}&amp;tab=comments">${t("Открыть обсуждения","Open discussions")} ${icon("arrowRight",14)}</a>` : "";
  const field=(key,value)=>`<div><dt>${key}</dt><dd>${esc(value)}</dd></div>`;
  const operations=history ? [] : allowed(report,item,offline||unconfirmed);
  const source=item.original && !history ? `<details open><summary>${t("Исходный комментарий","Original comment")}</summary><p>${esc(item.original)}</p></details>` : "";
  const reply=item.reply && !history ? `<details open><summary>${t("Ответ исполнителя","Recipient reply")} · ${esc(date(item.replyAt))}</summary>
    <p>${esc(item.reply)}</p>${item.promiseDay?`<p>${t("Обещанный срок","Promised date")} · ${esc(date(item.promiseDay))}</p>`:""}</details>` : "";
  const draft=item.draft && !history && !analyzing(item) && !watching(item) ? `<h3 class="mt">${t("Черновик напоминания","Proposed reminder")}</h3><p class="draft" lang="en">${esc(item.draft)}</p>` : "";
  const monitor=!history && watching(item);
  const unverified=!history && !item.recipient && mentions(item).length;
  const commands=operations.map(action=>`<button class="button ${action==="send"?"primary":""}" data-action="${action}">${actions[action]}</button>`).join("");
  return `<div class="between wrap"><h2 id="detail-title">${esc(name(item))}${history?"":" · "+esc(topic(item))}</h2>${badge(item.status)}</div>
    <p class="reason">${esc(item.reason)}</p>
    ${monitor?`<p class="watch-note">${t("Отправка заблокирована. Агент повторит проверку, когда изменится переписка или данные ECN.",
      "Sending is blocked. The agent will check again when the conversation or ECN details change.")}</p>`:""}
    ${thread}
    <dl>${field(t("Инициатор","Initiator"),creator(item.initiator))}
    ${field(t("Адресат напоминания","Reminder recipient"),recipientLabel(item))}
    ${unverified?field(t("Упоминания в исходном комментарии","Mentions in the original comment"),mentions(item).join(", ")):""}
    ${history?field(t("Дата события","Event time"),date(item.at)):field(t("Запрос отправлен","Requested"),date(item.sourceAt))+
      (monitor ? (item.due ? field(t("Если данных не хватит, вернётся на проверку","Review if still unclear by"),date(item.due)) : "") :
        field(t("Следующая проверка","Next check"),date(item.due)))+field(t("Напоминаний отправлено","Reminders sent"),item.reminders??0)}</dl>
    ${history?"":analysisDetail(item)}${source}${reply}${draft}
    ${unconfirmed?`<p class="reason">${uncertain}</p>`:""}
    ${commands?`<div class="row wrap actions">${commands}</div>`:""}
    ${operations.includes("restore")?`<p class="mt8 small">${t("Возобновление возвращает вопрос агенту для проверки.","Resuming returns the request to the agent for review.")}</p>`:""}
    ${!history && !monitor && report.mode==="shadow"?`<p class="mt8 small">${t("В режиме наблюдения этот агент не отправляет сообщения.","This agent does not send messages in shadow mode.")}</p>`:""}`;
}

// Editing is limited to the question. The immutable @mention comes from the exact
// version under review, including when Susan initiated the original discussion.
export function editedDraft(item,text) {
  const question=text.trim();
  if (!item.recipient || !/^[A-Za-z][A-Za-z0-9 /,.'&()–—-]{5,348}\?$/.test(question)) return null;
  const draft="@"+item.recipient+" "+question;
  return draft.length<=350 ? draft : null;
}

export function mountFollowupAgent() {
  const el=id=>document.getElementById(id);
  const modal=el("decision");
  const query=el("query"), status=el("status"), initiator=el("initiator");
  let report, entries=[], selected, history=false, loading=false, offline=false, saving=false;
  // Don't let a dropped response immediately expose a retry of the same version.
  const pending=new Set();
  const key=item=>JSON.stringify([item.id,item.version]);
  const selection=item=>history ? JSON.stringify([item.at,item.ecn,item.recipient,item.status]) : item.id;
  const label=(node,title)=>node.setAttribute("aria-label",title);
  const feedback=text=>{el("feedback").textContent=text;};
  const historyLabel=t("История","History");
  const taskLabel=t("Поручения","Requests");
  const reset=t("Сбросить","Reset");
  const retry=t("Обновить","Refresh");
  const hints=t("ECN, получатель или текст","ECN, recipient or text");
  el("brand").innerHTML=logo+"JARVIS";
  el("home").innerHTML=icon("arrowLeft",16)+t("На главную","Home");
  el("snapshot").textContent=t("Загрузка…","Loading…");
  el("reload").innerHTML=icon("rotate",15)+retry;
  el("replay").innerHTML=icon("clock",16)+t("Проверить правила на истории","Replay rules on past requests");
  el("search-field").insertAdjacentHTML("afterbegin",icon("search",17));
  query.placeholder=hints;
  label(query,hints);
  label(initiator,t("Инициатор","Initiator"));
  label(status,t("Состояние","Status"));
  initiator.innerHTML=options([["all",t("Все инициаторы","All initiators")],["mine",t("Мои поручения","My requests")],["susan","Susan"]]);
  el("reset").textContent=reset;
  const tab=(index,title)=>`<button data-view="${index}" aria-pressed="${index===history}" class="${index===history?"selected":""}">${title}</button>`;
  function filters(initial="all") {
    el("views").innerHTML=tab(false,taskLabel)+tab(true,historyLabel);
    const labels=Object.entries(states).filter(([key])=>history || !["sent","rejected","uncertain","updated"].includes(key));
    status.innerHTML=options([["all",t("Все состояния","All statuses")],...labels.map(([k,[v]])=>[k,v])]);
    status.value=initial;
    selected=null;
  }
  function choose(i,user=false) {
    const item=entries[i],target=el("detail");
    target.hidden=!item;
    if (!item) {
      target.replaceChildren();
      selected=null;
      return;
    }
    selected=selection(item);
    for (const b of el("items").querySelectorAll("[data-item]")) b.setAttribute("aria-pressed",String(b.dataset.item===String(i)));
    target.innerHTML=detail(report,item,{history,offline,unconfirmed:pending.has(key(item))});
    if (user && window.matchMedia("(max-width:760px)").matches) target.focus();
  }
  function render() {
    if (!report || report.mode==="disabled") return;
    el("error").textContent=offline ? reloadNeeded : report.warning||"";
    el("replay").disabled=loading||offline||saving||!!report.warning;
    const selectedStatus=history?"":status.value;
    el("summary").innerHTML=metrics(report.summary,selectedStatus);
    const progress=el("ai-progress");
    progress.innerHTML=aiProgress(report,selectedStatus,offline||loading||saving);
    progress.hidden=!progress.innerHTML;
    el("agent-info").innerHTML=agentInfo(report);
    el("reset").hidden=initiator.value==="all" && status.value==="all" && !query.value;
    const data=history ? report.history : report.items;
    entries=filterItems(data,{initiator:initiator.value,status:status.value,query:query.value});
    const ecnCount=new Set(entries.map(i=>i.ecn).filter(Boolean)).size;
    el("queue-heading").textContent=history ? historyLabel : taskLabel+(ecnCount?" · "+ecnCount+" ECN":"");
    el("count").textContent=entries.length+" / "+data.length;
    const i=Math.max(0,entries.findIndex(entry=>selection(entry)===selected));
    const empty=history ? t("Записей нет","No history yet") :
      t("Нет поручений по выбранным фильтрам","No requests match these filters");
    el("items").innerHTML=entries.map((entry,k)=>line(entry,k,i===k,history)).join("") ||
      `<p class="pad">${empty}</p>`;
    choose(i);
  }
  function show(data) {
    if (!Object.hasOwn(modes,data?.mode) || (data.mode!=="disabled" &&
        (!data.summary || !Array.isArray(data.items) || !Array.isArray(data.history)))) throw new Error();
    if (!report || report.mode==="disabled") filters(data.summary?.review?"review":"all");
    const active=data.mode!=="disabled";
    el("dashboard").hidden=!active;
    const tone={shadow:"purple",auto:"green",disabled:"gray"}[data.mode];
    el("mode").innerHTML=`<span class="tag ${tone}">${modes[data.mode]}</span>`;
    el("snapshot").textContent=active ? [
      "ECN · "+(data.summary.rows??"—"),t("Последняя синхронизация","Last sync")+" · "+date(data.lastSyncAt),
      t("Время Нью-Йорка","New York time")].join("   /   ") :
      t("Агент выключен в настройках сервера.","The agent is disabled on this server.");
    report=data;
    el("error").textContent=data.warning||"";
    render();
  }
  async function load() {
    if (loading || saving || modal.open) return;
    loading=true;
    el("reload").disabled=el("replay").disabled=true;
    if (el("retry-ai")) el("retry-ai").disabled=true;
    try {
      const response=await fetch(endpoint,{cache:"no-store",signal:AbortSignal.timeout(20000)});
      if (!response.ok) throw new Error();
      const data=await response.json();
      const changed=offline || !report || JSON.stringify(data)!==JSON.stringify(report);
      offline=false;
      if (changed) show(data);
    } catch {
      offline=true;
      if (!report) el("snapshot").textContent=t("Нет связи с агентом","Agent offline");
      el("error").textContent=reloadNeeded;
      render();
    } finally {
      loading=false;
      el("reload").disabled=false;
      el("replay").disabled=offline||!!report?.warning;
      if (el("retry-ai")) el("retry-ai").disabled=el("replay").disabled;
    }
  }
  async function submit(body,item) {
    if (saving || loading || offline || report.warning) return;
    saving=true;
    el("reload").disabled=el("replay").disabled=true;
    if (el("retry-ai")) el("retry-ai").disabled=true;
    for (const button of modal.querySelectorAll("button,textarea")) button.disabled=true;
    const simulation=body.action==="replay";
    const sending=body.action==="send";
    const echo=simulation ? el("simulation") : el("feedback");
    echo.textContent=t("Проверяю…","Checking…");
    try {
      const response=await fetch(endpoint,{method:"POST",signal:AbortSignal.timeout(45000),
        headers:{"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
      const result=await response.json();
      if (response.status>=500 || !result) throw new Error();
      if (!response.ok) {
        echo.textContent=result.error || t("Действие отклонено. Проверь актуальную запись.","Action rejected. Check the current request.");
      } else if (simulation) {
        const stats=[[t("В выборке","Sampled"),result.sampled],[t("Допущено","Approved"),result.approved],
          [t("Ответили за 7 дней","Replied within 7 days"),result.answeredLater],[t("Удержано","Held"),result.held]];
        if (result.omitted) stats.push([t("Мало данных","Insufficient data"),result.omitted]);
        echo.innerHTML=`<strong>${stats.map(([k,v])=>k+" · "+esc(v??"—")).join(" / ")}</strong>
          ${result.limited ? t("Выборка ограничена.","Only a sample was checked.") : ""}
          <p>${t("Симуляция проверяет локальные правила без вызовов ИИ и отправки сообщений. Последующий ответ сам по себе не доказывает точность решения.",
            "This simulation checks local rules without calling AI or sending messages. A later reply alone cannot establish accuracy.")}</p>`;
      } else {
        if (!Object.hasOwn(states,result.status)) throw new Error();
        if (sending && result.status==="uncertain") pending.add(key(item));
        echo.textContent=result.message || states[result.status][0];
      }
    } catch {
      if (sending) pending.add(key(item));
      echo.textContent=sending ? uncertain : simulation ?
        t("Проверка на истории недоступна.","Replay is unavailable.") :
        t("Результат не подтверждён. Проверь состояние поручения.","No confirmation. Check the request status.");
    } finally {
      saving=false;
      if (modal.open) modal.close();
      offline=true;
      render();
      await load();
    }
  }
  function decide(action) {
    const item=entries.find(entry=>selection(entry)===selected);
    if (history || !item || pending.has(key(item)) || !allowed(report,item,offline).includes(action)) return;
    if (loading || saving) return feedback(t("Идёт обновление. Проверь поручение ещё раз.","Refresh in progress. Check the request again."));
    const sending=action==="send";
    const cancel=t("Отмена","Cancel");
    const submitText=sending ? t("Подтвердить и отправить","Confirm and send") : actions[action];
    const hints={
      snooze:t("Вернуть запрос на проверку через семь дней? Сообщение сейчас не отправится.",
        "Check this request again in seven days? No message will be sent now."),
      skip:t("Отключить напоминание об этом запросе? Его можно вернуть через фильтр «Пропущено».",
        "Skip this request? Resume it later using the Skipped filter."),
      restore:t("Вернуть запрос агенту? В автоматическом режиме он может отправить напоминание при следующей проверке.",
        "Return the request to the agent? Automatic mode may send a reminder at the next check."),
    };
    const label=t("Один короткий вопрос на английском без ссылок и других адресатов.","One short question in English without links or additional recipients.");
    const edit=sending ? `<label for="draft">${t("Ответ в Smartsheet","Reply in Smartsheet")}</label>
      <textarea id="draft" aria-describedby="hint" maxlength="350" lang="en"></textarea>
      <p id="hint" class="small">${label}</p><strong>${t("Будет опубликовано","Message to post")}</strong>
      <p id="preview" class="draft" lang="en"></p><p class="validation" role="alert"></p>` :
      `<p>${hints[action]}</p>`;
    modal.innerHTML=`<div class="panelHead"><h2 id="decision-title">${actions[action]}</h2></div>
      <div class="pad stack"><strong>${esc(name(item))} · ${esc(topic(item))}</strong>
      <p>${esc(recipientLabel(item))} · ${esc(date(item.sourceAt))}</p>
      ${edit}
      <div class="row wrap"><button class="button" id="cancel" autofocus>${cancel}</button>
      <button class="button primary" id="confirm">${submitText}</button></div></div>`;
    const confirm=el("confirm");
    el("cancel").onclick=()=>modal.close();
    if (sending) {
      const field=el("draft"), prefix="@"+item.recipient+" ";
      field.maxLength=Math.max(0,350-prefix.length);
      field.value=item.draft.startsWith(prefix)?item.draft.slice(prefix.length):"";
      field.oninput=()=>{
        const draft=editedDraft(item,field.value);
        el("preview").textContent=draft || "—";
        modal.querySelector(".validation").textContent=draft?"":t(
          "Проверь текст вопроса и поставь вопросительный знак в конце.","Check the wording and end with a question mark.");
        confirm.disabled=!draft;
      };
      field.oninput();
    }
    confirm.onclick=()=>{
      const body={action,id:item.id,version:item.version};
      if (sending) {
        body.draft=editedDraft(item,el("draft").value);
        if (!body.draft || body.draft!==el("preview").textContent) return;
      }
      void submit(body,item);
    };
    modal.showModal();
  }
  modal.oncancel=event=>{if (saving) event.preventDefault();};
  modal.onclose=()=>modal.replaceChildren();
  el("detail").onclick=event=>{
    const target=event.target.closest("[data-action]");
    if (target) decide(target.dataset.action);
  };
  el("items").onclick=event=>{
    const target=event.target.closest("[data-item]");
    if (target) choose(Number(target.dataset.item),true);
  };
  el("views").onclick=event=>{
    const view=event.target.closest("[data-view]");
    if (!view || String(history)===view.dataset.view) return;
    history=!history;
    filters();
    render();
  };
  el("summary").onclick=el("ai-progress").onclick=event=>{
    if (event.target.closest("#retry-ai") && report?.ai?.enabled && report.ai.failed>0)
      return void submit({action:"retry-ai"});
    const target=event.target.closest("[data-filter]");
    if (!target) return;
    const filter=target.dataset.filter;
    const clear=!history && status.value===filter;
    history=false;
    query.value="";
    initiator.value="all";
    filters(clear?"all":filter);
    render();
  };
  el("reset").onclick=()=>{
    query.value="";
    status.value=initiator.value="all";
    render();
  };
  status.onchange=initiator.onchange=query.oninput=render;
  el("replay").onclick=()=>void submit({action:"replay"});
  el("reload").onclick=()=>void load();
  const refresh=()=>{if (!document.hidden) void load();};
  document.addEventListener("visibilitychange",refresh);
  window.setInterval(refresh,60000);
  void load();
}

if (globalThis.document?.getElementById("followup-agent")) mountFollowupAgent();
