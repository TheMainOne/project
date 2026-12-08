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
const date = value => new Date(value).toLocaleString("ru-RU");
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
  return "Описание «" + scope.description + "», площадка " + (scope.site || "пустая") + ", тип ECN " + (scope.type || "пустой") + ".";
}
function recordBody(entry) {
  const block = element("div");
  block.className = "memory-record";
  block.append(element("p", entry.reason), element("p", route(entry.contacts)),
    element("small", entry.author + " · " + date(entry.at) + " · версия " + entry.version),
    caseLinks("Источник · ECN ", entry.sources, "/?row="));
  if (entry.conditions) block.append(element("p", conditions(entry.conditions)));
  if (entry.proposal?.length) {
    const original = fold("Что первоначально предложил агент");
    original.append(element("p", entry.proposal.map(c => [c.department, c.email].filter(Boolean).join(" · ")).join("\n")));
    block.append(original);
  }
  return block;
}

export function memoryEditor(data, { getContacts, onEdit, onMemory }) {
  const { memory } = data, record = memory.record;
  const panel = element("section");
  panel.className = "approval-memory";
  const titles = { empty: "Память согласований", case: "Учтена твоя поправка", rule: "Учтено твоё правило", review: "Поправка требует пересмотра" };
  panel.append(element("h3", titles[memory.status]));
  if (memory.problems.length) {
    const warning = element("div");
    warning.className = "memory-problem";
    warning.append(...memory.problems.map(p => element("p", p)),
      element("p", "Проверь получателей и сохрани решение для этой ECN."));
    panel.append(warning);
  }
  if (record) panel.append(recordBody(record));
  if (!onMemory) {
    const link = element("a", "Открыть память этой ECN");
    link.href = "/approvals?row=" + encodeURIComponent(data.id);
    panel.append(link);
    return { panel, update() {} };
  }

  const label = element("label", "Причина выбора согласующих");
  const reason = element("textarea");
  reason.rows = 2;
  reason.maxLength = 1000;
  reason.value = record?.reason || "";
  reason.placeholder = "Что в этой заявке определяет маршрут?";
  reason.addEventListener("input", () => { reason.setCustomValidity(""); onEdit(); });
  label.append(reason);
  const save = button(record?.kind === "case" ? "Сохранить поправку для этой ECN" : "Запомнить для этой ECN", () => {
    if (!reason.value.trim()) {
      reason.setCustomValidity("Укажи причину поправки.");
      reason.reportValidity();
      reason.setCustomValidity("");
      return;
    }
    onMemory({ action: "save", reason: reason.value.trim(), contacts: getContacts() });
  });
  panel.append(label, save);
  if (record?.kind === "case") panel.append(button("Отменить поправку", () => {
    if (confirm("Отменить поправку для ECN " + data.number + " и пересчитать список?")) onMemory({ action: "forget" });
  }));
  if (memory.history?.length) {
    const history = fold("История поправок (" + memory.history.length + ")");
    for (const item of memory.history) {
      const version = fold("Версия " + item.version + (item.active ? " · сохранена" : " · отменена"));
      version.append(recordBody(item));
      history.append(version);
    }
    panel.append(history);
  }
  const candidate = memory.suggestion;
  if (candidate) {
    const preview = fold("Предложить как правило");
    preview.append(element("p", "Такой маршрут сохранён для ECN " + cases(candidate.sources) + "."),
      element("p", conditions(candidate.conditions)), element("p", route(record.contacts)),
      element("p", "Номер изделия может отличаться. Агент сверит характеристики изделия, остальные поля, обсуждения, вложения и редакцию базы знаний."));
    if (candidate.exceptions.length) preview.append(element("p", "Другое решение в тех же условиях · ECN " + cases(candidate.exceptions) + ". Поправки для этих заявок сохраняют приоритет."));
    if (candidate.notes.length) preview.append(element("p", "Что потребуется сверить при применении"), ...candidate.notes.map(note => element("p", note)));
    if (candidate.previous?.active) preview.append(element("p", "Действующая версия " + candidate.previous.version + " будет заменена."),
      element("p", route(candidate.previous.contacts)));
    preview.append(button("Подтвердить правило", () => {
      const changed = reason.value.trim() !== record.reason || getContacts().some((c, i) => c.email.toLowerCase() !== record.contacts[i]?.email);
      if (changed) { reason.focus(); alert("Сначала сохрани изменения для этой ECN и снова открой предложение правила."); return; }
      if (confirm("Применять это локальное правило к подходящим ECN?\n" + conditions(candidate.conditions) + "\n" + route(record.contacts)))
        onMemory({ action: "publish", token: candidate.token });
    }));
    panel.append(preview);
  }
  return { panel, update(canSave) { save.disabled = !canSave; } };
}

export function rulesPanel(rules, onRevoke) {
  const block = element("div");
  block.className = "approval-memory";
  if (!rules.length) block.append(element("p", "Подтверждённых правил пока нет."));
  const seen = new Set();
  for (const item of rules) {
    const current = !seen.has(item.key);
    seen.add(item.key);
    const state = !current ? "архив" : item.active ? "действует" : "отозвано";
    const card = fold(item.conditions.description + " · версия " + item.version + " · " + state);
    card.append(recordBody(item));
    if (item.exceptions?.length) card.append(element("p", "Исключения при подтверждении · ECN " + cases(item.exceptions)));
    card.append(item.uses.length ? caseLinks("Маршрут показан для ECN ", item.uses, "/?row=") : element("p", "Пока нет просмотров рекомендации по этой версии."));
    if (item.affected.length) card.append(caseLinks("В текущей очереди под условия попадают ECN ", item.affected, "/approvals?row="));
    if (current && item.active) card.append(button("Отозвать правило", () => {
      if (confirm("Отозвать эту версию правила для последующих рекомендаций?")) onRevoke(item);
    }));
    block.append(card);
  }
  return block;
}
