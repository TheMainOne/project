import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";

// These are the only SQLite records that belong to the knowledge base.
// The order is also used for deterministic imports and content hashes.
export const archiveTables = {
  archive_cases: ["id", "fingerprint", "base", "revision", "state", "data"],
  archive_history: ["id", "revision", "action", "at", "base", "state", "data"],
  archive_runs: ["seq", "sheet_version", "base", "filters", "result"],
  archive_library: ["base", "version", "content"],
};
export const memoryTables = {
  approval_memory: ["kind", "entry_key", "version", "scope", "body"],
  approval_memory_uses: ["rule_key", "version", "row_id", "number", "shown_at"],
};
export const keys = {
  archive_cases: ["id"], archive_history: ["id","revision"], archive_runs: ["seq"], archive_library: ["base"],
  approval_memory: ["kind","entry_key","version"], approval_memory_uses: ["rule_key","version","row_id","number"],
};

export function memorySchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS approval_memory (
    kind TEXT NOT NULL, entry_key TEXT NOT NULL, version INTEGER NOT NULL, scope TEXT, body TEXT NOT NULL,
    PRIMARY KEY(kind,entry_key,version));
    CREATE INDEX IF NOT EXISTS approval_memory_scope ON approval_memory(kind,scope,entry_key,version);
    CREATE TABLE IF NOT EXISTS approval_memory_uses (
    rule_key TEXT NOT NULL, version INTEGER NOT NULL, row_id TEXT NOT NULL, number TEXT NOT NULL, shown_at TEXT NOT NULL,
    PRIMARY KEY(rule_key,version,row_id,number));`);
}
export function archiveSchema(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS archive_cases(id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, base TEXT NOT NULL, revision INTEGER NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS archive_state ON archive_cases(state,base);
    CREATE TABLE IF NOT EXISTS archive_history(id TEXT NOT NULL, revision INTEGER NOT NULL, action TEXT NOT NULL, at TEXT NOT NULL, base TEXT NOT NULL, state TEXT NOT NULL, data TEXT NOT NULL, PRIMARY KEY(id,revision));
    CREATE TABLE IF NOT EXISTS archive_runs(seq INTEGER PRIMARY KEY, sheet_version INTEGER NOT NULL, base TEXT NOT NULL, filters TEXT NOT NULL, result TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS archive_library(base TEXT PRIMARY KEY, version TEXT NOT NULL, content TEXT NOT NULL);`);
}
export function rowsOf(db, tables) {
  const rows = {};
  for (const [name, columns] of Object.entries(tables)) {
    const exists = db?.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
    rows[name] = exists ? db.prepare("SELECT " + columns.join(",") + " FROM " + name + " ORDER BY " + keys[name].join(",")).all() : [];
  }
  return rows;
}
export function readLegacy(filename, tables) {
  if (!existsSync(filename)) return rowsOf(null, tables);
  const db = new DatabaseSync(filename, {readOnly:true});
  try {
    db.exec("PRAGMA busy_timeout=5000; BEGIN");
    return rowsOf(db, tables);
  } finally { db.close(); }
}
// A process-local query view lets the existing approval and archive rules keep
// their ordering, revision checks and SQL transactions. No file is created.
export function restoreRows(db, tables, rows) {
  db.exec("BEGIN");
  try {
    for (const [name, columns] of Object.entries(tables)) {
      db.exec("DELETE FROM " + name);
      const put = db.prepare("INSERT INTO " + name + "(" + columns.join(",") + ") VALUES (" + columns.map(()=>"?").join(",") + ")");
      for (const row of rows[name]) put.run(...columns.map(c => row[c]));
    }
    db.exec("COMMIT");
  } catch (error) { db.exec("ROLLBACK"); throw error; }
}
export function queryView(tables, rows) {
  const db = new DatabaseSync(":memory:");
  try {
    if (tables === memoryTables) memorySchema(db);
    else archiveSchema(db);
    if (rows) restoreRows(db, tables, rows);
    return db;
  } catch (error) { db.close(); throw error; }
}
