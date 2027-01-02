import { icon, logo } from "./icons.js";

const $ = selector => document.querySelector(selector);
const escape = value => String(value ?? "").replace(/[&<>"']/g, ch => "&#" + ch.charCodeAt(0) + ";");
const t = (ru, en) => language === "ru" ? ru : en;
const zone = "America/New_York";
const params = new URLSearchParams(location.search);
const monitor = params.get("monitor") === "1";
function workspaceUrl() {
  const next = params.get("next");
  if (next && /^\/api\/jarvis\/app\/(?:sheet|approvals|followups|jarvis(?:\/[a-z0-9-]+)?)?(?:\?|$)/.test(next)) return next;
  return "./app/";
}
const signouts = typeof BroadcastChannel === "function" ? new BroadcastChannel("jarvis-web-signout") : null;
signouts?.addEventListener("message", () => showLogin());
let language = localStorage.getItem("jarvis-web-lang") === "en" ? "en" : "ru";
let data, timer, loading = false, epoch = 0, activeRow;
let detailVersion, detailTab, failedOpen = false;
const savedMode = () => failedOpen || data.state === "offline";
let page = "overview", feed = "all", limit = 8, status = "", query = "";
const dateTime = (value, options) => value && Number.isFinite(Date.parse(value))
  ? new Date(value).toLocaleString(t("ru-RU", "en-US"), { timeZone: zone, hourCycle: "h23", ...options }) : "—";
const time = at => dateTime(at, { timeStyle: "medium" });
const stamp = at => dateTime(at, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
const full = at => dateTime(at, { dateStyle: "medium", timeStyle: "medium" });
const title = () => ({
  overview: t("Мониторинг", "Overview"), list: t("Все ECN", "All ECNs"),
  reminders: t("Напоминания", "Reminders"),
});
const badge = (name, color = "blue") => `<span class="badge ${color}">${escape(name)}</span>`;
const brand = `<span class="brand">${logo} JARVIS</span>`;
const toggle = () => `<button type="button" class="lang" data-action="language" aria-label="${t("Switch to English", "Перейти на русский")}">${t("EN", "RU")}</button>`;
const empty = text => `<div class="empty">${icon("info")} ${text}</div>`;
const exitIcon = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5"/></svg>';
const wave = `<svg class="waves" viewBox="0 0 440 260" fill="none" aria-hidden="true">
  ${Array.from({ length: 44 }, (_, i) => `<path d="M-10 ${126 + i * 3} C165 ${-60 + i * 7}, 250 ${330 - i * 3}, 455 ${-20 + i * 5}" stroke="#bcdcff" stroke-opacity="${0.26 + i / 120}" stroke-width=".85"/>`).join("")}
</svg>`;

async function request(endpoint, body) {
  const options = { cache: "no-store", mode: "same-origin", signal: AbortSignal.timeout(20000) };
  if (body) Object.assign(options, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const response = await fetch("./" + endpoint, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error);
  return result;
}

function message(code) {
  if (code === "not_configured") return t("Для входа нужно настроить пароль JARVIS на сервере.", "Set up the JARVIS password on the server to sign in.");
  if (code === "too_many_attempts") return t("Слишком много попыток. Подожди минуту.", "Too many attempts. Try again in a minute.");
  if (code === "unauthorized") return t("Неверный пароль.", "Incorrect password.");
  if (code === "expired") return t("Сессия завершена. Войди ещё раз.", "Session expired. Please sign in again.");
  if (code === "missing") return t("Строка больше не доступна. Обнови список.", "Row no longer available. Refresh the list.");
  if (code === "snapshot_unavailable") return t("Нет доступа к данным агента. Повтори попытку позже.", "Agent data is unavailable. Try again later.");
  return t("Не удалось связаться с сервером.", "Could not reach the server.");
}

function closeDetail() {
  activeRow = detailVersion = null;
  $("dialog").close();
  $("dialog").replaceChildren();
}

function showLogin(error = "") {
  ++epoch;
  clearTimeout(timer);
  closeDetail();
  data = null;
  loading = false;
  page = "overview";
  status = query = "";
  feed = "all";
  limit = 8;
  $("#panel").hidden = true;
  $("#view").replaceChildren();
  $("#heading").replaceChildren();
  $("#warning").hidden = true;
  $("#entry").hidden = false;
  $("#entry").innerHTML = `<div class="login">
    <div class="cover">${brand}<div><h2>${t("Рабочий стол ECN", "ECN workspace")}</h2>
    <p>${t("Заявки, согласования, задачи и мониторинг агента.", "ECNs, approvals, tasks and agent activity.")}</p></div>${wave}</div>
    <div class="signin">${toggle()}<form>
    <div class="tile blue">${icon("lock", 22)}</div>
    <h1>${t("Вход в JARVIS", "Sign in to JARVIS")}</h1>
    <label for="password">${t("Пароль панели", "Dashboard password")}</label>
    <input id="password" name="password" type="password" autocomplete="current-password" required maxlength="128" autofocus>
    <button class="primary">${t("Войти", "Sign in")} ${icon("arrowRight")}</button>
    <p id="loginError" role="alert">${error ? message(error) : ""}</p></form></div></div>`;
  $("form").onsubmit = async event => {
    event.preventDefault();
    const form = event.target;
    form.querySelector("button").disabled = true;
    $("#loginError").textContent = "";
    const password = $("#password").value;
    $("#password").value = "";
    try {
      await request("login", { password });
      await refresh();
    } catch (e) {
      $("#loginError").textContent = message(e.message);
      $("#password").focus();
    } finally { form.querySelector("button").disabled = false; }
  };
}

async function refresh() {
  if (loading || document.hidden) return;
  const ticket = epoch;
  clearTimeout(timer);
  loading = true;
  $("#refresh")?.setAttribute("disabled", "");
  try {
    if (!monitor) {
      await request("session");
      if (ticket === epoch) location.replace(workspaceUrl());
      return;
    }
    const next = await request("snapshot");
    if (ticket !== epoch) return;
    failedOpen = !data && params.get("offline") === "1";
    if (failedOpen) page = "list";
    data = next;
    $("#warning").hidden = true;
    $("#entry").hidden = true;
    $("#entry").replaceChildren();
    $("#panel").hidden = false;
    render();
    if (failedOpen && /^\d{1,20}$/.test(params.get("row")))
      await openRow(params.get("row"), false, params.get("tab"));
    else if (activeRow) await openRow(activeRow, true);
    else if ($("dialog").open) checkHistory();
  } catch (e) {
    if (ticket !== epoch) return;
    if (e.message === "unauthorized") return showLogin(data ? "expired" : "");
    if (e.message === "not_configured") return showLogin(e.message);
    if (!data) {
      $("#entry").innerHTML = `<div class="retry">${brand}<p>${message(e.message)}</p><button class="primary" data-action="refresh">${t("Повторить", "Retry")}</button></div>`;
    } else {
      $("#warning").hidden = false;
      $("#warning").textContent = message(e.message) + t(" Показаны данные на ", " Showing data as of ") + full(data.now);
      closeDetail();
      render();
    }
  } finally {
    if (ticket === epoch) {
      loading = false;
      $("#refresh")?.removeAttribute("disabled");
      if (!document.hidden) timer = setTimeout(refresh, 30000);
    }
  }
}

function workspaceAction() {
  const label = t("Рабочий стол", "Workspace") + " " + icon("arrowRight", 16);
  if (!savedMode() || data.savedWorkspace) return `<a class="primary" href="./app/">${label}</a>`;
  return page === "list" ? "" : `<button class="primary" data-action="workspace">${label}</button>`;
}

function modeNotice() {
  const mode = $("#mode");
  mode.classList.toggle("saved", savedMode());
  if (!savedMode()) {
    mode.textContent = t("Мониторинг доступен только для просмотра. Для работы с заявками открой рабочий стол.",
      "Monitoring is read-only. Open the workspace to work on ECNs.");
    return;
  }
  const outsideHours = data.scheduled === false && data.state === "offline";
  const reason = outsideHours
    ? t("Вне рабочего времени", "Outside working hours")
    : t("Нет связи с агентом", "Agent unavailable");
  const times = data.commentsAt && data.lastSyncAt === data.commentsAt
    ? t("Данные и комментарии на ", "ECNs and comments as of ") + full(data.commentsAt)
    : `${t("Данные ECN", "ECN data")} · ${full(data.lastSyncAt)} &nbsp; ${t("Комментарии", "Comments")} · ${full(data.commentsAt)}`;
  mode.innerHTML = `<div>${icon("clock", 18)}<div><strong>${reason} · ${t("Только просмотр", "Read-only")}</strong>
    <p>${times}</p></div></div>
    ${outsideHours ? t("Пн–Пт, 08:00–18:00 по Нью-Йорку", "Mon–Fri, 08:00–18:00 New York time")
      : `<a class="link" href="./app/">${t("Проверить подключение", "Retry connection")} ${icon("rotate", 15)}</a>`}`;
}

function render() {
  const focused = document.activeElement?.id;
  const cursor = $("#query")?.selectionStart;
  document.documentElement.lang = language;
  $("#panel").classList.toggle("disconnected", !$("#warning").hidden);
  const navIcons = { overview: "activity", list: "table", reminders: "bell" };
  $("header").innerHTML = `<div class="wrap bar">${brand}
    <nav>${Object.entries(title()).map(([key, name]) =>
      `<button data-page="${key}" ${key === page ? 'aria-current="page"' : ""}>${icon(navIcons[key], 17)} ${name}</button>`).join("")}</nav>
    <div class="account">${toggle()}<button data-action="logout">${exitIcon} ${t("Выйти", "Sign out")}</button></div></div>`;
  const heading = page === "list" && savedMode() ? t("Рабочий стол ECN", "ECN workspace")
    : page === "overview" ? t("Работа агента", "Agent activity") : title()[page];
  $("#heading").innerHTML = `<div><h1>${heading}</h1>
    <p>${dateTime(data.now, { weekday: "long", month: "long", day: "numeric" })} · ${t("Нью-Йорк", "New York")}</p></div>
    <div class="actions"><span>${t("Проверено в", "Checked at")} ${time(data.now)}</span>
    ${workspaceAction()}
    <button class="secondary" data-action="refresh" id="refresh" aria-label="${t("Обновить", "Refresh")}" title="${t("Получить последние данные с сервера", "Get the latest saved data")}">${icon("rotate", 16)} <span>${t("Обновить", "Refresh")}</span></button></div>`;
  modeNotice();
  $("#view").innerHTML = page === "overview" ? overview() : page === "list" ? list() : reminders();
  if (page === "list") {
    showRows();
    $("#query").oninput = e => { query = e.target.value; showRows(); };
    $("#filter").onchange = e => { status = e.target.value; showRows(); };
    if (focused === "query") { $("#query").focus({ preventScroll: true }); $("#query").setSelectionRange(cursor, cursor); }
  }
}

function health() {
  const states = {
    watching: [t("Агент работает", "Agent online"), "green"],
    syncing: [t("Идёт синхронизация", "Syncing"), "blue"],
    paused: [t("Агент на паузе", "Agent paused"), "amber"],
    error: [t("Ошибка проверки", "Check failed"), "red"],
    stale: [t("Данные устарели", "Stale snapshot"), "amber"],
    offline: data.scheduled === false ? [t("Вне рабочего времени", "Outside working hours"), "gray"]
      : [t("Нет связи с агентом", "Agent offline"), "red"],
    off_hours: [t("Ручной режим", "Manual mode"), "blue"],
    unknown: [t("Статус неизвестен", "Status unknown"), "gray"],
  };
  const [label, tone] = states[$("#warning").hidden ? data.state : "unknown"];
  const checks = data.checks.slice().reverse();
  return `<section class="card hero">
    <div class="health"><div class="orbit ${tone}">${icon("activity", 29)}</div>
      <div><h2>${label}</h2>
      <p>${t("Последняя синхронизация", "Last sync")} · ${stamp(data.lastSyncAt)}</p>
      <small>${icon("clock", 14)} ${t("Автопроверки · Пн–Пт, 08:00–18:00 по Нью-Йорку", "Automatic checks · Mon–Fri, 08:00–18:00 New York time")}</small></div>
    </div>
    <div class="progress"><div class="between"><strong>${t("Проверки Smartsheet", "Smartsheet checks")}</strong>
      <span>${t("Сегодня", "Today")} · ${data.daily.checks - data.daily.failed} ${t("из", "of")} ${data.daily.checks} ${t("успешно", "passed")}</span></div>
    ${checks.length ? `<button class="bars" data-action="checks" aria-label="${t("Показать журнал проверок", "View check history")}">
      ${checks.map(c => `<i class="${c.ok ? "ok" : "bad"}" title="${full(c.at)} · ${c.ok ? t("Успешно","Success") : t("Ошибка","Failed")}"></i>`).join("")}</button>
      <div class="between"><small>${t("Последние", "Last")} ${checks.length} · ${t("с", "since")} ${stamp(checks[0].at)}</small>
      <button class="link" data-action="checks">${t("Журнал проверок", "Check history")} ${icon("arrowRight", 15)}</button></div>` : empty(t("Нет проверок за неделю", "No checks this past week"))}
    </div>
  </section>`;
}

const initial = row => /^initial review$/i.test(row.status);
function overview() {
  const d = data.daily;
  const metrics = [
    ["table", "blue", t("Строк в листе", "Sheet rows"), data.rows.length, "list"],
    ["approvals", "purple", t("На первичной проверке", "Initial Review"), data.rows.filter(initial).length, "initial"],
    ["layers", "teal", t("Номеров подтверждено сегодня", "Numbers confirmed today"), d.numbered, "numbers"],
    ["send", "amber", t("Напоминаний за сегодня", "Reminders sent today"), d.sent, "reminders"],
  ];
  return `${health()}<section class="metrics">${metrics.map(([name, color, label, count, action]) =>
    `<button class="card metric" data-action="${action}"><span class="tile ${color}">${icon(name, 21)}</span>
    <span><small>${label}</small><b>${count}</b></span>${icon("chevronRight", 16)}</button>`).join("")}</section>
    <div class="columns">
      <section class="card feed"><div class="cardtop"><div><h2>${t("Последние события", "Recent activity")}</h2>
        <small>${t("За 7 дней", "Past 7 days")}</small></div>
        <select id="feed" aria-label="${t("Фильтр событий", "Filter events")}">${[["all", t("Все события", "All events")],
          ["numbers", t("Нумерация", "Numbering")], ["comments", t("Обсуждения", "Discussions")],
          ["errors", t("Ошибки", "Errors")]].map(([v, label]) =>
          `<option value="${v}" ${v === feed ? "selected" : ""}>${label}</option>`).join("")}</select></div>
        ${activity()}</section>
      <aside><section class="card side"><div class="cardtop"><h2>${t("Синхронизация", "Sync status")}</h2></div>
        ${[["activity", t("Связь с EC2", "EC2 heartbeat"), data.lastSeenAt],
          ["table", t("Данные ECN", "ECN data"), data.lastSyncAt],
          ["comment", t("Комментарии", "Comments"), data.commentsAt],
          ["paperclip", t("Вложения", "Attachments"), data.filesAt],
          ["layers", t("Автонумерация", "Auto-numbering"), data.numberedAt]].map(([name, text, at]) =>
          `<div class="between line">${icon(name, 17)}<span>${text}</span><time title="${full(at)}">${stamp(at)}</time></div>`).join("")}
        ${data.missingFiles ? `<p class="notice">${icon("alert", 16)} ${t("Вложений без исходного комментария", "Files without a source comment")} · ${data.missingFiles}</p>` : ""}
        ${sheetLink()}</section>
        <section class="card side"><div class="cardtop"><h2>${t("Сегодня в листе", "Sheet activity today")}</h2></div>
        <div class="between line">${t("Добавлено строк", "Rows added")}<b>${d.added}</b></div>
        <div class="between line">${t("Изменений строк", "Row changes")}<b>${d.changed}</b></div>
        <div class="between line">${t("Неудачных проверок", "Failed checks")}<b>${d.failed}</b></div></section></aside></div>`;
}

function sheetLink() {
  return data.sheetUrl ? `<a class="link sheet" href="${escape(data.sheetUrl)}" target="_blank" rel="noopener noreferrer">${t("Открыть Smartsheet", "Open Smartsheet")} ${icon("external", 16)}</a>` : "";
}

function eventTitle(kind) {
  const names = {
    row_changed: ["Изменена заявка", "ECN updated"], row_added: ["Добавлена заявка", "ECN added"],
    row_removed: ["Строка удалена из листа", "Row removed"], comment_added: ["Новый комментарий", "New comment"],
    comment_edited: ["Комментарий изменён", "Comment edited"], comment_removed: ["Комментарий удалён", "Comment removed"],
    comment_sent: ["Отправлен комментарий", "Comment sent"], comment_verified: ["Комментарий подтверждён", "Comment verified"],
    attachment_added: ["Новое вложение", "Attachment added"], attachment_removed: ["Вложение удалено", "Attachment removed"],
    attachment_edited: ["Вложение обновлено", "Attachment updated"], approval_sent: ["Отправлено на согласование", "Sent for approval"],
    approval_reminder_sent: ["Напоминание о согласовании", "Approval reminder sent"],
    followup_auto_sent: ["Отправлено напоминание", "Follow-up sent"],
    numbering_assigned: ["Подтверждён номер", "ECN number confirmed"], numbering_error: ["Ошибка нумерации", "Numbering error"],
    numbering_duplicate: ["Номер уже используется", "Duplicate ECN number"], numbering_conflict: ["Конфликт номеров", "Numbering conflict"],
    error: ["Ошибка синхронизации", "Sync failed"], paused: ["Агент приостановлен", "Agent paused"],
    resumed: ["Работа возобновлена", "Agent resumed"], recovered: ["Проверка восстановлена", "Check recovered"],
    comment_send_error: ["Ошибка отправки", "Send failed"], approval_error: ["Ошибка согласования", "Approval failed"],
    attachments_availability: ["Изменилась доступность вложений", "Attachment availability changed"],
  };
  return Object.hasOwn(names, kind) ? t(...names[kind]) : kind.replaceAll("_", " ");
}

function activity() {
  const errors = /error|duplicate|conflict|failed/;
  const filters = { all: /.*/, errors, numbers: /^numbering/, comments: /comment|reminder|followup/ };
  const events = data.activity.filter(e => filters[feed].test(e.kind));
  const visible = events.slice(0, limit);
  if (!visible.length) return empty(t("Событий по фильтру нет", "No matching activity"));
  const rows = new Map(data.rows.map(row => [row.id, row]));
  return visible.map(e => {
    const [glyph, tone] = errors.test(e.kind) ? ["alert", "red"] : /sent|assigned/.test(e.kind)
      ? ["circleCheck", "green"] : /comment/.test(e.kind) ? ["comment", "purple"] :
      /attachment/.test(e.kind) ? ["paperclip", "teal"] : ["file", "blue"];
    const row = rows.get(e.rowId);
    const content = `<span class="tile ${tone}">${icon(glyph, 17)}</span><span class="grow">
      <strong>${escape(eventTitle(e.kind))}</strong>${e.number ? `<span class="number">${escape(e.number)}</span>` : ""}
      ${row ? `<small class="truncate">${escape(row.title || row.item || row.status)}</small>` : ""}</span>
      <time title="${full(e.at)}">${stamp(e.at)}</time>`;
    return row ? `<button class="entry" data-row="${escape(row.id)}">${content} ${icon("chevronRight", 15)}</button>` :
      `<div class="entry">${content}</div>`;
  }).join("") + (visible.length < events.length ?
    `<button class="link more" data-action="more">${t("Показать ещё", "Show more")} ${icon("chevronDown", 16)}</button>` : "");
}

function list() {
  const values = [...new Set(data.rows.map(row => row.status))].filter(Boolean).sort();
  if (status && !values.includes(status)) values.unshift(status);
  return `<section class="card"><div class="filters">
    <label>${icon("search")}<input type="search" id="query" aria-label="${t("Поиск", "Search")}" value="${escape(query)}"
      placeholder="${t("Номер ECN, материал или клиент", "ECN, material or customer")}"></label>
    <select id="filter" aria-label="${t("Статус", "Status")}"><option value="">${t("Все статусы", "All statuses")}</option>
      ${values.map(value => `<option ${value === status ? "selected" : ""}>${escape(value)}</option>`).join("")}</select>
    <small id="found" role="status"></small></div>
    <div class="tr labels"><span>ECN</span><span>${t("Материал", "Material")}</span><span>${t("Статус", "Status")}</span>
    <span>${t("Обновлено", "Updated")}</span></div><div id="rows"></div></section>`;
}

function rowName(row) {
  return row.number || t("Строка ", "Row ") + row.line;
}
function rowBadge(row) {
  const tone = /declined|canceled/i.test(row.status) ? "red" : /approved|closed/i.test(row.status) ? "green" :
    /sent|hold/i.test(row.status) ? "amber" : /notification/i.test(row.status) ? "purple" : "blue";
  return badge(row.status || t("Без статуса", "No status"), tone);
}

function showRows() {
  const needle = query.trim().toLowerCase();
  const rows = data.rows.filter(r => (!status || r.status === status) &&
    [r.number, r.title, r.item, r.customer, r.by, r.site].some(v => v.toLowerCase().includes(needle)));
  $("#found").textContent = rows.length + t(" из ", " of ") + data.rows.length;
  $("#rows").innerHTML = rows.map(r => `<button class="tr" data-row="${escape(r.id)}">
    <span class="row-number"><span class="number">${escape(rowName(r))}</span>
      <small>${icon("comment", 14)} ${r.comments}</small></span>
    <span class="subject"><strong class="truncate">${escape(r.title || r.item || "—")}</strong>
      <small class="truncate">${escape([r.item, r.customer].filter(Boolean).join(" · "))}</small></span>
    <span>${rowBadge(r)}</span><time>${stamp(r.updated)}</time>${icon("chevronRight", 16)}</button>`).join("") ||
    empty(t("Таких ECN нет", "No matching ECNs"));
}

function reminders() {
  const groups = { weekly: t("Еженедельное напоминание", "Weekly reminder"),
    approval: t("Напоминание о согласовании", "Approval reminder"), followup: t("Запрос статуса", "Follow-up") };
  const states = { sent: badge(t("Отправлено", "Sent"), "green"), pending: badge(t("В очереди", "Pending"), "amber"),
    uncertain: badge(t("Нет подтверждения", "Unconfirmed"), "amber"), rejected: badge(t("Отклонено", "Rejected"), "red") };
  return `<section class="card"><div class="cardtop"><h2>${t("История напоминаний", "Reminder history")}</h2>
    <small>${data.reminders.length}</small></div>
    ${data.reminders.map(r => `<article class="reminder">
      <span class="tile purple">${icon("send")}</span>
      <div class="grow"><div class="itemtitle"><strong>${groups[r.kind]}</strong> ${states[r.status]}</div>
      <p>${r.rowId ? `<button class="link" data-row="${escape(r.rowId)}">ECN ${escape(r.number)}</button>` : escape(r.number)}
      ${escape([r.department, ...r.recipients].filter(Boolean).map(x => " · " + x).join(""))}</p>
      ${r.text ? `<p class="bodytext">${escape(r.text)}</p>` : ""}</div><time>${full(r.at)}</time></article>`).join("") ||
      empty(t("Напоминаний пока нет", "No reminders yet"))}</section>`;
}

function modal(title, content) {
  const dialog = $("dialog");
  const scrollTop = dialog.querySelector(".modalbody")?.scrollTop || 0;
  dialog.innerHTML = `<div class="between modalhead"><h2 id="detailTitle">${escape(title)}</h2>
    <button data-action="close" aria-label="${t("Закрыть", "Close")}">${icon("x", 21)}</button></div>
    <div class="modalbody">${content}</div>`;
  if (!dialog.open) dialog.showModal();
  else dialog.querySelector(".modalbody").scrollTop = scrollTop;
}

function checkHistory() {
  activeRow = null;
  modal(t("Журнал проверок", "Check history"), data.checks.map(c =>
    `<div class="check"><div class="between">${full(c.at)} ${c.ok ? badge(t("Успешно", "Success"), "green") :
      badge(t("Ошибка", "Failed"), "red")}</div>
    ${c.ok ? `<small>${t("Новых строк", "New rows")} · ${c.added} &nbsp; ${t("Изменений", "Changes")} · ${c.changed}
    &nbsp; ${t("Комментариев", "Comments")} · ${c.comments} &nbsp; ${t("Вложений", "Files")} · ${c.files}</small>` : ""}</div>`
  ).join(""));
}

function discussions(row) {
  const threads = row.threads || [];
  if (!threads.length) return empty(t("Нет сохранённых комментариев", "No saved comments"));
  const placeholder = t("Поиск по автору или тексту", "Search by author or text");
  return `<div class="comment-search"><input type="search" id="commentQuery" placeholder="${placeholder}"
      aria-label="${placeholder}"><small role="status" id="matched"></small></div>
    ${threads.map((thread, i) => `<section class="thread">
      <h3>${escape(thread.title || t("Обсуждение ", "Discussion ") + (i + 1))}</h3>
      ${thread.comments.map(c => `<article class="comment"><div class="between">
        <strong>${escape(c.by || t("Автор неизвестен", "Unknown author"))}</strong><time>${full(c.at)}</time></div>
        <p class="bodytext">${escape(c.text) || t("Без текста", "No text")}</p></article>`).join("")}
    </section>`).join("")}`;
}

function filterComments() {
  const needle = $("#commentQuery").value.trim().toLowerCase();
  let count = 0;
  for (const thread of document.querySelectorAll("dialog .thread")) {
    const before = count;
    for (const comment of thread.querySelectorAll(".comment")) {
      comment.hidden = !comment.textContent.toLowerCase().includes(needle);
      if (!comment.hidden) count++;
    }
    thread.hidden = before === count;
  }
  $("#matched").textContent = needle ? t("Найдено · ", "Matches · ") + count : "";
}

function selectDetailTab(tab) {
  detailTab = tab === "comments" ? "comments" : "overview";
  for (const button of document.querySelectorAll(".detail-tabs button")) {
    const active = button.dataset.action === detailTab;
    button.setAttribute("aria-pressed", String(active));
    $("#detail-" + button.dataset.action).hidden = !active;
  }
}

async function openRow(id, silent = false, tab = "overview") {
  const ticket = epoch;
  activeRow = id;
  const title = r => r.number ? "ECN " + r.number : rowName(r);
  if (!silent) {
    detailVersion = null;
    detailTab = tab;
    modal("ECN", empty(t("Загрузка…", "Loading…")));
  }
  try {
    const row = await request("rows/" + encodeURIComponent(id));
    if (ticket !== epoch || activeRow !== id) return;
    // A heartbeat refresh should not interrupt reading, text selection or search.
    const revision = JSON.stringify([row, data.commentsAt, savedMode()]);
    if (silent && detailVersion === revision) return;
    const search = $("#commentQuery")?.value || "";
    const info = [[t("Материал", "Material"), row.item], [t("Клиент", "Customer"), row.customer],
      [t("Автор", "Requested by"), row.by], [t("Площадка", "Site"), row.site], [t("Приоритет", "Priority"), row.priority],
      [t("Обновлено", "Updated"), full(row.updated)]];
    modal(title(row), `<div class="detail-tabs">
      <button data-action="overview">${t("Обзор", "Overview")}</button>
      <button data-action="comments">${icon("comment", 16)} ${t("Комментарии", "Comments")} · ${row.comments}</button>
      </div><section class="rowinfo" id="detail-overview">${rowBadge(row)}<h3>${escape(row.title)}</h3>
      <p class="bodytext">${escape(row.description)}</p>
      <dl>${info.filter(([, v]) => v).map(([key, value]) => `<dt>${key}</dt><dd>${escape(value)}</dd>`).join("")}</dl>
      <h3>${t("Вложения", "Attachments")} · ${row.files}</h3>
      ${row.attachments.map(a => `<p class="filename">${icon("paperclip", 15)} ${escape(a.name)}</p>`).join("")}
      ${savedMode() && !data.savedWorkspace ? "" : `<a class="primary" href="./app/?view=workspace&amp;row=${encodeURIComponent(id)}&amp;tab=overview">${t("Открыть в JARVIS","Open in JARVIS")} ${icon("arrowRight",16)}</a>`}
      ${sheetLink()}</section>
      <section class="rowinfo" id="detail-comments" hidden>
        <small>${t("Последняя синхронизация", "Last sync")} · ${full(data.commentsAt)} · ${t("Нью-Йорк", "New York")}</small>
        ${discussions(row)}
      </section>`);
    selectDetailTab(detailTab);
    if ($("#commentQuery")) {
      $("#commentQuery").value = search;
      $("#commentQuery").oninput = filterComments;
      if (search) filterComments();
    }
    detailVersion = revision;
  } catch (e) {
    if (ticket !== epoch || activeRow !== id) return;
    detailVersion = null;
    if (e.message === "unauthorized" || e.message === "not_configured") return showLogin("expired");
    modal("ECN", empty(message(e.message)));
  }
}

function navigate(to, filter = "") {
  page = to;
  status = filter;
  query = "";
  feed = "all";
  limit = 8;
  render();
  window.scrollTo(0, 0);
}

document.addEventListener("click", async event => {
  const button = event.target.closest("button");
  if (!button) return;
  const { page: to, action, row } = button.dataset;
  if (row) return openRow(row);
  if (to) return navigate(to);
  switch (action) {
    case "overview":
    case "comments":
      selectDetailTab(action);
      $(".modalbody").scrollTop = 0;
      return;
    case "language":
      language = t("en", "ru");
      document.documentElement.lang = language;
      localStorage.setItem("jarvis-web-lang", language);
      return data ? render() : showLogin();
    case "refresh": return refresh();
    case "logout":
      ++epoch;
      clearTimeout(timer);
      $("#panel").hidden = true;
      closeDetail();
      try {
        await request("logout", {});
        try { sessionStorage.removeItem("ecn-comment-drafts"); } catch { /* Storage disabled */ }
        signouts?.postMessage("logout");
        showLogin();
      }
      catch {
        showLogin();
        $("#loginError").textContent = t("Сервер не подтвердил выход. Закрой браузер и очисти данные сайта.",
          "Sign-out was not confirmed. Close the browser and clear site data.");
      }
      return;
    case "more": limit += 12; return render();
    case "reminders": return navigate("reminders");
    case "workspace":
    case "list": return navigate("list");
    case "initial": return navigate("list", data.rows.find(initial)?.status || "Initial Review");
    case "numbers": feed = "numbers"; limit = 8; render(); return $(".feed").scrollIntoView({ block: "nearest" });
    case "close": return closeDetail();
    case "checks": return checkHistory();
  }
});
document.addEventListener("change", e => {
  if (e.target.id === "feed") { feed = e.target.value; limit = 8; render(); }
});
$("dialog").addEventListener("cancel", closeDetail);
document.addEventListener("visibilitychange", () => {
  if (document.hidden) clearTimeout(timer);
  else if (data || !$("form")) refresh();
});
window.addEventListener("pageshow", event => { if (event.persisted) refresh(); });
document.documentElement.lang = language;
refresh();
