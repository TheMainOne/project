import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { families, keys, recordKey, ordered, hash, emptyTables, fingerprint } from "./model.js";
import { memoryTables } from "../knowledge/records.js";
import { formatEcnNumber, validDay } from "../numbering-rules.js";
import { CHAT_PREFIX } from "../chat/history.js";
import { SHADOW_PREFIX } from "../learning/shadow.js";
import { CHECKLIST_PREFIX } from "../implementation/checklist.js";

export const signature = tables => hash(families.map(f => fingerprint(f, tables[f])));
export const counts = tables =>
  Object.assign(
    {},
    ...families.map(f => Object.fromEntries(Object.entries(tables[f]).map(([t, rows]) => [t, rows.length]))),
  );
const same = (a, b) => hash(ordered(a)) === hash(ordered(b));
const check = (ok, reason) => {
  if (!ok) throw new Error(reason);
};
const conflict = (table, key) => {
  throw new Error(
    "Расхождение в " + table + " для ключа " + key + ". Нужна сверка двух историй перед переключением.",
  );
};

export function validate(tables) {
  function unique(table, rows, fields) {
    const seen = new Set();
    for (const row of rows) {
      const values = fields.map(f => row[f]),
        key = JSON.stringify(values);
      if (values.some(v => v == null) || seen.has(key)) conflict(table, key);
      seen.add(key);
    }
  }
  for (const f of families) for (const [t, pk] of Object.entries(keys[f])) unique(t, tables[f][t], pk);
  const m = tables.main,
    n = tables.numbering;
  unique("numbering_assignments", n.numbering_assignments, ["number"]);
  unique("numbering_assignments", n.numbering_assignments, ["day", "sequence"]);
  const counters = new Map(n.numbering_counters.map(r => [r.day, r.last_sequence]));
  for (const [day, sequence] of counters)
    check(validDay(day) && Number.isSafeInteger(sequence) && sequence >= 0, "Некорректный дневной счётчик ECN.");
  for (const r of n.numbering_assignments)
    check(
      counters.get(r.day) >= r.sequence && r.number === formatEcnNumber(r.day, r.sequence),
      "Нарушена связь номера ECN с дневным счётчиком.",
    );
  unique("jarvis_sources", m.jarvis_sources, ["source_version"]);
  unique("jarvis_events", m.jarvis_events, ["source_version"]);
  unique("jarvis_tasks", m.jarvis_tasks, ["event_id"]);
  unique("tg_outbox", m.tg_outbox, ["bot", "peer", "event"]);
  function references(children, field, parents, key) {
    const available = new Set(parents.map(r => r[key]));
    check(
      children.every(r => available.has(r[field])),
      "Потеряна связь рабочего журнала по полю " + field + ".",
    );
  }
  references(m.jarvis_tasks, "event_id", m.jarvis_events, "id");
  references(
    [...m.jarvis_history, ...m.jarvis_dependencies, ...m.jarvis_analysis_reservations],
    "task_id",
    m.jarvis_tasks,
    "id",
  );
  references(m.jarvis_dependencies, "prerequisite", m.jarvis_tasks, "id");
  references(m.tg_buttons, "delivery", m.tg_outbox, "id");
  const prerequisites = Map.groupBy(m.jarvis_dependencies, r => r.task_id);
  const visiting = new Set(),
    done = new Set();
  function visit(id) {
    if (done.has(id)) return;
    check(!visiting.has(id), "Объединение создаёт циклическую зависимость задач.");
    visiting.add(id);
    for (const edge of prerequisites.get(id) || []) visit(edge.prerequisite);
    visiting.delete(id);
    done.add(id);
  }
  for (const id of prerequisites.keys()) visit(id);
}

export function verifyNumbering(current, original) {
  // Assignments are permanent, even after a cancellation or a Smartsheet
  // archive move. Daily counters may advance, but must never go backwards.
  const counters = new Map(current.numbering_counters.map(r => [r.day, r.last_sequence]));
  const assignments = new Map(current.numbering_assignments.map(r => [r.row_id, r.number]));
  for (const row of original.numbering_counters)
    check(counters.get(row.day) >= row.last_sequence, "Счётчик за " + row.day + " меньше значения при переносе.");
  for (const row of original.numbering_assignments)
    check(assignments.get(row.row_id) === row.number, "Утрачена исходная привязка номера " + row.number + ".");
}

