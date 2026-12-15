import { t, locale } from "./i18n.js";
function element(tag, text) {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  return node;
}
function button(label, action) {
  const node = element("button", label);
  node.type = "button";
  node.className = "button";
  node.addEventListener("click", action);
  return node;
}
function fold(label) {
  const node = element("details");
  node.append(element("summary", label));
  return node;
}
const date = value => new Date(value).toLocaleString(locale);
const route = contacts => contacts.filter(c => c.email).map(c => c.department + " · " + c.email).join("\n");
const cases = sources => sources.map(s => s.number).join(", ");
function caseLinks(label, rows, path) {
  const p = element("p", label);
  rows.forEach((row, i) => {
    const a = element("a", row.number);
    a.href = path + encodeURIComponent(row.id);
    if (i) p.append(", ");
    p.append(a);
  });
  return p;
}
function conditions(scope) {
  return t("Описание «", "Description “") + scope.description + t("», площадка ", "”, site ") + (scope.site || t("пустая", "blank")) + t(", тип ECN ", ", ECN type ") + (scope.type || t("пустой", "blank")) + ".";
}
function recordBody(entry) {
  const block = element("div");
  block.className = "memory-record";
  block.append(element("p", entry.reason), element("p", route(entry.contacts)),
    element("small", entry.author + " · " + date(entry.at) + t(" · версия ", " · version ") + entry.version),
    caseLinks(t("Источник · ECN ", "Source · ECN "), entry.sources, "/?row="));
  if (entry.conditions) block.append(element("p", conditions(entry.conditions)));
  if (entry.proposal?.length) {
    const original = fold(t("Что первоначально предложил агент", "Original suggestion"));
    original.append(element("p", entry.proposal.map(c => [c.department, c.email].filter(Boolean).join(" · ")).join("\n")));
    block.append(original);
  }
  return block;
}

