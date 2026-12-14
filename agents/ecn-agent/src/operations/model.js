import { createHash } from "node:crypto";

// Only application-owned tables participate. Procedures, archive editions and
// approval memory already have their own shared publication protocol.
export const keys = {
  main: {
    meta: ["key"],
    rows: ["id"],
    runs: ["id"],
    events: ["id"],
    comment_views: ["row_id"],
    comment_operations: ["sheet_id", "id"],
    hidden_followups: ["source", "email"],
    followup_analysis: ["row_id", "email"],
    approval_plans: ["row_id"],
    approval_dispatch: ["row_id"],
    approval_routing: ["row_id"],
    jarvis_sources: ["row_id"],
    jarvis_events: ["id"],
    jarvis_tasks: ["id"],
    jarvis_history: ["id"],
    jarvis_dependencies: ["task_id", "prerequisite"],
    jarvis_analysis_reservations: ["token"],
    jarvis_approval_reservations: ["id"],
    jarvis_sap_reservations: ["id"],
    jarvis_communication_reservations: ["id"],
    jarvis_actions: ["id"],
    jarvis_action_history: ["seq"],
    jarvis_proposal_requests: ["requestKey"],
    communication_answers: ["seq"],
    communication_styles: ["owner"],
    tg_bot: ["bot"],
    tg_peers: ["bot", "peer"],
    tg_inbox: ["bot", "update_id"],
    tg_outbox: ["id"],
    tg_buttons: ["code"],
    tg_quiet: ["bot", "peer", "task"],
  },
  numbering: { numbering_counters: ["day"], numbering_assignments: ["row_id"] },
  reviews: { ai_reviews: ["sheet", "row_id", "cache_key"], sap_plans: ["sheet", "row_id", "cache_key"] },
};
export const families = Object.keys(keys);
export const collections = { main: "ecn_operations", numbering: "ecn_numbering", reviews: "ecn_reviews" };
export const emptyTables = family => Object.fromEntries(Object.keys(keys[family]).map(t => [t, []]));
export const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const ordered = row =>
  Object.fromEntries(
    Object.keys(row)
      .sort()
      .map(k => [k, row[k]]),
  );
export function recordKey(family, table, row) {
  const columns = keys[family]?.[table];
  if (!columns || !row || columns.some(c => row[c] == null))
    throw new Error("Повреждён ключ записи рабочего хранилища.");
  return JSON.stringify(columns.map(c => row[c]));
}
export function fingerprint(family, tables) {
  return hash(Object.keys(keys[family]).map(table => [table, tables[table].map(row => hash(ordered(row))).sort()]));
}
export class OperationalError extends Error {
  constructor(status, message) {
    super(message);
    this.name = "OperationalError";
    this.status = status;
  }
}
export const changed = () =>
  new OperationalError(
    409,
    "Рабочие данные изменились на другом компьютере. Обнови панель и проверь состояние операции.",
  );
export const unavailable = () =>
  new OperationalError(503, "Рабочее хранилище MongoDB недоступно. Проверь подключение и состояние операции.");
export const uninitialized = () =>
  new OperationalError(
    503,
    "Рабочие данные ещё не перенесены. Выполни npm run ops:migrate на ноутбуке с базами агента.",
  );