// Hold the same process lock as the legacy numberer and prevent SQLite writers
// from advancing any of the three files until the pointer in Atlas is published.
export function readLegacy(config, { lock = false } = {}) {
  const handles = [];
  const close = () => {
    for (const db of handles.splice(0).reverse()) db.close();
  };
  function open(path, exclusive = false) {
    const db = new DatabaseSync(path, { readOnly: !lock });
    handles.push(db);
    db.exec("PRAGMA busy_timeout=1500; " + (!lock ? "BEGIN" : exclusive ? "BEGIN EXCLUSIVE" : "BEGIN IMMEDIATE"));
    return db;
  }
  try {
    const lockPath = config.numberingDatabasePath + ".lock.sqlite";
    if (lock && existsSync(lockPath)) open(lockPath, true);
    const paths = {
      main: config.databasePath,
      numbering: config.numberingDatabasePath,
      reviews: config.reviewDatabasePath,
    };
    const databases = new Map();
    for (const [family, path] of Object.entries(paths)) if (existsSync(path)) databases.set(family, open(path));
    const tables = Object.fromEntries(families.map(f => [f, emptyTables(f)]));
    for (const [family, db] of databases) {
      check(
        db.prepare("PRAGMA quick_check").get().quick_check === "ok" && !db.prepare("PRAGMA foreign_key_check").get(),
        "Проверка целостности SQLite не прошла.",
      );
      for (const { name } of db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all()) {
        if (family === "main" && Object.hasOwn(memoryTables, name)) continue;
        check(Object.hasOwn(keys[family], name), "Неизвестная таблица SQLite: " + name);
        tables[family][name] = db
          .prepare("SELECT * FROM " + name + " ORDER BY " + keys[family][name].join(","))
          .all();
      }
    }
    const sheet = tables.main.meta.find(r => r.key === "sheetId");
    check(
      !sheet || JSON.parse(sheet.value) === config.sheetId,
      "Локальная база принадлежит другой таблице Smartsheet.",
    );
    check(
      tables.reviews.ai_reviews.concat(tables.reviews.sap_plans).every(r => r.sheet === config.sheetId) &&
        tables.main.comment_operations.every(r => r.sheet_id === config.sheetId),
      "В исходных базах есть данные другой таблицы Smartsheet.",
    );
    return { tables, close };
  } catch (error) {
    close();
    if ([5, 6].includes(error.errcode))
      throw new Error("Останови прежний агент на этом ноутбуке перед переносом. Локальная база сейчас занята.");
    throw error;
  }
}

// Integer IDs generated independently on two laptops can overlap. Match history
// by content (including its timestamp), preserve multiplicity and remap references.
function appendHistory(target, source, pk, transform = r => r) {
  let high = target.reduce((v, r) => Math.max(v, r[pk]), 0);
  const buckets = new Map(),
    mapped = new Map();
  function content(row) {
    const { [pk]: id, ...rest } = row;
    return hash(ordered(rest));
  }
  for (const row of target) {
    const key = content(row);
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(row[pk]);
  }
  for (const original of [...source].sort((a, b) => a[pk] - b[pk])) {
    const row = transform(original, mapped);
    let id = buckets.get(content(row))?.shift();
    if (id === undefined) {
      id = Math.max(high + 1, row[pk]);
      high = id;
      target.push({ ...row, [pk]: id });
    }
    mapped.set(original[pk], id);
  }
  return mapped;
}

