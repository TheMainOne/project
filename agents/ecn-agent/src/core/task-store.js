import { createHash, randomUUID } from "node:crypto";
import { createAiBudget } from "./ai-budget.js";
import { FIELDS } from "../smartsheet.js";
import { commentRevision } from "../comments.js";
import { attachmentIdentity } from "../ai/attachments.js";

const hash = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const leaseMs = 4 * 60_000; // Longer than the existing AI Review's 180 second deadline.
const maxFailures = 3;
const scalars = [...Object.keys(FIELDS), "createdAt", "ecnType", "priority", "implementation"];
const byId = (a, b) => a.id.localeCompare(b.id);

export function rowContentHash(row) {
  // Shared between ingest and live preflight. Exclude sheet position, observation timestamps and read receipts.
  const fields = [...(row.fields || [])].sort((a, b) => a.columnId.localeCompare(b.columnId))
    .map(f => [f.columnId, f.title, f.value, f.type, !!f.locked, f.options || []]);
  const files = [...(row.attachments || [])].sort(byId)
    .map(f => [attachmentIdentity(f), f.attachmentSubType, f.author?.name, f.author?.email]);
  return hash([row.id, scalars.map(key => row[key]), fields, row.approvals || [], commentRevision(row), files]);
}

function conflict(message) {
  return Object.assign(new Error(message), { status: 409 });
}

