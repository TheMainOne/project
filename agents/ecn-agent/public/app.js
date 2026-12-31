import { t, locale, manualMode } from "./i18n.js";
import { createReviewPanel } from "./review.js";
import { sapPanel } from "./sap-plan.js";
import { learningPanel } from "./learning-links.js";
import { showAttention } from "./attention.js";
import { guidancePanel } from "./guidance.js";
const $ = id => document.getElementById(id);
let current = null;
let page = 0;
let loading = false;
let controlBusy = false;
let selectedId = null;
let selectedRow = null;
let selectedTab = "details";
let commentReadingPosition = null;
let detailTicket = 0;
let lastRowsKey = "";
let lastEventsKey = "";
let activeView = "sheet";
let sheetView = "table";
try { if (localStorage.getItem("ecn-sheet-view") === "cards") sheetView = "cards"; } catch {}
let lastBoardKey = "";
let returnFocus = null;
const drafts = new Map();
let seenPending = new Set();
const perPage = 100;
const detailTabs = ["comments", "attachments", "ai","sap"];
const detailPanels = ["detail-content", "comments-content", "attachments-content", "ai-content","sap-content"];
try {
  const saved = JSON.parse(sessionStorage.getItem("ecn-comment-drafts") || "[]");
  if (Array.isArray(saved)) for (const [id, draft] of saved) {
    if (/^[1-9]\d*$/.test(id) && draft && typeof draft.text === "string") drafts.set(id, { ...draft, busy: false, file: null });
  }
} catch {}

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function date(value) {
  if (!value) return "—";
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? String(value) : parsed.toLocaleString(locale, { dateStyle: "short", timeStyle: "short" });
}
function report(message) {
  $("alert").textContent = message || "";
  $("alert").hidden = !message;
}
async function request(path, method = "GET", body) {
  const headers = { "X-ECN-UI": "1" };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const response = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: "no-store", signal: AbortSignal.timeout(15_000) });
  const data = await response.json();
  if (!response.ok) { const error = new Error(data.error || t("Ошибка запроса.", "Request failed.")); error.status = response.status; throw error; }
  return data;
}
function visibleRows() {
  const search = $("search").value.toLocaleLowerCase(locale).trim();
  const filter = $("filter").value;
  const rows = (current?.rows || []).filter(row => {
    if (filter === "active" && !row.active) return false;
    if (filter === "without-number" && (row.ecnNumber || !row.active)) return false;
    if (filter === "with-comments" && !row.commentCount) return false;
    if (filter === "with-attachments" && !row.attachmentCount) return false;
    if (filter === "unread" && !row.unreadCommentCount) return false;
    if (!["active", "without-number", "all", "with-comments", "with-attachments", "unread"].includes(filter) && row.status !== filter) return false;
    return !search || [row.ecnNumber, row.site, row.itemNumber, row.itemDescription, row.status, row.requestedBy, ...Object.values(row.gridValues || {})]
      .some(value => String(value || "").toLocaleLowerCase(locale).includes(search));
  });
  const order = $("sort").value;
  return rows.sort((a, b) => {
    if (order === "modified") return String(b.modifiedAt || "").localeCompare(String(a.modifiedAt || "")) || a.rowNumber - b.rowNumber;
    if (order === "comments") return String(b.lastCommentAt || "").localeCompare(String(a.lastCommentAt || "")) || a.rowNumber - b.rowNumber;
    return a.rowNumber - b.rowNumber;
  });
}
function renderRows() {
  const rows = visibleRows();
  $("grid-scroll").hidden = sheetView === "cards";
  $("card-board").hidden = sheetView !== "cards";
  $("previous").hidden = sheetView === "cards";
  $("next").hidden = sheetView === "cards";
  $("page-info").hidden = sheetView === "cards";
  if (sheetView === "cards") renderBoard(rows);
  page = Math.min(page, Math.max(0, Math.ceil(rows.length / perPage) - 1));
  const displayed = rows.slice(page * perPage, (page + 1) * perPage);
  if (sheetView === "table") renderGrid(displayed);
  $("empty").hidden = rows.length > 0;
  $("empty").replaceChildren(element("strong", current?.lastSyncAt ? t("Строк не найдено", "No matching rows") : t("Ожидание ECF", "Waiting for ECF")), element("span", current?.lastSyncAt ? t("Попробуй другой фильтр или поисковый запрос.", "Try another filter or search term.") : t("После подключения здесь появятся строки таблицы.", "Sheet rows will appear here once connected.")));
  $("result-count").textContent = t("Строк: ", "Rows · ") + rows.length;
  $("page-info").textContent = rows.length ? (page * perPage + 1) + "–" + Math.min((page + 1) * perPage, rows.length) + t(" из ", " of ") + rows.length : "";
  $("previous").disabled = page === 0;
  $("next").disabled = (page + 1) * perPage >= rows.length;
  document.querySelectorAll("[data-filter]").forEach(button => button.classList.toggle("active", button.dataset.filter === $("filter").value));
}
const gridFields = {
  "ecn number": ["number","ecnNumber"], "status": ["status","status"], "comment/updates": ["updates"],
  "ecn type": ["type","ecnType"], "priority": ["priority","priority"], "requested by": ["person","requestedBy"],
  "site location": ["site","site"], "customer": ["customer"], "customer dependent?": ["flag"],
  "customer depenant?": ["flag"], "comments / updates": ["updates"],
  "item number": ["item","itemNumber"], "item description": ["description","itemDescription"],
  "effective when": ["normal","implementation"], "description of change or new or discontinued item": ["description","description"]
};
const legacyColumns = ["ECN Number","Status","ECN Type","Priority","Requested By","Site Location","Item Number","Item Description","Effective When","Description of Change or New or Discontinued Item"]
  .map(title => ({columnId:title,title}));