function mergeNumbering(merge, result) {
  merge("numbering", "numbering_counters", (a, b) => (a.last_sequence >= b.last_sequence ? a : b));
  merge("numbering", "numbering_assignments", (a, b, k) => {
    if (a.number !== b.number || a.day !== b.day || a.sequence !== b.sequence) conflict("numbering_assignments", k);
    if (a.state === b.state) return a.updated_at >= b.updated_at ? a : b;
    if ([a.state, b.state].includes("conflict")) return a.state === "conflict" ? a : b;
    if ([a.state, b.state].includes("assigned")) return a.state === "assigned" ? a : b;
    if (a.attempted_at || b.attempted_at)
      return {
        ...a,
        state: "uncertain",
        attempted_at: a.attempted_at || b.attempted_at,
        error: "Нужна сверка попытки, зарегистрированной на другом ноутбуке.",
      };
    return a.updated_at >= b.updated_at ? a : b;
  });
  const numbers = new Set();
  for (const row of result.numbering.numbering_assignments) {
    if (numbers.has(row.number)) conflict("numbering_assignments", row.number);
    numbers.add(row.number);
  }
  merge(
    "numbering",
    "numbering_counters",
    (a, b) => (a.last_sequence >= b.last_sequence ? a : b),
    result.numbering.numbering_assignments.map(r => ({ day: r.day, last_sequence: r.sequence })),
  );
}

function mergeReceipts(merge) {
  merge("main", "comment_operations", (a, b, k) => {
    if (a.fingerprint !== b.fingerprint || a.row_id !== b.row_id) conflict("comment_operations", k);
    const l = JSON.parse(a.result),
      r = JSON.parse(b.result);
    if (l.status === "sent" && r.status === "sent" && l.commentId !== r.commentId) conflict("comment_operations", k);
    if (r.status === "sent") return b;
    if (l.status === "sent" || a.result === b.result) return a;
    return conflict("comment_operations", k);
  });
  merge("main", "approval_dispatch", (a, b, k) => {
    const l = JSON.parse(a.body),
      r = JSON.parse(b.body);
    if (l.at !== r.at || JSON.stringify(l.emails) !== JSON.stringify(r.emails) || l.number !== r.number)
      conflict("approval_dispatch", k);
    return r.state === "sent" ? b : a;
  });
}

function mergeTasks(merge, main, local) {
  // Independent first runs assign different UUIDs to the exact same ECN.
  // Only collapse current revisions with matching content and analysis context.
  // Historical A -> B -> A revisions must stay distinct.
  const activeSources = new Map(main.jarvis_sources.map(r => [r.row_id, r]));
  const equivalentVersions = new Map();
  for (const source of local.jarvis_sources) {
    const active = activeSources.get(source.row_id);
    if (active && active.fingerprint === source.fingerprint)
      equivalentVersions.set(source.source_version, active.source_version);
  }
  const eventIds = new Map(),
    byVersion = new Map(main.jarvis_events.map(r => [r.source_version, r]));
  const nextId = rows => rows.reduce((max, r) => Math.max(max, r.id), 0) + 1;
  let eventId = nextId(main.jarvis_events);
  for (const row of local.jarvis_events) {
    const known = byVersion.get(row.source_version) ?? byVersion.get(equivalentVersions.get(row.source_version));
    if (known && known.row_id !== row.row_id) conflict("jarvis_events", row.id);
    const id = known?.id ?? eventId++;
    if (!known) main.jarvis_events.push({ ...row, id });
    else if (!known.processed_at && row.processed_at) known.processed_at = row.processed_at;
    eventIds.set(row.id, id);
  }
  const sources = new Set(main.jarvis_sources.map(r => r.source_version));
  const events = new Map(main.jarvis_events.map(r => [r.id, r]));
  const tasks = new Map(main.jarvis_tasks.map(r => [r.event_id, r]));
  const usedTaskIds = new Set(main.jarvis_tasks.map(r => r.id));
  const taskIds = new Map();
  const terminal = new Set(["COMPLETED", "FAILED", "STALE"]);
  for (const row of local.jarvis_tasks) {
    const id = eventIds.get(row.event_id),
      existing = tasks.get(id);
    check(events.has(id), "Не найдено событие задачи в импортируемой очереди.");
    taskIds.set(row.id, existing?.id ?? row.id);
    if (existing) {
      if (existing.due_date && row.due_date && existing.due_date !== row.due_date)
        conflict("jarvis_tasks (срок)", row.id);
      if (!existing.due_date && row.due_date) existing.due_date = row.due_date;
      if (row.updated_at > existing.updated_at && terminal.has(row.status) && existing.status !== "STALE")
        Object.assign(existing, { ...row, id: existing.id, event_id: id, due_date: existing.due_date ?? null });
    } else {
      if (usedTaskIds.has(row.id)) conflict("jarvis_tasks", row.id);
      const task = { ...row, event_id: id };
      if (!sources.has(events.get(id).source_version) && !terminal.has(task.status))
        Object.assign(task, {
          status: "STALE",
          token: null,
          lease_until: null,
          reason: "В общем снимке уже другая версия ECN.",
        });
      main.jarvis_tasks.push(task);
    }
  }
  const task = id => taskIds.get(id) ?? id;
  const keep = old => old;
  appendHistory(main.jarvis_history, local.jarvis_history, "id", r => ({ ...r, task_id: task(r.task_id) }));
  merge(
    "main",
    "jarvis_dependencies",
    keep,
    local.jarvis_dependencies.map(r => ({ ...r, task_id: task(r.task_id), prerequisite: task(r.prerequisite) })),
  );
  merge(
    "main",
    "jarvis_analysis_reservations",
    undefined,
    local.jarvis_analysis_reservations.map(r => ({ ...r, task_id: task(r.task_id) })),
  );
  return task;
}

