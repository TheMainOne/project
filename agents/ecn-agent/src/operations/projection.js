import { DatabaseSync } from "node:sqlite";
import { keys, ordered } from "./model.js";

// SQL constraints and queries are shared with the local edition. Only MongoDB
// persists data. Each synchronous business transaction waits for its Mongo commit.
export function createProjection(family, persist) {
  const db = new DatabaseSync(":memory:");
  const tables = new Map();
  const stored = new Map(Object.keys(keys[family]).map(name => [name, new Map()]));
  const ident = name => '"' + name.replaceAll('"', '""') + '"';
  db.exec(
    "PRAGMA recursive_triggers=ON; CREATE TEMP TABLE changed_rows(t TEXT,k TEXT, PRIMARY KEY(t,k)) WITHOUT ROWID",
  );
  const dirty = db.prepare("SELECT t,k FROM changed_rows");
  const clear = () => db.exec("DELETE FROM changed_rows");
  function remember(changes) {
    for (const { table, key, row } of changes) {
      if (row === null) stored.get(table).delete(key);
      else stored.get(table).set(key, row);
    }
  }
  function commit() {
    const changes = [];
    for (const { t, k } of dirty.all()) {
      const row = tables.get(t).read.get(...JSON.parse(k)) || null;
      const previous = stored.get(t).get(k);
      if (row ? !previous || JSON.stringify(ordered(row)) !== JSON.stringify(ordered(previous)) : previous)
        changes.push({ table: t, key: k, row });
    }
    if (changes.length) persist(changes);
    clear();
    db.exec("COMMIT");
    remember(changes);
  }
  function rollback() {
    if (db.isTransaction) db.exec("ROLLBACK");
  }
  function write(work) {
    if (db.isTransaction) return work();
    db.exec("BEGIN");
    try {
      const value = work();
      commit();
      return value;
    } catch (error) {
      rollback();
      throw error;
    }
  }
  function hydrate(work) {
    const foreignKeys = db.prepare("PRAGMA foreign_keys").get().foreign_keys;
    db.exec("PRAGMA foreign_keys=OFF; BEGIN");
    try {
      work();
      clear();
      db.exec("COMMIT");
    } catch (error) {
      rollback();
      throw error;
    } finally {
      if (foreignKeys) db.exec("PRAGMA foreign_keys=ON");
    }
  }
  function register(name) {
    const pk = keys[family][name];
    if (!pk) throw new Error("Неизвестная рабочая таблица: " + name);
    const table = ident(name);
    const columns = db
      .prepare("PRAGMA table_info(" + table + ")")
      .all()
      .map(col => col.name);
    const where = pk.map(c => ident(c) + "=?").join(" AND ");
    const insert = db.prepare(
      "INSERT INTO " +
        table +
        " (" +
        columns.map(ident).join(",") +
        ") VALUES (" +
        columns.map(() => "?").join(",") +
        ")",
    );
    const spec = {
      read: db.prepare("SELECT * FROM " + table + " WHERE " + where),
      remove: db.prepare("DELETE FROM " + table + " WHERE " + where),
      insert(row) {
        if (Object.keys(row).some(key => !columns.includes(key)))
          throw new Error("Обнови агент для чтения новой версии таблицы " + name + ".");
        insert.run(...columns.map(c => row[c] ?? null));
      },
    };
    for (const [event, refs] of [
      ["INSERT", ["NEW"]],
      ["UPDATE", ["OLD", "NEW"]],
      ["DELETE", ["OLD"]],
    ]) {
      const commands = refs.map(
        ref =>
          "INSERT INTO changed_rows VALUES ('" +
          name +
          "',json_array(" +
          pk.map(k => ref + "." + ident(k)).join(",") +
          ")) ON CONFLICT DO NOTHING;",
      );
      db.exec(
        "CREATE TEMP TRIGGER " +
          ident("track_" + name + event) +
          " AFTER " +
          event +
          " ON " +
          table +
          " BEGIN " +
          commands.join(" ") +
          " END",
      );
    }
    tables.set(name, spec);
    for (const row of stored.get(name).values()) spec.insert(row);
  }
  function apply(changes, reset) {
    hydrate(() => {
      if (reset) for (const name of tables.keys()) db.exec("DELETE FROM " + ident(name));
      else for (const { table, key } of changes) tables.get(table)?.remove.run(...JSON.parse(key));
      for (const { table, row } of changes) if (row) tables.get(table)?.insert(row);
    });
    if (reset) for (const rows of stored.values()) rows.clear();
    remember(changes);
  }
  const database = {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        get: (...args) => statement.get(...args),
        all: (...args) => statement.all(...args),
        iterate: (...args) => statement.iterate(...args),
        run: (...args) => write(() => statement.run(...args)),
      };
    },
    exec(sql) {
      const command = sql.trim().replace(/;$/, "").toUpperCase();
      if (command === "COMMIT") return commit();
      if (command === "ROLLBACK") return rollback();
      if (/^BEGIN(?: IMMEDIATE)?$/.test(command)) return db.exec("BEGIN");
      // All application writes go through prepared statements or explicit transactions.
      if (sql.split(";").some(part => part.trim() && !/^\s*(PRAGMA|CREATE|ALTER)\b/i.test(part)))
        throw new Error("Неподдерживаемая операция инициализации рабочего хранилища.");
      db.exec(sql);
      if (!/CREATE\s+TABLE/i.test(sql)) return;
      const added = db
        .prepare("SELECT name FROM sqlite_schema WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all()
        .filter(({ name }) => !tables.has(name));
      if (added.length)
        hydrate(() => {
          for (const { name } of added) register(name);
        });
    },
    close() {
      /* The runtime owns the shared in-memory connection. */
    },
  };
  return { database, apply, dispose: () => db.close() };
}
