import { language, t } from "./i18n.js";

const title = t("Маршрут и действия", "Routing and next steps");
const confidence = {
  confirmed:t("Подтверждено", "Confirmed"),
  matrix:t("По матрице", "Matrix"),
  historical:t("По архиву", "Historical"),
  manual:t("Нужна проверка", "Needs review"),
};
const states = {
  required:t("Требуется", "Required"),
  pending:t("В ожидании", "Pending"),
  likely:t("Вероятно", "Likely"),
  check:t("Уточнить", "Check"),
  completed:t("Выполнено", "Completed"),
  notRequired:t("Не требуется", "Not required"),
};
function node(tag, text, css) {
  const el = document.createElement(tag);
  if (text != null) el.textContent = text;
  if (css) el.className = css;
  return el;
}
function fold(label, css) {
  const el = node("details", null, css);
  el.append(node("summary", label));
  return el;
}
function badge(label, state) {
  const el = node("span", label, "guide-badge");
  el.dataset.level = state;
  return el;
}
function frequency({count,total}) {
  return Number.isSafeInteger(count) && Number.isSafeInteger(total) && total > 0 && count >= 0 && count <= total
    ? t("Архив · ", "Archive · ") + count + t(" из ", " of ") + total : "";
}
function link(label, href) {
  const el = node("a", label);
  el.href = href;
  el.target = "_blank";
  el.rel = "noopener noreferrer";
  return el;
}

function examples(items) {
  const list = node("ul", null, "guide-sources");
  for (const item of items) {
    const entry = node("li");
    const label = "ECN " + item.number;
    let url;
    try { url = new URL(item.link); } catch {}
    entry.append(url?.origin === "https://app.smartsheet.com" && !url.username && !url.password &&
      /^\/sheets\/[\w-]+$/.test(url.pathname)
      ? link(label, url.href) : node("strong", label));
    if (item.source) entry.append(node("span", " · " + item.source));
    if (item.excerpt) entry.append(node("div", item.excerpt));
    list.append(entry);
  }
  return list;
}

function matrixDetails(matches) {
  const stages = [
    ["pre","Pre-Approval"],
    ["implementation","Implementation Review"],
    ["completion",t("Completion Notification · внутри компании","Completion Notification · internal")],
  ];
  const box = fold("DWKID-7206 · " + t("Роли по этапам", "Roles by stage") + " · " +
    matches.map(match=>match.line).join(", "), "guide-matrix");
  for (const match of matches) {
    const heading = node("div", null, "guide-line");
    heading.append(node("strong", match.line + " · " + match.title));
    if (match.confidence !== "exact") heading.append(badge(t("Возможный вариант", "Possible match"), "check"));
    const list = node("dl");
    for (const [key,label] of stages) {
      const roles = match[key];
      list.append(node("dt", label), node("dd", roles?.length ? roles.join(", ") : t("Нет отметок YES", "No YES marks")));
    }
    box.append(heading);
    if (match.quote && match.quote !== match.title) {
      box.append(node("div", t("Из заявки · ", "From the request · ") + match.quote, "guide-note"));
    }
    box.append(list);
  }
  return box;
}

function preApproval(route, approvalUrl) {
  const box = node("div", null, "guide-route");
  const header = node("div", null, "guide-line");
  const level = Object.hasOwn(confidence, route.confidence) ? route.confidence : "manual";
  header.append(node("strong", "Pre-Approval"), badge(confidence[level], level));
  if (route.manual && level !== "manual") header.append(badge(confidence.manual, "manual"));
  if (approvalUrl) header.append(link(t("К согласованиям ↗", "Review approvals ↗"), approvalUrl));
  box.append(header);
  if (route.departments?.length) {
    const people = node("ul", null, "guide-people");
    for (const department of route.departments) {
      const item = node("li");
      item.append(node("strong", department));
      for (const person of (route.contacts || []).filter(c=>c.department===department)) {
        const name = [person.name, person.email].filter((v,i,a)=>v && a.indexOf(v)===i).join(" · ");
        if (name && person.reason) {
          const contact = fold(name);
          contact.append(node("span", person.reason));
          item.append(contact);
        } else if (name) item.append(node("span", name));
      }
      people.append(item);
    }
    box.append(people);
  } else {
    box.append(node("div", t("Определи согласующих вручную.", "Choose approvers manually.")));
  }
  if (route.reason) box.append(node("div", route.reason));
  if (route.matrix?.length) box.append(matrixDetails(route.matrix));
  else if (route.matrixRows?.length) box.append(node("div",
    t("Строки матрицы · ", "Matrix rows · ") + route.matrixRows.join(", "), "guide-note"));
  if (route.examples?.length || route.alternatives?.length) {
    const sources = fold(t("Примеры и варианты из архива", "Archived examples and alternative routes"));
    if (route.examples?.length) sources.append(examples(route.examples));
    for (const alternative of route.alternatives || []) {
      const line = node("div", null, "guide-line");
      line.append(node("strong", alternative.departments.join(", ")), node("span", frequency(alternative), "guide-note"));
      sources.append(line);
      if (alternative.examples?.length) sources.append(examples(alternative.examples));
    }
    box.append(sources);
  }
  return box;
}