function mergeActions(merge, main, local, task) {
  merge(
    "main",
    "jarvis_actions",
    (a, b, k) => {
      if (
        a.type !== b.type ||
        a.taskId !== b.taskId ||
        a.payload !== b.payload ||
        a.sourceVersion !== b.sourceVersion
      )
        conflict("jarvis_actions", k);
      const rank = {
        WAITING_FOR_USER: 0,
        CANCELLED: 1,
        STALE: 1,
        FAILED: 1,
        EXECUTING: 2,
        VERIFYING: 3,
        COMPLETED: 4,
      };
      if (!Object.hasOwn(rank, a.status) || !Object.hasOwn(rank, b.status)) conflict("jarvis_actions", k);
      return rank[b.status] > rank[a.status] ? b : a;
    },
    local.jarvis_actions.map(r => ({ ...r, taskId: task(r.taskId) })),
  );
  appendHistory(main.jarvis_action_history, local.jarvis_action_history, "seq");
  merge("main", "jarvis_proposal_requests");
}

function mergeAnswers(main, local) {
  const latestAnswers = new Map();
  const topic = r => JSON.stringify([r.row_id, r.owner, r.topic_key]);
  for (const row of main.communication_answers) {
    const last = latestAnswers.get(topic(row));
    if (!last || row.seq > last.seq) latestAnswers.set(topic(row), row);
  }
  const distinctAnswers = new Set(main.communication_answers.map(r => hash([topic(r), r.body])));
  appendHistory(main.communication_answers, local.communication_answers, "seq", (r, map) => {
    const body = JSON.parse(r.body);
    if (body.previous != null && map.has(body.previous)) {
      body.previous = map.get(body.previous);
      if (body.version != null) body.version = body.previous;
    }
    const last = latestAnswers.get(topic(r)),
      encoded = JSON.stringify(body);
    if (last && !distinctAnswers.has(hash([topic(r), encoded])) && body.at <= JSON.parse(last.body).at)
      conflict("communication_answers", r.seq);
    return { ...r, body: encoded };
  });
}

// Delivery IDs are also referenced by buttons. Leave them intact, but keep
// deduplication keys aligned with the events and tasks in the merged history.
function mergeDeliveries(merge, local, eventIds, task) {
  function notice(key) {
    if (!key) return key;
    const [kind, id, ...rest] = key.split("/");
    if (kind === "discussion" && eventIds.has(Number(id))) return "discussion/" + eventIds.get(Number(id));
    if (["review", "problem", "approvers"].includes(kind)) return [kind, task(id), ...rest].join("/");
    return key;
  }
  const deliveries = local.tg_outbox.map(row => {
    const spec = JSON.parse(row.spec);
    for (const field of ["key", "noticeKey"]) if (spec[field]) spec[field] = notice(spec[field]);
    return { ...row, event: notice(row.event), spec: JSON.stringify(spec) };
  });
  merge("main", "tg_outbox", undefined, deliveries);
  // Divergent receipts need manual reconciliation, never a replay.
  for (const t of ["tg_inbox", "tg_buttons", "tg_quiet", "tg_peers"]) merge("main", t);
  merge("main", "tg_bot", (a, b) => ({
    ...a,
    offset: Math.max(a.offset, b.offset),
    received: Math.max(a.received, b.received),
    send_after: Math.max(a.send_after, b.send_after),
  }));
}