let gridSelection = null;
let lastGridHeader = "";
function gridColumnKind(column) {
  return gridFields[column.title.toLowerCase().trim()]?.[0] || (column.type?.includes("CONTACT") ? "contact" : "normal");
}
function gridCellElement(tag, column) {
  const cell = element(tag, undefined, "grid-col-" + gridColumnKind(column));
  if (column.width) cell.style.setProperty("--column-width", column.width + "px");
  return cell;
}
function gridHeader(columns) {
  const signature = JSON.stringify(columns.map(c => [c.columnId, c.title, c.type, c.locked, c.width]));
  if (signature === lastGridHeader) return;
  lastGridHeader = signature;
  const first = columns[0];
  const pinnedWidth = gridColumnKind(first) === "number" ? (first.width || 132) : 0;
  $("grid-scroll").style.setProperty("--pinned-number-width", pinnedWidth + "px");
  const gutter = element("th",undefined,"grid-gutter");
  gutter.scope = "col"; gutter.setAttribute("aria-label",t("Строка, вложения и обсуждения", "Row, attachments and conversations"));
  const icons = element("span",undefined,"grid-gutter-icons"); icons.setAttribute("aria-hidden","true");
  icons.append($("attachment-icon").content.cloneNode(true),$("message-icon").content.cloneNode(true));
  gutter.append(icons);
  const fragment = document.createDocumentFragment(); fragment.append(gutter);
  for (const column of columns) {
    const th = gridCellElement("th", column);
    th.scope = "col";
    const body = element("div",undefined,"grid-cell grid-heading");
    body.append(element("span",column.title));
    if (column.locked) {
      const lock = element("span",undefined,"grid-lock"); lock.title = t("Колонка заблокирована в Smartsheet", "Column locked in Smartsheet");
      lock.setAttribute("role","img"); lock.setAttribute("aria-label",lock.title); body.append(lock);
    }
    th.append(body); fragment.append(th);
  }
  $("grid-head").replaceChildren(fragment);
}
const gridStatusColors = new Map([
  ["initial review","review"],["in preparation","prep"],["sent for approvals","approvals"],["approved","approved"],
  ["approved - awaiting further action","awaiting"],["complete and closed","closed"],["declined","declined"],
  ["deleted/canceled","declined"],["on hold","hold"]
]);
function drawGridCell(row,column) {
  const key = column.title.toLowerCase().trim(), kind = gridColumnKind(column);
  const value = String(row.gridValues?.[column.columnId] ?? row[gridFields[key]?.[1]] ?? "");
  const td = gridCellElement("td", column);
  td.dataset.columnId = column.columnId;
  const content = element("div",undefined,"grid-cell");
  if (kind === "number") {
    const link = element("button",value || t("Без номера", "Unnumbered"),"row-link"); link.type = "button";
    link.dataset.rowId = row.id; link.dataset.target = "details";
    link.addEventListener("click",() => openRow(row.id,"details")); content.append(link);
  } else if (kind === "person" && value) {
    const avatar = element("span",initials(value),"grid-avatar");
    const hash = Array.from(value).reduce((n,c) => (n*31+c.charCodeAt(0)) >>> 0,0);
    avatar.dataset.color = String(hash%6); avatar.setAttribute("aria-hidden","true");
    content.append(avatar,element("span",value,"grid-contact-text"));
  } else content.textContent = value;
  const normalized = value.trim().toLowerCase();
  if (kind === "status" && gridStatusColors.has(normalized)) td.dataset.fill = gridStatusColors.get(normalized);
  if (kind === "priority" && ["urgent","standard"].includes(normalized)) td.dataset.fill = normalized;
  if (value) content.title = value;
  td.append(content); return td;
}
function selectGridCell(td,focus = false) {
  const tr = td?.closest("tr");
  const next = tr?.dataset.rowId ? {rowId:tr.dataset.rowId,columnId:td.dataset.columnId} : null;
  $("rows").querySelector(".grid-selection")?.classList.remove("grid-selection");
  $("rows").querySelector(".grid-cell-selected")?.classList.remove("grid-cell-selected");
  if (next) {
    tr.classList.add("grid-selection"); td.classList.add("grid-cell-selected");
    if (focus) { $("grid-scroll").focus({preventScroll:true}); td.scrollIntoView({block:"nearest",inline:"nearest"}); }
  }
  const previousId = gridSelection?.rowId;
  gridSelection = next;
  if (previousId !== next?.rowId) document.dispatchEvent(new CustomEvent("gridselectionchange",{detail:{rowId:next?.rowId || null}}));
}
function renderGrid(displayed) {
  const columns = current?.sheet?.columns?.length ? current.sheet.columns : legacyColumns;
  gridHeader(columns);
  const key = JSON.stringify([displayed,selectedId,lastGridHeader,current?.attachmentsLoaded]);
  if (key === lastRowsKey) return;
  lastRowsKey = key;
  const focus = document.activeElement?.closest("#rows button")?.dataset;
  const fragment = document.createDocumentFragment();
  for (const row of displayed) {
    const tr = element("tr",undefined,row.id === selectedId ? "selected" : "");
    tr.dataset.rowId = row.id;
    const td = element("td",undefined,"grid-gutter"); td.dataset.columnId = "gutter";
    const tools = element("div",undefined,"grid-row-tools");
    tools.append(element("span",String(row.rowNumber),"grid-row-number"),rowAction(row,"attachments"),rowAction(row,"comments"));
    td.append(tools); tr.append(td);
    for (const column of columns) tr.append(drawGridCell(row,column));
    fragment.append(tr);
  }
  $("rows").replaceChildren(fragment);
  if (gridSelection) {
    const tr = Array.from($("rows").rows).find(row => row.dataset.rowId === gridSelection.rowId);
    selectGridCell(tr && Array.from(tr.cells).find(cell => cell.dataset.columnId === gridSelection.columnId));
  }
  if (focus) [...$("rows").querySelectorAll("button")].find(b => b.dataset.rowId === focus.rowId && b.dataset.target === focus.target)?.focus({preventScroll:true});
}
$("rows").addEventListener("click",event => {
  const td = event.target.closest("td");
  if (td) selectGridCell(td);
},true);
$("rows").addEventListener("dblclick",event => {
  const row = event.target.closest("tr");
  if (row?.dataset.rowId && !event.target.closest("button")) void openRow(row.dataset.rowId,"details");
});
$("grid-scroll").addEventListener("keydown",event => {
  if (event.target !== $("grid-scroll")) return;
  const rows = $("rows").rows, td = $("rows").querySelector(".grid-cell-selected");
  if (!rows.length) return;
  if (event.key === "Enter" && gridSelection) { event.preventDefault(); void openRow(gridSelection.rowId,"details"); return; }
  if (!["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)) return;
  event.preventDefault();
  const r = td?.parentNode.sectionRowIndex ?? 0, c = td?.cellIndex ?? 0;
  const tr = rows[Math.max(0,Math.min(rows.length-1,r + (event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0)))];
  selectGridCell(tr.cells[Math.max(0,Math.min(tr.cells.length-1,c + (event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0)))],true);
});

function rowAction(row, kind) {
  const isComments = kind === "comments";
  const count = isComments ? row.commentCount : row.attachmentCount;
  const button = element("button", undefined, (isComments ? "comment-button" : "attachment-button") + (count ? " has-" + kind : "") + (isComments && row.unreadCommentCount ? " unread" : ""));
  button.type = "button";
  button.dataset.rowId = row.id; button.dataset.target = kind;
  const name = isComments ? t("Комментарии", "Comments") : t("Вложения", "Attachments");
  const loaded = isComments ? current.commentsLoaded : current.attachmentsLoaded;
  const unread = isComments && row.unreadCommentCount ? t(" · Новых или изменённых: ", " · New or updated · ") + row.unreadCommentCount : "";
  const summary = loaded ? String(count || 0) + unread : t("ещё не загружены", "not yet loaded");
  button.title = name + ": " + summary;
  button.setAttribute("aria-label", name + " ECN " + (row.ecnNumber || t("без номера", "without a number")) + ": " + summary);
  button.append($(isComments ? "message-icon" : "attachment-icon").content.cloneNode(true), element("span", String(count || 0)));
  button.addEventListener("click", () => openRow(row.id, kind));
  return button;
}
function initials(value) {
  return String(value || "?").split(/[\s.@_-]+/).filter(Boolean).slice(0, 2).map(word => word[0]).join("").toUpperCase();
}
function renderBoard(rows) {
  const options = current?.sheet?.columns?.find(column => column.title.toLocaleLowerCase() === "status")?.options || ["In Preparation", "Initial Review", "Sent for Approvals", "Approved", "Approved - Awaiting Further Action", "Customer Notification", "Complete and Closed"];
  const statuses = [...new Set([...(rows.some(row => !row.status) ? [""] : []), ...options, ...rows.map(row => row.status || "")])];
  const key = JSON.stringify([rows, statuses, selectedId]);
  if (key === lastBoardKey) return;
  lastBoardKey = key;
  const focused = document.activeElement?.closest("#card-board button");
  const focus = focused ? { id: focused.dataset.rowId, target: focused.dataset.target } : null;
  const scrolls = new Map([...$("card-board").querySelectorAll(".card-lane-rows")].map(node => [node.dataset.status, node.scrollTop]));
  const fragment = document.createDocumentFragment();
  if (!rows.length) {
    const empty = element("div", undefined, "board-empty");
    empty.append(element("strong", current?.lastSyncAt ? t("Карточек не найдено", "No matching cards") : t("Ожидание ECF", "Waiting for ECF")), element("p", current?.lastSyncAt ? t("Попробуй другой фильтр или поисковый запрос.", "Try another filter or search term.") : t("После подключения здесь появятся ECN по статусам.", "ECNs will appear by status once connected.")));
    fragment.append(empty);
  } else for (const status of statuses) {
    const group = rows.filter(row => (row.status || "") === status);
    const lane = element("section", undefined, "card-lane");
    const heading = element("h2"); heading.title = status || t("Без статуса", "Uncategorized");
    heading.append(element("span", status || t("Без статуса", "Uncategorized")), element("b", String(group.length)));
    lane.append(heading);
    const list = element("div", undefined, "card-lane-rows"); list.dataset.status = status;
    if (!group.length) list.append(element("p", t("Нет ECN", "No ECNs"), "empty-lane"));
    for (const row of group) {
      const card = element("article", undefined, "ecn-card" + (row.id === selectedId ? " selected" : "") + (/urgent/i.test(row.priority || "") ? " urgent" : ""));
      const main = element("button", undefined, "card-main"); main.type = "button";
      main.dataset.rowId = row.id; main.dataset.target = "details";
      main.setAttribute("aria-label", t("Открыть ECN ", "Open ECN ") + (row.ecnNumber || t("без номера", "without a number")) + t(", строка ", ", row ") + row.rowNumber);
      main.append(element("strong", row.ecnNumber || t("Без номера", "Unnumbered"), "card-number"));
      if (row.ecnType) main.append(element("span", row.ecnType, "card-line"));
      if (row.requestedBy) {
        const requester = element("span", undefined, "card-requester");
        requester.append(element("span", initials(row.requestedBy), "avatar"), element("span", row.requestedBy));
        requester.title = row.requestedBy; main.append(requester);
      }
      for (const [value, label] of [[row.itemNumber, "Item Number"], [row.itemDescription, "Item Description"], [row.description, t("Описание изменения", "Change description")], [row.implementation, "Effective When"]]) {
        if (!value) continue;
        const line = element("span", value, "card-line"); line.title = label + ": " + value; main.append(line);
      }
      if (/urgent/i.test(row.priority || "")) main.append(element("span", row.priority, "card-priority"));
      main.addEventListener("click", () => openRow(row.id, "details"));
      const footer = element("div", undefined, "card-actions");
      footer.append(rowAction(row, "attachments"), rowAction(row, "comments"), element("span", t("Строка ", "Row ") + row.rowNumber, "card-row-number"));
      card.append(main, footer); list.append(card);
    }
    lane.append(list); fragment.append(lane);
  }
  $("card-board").replaceChildren(fragment);
  for (const list of $("card-board").querySelectorAll(".card-lane-rows")) list.scrollTop = scrolls.get(list.dataset.status) || 0;
  if (focus) [...$("card-board").querySelectorAll("button")].find(button => button.dataset.rowId === focus.id && button.dataset.target === focus.target)?.focus({ preventScroll: true });
}
function renderEvents() {
  const key = JSON.stringify(current.events);
  if (key === lastEventsKey) return;
  lastEventsKey = key;
  const fragment = document.createDocumentFragment();
  for (const event of current.events) {
    const isComment = event.kind.startsWith("comment_");
    const isAttachment = event.kind.startsWith("attachment_");
    const isError = ["error", "numbering_error", "numbering_conflict"].includes(event.kind);
    const item = element("li", undefined, "event" + (isError ? " error" : isComment ? " comment-event" : isAttachment ? " attachment-event" : ""));
    item.append(element("time", date(event.at)));
    if (event.rowId && current.rows.some(row => row.id === event.rowId)) {
      const button = element("button", event.message);
      button.addEventListener("click", () => { showView("sheet"); void openRow(event.rowId, isComment ? "comments" : isAttachment ? "attachments" : "details"); });
      item.append(button);
    } else item.append(element("span", event.message));
    fragment.append(item);
  }
  $("events").replaceChildren(fragment);
  $("journal-empty").hidden = current.events.length > 0;
}
function render() {
  $("jarvis-link").hidden = !current?.jarvisEnabled;
  $("chat-link").hidden = !current?.chatEnabled;
  $("control-link").hidden = !current?.controlEnabled;
  showAttention(current?.proactive);
  $("control-link").textContent=t("Управление","Control Panel");
  $("learning-link").hidden = !current?.learningEnabled;
  $("learning-link").textContent=t("Обучение","Learning");
  $("tab-sap").hidden=!current?.sapPlanEnabled;
  if (selectedTab==="sap" && !current?.sapPlanEnabled) setTab("comments");
  const numberingEnabled = current.numbering?.enabled ?? current.mode === "auto_number";
  const manual = current.monitor.manualOnly;
  const labels = { needs_token: t("Нужен токен", "Token required"), error: t("Ошибка проверки", "Sync failed"), syncing: t("Загрузка ECF", "Loading ECF"), paused: t("На паузе", "Paused"), watching: numberingEnabled ? t("Агент активен", "Agent active") : t("Наблюдение активно", "Monitoring active") };
  const connection = manual && current.monitor.state === "watching" ? "manual" : current.monitor.state;
  $("connection").lastElementChild.textContent = connection === "manual" ? manualMode.label : labels[connection] || t("Подключение", "Connecting");
  $("connection").dataset.state = connection;
  $("connection").title = manual ? manualMode.hours : "";
  const permalink = current.sheet?.permalink;
  $("sheet-original").hidden = !/^https:\/\/app\.smartsheet\.com\//i.test(permalink || "");
  if (!$("sheet-original").hidden) $("sheet-original").href = permalink;
  $("agent-mode").textContent = manual ? manualMode.label : numberingEnabled ? t("Автонумерация", "Auto-numbering") : t("Наблюдение", "Monitoring");
  $("numbering-status").hidden = manual || !numberingEnabled;
  $("numbering-status").textContent = numberingEnabled ? t("Номера: Initial Review + пустой ECN Number · дата создания", "Auto-numbering · Initial Review with an empty ECN Number · creation date") : "";
  $("last-sync").textContent = current.lastSyncAt ? t("Проверено ", "Last checked ") + date(current.lastSyncAt) + t(" · Строк: ", " · Rows · ") + current.counts.all : t("Первый снимок ещё не получен", "Waiting for the first snapshot");
  $("pause").textContent = current.paused ? t("Продолжить", "Resume") : t("Пауза", "Pause");
  $("pause").hidden = !!manual && !current.paused;
  $("pause").disabled = $("pause").hidden || !current.tokenConfigured || controlBusy;
  $("sync").title = manual ? manualMode.hint : "";
  $("sync").disabled = !current.tokenConfigured || current.monitor.running || controlBusy;
  $("sync").textContent = current.monitor.running ? t("Загрузка…", "Loading…") : manual ? manualMode.sync : t("Проверить сейчас", "Check now");
  const numberingError = current.numbering?.error;
  const errors = [];
  if (current.monitor.error && current.monitor.error !== numberingError) errors.push(current.monitor.error);
  if (numberingError) errors.push(t("Автонумерация: ", "Auto-numbering · ") + numberingError);
  report(errors.join(" "));
  const notices = [];
  if (!current.tokenConfigured) notices.push(t("Добавь SMARTSHEET_API_TOKEN в agents/ecn-agent/.env и перезапусти npm start.", "Add SMARTSHEET_API_TOKEN to agents/ecn-agent/.env and restart the agent with npm start."));
  if (current.paused && !manual) notices.push(numberingEnabled ? t("Автопроверка на паузе. «Проверить сейчас» обновит данные и заполнит пустой ECN Number у строк Initial Review.", "Automatic checks are paused. “Check now” will refresh the data and assign missing ECN numbers to rows in Initial Review.") : t("Автопроверка на паузе. Кнопка «Проверить сейчас» загрузит строки, комментарии и вложения один раз.", "Automatic checks are paused. “Check now” will fetch rows, comments and attachments once."));
  if (current.sheet?.unavailableApprovals?.length) notices.push(t("Поля согласования требуют сверки: ", "Check approval fields for ") + current.sheet.unavailableApprovals.join(", ") + ".");
  if (current.monitor.error && current.lastSyncAt) notices.push(t("Показан сохранённый снимок от ", "Showing the saved snapshot from ") + date(current.lastSyncAt) + ".");
  if (current.lastSyncAt && !current.commentsLoaded) notices.push(t("Комментарии ещё не загружены. Дождись успешной проверки или нажми «Проверить сейчас».", "Comments have not loaded yet. Wait for the next successful sync or select “Check now”."));
  if (current.lastSyncAt && !current.attachmentsLoaded) notices.push(t("Вложения ещё не загружены. Дождись успешной проверки или нажми «Проверить сейчас».", "Attachments have not loaded yet. Wait for the next successful sync or select “Check now”."));
  if (current.counts.unavailableCommentAttachments) notices.push(t("Вложения с недоступным исходным комментарием (", "Attachments with unavailable source comments (") + current.counts.unavailableCommentAttachments + t(") пока не привязаны к ECN. Агент проверит их снова.", ") are still unlinked. The agent will check again."));
  $("notice").textContent = notices.join(" "); $("notice").hidden = !notices.length;
  for (const key of ["active", "withoutNumber", "initialReview", "awaitingApprovals", "unreadComments"]) $("count-" + key).textContent = current.lastSyncAt ? String(current.counts[key] || 0) : "—";
  $("followup-count").textContent = String(current.followupCount || 0);
  $("rail-unread").textContent = current.counts.unreadComments > 99 ? "99+" : String(current.counts.unreadComments || 0);
  $("rail-unread").hidden = !current.counts.unreadComments;
  $("comment-total").textContent = current.commentsLoaded ? t("Комментариев: ", "Comments · ") + current.counts.comments + t(" · Проверены ", " · Checked ") + date(current.commentsSyncAt) : t("Комментарии ещё не загружены", "Comments have not loaded yet");
  $("attachment-total").textContent = current.attachmentsLoaded ? t("Вложений: ", "Attachments · ") + (current.counts.attachments || 0) + t(" · Проверены ", " · Checked ") + date(current.attachmentsSyncAt) : t("Вложения ещё не загружены", "Attachments have not loaded yet");
  $("poll-interval").textContent = manual ? manualMode.hours : t("Интервал · ", "Interval · ") + current.pollSeconds + t(" с", " s");
  renderRows(); renderEvents(); refreshComposerState();
}
function dialogAvatar(name) {
  let tone = 0;
  for (const char of name) tone = (tone + char.codePointAt(0)) % 6;
  const avatar = element("span", initials(name), "avatar row-avatar tone-" + tone);
  avatar.setAttribute("aria-hidden", "true");
  return avatar;
}
function rowFact(label, value, type) {
  const part = element("div", undefined, "fact");
  const content = element("dd", value || "");
  if (!value) content.setAttribute("aria-label", t("Пусто", "Empty"));
  if (value && ["CONTACT_LIST","MULTI_CONTACT_LIST"].includes(type)) {
    const person = element("span", undefined, "field-contact");
    person.append(dialogAvatar(value), element("span", value));
    content.replaceChildren(person);
  }
  part.append(element("dt", label), content);
  return part;
}
function renderDetails(row) {
  const advice=Array.isArray(row.learningGuide)
    ? [learningPanel(row.id,row.learningGuide,undefined,({kind})=>kind==="comment" ? {text:drafts.get(row.id)?.text} : null)] : [];
  if (row.ecnNumber && row.active!==false) advice.unshift(guidancePanel(row.id,row.ecnNumber,{
    approvals:/^initial review$/i.test(row.status), previous:$("detail-content").querySelector(".guidance"),
  }));
  const facts = element("dl", undefined, "facts");
  if (row.fields?.length) {
    for (const field of row.fields) {
      const fact = rowFact(field.title, field.value, field.type);
      if (field.locked) { const lock = element("span", undefined, "field-lock"); lock.title = t("Заблокировано в Smartsheet", "Locked in Smartsheet"); lock.setAttribute("role", "img"); lock.setAttribute("aria-label", lock.title); fact.firstElementChild.append(lock); }
      facts.append(fact);
    }
    $("detail-content").replaceChildren(...advice,facts);
    return;
  }
  facts.append(rowFact("ECN Status", row.status), rowFact("Site", row.site), rowFact("Item Number", row.itemNumber), rowFact("Item Description", row.itemDescription), rowFact("Requested By", row.requestedBy), rowFact(t("Создана строка", "Row created"), date(row.createdAt)), rowFact(t("Изменена строка", "Row modified"), date(row.modifiedAt)));
  const approvals = element("div", undefined, "approvals");
  for (const approval of row.approvals || []) {
    const block = element("div", undefined, "approval");
    const contacts = approval.contacts.map(contact => [contact.name, contact.email].filter(Boolean).join(" · ")).join("\n");
    block.append(element("strong", approval.department), element("span", contacts || t("Контакт не указан", "No contact specified"), "approval-person"), element("span", approval.available ? approval.status || t("Поле ответа пусто", "No response recorded") : t("Колонка недоступна", "Column unavailable"), "approval-status"));
    approvals.append(block);
  }
  $("detail-content").replaceChildren(...advice,facts, element("h3", t("Описание изменения", "Change description")), element("p", row.description || t("Описание отсутствует.", "No description provided."), "change-description"), element("h3", t("Текущие согласующие", "Current approvers")), approvals);
}
function byCommentCreation(a, b) {
  const createdA = Date.parse(a.createdAt) || 0;
  const createdB = Date.parse(b.createdAt) || 0;
  return createdA - createdB || a.id.localeCompare(b.id);
}
function rememberCommentPosition() {
  const panel = $("comments-content");
  if (panel.hidden) return;
  // A reader at the end follows incoming comments. Otherwise keep the same message in view.
  if (panel.scrollHeight - panel.clientHeight - panel.scrollTop <= 2) {
    commentReadingPosition = null;
    return;
  }
  const top = panel.getBoundingClientRect().top;
  const anchor = [...panel.querySelectorAll(".comment")].find(item => item.getBoundingClientRect().bottom > top);
  commentReadingPosition = {
    id: anchor?.id,
    offset: anchor ? anchor.getBoundingClientRect().top - top : 0,
    scrollTop: panel.scrollTop,
  };
}
function restoreCommentPosition() {
  const panel = $("comments-content");
  if (panel.hidden) return;
  if (!commentReadingPosition) {
    panel.scrollTop = panel.scrollHeight;
    return;
  }
  const { id, offset, scrollTop } = commentReadingPosition;
  const anchor = id && $(id);
  if (anchor) panel.scrollTop += anchor.getBoundingClientRect().top - panel.getBoundingClientRect().top - offset;
  else panel.scrollTop = scrollTop;
}
function renderComments(row) {
  const fragment = document.createDocumentFragment();
  if (!row.commentsLoaded) {
    fragment.append(element("p", t("Комментарии ещё не загружены. Нажми «Проверить сейчас».", "Comments have not loaded yet. Select “Check now”."), "empty"));
  } else if (!row.commentCount) {
    fragment.append(element("p", t("В этой строке пока нет комментариев.", "No comments on this row yet."), "empty"));
  } else {
    const threads = row.discussions
      .filter(thread => thread.comments.length)
      .map(thread => ({ ...thread, comments: [...thread.comments].sort(byCommentCreation) }))
      .sort((a, b) => byCommentCreation(a.comments.at(-1), b.comments.at(-1)));
    const unread = new Set(row.unreadCommentIds);
    for (const thread of threads) {
      const section = element("section", undefined, "thread"); section.setAttribute("aria-label", t("Обсуждение", "Conversation"));
      thread.comments.forEach((comment, index) => {
        const item = element("article", undefined, "comment" + (index ? " reply" : "") + (unread.has(comment.id) ? " new" : ""));
        item.id = "comment-" + comment.id;
        const head = element("div", undefined, "comment-head");
        const name = comment.author.name || comment.author.email || t("Автор не указан", "Unknown author");
        const label = element("span", name, "comment-author"); label.title = comment.author.email || name;
        const timestamp = element("time", date(comment.createdAt) + (comment.modifiedAt && comment.modifiedAt !== comment.createdAt ? t(" · изменён ", " · edited ") + date(comment.modifiedAt) : ""), "comment-date");
        if (comment.createdAt) timestamp.dateTime = comment.createdAt;
        head.append(dialogAvatar(name), label);
        if (unread.has(comment.id)) head.append(element("span", t("Новое / изменено", "New / edited"), "new-label"));
        item.append(head, element("p", comment.text || t("Комментарий без текста.", "Comment without text."), "comment-text"));
        const attached = (row.attachments || []).filter(attachment => attachment.parentType === "COMMENT" && attachment.parentId === comment.id);
        if (attached.length) {
          const links = element("div", undefined, "comment-attachments");
          for (const attachment of attached) {
            const link = element("a", undefined, "comment-file-link");
            link.append($("attachment-icon").content.cloneNode(true), element("span", attachment.name || t("Вложение", "Attachment")));
            link.href = "/api/rows/" + encodeURIComponent(row.id) + "/attachments/" + encodeURIComponent(attachment.id) + "/open";
            link.target = "_blank"; link.rel = "noopener noreferrer"; links.append(link);
          }
          item.append(links);
        }
        item.append(timestamp);
        section.append(item);
      });
      const reply = element("button", t("↳ Ответить", "↳ Reply"), "reply-button");
      reply.type = "button";
      reply.addEventListener("click", () => {
        const draft = draftFor(row.id);
        if (draft.busy || draft.operationId) return;
        draft.discussionId = thread.id;
        draft.replyName = thread.comments[0]?.author?.name || thread.comments[0]?.author?.email || t("обсуждение", "conversation");
        saveDrafts(); restoreComposer(); $("comment-text").focus();
      });
      section.append(reply);
      fragment.append(section);
    }
  }
  $("comments-content").replaceChildren(fragment);
}
function attachmentSize(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value)) || Number(value) < 0) return t("Размер не указан", "Size unknown");
  const size = Number(value);
  const formatter = new Intl.NumberFormat(locale, { maximumFractionDigits: 1 });
  return size >= 1024 ? formatter.format(size / 1024) + t(" МБ", " MB") : formatter.format(size) + t(" КБ", " KB");
}
function renderAttachments(row) {
  const fragment = document.createDocumentFragment();
  fragment.append(element("p", t("Файлы и ссылки, прикреплённые к строке ECN и её комментариям. Файлы для ИИ можно выбрать на вкладке «ИИ-разбор».", "Files and links attached to this ECN row and its comments. Select files for analysis in the AI review tab."), "conversation-note"));
  if (!row.attachmentsLoaded) {
    fragment.append(element("p", t("Вложения ещё не загружены. Нажми «Проверить сейчас».", "Attachments have not loaded yet. Select “Check now”."), "empty"));
  } else if (!row.attachments?.length) {
    fragment.append(element("p", t("У этой строки и её комментариев пока нет вложений.", "No attachments on this row or its comments yet."), "empty"));
  } else {
    const list = element("ul", undefined, "attachment-list");
    const attachments = [...row.attachments].sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")) || String(a.name || "").localeCompare(String(b.name || ""), locale));
    for (const attachment of attachments) {
      const isFile = attachment.attachmentType === "FILE";
      const name = attachment.name || t("Вложение без названия", "Untitled attachment");
      const item = element("li", undefined, "attachment-card");
      const head = element("div", undefined, "attachment-head");
      const icon = element("span", undefined, "attachment-symbol");
      icon.append($("attachment-icon").content.cloneNode(true));
      head.append(icon, element("p", name, "attachment-name"));
      const labels = element("div", undefined, "attachment-labels");
      labels.append(element("span", isFile ? t("Файл · ", "File · ") + attachmentSize(attachment.sizeInKb) : t("Внешняя ссылка", "External link"), "attachment-type"));
      labels.append(element("span", attachment.parentType === "COMMENT" ? t("К комментарию", "On a comment") : t("К строке ECN", "On the ECN row")));
      const author = element("p", attachment.author?.name || attachment.author?.email || t("Автор не указан", "Unknown author"), "attachment-author");
      author.title = attachment.author?.email || "";
      const created = element("time", t("Добавлено · ", "Added · ") + date(attachment.createdAt), "attachment-date");
      if (attachment.createdAt && !Number.isNaN(new Date(attachment.createdAt).valueOf())) created.dateTime = new Date(attachment.createdAt).toISOString();
      const link = element("a", isFile ? t("Открыть файл ↗", "Open file ↗") : t("Открыть ссылку ↗", "Open link ↗"), "attachment-open");
      link.href = "/api/rows/" + encodeURIComponent(row.id) + "/attachments/" + encodeURIComponent(attachment.id) + "/open";
      link.target = "_blank"; link.rel = "noopener noreferrer";
      link.dataset.attachmentId = attachment.id;
      link.setAttribute("aria-label", (isFile ? t("Открыть файл ", "Open file ") : t("Открыть ссылку ", "Open link ")) + name + t(" в новой вкладке", " in a new tab"));
      item.append(head, labels, author, created, link);
      list.append(item);
    }
    fragment.append(list);
  }
  $("attachments-content").replaceChildren(fragment);
}
const reviewPanel = createReviewPanel({
  root: $("ai-content"), element, date,
  activeId: () => selectedTab === "ai" && selectedRow ? selectedId : null,
  addDraft(id, text) {
    if (id !== selectedId || !selectedRow) return false;
    const draft = draftFor(id);
    if (draft.busy || draft.operationId) throw new Error(t("Сначала проверь результат предыдущей отправки.", "Check the previous submission first."));
    const combined = draft.text.trim() ? draft.text + "\n\n" + text : text;
    if (combined.length > 10000) throw new Error(t("Черновик превышает лимит в 10 000 символов.", "Your draft exceeds the 10,000-character limit."));
    draft.text = combined; draft.message = ""; draft.operationStatus = null;
    saveDrafts(); $("comment-text").value = combined;
    setTab("comments"); refreshComposerState(); $("comment-text").focus();
    return true;
  },
});
const sapReviewPanel=createReviewPanel({root:$("sap-content"),element,date,specialist:sapPanel,
  activeId:()=>selectedTab==="sap" && selectedRow ? selectedId : null});