function actionRow(action) {
  const status = Object.hasOwn(states,action.status) ? action.status : "check";
  const detail = Boolean(action.reason || action.examples?.length);
  const row = node(detail ? "details" : "div", null, "guide-action");
  const heading = node(detail ? "summary" : "div");
  const text = node("span", null, "guide-action-label");
  text.append(node("strong", action.label));
  if (action.departments?.length) text.append(node("span", action.departments.join(", "), "guide-note"));
  heading.append(text, badge(states[status], status));
  const stats = frequency(action);
  if (stats) heading.append(node("span", stats, "guide-frequency"));
  row.append(heading);
  if (action.reason) row.append(node("div", action.reason, "guide-reason"));
  if (action.examples?.length) row.append(examples(action.examples));
  return row;
}

function content(data, approvalUrl) {
  const body = node("div", null, "guide-body");
  if (data.topic || data.scope) {
    const context = node("div", null, "guide-line");
    if (data.topic) context.append(node("strong", data.topic));
    if (data.scope) context.append(node("span", data.scope, "guide-note"));
    body.append(context);
  }
  body.append(preApproval(data.route, approvalUrl));
  if (data.warnings?.length) {
    const warnings = node("ul", null, "guide-warnings");
    for (const warning of data.warnings) warnings.append(node("li", warning));
    body.append(warnings);
  }
  const steps = node("div", null, "guide-steps");
  steps.append(node("strong", t("Дополнительные действия и подписи", "Additional steps and signatures")));
  const resolved = [];
  for (const action of data.actions) {
    if (["completed","notRequired"].includes(action.status)) resolved.push(action);
    else steps.append(actionRow(action));
  }
  if (resolved.length) {
    const group = fold(t("Выполнено или не требуется", "Completed or not required") + " · " + resolved.length);
    group.append(...resolved.map(actionRow));
    steps.append(group);
  }
  if (!data.actions.length) steps.append(node("div", t("Недостаточно данных. Проверь дополнительные действия вручную.",
    "Insufficient evidence. Check additional steps manually."), "guide-note"));
  body.append(steps);
  if (data.report) body.append(link(t("Сравнить все случаи и действия ↗","Compare all cases and actions ↗"),"/jarvis/guidance"));
  body.append(node("div", t("Подсказки не меняют назначения. В архиве учтены только зафиксированные действия.",
    "Guidance leaves assignments unchanged. Archive counts reflect documented actions only."), "guide-note"));
  return body;
}

// Each request owns its DOM node. A late response cannot replace another ECN or any form fields.
export function guidancePanel(rowId, number, {previous, version, approvals = false, expanded = true} = {}) {
  const key = JSON.stringify([rowId,number,version]);
  if (previous?.dataset.guide === key && version) return previous;
  const panel = fold(title, "guidance");
  panel.dataset.guide = key;
  panel.dataset.rowId = rowId;
  panel.open = previous?.dataset.rowId === rowId ? previous.open : expanded;
  const slot = node("div");
  panel.append(slot);
  async function load() {
    slot.setAttribute("aria-busy", "true");
    slot.replaceChildren(node("div", t("Сверяем с матрицей и архивом…", "Checking the matrix and archive…"), "guide-note"));
    try {
      const response = await fetch("/api/guidance/" + encodeURIComponent(rowId) + "?lang=" + language,
        {cache:"no-store",signal:AbortSignal.timeout(15000)});
      if (!response.ok) throw new Error();
      const data = await response.json();
      if (data.rowId !== rowId || data.number !== number || !data.route || !Array.isArray(data.actions)) throw new Error();
      slot.replaceChildren(content(data, approvals ? "/approvals?row=" + encodeURIComponent(rowId) : null));
    } catch {
      const note = node("div", t("Нет актуальных подсказок. Проверь маршрут и действия вручную.",
        "No current guidance. Check the route and actions manually."), "guide-note");
      const retry = node("button", t("Повторить", "Retry"));
      retry.type = "button";
      retry.addEventListener("click", load);
      slot.replaceChildren(note,retry);
    } finally {
      slot.removeAttribute("aria-busy");
    }
  }
  void load();
  return panel;
}