export function mergeOperational(current, incoming) {
  const result = structuredClone(current);
  function merge(family, table, resolve = (old, row, key) => conflict(table, key), source = incoming[family][table]) {
    const rows = new Map(result[family][table].map(r => [recordKey(family, table, r), r]));
    for (const row of source) {
      const key = recordKey(family, table, row),
        old = rows.get(key);
      if (!old) rows.set(key, row);
      else if (!same(old, row)) rows.set(key, resolve(old, row, key));
    }
    result[family][table] = [...rows.values()];
  }
  const main = result.main,
    local = incoming.main;
  const cloudSnapshot = main.meta.some(r => r.key === "lastSyncAt");
  const keep = old => old;
  // These user decisions have their own revisions independent of sheet sync.
  const independent=key=>key.startsWith(CHAT_PREFIX) || key.startsWith(SHADOW_PREFIX) || key.startsWith(CHECKLIST_PREFIX) || key.startsWith("jarvisWorkflow/v1/") ||
    key.startsWith("jarvisExecution/v1/") || key.startsWith("jarvisWeekly/v1/") || key.startsWith("jarvisFollowupAI/v1/") ||
    ["jarvisLearning/v1","jarvisControl/v1","jarvisProactive/v1","jarvisFollowupAgent/v1"].includes(key);
  merge("main", "meta", (old, row, key) => independent(old.key) ? conflict("meta", key) : row,
    local.meta.filter(row => !cloudSnapshot || independent(row.key)));
  if (!cloudSnapshot) {
    for (const name of ["rows", "jarvis_sources"]) merge("main", name, (old, row) => row);
  }
  mergeNumbering(merge, result);
  const eventIds = appendHistory(main.events, local.events, "id");
  for (const t of [
    "runs",
    "jarvis_approval_reservations",
    "jarvis_sap_reservations",
    "jarvis_communication_reservations",
  ])
    appendHistory(main[t], local[t], "id");
  for (const t of [
    "comment_views",
    "hidden_followups",
    "followup_analysis",
    "approval_plans",
    "approval_routing",
    "communication_styles",
  ])
    merge("main", t, keep);
  mergeReceipts(merge);
  const resolveTaskId = mergeTasks(merge, main, local);
  mergeActions(merge, main, local, resolveTaskId);
  mergeAnswers(main, local);
  mergeDeliveries(merge, local, eventIds, resolveTaskId);
  for (const t of ["ai_reviews", "sap_plans"]) merge("reviews", t, keep);
  return result;
}

export async function migrate(repo, tables) {
  validate(tables);
  const source = signature(tables);
  const previous = await repo.head();
  const hasRecords = Object.values(counts(tables)).some(Boolean);
  if (previous && (!hasRecords || previous.imports.some(receipt => receipt.signature === source)))
    return { changed: false, source };
  check(hasRecords, "На этом ноутбуке нет локальных рабочих записей для переноса.");
  const merged = previous ? mergeOperational(await repo.datasetTables(previous.dataset), tables) : tables;
  validate(merged);
  verifyNumbering(merged.numbering, tables.numbering);
  const dataset = randomUUID();
  await repo.prepare();
  const backup = await repo.backup(tables);
  check(
    signature(await repo.readBackup(backup)) === source,
    "Контрольная сумма резервной копии в MongoDB не совпала.",
  );
  await repo.stage(dataset, merged);
  check(
    signature(await repo.datasetTables(dataset)) === signature(merged),
    "Проверка перенесённых рабочих записей не прошла.",
  );
  await repo.activate(previous, dataset, [
    ...(previous?.imports ?? []),
    { signature: source, backup, at: new Date(), counts: counts(tables) },
  ]);
  return { changed: true, source };
}