export function createTaskStore(db, transaction, now = Date.now) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS jarvis_sources (
      row_id TEXT PRIMARY KEY, source_version TEXT NOT NULL UNIQUE, fingerprint TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS jarvis_events (
      id INTEGER PRIMARY KEY, kind TEXT NOT NULL, row_id TEXT NOT NULL,
      source_version TEXT NOT NULL UNIQUE, ecn_number TEXT NOT NULL, priority INTEGER NOT NULL,
      created_at TEXT NOT NULL, processed_at TEXT
    );
    CREATE INDEX IF NOT EXISTS jarvis_pending_events ON jarvis_events(id) WHERE processed_at IS NULL;
    CREATE TABLE IF NOT EXISTS jarvis_tasks (
      id TEXT PRIMARY KEY, event_id INTEGER NOT NULL UNIQUE REFERENCES jarvis_events(id),
      status TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, failures INTEGER NOT NULL DEFAULT 0,
      due_at INTEGER NOT NULL DEFAULT 0, token TEXT, lease_until INTEGER,
      due_date TEXT, reason TEXT, result TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jarvis_ready ON jarvis_tasks(status, due_at);
    CREATE TABLE IF NOT EXISTS jarvis_history (
      id INTEGER PRIMARY KEY, task_id TEXT NOT NULL REFERENCES jarvis_tasks(id),
      at TEXT NOT NULL, status TEXT NOT NULL, reason TEXT
    );
    CREATE INDEX IF NOT EXISTS jarvis_task_history ON jarvis_history(task_id,id);
    CREATE TABLE IF NOT EXISTS jarvis_dependencies (
      task_id TEXT NOT NULL REFERENCES jarvis_tasks(id), prerequisite TEXT NOT NULL REFERENCES jarvis_tasks(id),
      PRIMARY KEY(task_id, prerequisite), CHECK(task_id <> prerequisite)
    );
  `);
  transaction(() => {
    if (!db.prepare("PRAGMA table_info(jarvis_tasks)").all().some(column=>column.name==="due_date")) {
      db.exec("ALTER TABLE jarvis_tasks ADD COLUMN due_date TEXT");
    }
  });
  const timestamp = () => new Date(now()).toISOString();
  const history = db.prepare("INSERT INTO jarvis_history(task_id,at,status,reason) VALUES (?,?,?,?)");
  const log = (id, status, reason = null) => history.run(id, timestamp(), status, reason);
  const saveSource = db.prepare(`INSERT INTO jarvis_sources(row_id,source_version,fingerprint) VALUES (?,?,?)
    ON CONFLICT(row_id) DO UPDATE SET source_version=excluded.source_version,fingerprint=excluded.fingerprint`);
  const emit = db.prepare(`INSERT INTO jarvis_events(kind,row_id,source_version,ecn_number,priority,created_at)
    VALUES (?,?,?,?,?,?)`);
  const base = `SELECT t.id, 'ecn.analysis' AS type, 'ecn-analyst' AS agent, 'smartsheet' AS source,
    e.id AS eventId, e.row_id AS rowId, e.ecn_number AS ecnNumber, e.source_version AS sourceVersion,
    'Разобрать ECN ' || e.ecn_number AS description, e.priority, t.status, t.attempts, t.reason,
    t.created_at AS createdAt, t.updated_at AS updatedAt, t.due_at AS availableAt, t.due_date AS dueDate
    FROM jarvis_tasks t JOIN jarvis_events e ON e.id=t.event_id`;
  const summary = db.prepare(base + " WHERE t.id=?");
  const fullResult = db.prepare("SELECT result FROM jarvis_tasks WHERE id=?");
  const dependencies = db.prepare("SELECT prerequisite FROM jarvis_dependencies WHERE task_id=? ORDER BY prerequisite");
  const getVersion = db.prepare("SELECT source_version AS version FROM jarvis_sources WHERE row_id=?");
  // A user request belongs only to this revision. A later snapshot must not
  // permanently enrol an older ECN in automatic analysis.
  const manualQuery=`SELECT e.row_id AS rowId,e.ecn_number AS number,e.source_version AS version
    FROM jarvis_sources s JOIN jarvis_events e ON e.source_version=s.source_version
    WHERE e.kind='ecn.manual_intake'`;
  const requested=db.prepare(manualQuery+" AND s.row_id=?");
  const requestedRows=db.prepare(manualQuery);
  const manualIntake=rowId=>requested.get(rowId);
  const currentTask=db.prepare(`SELECT t.id,t.status,t.updated_at AS updatedAt,t.reason,e.source_version AS sourceVersion
    FROM jarvis_sources s JOIN jarvis_events e ON e.source_version=s.source_version
    JOIN jarvis_tasks t ON t.event_id=e.id WHERE s.row_id=?`);
  function intakeState(rowId,withResult=true) {
    const state=currentTask.get(rowId) || {status:"QUEUED"};
    if (withResult && state.status==="COMPLETED") {
      const result=JSON.parse(fullResult.get(state.id).result || "null");
      if (result?.intake) return {...state,result};
    }
    return state;
  }
  function currentVersion(rowId) {
    return getVersion.get(rowId)?.version ?? null;
  }
  function get(id) {
    const task = summary.get(id);
    if (!task) return null;
    return { ...task, result: JSON.parse(fullResult.get(id).result ?? "null"),
      dependencies: dependencies.all(id).map(d => d.prerequisite),
      history: db.prepare("SELECT at,status,reason FROM jarvis_history WHERE task_id=? ORDER BY at,id").all(id) };
  }

  const update = db.prepare(`UPDATE jarvis_tasks SET status=?, reason=?, due_at=?, failures=?,
    updated_at=?, token=NULL, lease_until=NULL WHERE id=?`);
  function transition(id, status, reason = null, dueAt = 0, failures = 0) {
    update.run(status, reason, dueAt, failures, timestamp(), id);
    log(id, status, reason);
  }
  const dependencyReason = "Требуется актуальный результат предыдущей задачи.";
  const descendants = db.prepare(`WITH RECURSIVE children(id) AS (
    SELECT task_id FROM jarvis_dependencies WHERE prerequisite=?
    UNION SELECT d.task_id FROM jarvis_dependencies d JOIN children c ON d.prerequisite=c.id)
    SELECT t.id FROM jarvis_tasks t JOIN children c ON c.id=t.id
    WHERE t.status NOT IN ('STALE','FAILED') AND NOT (t.status='BLOCKED' AND t.reason IS ?)`);
  function blockDependents(id) {
    for (const task of descendants.all(id, dependencyReason)) transition(task.id, "BLOCKED", dependencyReason);
  }
  const readyChildren = db.prepare(`SELECT t.id FROM jarvis_dependencies d JOIN jarvis_tasks t ON t.id=d.task_id
    WHERE d.prerequisite=? AND t.status='BLOCKED' AND t.reason=? AND NOT EXISTS (
      SELECT 1 FROM jarvis_dependencies siblings JOIN jarvis_tasks p ON p.id=siblings.prerequisite
      WHERE siblings.task_id=t.id AND p.status<>'COMPLETED')`);

  // Called synchronously inside saveSheet's BEGIN IMMEDIATE (including removal and invalidation).
  function recordSnapshot(rows, contextVersion) {
    const previous = new Map(db.prepare("SELECT row_id,source_version,fingerprint FROM jarvis_sources").all().map(s => [s.row_id, s]));
    const supersede = db.prepare("SELECT id FROM jarvis_tasks WHERE event_id=(SELECT id FROM jarvis_events WHERE source_version=?)");
    function retire(version) {
      const task = supersede.get(version);
      if (task) {
        transition(task.id, "STALE", "Исходные данные задачи изменились.");
        blockDependents(task.id);
      }
    }
    for (const row of rows) {
      const last = previous.get(row.id);
      previous.delete(row.id);
      const fingerprint = hash([rowContentHash(row), contextVersion]);
      if (last?.fingerprint === fingerprint) continue;
      if (last) retire(last.source_version);
      const version = randomUUID(); // Returning A after B is a new revision, never a reusable confirmation.
      saveSource.run(row.id, version, fingerprint);
      emit.run("ecn.snapshot_saved",row.id, version, String(row.ecnNumber), /^urgent$/i.test(row.priority || "") ? 2 : 1, timestamp());
    }
    for (const [id, last] of previous) {
      retire(last.source_version);
      db.prepare("DELETE FROM jarvis_sources WHERE row_id=?").run(id);
    }
  }

  const insert = db.prepare("INSERT INTO jarvis_tasks(id,event_id,status,reason,created_at,updated_at,due_date) VALUES (?,?,?,?,?,?,?)");
  const ack = db.prepare("UPDATE jarvis_events SET processed_at=? WHERE id=?");
  function materializeEvent(event,dueDate=null) {
    const current = currentVersion(event.row_id) === event.source_version;
    const status = current ? "QUEUED" : "STALE";
    const reason = current ? null : "До создания задачи уже получена другая версия ECN.";
    const id = randomUUID(), at = timestamp();
    insert.run(id, event.id, status, reason, at, at,dueDate);
    log(id, status, reason);
    ack.run(at, event.id);
  }
  function materialize(rowId = null) {
    return transaction(() => {
      const pending = db.prepare("SELECT * FROM jarvis_events WHERE processed_at IS NULL AND (? IS NULL OR row_id=?) ORDER BY id").all(rowId,rowId);
      for (const event of pending) materializeEvent(event);
      return pending.length;
    });
  }

  function requestIntake(rowId,version) {
    return transaction(()=>{
      const state=currentTask.get(rowId);
      if (!state || state.sourceVersion!==version || state.status==="ANALYZING" ||
          (state.status==="QUEUED" && manualIntake(rowId)) || unfinishedPrerequisite.get(state.id))
        throw conflict("Проверь актуальную версию и состояние разбора ECN.");
      // Keep history and fence old confirmations. Each explicit run gets its
      // own cache namespace, stable across worker restarts and batch retries.
      const previous=summary.get(state.id);
      const {fingerprint}=db.prepare("SELECT fingerprint FROM jarvis_sources WHERE row_id=?").get(rowId);
      transition(state.id,"STALE","Запрошен новый разбор ECN через OpenAI.");
      blockDependents(state.id);
      const next=randomUUID();
      saveSource.run(rowId,next,fingerprint);
      const event=emit.run("ecn.manual_intake",rowId,next,previous.ecnNumber,previous.priority,timestamp());
      materializeEvent({id:event.lastInsertRowid,row_id:rowId,source_version:next},previous.dueDate);
      return intakeState(rowId,false);
    });
  }

  function failed(id, previousFailures, reason, retryable, onExhaustion = "FAILED") {
    const failures = previousFailures + 1;
    if (!retryable || failures >= maxFailures) {
      transition(id, retryable ? onExhaustion : "FAILED", reason, 0, failures);
      blockDependents(id);
    }
    else transition(id, "QUEUED", reason, now() + 5000 * 2 ** (failures - 1), failures);
  }
  const pickup = db.prepare(`SELECT t.id FROM jarvis_tasks t JOIN jarvis_events e ON e.id=t.event_id
    JOIN jarvis_sources s ON s.source_version=e.source_version
    WHERE t.status='QUEUED' AND t.due_at <= ? AND (? IS NULL OR t.id=?) AND NOT EXISTS (
      SELECT 1 FROM jarvis_dependencies d JOIN jarvis_tasks p ON p.id=d.prerequisite
      WHERE d.task_id=t.id AND p.status <> 'COMPLETED')
    ORDER BY e.kind='ecn.manual_intake' DESC, e.priority DESC, t.due_date IS NULL, t.due_date, e.id LIMIT 1`);
  // An explicit launch outside the schedule must not claim or even recover
  // leases for unrelated work, including a higher-priority automatic task.
  function claim(onlyId = null) {
    return transaction(() => {
      for (const task of db.prepare("SELECT id,failures FROM jarvis_tasks WHERE status='ANALYZING' AND lease_until<=? AND (? IS NULL OR id=?)").all(now(),onlyId,onlyId)) {
        failed(task.id, task.failures, "Истёк срок выполнения предыдущей попытки.", true);
      }
      const task = pickup.get(now(),onlyId,onlyId);
      if (!task) return null;
      const token = randomUUID();
      db.prepare(`UPDATE jarvis_tasks SET token=?,lease_until=?,attempts=attempts+1,status='ANALYZING',
        reason=NULL,updated_at=? WHERE id=?`).run(token, now() + leaseMs, timestamp(), task.id);
      log(task.id, "ANALYZING");
      return { ...summary.get(task.id), claimToken: token };
    });
  }
  const owned = db.prepare("SELECT failures FROM jarvis_tasks WHERE id=? AND status='ANALYZING' AND token=? AND lease_until>?");
  const unfinishedPrerequisite = db.prepare(`SELECT 1 FROM jarvis_dependencies d JOIN jarvis_tasks p ON p.id=d.prerequisite
    WHERE d.task_id=? AND p.status<>'COMPLETED' LIMIT 1`);
  function finish(id, token, { status, result = null, reason = null, retryable = false, onExhaustion = "FAILED" }) {
    return transaction(() => {
      const active = owned.get(id, token, now());
      if (!active) return false;
      if (unfinishedPrerequisite.get(id)) {
        transition(id, "BLOCKED", "Результат предыдущей задачи изменился.");
        return false;
      }
      if (!["FAILED", "BLOCKED"].includes(onExhaustion)) throw new Error("Invalid failure disposition.");
      if (status === "FAILED") failed(id, active.failures, reason, retryable, onExhaustion);
      else {
        if (!["COMPLETED", "BLOCKED", "WAITING_FOR_USER"].includes(status)) throw new Error("Invalid analysis completion status.");
        transition(id, status, reason);
        if (status === "COMPLETED") {
          db.prepare("UPDATE jarvis_tasks SET result=? WHERE id=?").run(JSON.stringify(result), id);
          for (const task of readyChildren.all(id, dependencyReason)) transition(task.id, "QUEUED");
        }
      }
      return true;
    });
  }

  function retry(id, version) {
    return transaction(() => {
      const task = summary.get(id);
      if (!task || task.sourceVersion !== version || currentVersion(task.rowId) !== version ||
          !["WAITING_FOR_USER", "BLOCKED", "FAILED"].includes(task.status)) {
        throw conflict("Эта версия задачи недоступна для повтора.");
      }
      if (task.reason === dependencyReason && unfinishedPrerequisite.get(id)) {
        throw conflict("Сначала разреши зависимости задачи.");
      }
      transition(id, "QUEUED");
      return get(id);
    });
  }
  function resumeWaiting(reason,eligible=()=>true) {
    return transaction(() => {
      const waiting = db.prepare(base + " JOIN jarvis_sources s ON s.source_version=e.source_version WHERE t.status IN ('WAITING_FOR_USER','BLOCKED') AND t.reason=?").all(reason);
      const selected=waiting.filter(eligible);
      for (const task of selected) transition(task.id, "QUEUED");
      return selected.length;
    });
  }
  function setDeadline(id,version,previousDueDate,dueDate) {
    if (dueDate !== null && (typeof dueDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(dueDate) ||
        !Number.isFinite(Date.parse(dueDate)) || new Date(dueDate).toISOString().slice(0,10) !== dueDate)) {
      throw Object.assign(new Error("Укажи календарную дату."),{status:400});
    }
    return transaction(() => {
      const task = summary.get(id);
      if (!task || task.sourceVersion !== version || currentVersion(task.rowId) !== version ||
          task.dueDate !== previousDueDate) throw conflict("Версия задачи или срок уже изменились.");
      if (task.dueDate !== dueDate) {
        db.prepare("UPDATE jarvis_tasks SET due_date=?,updated_at=? WHERE id=?").run(dueDate,timestamp(),id);
        log(id,task.status,dueDate ? "Установлен срок " + dueDate + "." : "Срок снят.");
      }
      return get(id);
    });
  }
  function addDependency(id, prerequisite) {
    return transaction(() => {
      const task = summary.get(id), parent = summary.get(prerequisite);
      if (!task || !parent || task.status !== "QUEUED" || ["STALE", "FAILED"].includes(parent.status)) throw conflict("Недоступная зависимость задачи.");
      const cycle = db.prepare(`WITH RECURSIVE upstream(id) AS (SELECT ? UNION
        SELECT d.prerequisite FROM jarvis_dependencies d JOIN upstream u ON u.id=d.task_id)
        SELECT 1 FROM upstream WHERE id=?`).get(prerequisite, id);
      if (cycle) throw conflict("Циклическая зависимость задач.");
      if (db.prepare("INSERT OR IGNORE INTO jarvis_dependencies VALUES (?,?)").run(id, prerequisite).changes) {
        log(id, task.status, "Ожидается задача " + prerequisite);
      }
    });
  }

  const budget=createAiBudget(db,transaction,now);
  function reserveApproval(rowId, basis, limits) {
    return budget.reserveApproval(rowId,basis,limits,()=>Boolean(currentVersion(rowId)));
  }
  function reserveAnalysis(id, token, limits, part = "") {
    return transaction(() => {
      if (!owned.get(id, token, now()) || !budget.hasBudget(limits)) return false;
      const reservation=part ? token+"/"+part : token;
      return !!db.prepare("INSERT OR IGNORE INTO jarvis_analysis_reservations(token,task_id,at) VALUES (?,?,?)").run(reservation, id, now()).changes;
    });
  }

  return { recordSnapshot, api: {
    pending:id=>["QUEUED","ANALYZING"].includes(summary.get(id)?.status),
    materialize, claim, finish, retry, resumeWaiting, currentVersion, get, setDeadline, addDependency, reserveAnalysis, reserveApproval, intakeState,
    requestIntake,manualIntake,manualIntakeRows:()=>requestedRows.all(),
    reserveSap:(row,basis,limits)=>budget.reserveSap(row,basis,limits,()=>Boolean(currentVersion(row))),
    reserveCommunication:(row,basis,limits)=>budget.reserveCommunication(row,basis,limits,()=>Boolean(currentVersion(row))),budgetUsage:budget.budgetUsage,
    list: () => db.prepare(base + " ORDER BY t.status='STALE', e.priority DESC,t.due_date IS NULL,t.due_date,t.updated_at DESC,e.id DESC").all(),
  } };
}