function setTab(tab, focus = false) {
  const wasComments = selectedTab === "comments";
  selectedTab = detailTabs.includes(tab) && !$("tab-"+tab).hidden ? tab : "comments";
  if (wasComments && selectedTab !== "comments" && selectedRow) rememberCommentPosition();
  $("ai-content").hidden = selectedTab !== "ai";
  $("sap-content").hidden=selectedTab!=="sap";
  if (selectedTab==="sap" && selectedRow) void sapReviewPanel.refresh();
  if (selectedTab === "ai" && selectedRow) void reviewPanel.refresh();
  $("comments-content").hidden = selectedTab !== "comments";
  $("attachments-content").hidden = selectedTab !== "attachments";
  $("comment-form").hidden = selectedTab !== "comments";
  for (const name of detailTabs) {
    $("tab-" + name).setAttribute("aria-selected", String(name === selectedTab));
    $("tab-" + name).tabIndex = name === selectedTab ? 0 : -1;
  }
  if (focus) $("tab-" + selectedTab).focus();
  if (selectedTab === "comments") {
    if (!wasComments) restoreCommentPosition();
    void markVisibleComments();
  }
}
function draftFor(id) {
  if (!drafts.has(id)) drafts.set(id, { text: "", file: null, fileMeta: null, operationId: null, operationStatus: null, busy: false, message: "", discussionId: null, replyName: "" });
  return drafts.get(id);
}
function saveDrafts() {
  try {
    sessionStorage.setItem("ecn-comment-drafts", JSON.stringify([...drafts].map(([id, draft]) => [id, { text: draft.text, fileMeta: draft.fileMeta, operationId: draft.operationId, operationStatus: draft.operationStatus, message: draft.message, discussionId: draft.discussionId, replyName: draft.replyName }])));
  } catch {}
}
function restoreComposer() {
  if (!selectedId) return;
  const draft = draftFor(selectedId);
  $("comment-text").value = draft.text;
  $("comment-file").value = "";
  refreshComposerState();
}
function refreshComposerState() {
  if (!selectedId) return;
  const draft = draftFor(selectedId);
  const locked = draft.busy || Boolean(draft.operationId);
  $("comment-text").disabled = locked;
  $("comment-file").disabled = locked && !(draft.operationStatus === "not_found" && draft.fileMeta && !draft.file);
  $("remove-comment-file").disabled = locked;
  $("cancel-reply").disabled = locked;
  $("comment-file-summary").hidden = !draft.fileMeta;
  $("comment-file-name").textContent = draft.fileMeta ? draft.fileMeta.name + (draft.file ? "" : t(" · выбери файл повторно", " · select the file again")) : "";
  $("comment-reply-target").hidden = !draft.discussionId;
  $("comment-reply-target").firstElementChild.textContent = draft.discussionId ? t("Ответ: ", "Reply to ") + draft.replyName : "";
  const status = $("comment-send-status");
  status.textContent = draft.message || "";
  status.hidden = !draft.message;
  status.dataset.kind = draft.operationStatus || "";
  $("retry-uncertain-comment").hidden = draft.operationStatus !== "uncertain";
  $("retry-uncertain-comment").disabled = draft.busy;
  const send = $("send-comment");
  send.textContent = draft.busy ? t("Выполняется…", "Working…") : draft.operationStatus === "not_found" ? t("Повторить запрос", "Retry request") : draft.operationId ? t("Проверить результат", "Check result") : t("Отправить", "Send");
  send.disabled = draft.busy || !current?.tokenConfigured || !selectedRow || (!draft.operationId && (!draft.text.trim() || Boolean(draft.fileMeta && !draft.file)));
  if (!current?.tokenConfigured && !draft.message) { status.textContent = t("Для отправки нужен токен Smartsheet в настройках агента.", "Add a Smartsheet token to the agent settings to send comments."); status.hidden = false; }
}
async function operationResponse(id, data, responseStatus = 200) {
  const draft = draftFor(id);
  const operation = data.operation;
  if (operation?.status === "sent") {
    draft.text = ""; draft.file = null; draft.fileMeta = null;
    draft.operationId = null; draft.operationStatus = "sent"; draft.discussionId = null; draft.replyName = "";
    draft.sentCommentId = operation.commentId;
    draft.message = t("Комментарий", "Comment") + (operation.attachmentIds?.length ? t(" и файл", " and file") : "") + t(" отправлен в Smartsheet. Обновляем обсуждение…", " sent to Smartsheet. Refreshing the conversation…");
    saveDrafts();
    if (selectedId === id) { $("comment-text").value = ""; $("comment-file").value = ""; }
    void update();
    return;
  }
  if (operation?.status === "pending") {
    draft.operationStatus = "pending";
    draft.message = t("Smartsheet обрабатывает комментарий. Проверяем результат…", "Smartsheet is processing the comment. Checking the result…");
    setTimeout(() => { if (!draft.busy && draft.operationStatus === "pending") void checkOperation(id); }, 2500);
  } else if (operation?.status === "uncertain") {
    draft.operationStatus = "uncertain";
    draft.message = operation.error || t("Результат не подтверждён. Нажми «Проверить результат».", "Delivery unconfirmed. Select “Check result”.");
    if (operation.discussionId) draft.message += t(" ID обсуждения ", " Conversation ID ") + operation.discussionId + ".";
    if (operation.commentId) draft.message += t(" ID комментария ", " Comment ID ") + operation.commentId + ".";
  } else if (operation?.status === "rejected" || (responseStatus >= 400 && responseStatus < 500)) {
    draft.operationId = null; draft.operationStatus = "rejected";
    draft.message = data.error || operation?.error || t("Комментарий не отправлен. Проверь данные и попробуй снова.", "Comment not sent. Check your input and try again.");
  } else {
    draft.operationStatus = "uncertain";
    draft.message = t("Не удалось подтвердить отправку. Нажми «Проверить результат».", "Could not confirm delivery. Select “Check result”.");
  }
  saveDrafts();
}
async function checkOperation(id, verify = false) {
  const draft = draftFor(id);
  if (!draft.operationId || draft.busy) return;
  draft.busy = true;
  if (selectedId === id) refreshComposerState();
  try {
    const path = "/api/rows/" + encodeURIComponent(id) + "/comment-operations/" + encodeURIComponent(draft.operationId);
    const response = await fetch(verify ? path + "/verify" : path, { method: verify ? "POST" : "GET",
      headers: { "X-ECN-UI": "1" }, cache: "no-store", signal: AbortSignal.timeout(verify ? 60000 : 15000) });
    const data = await response.json();
    if (response.status === 404) {
      draft.operationStatus = "not_found";
      draft.message = t("Агент ещё не зарегистрировал отправку. Можно повторить запрос с тем же идентификатором.", "The agent has not recorded this submission yet. You can retry with the same ID.");
      // Keep the same operation ID: a delayed original request must not create another comment.
    } else if (response.ok && data.operation) {
      await operationResponse(id, data, response.status);
    } else {
      draft.message = data.error || t("Проверка не завершена. Повтори проверку результата.", "Verification incomplete. Check the result again.");
    }
  } catch {
    draft.message = t("Нет ответа от агента. Черновик сохранён. Нажми «Проверить результат» после восстановления связи.", "Agent unavailable. Your draft is saved. Select “Check result” when the connection returns.");
  } finally {
    draft.busy = false; saveDrafts();
    if (selectedId === id) refreshComposerState();
  }
}
async function sendComment(event) {
  event.preventDefault();
  if (!selectedId) return;
  const id = selectedId;
  const draft = draftFor(id);
  if (draft.busy) return;
  if (draft.operationId && draft.operationStatus !== "not_found") { await checkOperation(id, true); return; }
  if (!draft.text.trim() || !selectedRow || !current?.tokenConfigured) return;
  if (draft.fileMeta && !draft.file) { draft.message = t("Выбери файл повторно перед отправкой.", "Select the file again before sending."); refreshComposerState(); return; }
  draft.operationId ||= crypto.randomUUID();
  draft.operationStatus = "pending"; draft.busy = true; draft.message = t("Отправляем в Smartsheet…", "Sending to Smartsheet…");
  saveDrafts(); refreshComposerState();
  const body = new FormData();
  body.append("operationId", draft.operationId); body.append("text", draft.text);
  if (draft.discussionId) body.append("discussionId", draft.discussionId);
  if (draft.file) body.append("file", draft.file);
  try {
    const response = await fetch("/api/rows/" + encodeURIComponent(id) + "/comments", { method: "POST", headers: { "X-ECN-UI": "1" }, body, signal: AbortSignal.timeout(120000) });
    const data = await response.json();
    await operationResponse(id, data, response.status);
  } catch {
    draft.message = t("Связь прервалась. Проверяем, был ли комментарий отправлен…", "Connection interrupted. Checking whether the comment was sent…");
    draft.operationStatus = "pending";
    setTimeout(() => void checkOperation(id), 500);
  } finally {
    draft.busy = false; saveDrafts();
    if (selectedId === id) refreshComposerState();
  }
}
async function markVisibleComments() {
  const row = selectedRow;
  if (!row?.unreadCommentCount || selectedTab !== "comments" || $("drawer").hidden || document.hidden) return;
  const key = row.id + ":" + row.commentsRevision;
  if (seenPending.has(key)) return;
  seenPending.add(key);
  try {
    await request("/api/rows/" + row.id + "/comments/seen", "POST", { revision: row.commentsRevision });
    if (current) {
      const summary = current.rows.find(item => item.id === row.id);
      // Only clear the displayed revision. A later snapshot must keep its unread badge.
      if (summary?.commentsRevision === row.commentsRevision) {
        current.counts.unreadComments = Math.max(0, current.counts.unreadComments - summary.unreadCommentCount);
        summary.unreadCommentCount = 0;
        row.unreadCommentCount = 0;
        render();
      }
    }
  } catch (error) {
    if (error.status === 409 && selectedId === row.id) void refreshDetail();
    else if (selectedId === row.id) $("detail-source").textContent = t("Не удалось отметить комментарии прочитанными. ", "Could not mark comments as read. ") + error.message;
  } finally { seenPending.delete(key); }
}
async function refreshDetail() {
  if (!selectedId) return;
  const id = selectedId;
  const ticket = ++detailTicket;
  try {
    const row = await request("/api/rows/" + encodeURIComponent(id));
    if (ticket !== detailTicket || selectedId !== id) return;
    $("row-checklist").hidden = !row.checklistActive;
    $("row-checklist").href = "/jarvis?implementation=" + encodeURIComponent(id);
    $("row-checklist").textContent = t("После согласования ↗", "Required actions ↗");
    const changed = !selectedRow || JSON.stringify(row) !== JSON.stringify(selectedRow);
    if (changed && selectedRow) rememberCommentPosition();
    selectedRow = row;
    const draft = draftFor(id);
    const ownCommentArrived = draft.operationStatus === "sent" && draft.sentCommentId &&
      row.discussions?.some(thread => thread.comments.some(comment => comment.id === draft.sentCommentId));
    if (ownCommentArrived) {
      draft.message = t("Отправлено в Smartsheet. Обсуждение обновлено.", "Sent to Smartsheet. Conversation updated.");
      draft.sentCommentId = null;
      commentReadingPosition = null;
    }
    refreshComposerState();
    $("detail-ecn-number").textContent = row.ecnNumber || t("ECN без номера", "Unnumbered ECN");
    $("detail-row-number").textContent = row.rowNumber;
    $("composer-row-label").textContent = $("detail-title").textContent;
    $("detail-comment-count").textContent = row.commentCount;
    $("detail-attachment-count").textContent = row.attachmentsLoaded ? row.attachments?.length || 0 : "—";
    $("field-file-count").textContent = $("detail-attachment-count").textContent;
    $("detail-source").textContent = t("Последний снимок · ", "Latest snapshot · ") + date(current?.lastSyncAt);
    if (changed) {
      const detailScroll = $("detail-content").scrollTop;
      const attachmentScroll = $("attachments-content").scrollTop;
      const focusedAttachment = document.activeElement?.dataset.attachmentId;
      renderDetails(row); renderComments(row); renderAttachments(row);
      $("detail-content").scrollTop = detailScroll;
      $("attachments-content").scrollTop = attachmentScroll;
      if (focusedAttachment) Array.from($("attachments-content").querySelectorAll("a")).find(link => link.dataset.attachmentId === focusedAttachment)?.focus({ preventScroll: true });
    }
    if (changed || ownCommentArrived) restoreCommentPosition();
    if (selectedTab === "ai") void reviewPanel.refresh();
    if (selectedTab === "sap") void sapReviewPanel.refresh();
    await markVisibleComments();
  } catch (error) {
    if (ticket !== detailTicket) return;
    selectedRow = null;
    $("row-checklist").hidden = true;
    refreshComposerState();
    const text = error.status === 404 ? t("Строка больше не присутствует в ECF. Последние события доступны в журнале.", "This row is no longer in ECF. See the activity log for recent events.") : error.message;
    for (const target of detailPanels) $(target).replaceChildren(element("p", text, "empty"));
    $("detail-source").textContent = t("Карточка недоступна", "Card unavailable");
  }
}
async function openRow(id, tab) {
  if ($("drawer").hidden) returnFocus = document.activeElement;
  const isNew = selectedId !== id;
  selectedId = id;
  $("row-chat").hidden = !current?.chatEnabled;
  $("row-chat").href = "/jarvis/chat?rowId=" + encodeURIComponent(id);
  $("row-implementation").hidden = !current?.implementationEnabled || !current.rows.some(r=>r.id===id && r.ecnNumber && r.active);
  $("row-implementation").href = "/jarvis/implementation?rowId=" + encodeURIComponent(id);
  $("row-implementation").textContent = t("Дополнительные действия ↗","Implementation ↗");
  $("row-conversations").hidden = !current?.conversationIntelligenceEnabled || !current.rows.some(r=>r.id===id && r.ecnNumber && r.active);
  $("row-conversations").href = "/jarvis/conversations?rowId=" + encodeURIComponent(id);
  $("row-conversations").textContent = t("Разбор диалогов ↗","Conversation Intelligence ↗");
  $("row-workflow").hidden = !current?.workflowEnabled || !current.rows.some(r=>r.id===id && r.ecnNumber && /^initial review$/i.test(r.status));
  $("row-workflow").href = "/jarvis/orchestrator?rowId=" + encodeURIComponent(id);
  $("row-workflow").textContent = t("Оркестратор ↗","Orchestrator ↗");
  if (isNew) {
    $("row-checklist").hidden = true;
    selectedRow = null;
    commentReadingPosition = null;
    $("detail-ecn-number").textContent = t("Загрузка…", "Loading…");
    $("composer-row-label").textContent = t("Новый комментарий", "New comment");
    $("field-file-count").textContent = "—";
    $("detail-row-number").textContent = "—";
    $("detail-comment-count").textContent = "—";
    $("detail-attachment-count").textContent = "—";
    $("detail-source").textContent = t("Загрузка карточки…", "Loading card…");
    for (const target of detailPanels) { $(target).replaceChildren(element("p", t("Загрузка…", "Loading…"), "empty")); $(target).scrollTop = 0; }
  }
  $("drawer").hidden = false;
  $("detail-backdrop").hidden = false;
  document.querySelectorAll(".rail, .sheet-header, .toolbar, .summary-bar, .statusbar, .row-tools, #sheet-view, #activity-view").forEach(node => { node.inert = true; });
  setTab(tab);
  restoreComposer();
  $("close-detail").focus({ preventScroll: true });
  renderRows();
  await refreshDetail();
  const draft = draftFor(id);
  if (draft.operationId && !draft.busy && !["sent", "rejected"].includes(draft.operationStatus)) void checkOperation(id);
}
function closeDetail() {
  const previousId = selectedId;
  $("drawer").hidden = true;
  $("detail-backdrop").hidden = true;
  document.querySelectorAll("[inert]").forEach(node => { node.inert = false; });
  selectedId = null; selectedRow = null; detailTicket += 1;
  renderRows();
  const rowFocus = Array.from($(sheetView === "cards" ? "card-board" : "rows").querySelectorAll("button")).find(button => button.dataset.rowId === previousId && button.dataset.target === "details");
  (returnFocus?.isConnected ? returnFocus : rowFocus)?.focus({ preventScroll: true });
  returnFocus = null;
}
function showView(view) {
  activeView = view;
  $("sheet-view").hidden = view !== "sheet";
  $("activity-view").hidden = view !== "activity";
  $("view-name").hidden = view === "sheet";
  $("view-switch").hidden = view !== "sheet";
  updateRowTools();
  for (const name of ["sheet", "activity"]) {
    $("nav-" + name).classList.toggle("selected", name === view);
    $("nav-" + name).setAttribute("aria-pressed", String(name === view));
  }
  if (view === "activity") closeDetail();
}
function changeSheetView(view) {
  sheetView = view;
  try { localStorage.setItem("ecn-sheet-view", view); } catch {}
  $("view-table").setAttribute("aria-pressed", String(view === "table"));
  $("view-cards").setAttribute("aria-pressed", String(view === "cards"));
  showView("sheet"); renderRows();
}
function changeFilter(value) { showView("sheet"); $("filter").value = value; page = 0; renderRows(); }
async function update() {
  if (loading) return;
  loading = true;
  try {
    const previousSync = current?.lastSyncAt;
    const previousAttachmentsSync = current?.attachmentsSyncAt;
    const previousLearning = current?.learningStamp;
    current = await request("/api/state"); render();
    if (selectedId && (previousSync !== current.lastSyncAt || previousAttachmentsSync !== current.attachmentsSyncAt ||
        previousLearning !== current.learningStamp || !selectedRow)) await refreshDetail();
    else if (selectedRow && selectedTab === "ai") void reviewPanel.refresh();
    else if (selectedRow && selectedTab === "sap") void sapReviewPanel.refresh();
  } catch (error) {
    report(error.status ? error.message : t("Нет связи с локальным агентом. Проверь окно терминала и запусти npm start.", "Cannot reach the local agent. Check the terminal and run npm start."));
    $("connection").dataset.state = "error";
    $("connection").lastElementChild.textContent = error.status ? t("Ошибка обновления", "Refresh failed") : t("Агент недоступен", "Agent unavailable");
    $("sync").disabled = true; $("pause").disabled = true;
  } finally { loading = false; }
}
async function control(path) {
  if (controlBusy) return;
  if (current?.monitor.manualOnly && !(current.paused && path === "/api/resume")) {
    if (path !== "/api/sync") return;
    path += "?readOnly=1";
  }
  controlBusy = true;
  $("sync").disabled = true; $("pause").disabled = true;
  try { await request(path, "POST"); await update(); }
  catch (error) { report(error.message); }
  finally { controlBusy = false; if (current) { $("pause").disabled = $("pause").hidden || !current.tokenConfigured; $("sync").disabled = !current.tokenConfigured || current.monitor.running; } }
}
$("sync").addEventListener("click", () => control("/api/sync"));
$("view-table").addEventListener("click", () => changeSheetView("table"));
$("view-cards").addEventListener("click", () => changeSheetView("cards"));
$("comment-form").addEventListener("submit", sendComment);
$("comment-text").addEventListener("input", () => {
  if (!selectedId) return;
  const draft = draftFor(selectedId);
  draft.text = $("comment-text").value;
  if (!draft.operationId) { draft.message = ""; draft.operationStatus = null; }
  saveDrafts(); refreshComposerState();
});
$("comment-file").addEventListener("change", () => {
  if (!selectedId) return;
  const file = $("comment-file").files[0];
  if (!file) return;
  const draft = draftFor(selectedId);
  if (file.size > 30_000_000) {
    draft.message = t("Размер файла не должен превышать 30 МБ.", "Choose a file of 30 MB or less.");
    $("comment-file").value = "";
  } else if (draft.operationId && draft.fileMeta && (file.name !== draft.fileMeta.name || file.size !== draft.fileMeta.size || file.type !== draft.fileMeta.type)) {
    draft.message = t("Для повтора запроса выбери исходный файл: ", "To retry, select the original file · ") + draft.fileMeta.name;
    $("comment-file").value = "";
  } else {
    draft.file = file; draft.fileMeta = { name: file.name, size: file.size, type: file.type }; draft.message = "";
  }
  saveDrafts(); refreshComposerState();
});
$("remove-comment-file").addEventListener("click", () => {
  if (!selectedId) return;
  const draft = draftFor(selectedId);
  if (draft.busy || draft.operationId) return;
  draft.file = null; draft.fileMeta = null; $("comment-file").value = "";
  saveDrafts(); refreshComposerState();
});
$("cancel-reply").addEventListener("click", () => {
  if (!selectedId) return;
  const draft = draftFor(selectedId);
  if (draft.busy || draft.operationId) return;
  draft.discussionId = null; draft.replyName = "";
  saveDrafts(); refreshComposerState();
});
$("retry-uncertain-comment").addEventListener("click", () => {
  if (!selectedId) return;
  const draft = draftFor(selectedId);
  if (draft.busy || draft.operationStatus !== "uncertain") return;
  if (!window.confirm(t("Повторить можно, только если комментария нет в Smartsheet. Иначе появится дубликат. Ты проверил обсуждение?", "Only retry if the comment is missing from Smartsheet. Otherwise you will create a duplicate. Have you checked the conversation?"))) return;
  draft.operationId = null; draft.operationStatus = null;
  draft.message = t("Черновик готов к повторной отправке.", "Draft ready to resend.");
  saveDrafts(); refreshComposerState();
});
$("pause").addEventListener("click", () => control(current?.paused ? "/api/resume" : "/api/pause"));
for (const id of ["search", "filter", "sort"]) $(id).addEventListener("input", () => { page = 0; if (activeView !== "sheet") showView("sheet"); renderRows(); });
$("previous").addEventListener("click", () => { page -= 1; renderRows(); });
$("next").addEventListener("click", () => { page += 1; renderRows(); });
$("nav-sheet").addEventListener("click", () => showView("sheet"));
$("nav-activity").addEventListener("click", () => showView("activity"));
$("nav-unread").addEventListener("click", () => changeFilter("unread"));
function updateRowTools() {
  const show = activeView === "sheet" && sheetView === "table";
  $("row-tools").hidden = !show;
  for (const button of $("row-tools").querySelectorAll("[data-row-tab]")) {
    button.disabled = !show || !$("rows").querySelector(".grid-selection[data-row-id]");
  }
}
document.addEventListener("gridselectionchange", updateRowTools);
$("row-tools").addEventListener("click", event => {
  const button = event.target.closest("[data-row-tab]");
  const rowId = $("rows").querySelector(".grid-selection[data-row-id]")?.dataset.rowId;
  if (button && rowId) void openRow(rowId, button.dataset.rowTab);
});
$("nav-search").addEventListener("click", () => { showView("sheet"); $("search").focus(); $("search").select(); });
$("sheet-summary").addEventListener("click", e => {
  if (e.target.closest("[data-filter]")) { $("sheet-summary").open = false; $("sheet-summary").querySelector("summary").focus(); }
});
document.addEventListener("click", e => { if (!$("sheet-summary").contains(e.target)) $("sheet-summary").open = false; });
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && $("sheet-summary").open) { $("sheet-summary").open = false; $("sheet-summary").querySelector("summary").focus(); }
});
$("expand-sheet").hidden = !document.fullscreenEnabled;
$("expand-sheet").addEventListener("click", async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
  catch { report(t("Браузер не смог изменить полноэкранный режим.", "Could not switch full-screen mode.")); }
});
document.addEventListener("fullscreenchange", () => {
  const label = document.fullscreenElement ? t("Выйти из полного экрана", "Exit full screen") : t("Полный экран", "Full screen");
  $("expand-sheet").setAttribute("aria-pressed", String(Boolean(document.fullscreenElement)));
  $("expand-sheet").setAttribute("aria-label", label); $("expand-sheet").title = label;
});
document.querySelectorAll("[data-filter]").forEach(button => button.addEventListener("click", () => changeFilter(button.dataset.filter)));
for (const name of detailTabs) {
  $("tab-" + name).addEventListener("click", () => setTab(name));
  $("tab-" + name).addEventListener("keydown", event => {
    if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
    event.preventDefault();
    const visible=detailTabs.filter(tab=>!$("tab-"+tab).hidden),index=visible.indexOf(name);
    const next = event.key === "Home" ? 0 : event.key === "End" ? visible.length - 1 : (index + (event.key === "ArrowRight" ? 1 : -1) + visible.length) % visible.length;
    setTab(visible[next], true);
  });
}
$("close-detail").addEventListener("click", closeDetail);
$("detail-show-files").addEventListener("click", () => setTab("attachments", true));
$("detail-done").addEventListener("click", closeDetail);
$("detail-backdrop").addEventListener("click", closeDetail);
document.addEventListener("keydown", event => {
  if (!selectedId) return;
  if (event.key === "Escape") closeDetail();
  if (event.key === "Tab") {
    const focusable = [...$("drawer").querySelectorAll('button:not(:disabled), input:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]')].filter(node => node.getClientRects().length);
    const first = focusable[0], last = focusable.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  }
});
document.addEventListener("visibilitychange", () => { if (!document.hidden) { void update(); void markVisibleComments(); } });
setInterval(() => { if (!document.hidden) void update(); }, 4000);
changeSheetView(sheetView);
void update().then(() => {
  const query=new URLSearchParams(location.search),id=query.get("row");
  const tab=query.get("tab");
  if (id && current?.rows?.some(row => row.id === id)) void openRow(id,
    ["ai","attachments"].includes(tab) || (tab==="sap" && current.sapPlanEnabled) ? tab : "comments");
});