export function memoryEditor(data, { getContacts, onEdit, onMemory }) {
  const { memory } = data, record = memory.record;
  const panel = element("section");
  panel.className = "approval-memory";
  const titles = { empty: t("Память согласований", "Approval memory"), case: t("Учтена твоя поправка", "Your correction was applied"), rule: t("Учтено твоё правило", "Your rule was applied"), review: t("Поправка требует пересмотра", "Review your correction") };
  panel.append(element("h3", titles[memory.status]));
  if (memory.problems.length) {
    const warning = element("div");
    warning.className = "memory-problem";
    warning.append(...memory.problems.map(p => element("p", p)),
      element("p", t("Проверь получателей и сохрани решение для этой ECN.", "Check the recipients and save your decision for this ECN.")));
    panel.append(warning);
  }
  if (record) panel.append(recordBody(record));
  if (!onMemory) {
    const link = element("a", t("Открыть память этой ECN", "Open approval memory for this ECN"));
    link.href = "/approvals?row=" + encodeURIComponent(data.id);
    panel.append(link);
    return { panel, update() {} };
  }

  const label = element("label", t("Причина выбора согласующих", "Why these approvers"));
  const reason = element("textarea");
  reason.rows = 2;
  reason.maxLength = 1000;
  reason.value = record?.reason || "";
  reason.placeholder = t("Что в этой заявке определяет маршрут?", "What determines the approval route for this request?");
  reason.addEventListener("input", () => { reason.setCustomValidity(""); onEdit(); });
  label.append(reason);
  const save = button(record?.kind === "case" ? t("Сохранить поправку для этой ECN", "Save correction for this ECN") : t("Запомнить для этой ECN", "Remember for this ECN"), () => {
    if (!reason.value.trim()) {
      reason.setCustomValidity(t("Укажи причину поправки.", "Explain the reason for this correction."));
      reason.reportValidity();
      reason.setCustomValidity("");
      return;
    }
    onMemory({ action: "save", reason: reason.value.trim(), contacts: getContacts() });
  });
  panel.append(label, save);
  if (record?.kind === "case") panel.append(button(t("Отменить поправку", "Undo correction"), () => {
    if (confirm(t("Отменить поправку для ECN ", "Undo the correction for ECN ") + data.number + t(" и пересчитать список?", " and recalculate the list?"))) onMemory({ action: "forget" });
  }));
  if (memory.history?.length) {
    const history = fold(t("История поправок (", "Correction history (") + memory.history.length + ")");
    for (const item of memory.history) {
      const version = fold(t("Версия ", "Version ") + item.version + (item.active ? t(" · сохранена", " · saved") : t(" · отменена", " · undone")));
      version.append(recordBody(item));
      history.append(version);
    }
    panel.append(history);
  }
  const candidate = memory.suggestion;
  if (candidate) {
    const preview = fold(t("Предложить как правило", "Propose as a rule"));
    preview.append(element("p", t("Такой маршрут сохранён для ECN ", "This route is saved for ECN ") + cases(candidate.sources) + "."),
      element("p", conditions(candidate.conditions)), element("p", route(record.contacts)),
      element("p", t("Номер изделия может отличаться. Агент сверит характеристики изделия, остальные поля, обсуждения, вложения и редакцию базы знаний.", "The item number may differ. The agent will compare item specifications, other fields, conversations, attachments and the knowledge base version.")));
    if (candidate.exceptions.length) preview.append(element("p", t("Другое решение в тех же условиях · ECN ", "Different decision under the same conditions · ECN ") + cases(candidate.exceptions) + t(". Поправки для этих заявок сохраняют приоритет.", ". Corrections for these requests still take priority.")));
    if (candidate.notes.length) preview.append(element("p", t("Что потребуется сверить при применении", "What to check before applying this rule")), ...candidate.notes.map(note => element("p", note)));
    if (candidate.previous?.active) preview.append(element("p", t("Действующая версия ", "Current version ") + candidate.previous.version + t(" будет заменена.", " will be replaced.")),
      element("p", route(candidate.previous.contacts)));
    preview.append(button(t("Подтвердить правило", "Confirm rule"), () => {
      const changed = reason.value.trim() !== record.reason || getContacts().some((c, i) => c.email.toLowerCase() !== record.contacts[i]?.email);
      if (changed) { reason.focus(); alert(t("Сначала сохрани изменения для этой ECN и снова открой предложение правила.", "Save your changes for this ECN first, then reopen the proposed rule.")); return; }
      if (confirm(t("Применять это локальное правило к подходящим ECN?\n", "Apply this local rule to matching ECNs?\n") + conditions(candidate.conditions) + "\n" + route(record.contacts)))
        onMemory({ action: "publish", token: candidate.token });
    }));
    panel.append(preview);
  }
  return { panel, update(canSave) { save.disabled = !canSave; } };
}

export function rulesPanel(rules, onRevoke) {
  const block = element("div");
  block.className = "approval-memory";
  if (!rules.length) block.append(element("p", t("Подтверждённых правил пока нет.", "No confirmed rules yet.")));
  const seen = new Set();
  for (const item of rules) {
    const current = !seen.has(item.key);
    seen.add(item.key);
    const state = !current ? t("архив", "archived") : item.active ? t("действует", "active") : t("отозвано", "revoked");
    const card = fold(item.conditions.description + t(" · версия ", " · version ") + item.version + " · " + state);
    card.append(recordBody(item));
    if (item.exceptions?.length) card.append(element("p", t("Исключения при подтверждении · ECN ", "Exceptions at confirmation · ECN ") + cases(item.exceptions)));
    card.append(item.uses.length ? caseLinks(t("Маршрут показан для ECN ", "Route shown for ECN "), item.uses, "/?row=") : element("p", t("Пока нет просмотров рекомендации по этой версии.", "No one has viewed this version of the recommendation yet.")));
    if (item.affected.length) card.append(caseLinks(t("В текущей очереди под условия попадают ECN ", "Matching ECNs in the current queue "), item.affected, "/approvals?row="));
    if (current && item.active) card.append(button(t("Отозвать правило", "Revoke rule"), () => {
      if (confirm(t("Отозвать эту версию правила для последующих рекомендаций?", "Revoke this version of the rule for future recommendations?"))) onRevoke(item);
    }));
    block.append(card);
  }
  return block;
}
