import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createAiBudget } from "./core/ai-budget.js";
import { t } from "./i18n.js";
import { commentEntries, commentFingerprints, commentRevision, summarizeComments } from "./comments.js";
import { createTaskStore } from "./core/task-store.js";
import { createChecklistStore } from "./implementation/checklist.js";
import { createWorkflowStore } from "./workflow/store.js";
import { communicationStore } from "./communication/store.js";
import { observeApprovals } from "./approval-monitor/tracking.js";
import { chatHistory } from "./chat/history.js";

const TERMINAL = new Set(["Complete and Closed", "Deleted/Canceled", "Declined"]);

export function isActiveRow(row) {
  return !TERMINAL.has(row.status);
}

// Holds remain visible in the workspace, but must not trigger follow-ups.
export function isActionableRow(row) {
  return isActiveRow(row) && !/^on\s+hold$/i.test(String(row.status || "").trim());
}

function digest(row, fieldIds = null) {
  const { rowNumber, modifiedAt, discussions, attachments, fields, ecnType, priority, implementation, ...content } = row;
  if (Array.isArray(fields) && fieldIds !== false) {
    // Labels, display order and picklist options are schema, not ECN edits.
    content.fieldValues = fields.filter(field => !fieldIds || fieldIds.has(field.columnId))
      .map(({ columnId, value }) => [columnId, value]).sort(([a], [b]) => a.localeCompare(b));
  }
  return createHash("sha256").update(JSON.stringify(content)).digest("hex");
}

function rowChanged(before, row) {
  // Upgrading an existing snapshot must not report every ECN as changed merely
  // because all sheet columns have become available. New columns get a baseline.
  const fieldIds = Array.isArray(before.fields) && Array.isArray(row.fields)
    ? new Set(before.fields.map(field => field.columnId).filter(id => row.fields.some(field => field.columnId === id)))
    : false;
  return digest(before, fieldIds) !== digest(row, fieldIds);
}

function attachmentFingerprints(row) {
  return new Map((row.attachments || []).map(attachment => [attachment.id, JSON.stringify(attachment)]));
}

export function openStore(filename, sheetId, { operations, jarvisEnabled = false, approvalMonitorEnabled = jarvisEnabled, jarvisContextVersion = () => "", jarvisNow = Date.now, numberedAnalysisEnabled = () => false, projectIntake, ownReminders } = {}) {
  if (!operations) mkdirSync(dirname(filename), { recursive: true });
  const db = operations?.database("main") ?? new DatabaseSync(filename);
  db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = DELETE;");
  db.exec(
    "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS rows (id TEXT PRIMARY KEY, hash TEXT NOT NULL, snapshot TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS runs (id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, finished_at TEXT, status TEXT NOT NULL, detail TEXT);" +
    "CREATE TABLE IF NOT EXISTS events (id INTEGER PRIMARY KEY, at TEXT NOT NULL, kind TEXT NOT NULL, row_id TEXT, message TEXT NOT NULL);" +
    "CREATE TABLE IF NOT EXISTS comment_views (row_id TEXT PRIMARY KEY, fingerprints TEXT NOT NULL);",
  );
  db.exec("CREATE TABLE IF NOT EXISTS hidden_followups (source TEXT, email TEXT, PRIMARY KEY(source,email))");
  db.exec("CREATE TABLE IF NOT EXISTS followup_analysis (row_id TEXT, email TEXT, basis TEXT NOT NULL, result TEXT NOT NULL, PRIMARY KEY(row_id,email))");
  const readAnalysis = db.prepare("SELECT result FROM followup_analysis WHERE row_id=? AND email=? AND basis=?");
  const saveAnalysis = db.prepare("INSERT INTO followup_analysis VALUES (?,?,?,?) ON CONFLICT(row_id,email) DO UPDATE SET basis=excluded.basis,result=excluded.result");
  const getMeta = key => {
    const record = db.prepare("SELECT value FROM meta WHERE key = ?").get(key);
    return record ? JSON.parse(record.value) : null;
  };
  const putMeta = (key, value) => db.prepare(
    "INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(key, JSON.stringify(value));
  const storedSheetId = getMeta("sheetId");
  if (storedSheetId && storedSheetId !== sheetId) {
    db.close();
    throw new Error("База принадлежит другой таблице Smartsheet.");
  }
  putMeta("sheetId", sheetId);

  const addEvent = (kind, message, rowId = null) => db.prepare(
    "INSERT INTO events (at, kind, row_id, message) VALUES (?, ?, ?, ?)",
  ).run(new Date().toISOString(), kind, rowId, message);

  const seenComments = id => {
    const view = db.prepare("SELECT fingerprints FROM comment_views WHERE row_id = ?").get(id);
    return view ? JSON.parse(view.fingerprints) : {};
  };
  const rememberSeen = row => db.prepare(
    "INSERT INTO comment_views (row_id, fingerprints) VALUES (?, ?) ON CONFLICT(row_id) DO UPDATE SET fingerprints = excluded.fingerprints",
  ).run(row.id, JSON.stringify(commentFingerprints(row)));

  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = work();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }

  function readRows() {
    return db.prepare("SELECT snapshot FROM rows").all().map(record => JSON.parse(record.snapshot));
  }
  function row(id) {
    const record = db.prepare("SELECT snapshot FROM rows WHERE id = ?").get(id);
    if (!record) return null;
    const row = JSON.parse(record.snapshot);
    return { ...row, discussions: row.discussions || [], ...summarizeComments(row, seenComments(id)), commentsLoaded: getMeta("commentsInitialized") === true,
      attachments: row.attachments || [], attachmentCount: (row.attachments || []).length, attachmentsLoaded: getMeta("attachmentsInitialized") === true };
  }
  if(jarvisEnabled)db.exec("CREATE INDEX IF NOT EXISTS events_new_comments ON events(row_id,id) WHERE kind='comment_added'");
  const latestCommentEvents=db.prepare("SELECT row_id AS rowId,id FROM (SELECT row_id,id,ROW_NUMBER() OVER (PARTITION BY row_id ORDER BY at DESC,id DESC) AS position FROM events WHERE kind='comment_added') WHERE position=1");
  const jarvis = jarvisEnabled ? createTaskStore(db, transaction, jarvisNow) : null;
  // Enrol at observation time, never while materializing/retrying the historical queue.
  // The roster follows the row through late comments and file revisions until it leaves intake.
  const intakeKey="numberedAnalysis/v1";
  function observeNumbers(rows,previous,baseline) {
    const prior=getMeta(intakeKey) || {};
    const enroll=numberedAnalysisEnabled() && !baseline;
    const active={};
    for (const row of rows) {
      const number=String(row.ecnNumber || "").trim();
      if (!number || !/^initial review$/i.test(row.status?.trim())) continue;
      if (prior[row.id]===number) {active[row.id]=number; continue;}
      if (!enroll) continue;
      const old=previous.get(row.id);
      if (old && String(JSON.parse(old.snapshot).ecnNumber || "").trim()) continue;
      if (db.prepare("SELECT 1 FROM jarvis_events WHERE row_id=? LIMIT 1").get(row.id)) continue;
      active[row.id]=number;
    }
    if (JSON.stringify(prior)!==JSON.stringify(active)) putMeta(intakeKey,active);
  }
  const checklists=jarvis ? createChecklistStore({db,transaction,getMeta,putMeta,now:jarvisNow}) : null;
  let numberingBudget;
  function taskContext(commentsLoaded, attachmentsLoaded) {
    // A temporary MongoDB outage is not a publication. Keep the last verified
    // knowledge version while continuing to observe actual Smartsheet edits.
    const version = jarvisContextVersion() ?? getMeta("jarvisAppliedContext")?.[0];
    if (version == null) return null;
    const context = [version, commentsLoaded === true, attachmentsLoaded === true];
    const epoch = getMeta("jarvisObservationEpoch");
    if (epoch) context.push(epoch);
    return context;
  }
  function saveTaskInputs(rows, context) {
    if (context === null) return;
    jarvis.recordSnapshot(rows.filter(row => isActiveRow(row) && String(row.ecnNumber || "").trim()), context);
    putMeta("jarvisAppliedContext", context);
  }
  function refreshJarvisSources() {
    if (!jarvis || !getMeta("lastSyncAt")) return false;
    const currentContext = () => taskContext(getMeta("commentsInitialized"), getMeta("attachmentsInitialized"));
    const isCurrent = context => context === null || JSON.stringify(context) === JSON.stringify(getMeta("jarvisAppliedContext"));
    if (isCurrent(currentContext())) return false;
    return transaction(() => {
      const context = currentContext();
      if (isCurrent(context)) return false;
      saveTaskInputs(readRows(), context);
      return true;
    });
  }
  try {
    refreshJarvisSources();
    if (checklists && getMeta("lastSyncAt")) transaction(()=>checklists.observe(readRows(),
      getMeta("commentsInitialized")===true && getMeta("commentsSyncAt")===getMeta("lastSyncAt")));
  }
  catch (error) { db.close(); throw error; }
  return {
    communication:communicationStore(db,transaction),
    chat: chatHistory({db, transaction, getMeta, putMeta}),
    shared: {
      get:getMeta,
      revision:key=>db.prepare("SELECT json_extract(value,'$.revision') AS revision FROM meta WHERE key=?").get(key)?.revision ?? 0,
      update(key, change) {
        if (!["jarvisLearning/v1","jarvisControl/v1","jarvisProactive/v1","jarvisFollowupAgent/v1"].includes(key) &&
            !/^jarvis(?:Execution|Weekly|FollowupAI)\/v1\/[1-9]\d{0,15}$/.test(key)) throw new RangeError("Unexpected shared state key");
        return transaction(()=>{
          const next=change(getMeta(key));
          if (!next || typeof next!=="object" || next.then) throw new TypeError("Expected synchronous shared state");
          putMeta(key,next);
          return next;
        });
      },
    },
    recentErrors:()=>db.prepare("SELECT at,message FROM events WHERE kind LIKE '%error%' OR kind LIKE '%failed%' ORDER BY id DESC LIMIT 8").all(),
    tasks: jarvis?.api || null,
    numberedIntake:id=>getMeta(intakeKey)?.[id] || jarvis?.api.manualIntake(id)?.number || null,
    intakeState(id) {
      if (!jarvis) return null;
      const requested=jarvis.api.manualIntake(id);
      if (!requested && !getMeta(intakeKey)?.[id]) return null;
      const state=jarvis.api.intakeState(id);
      if (state.result && projectIntake) {
        try {
          state.result=projectIntake(row(id),state.result);
          if (!state.result) {
            delete state.result;
            state.status="BLOCKED";
            state.reason=t("Данные заявки или база знаний изменились. Повтори разбор OpenAI.",
              "The ECN or knowledge base has changed. Rerun OpenAI analysis.");
          }
        }
        catch (error) {
          if (error.status!==503) throw error;
          // A temporary knowledge outage must not hide the entire ECN or
          // expose an unchecked draft. Leave the persisted task untouched.
          delete state.result;
          state.status="BLOCKED";
          state.reason=error.message;
        }
      }
      return {...state,requested:!!requested};
    },
    workflows:jarvis ? createWorkflowStore({db,transaction,getMeta,putMeta}) : null,
    checklists,
    reserveNumberedApproval(id,basis,limits) {
      numberingBudget ??= createAiBudget(db,transaction,jarvisNow);
      return numberingBudget.reserveApproval(id,basis,limits);
    },
    refreshJarvisSources,
    readRows,
    setLanguage(value) {
      if (!["en","ru"].includes(value)) throw new RangeError("Expected en or ru");
      putMeta("language",value);
    },
    followupAnalysis(rowId,email,basis) {
      const match = readAnalysis.get(rowId,email,basis);
      return match ? JSON.parse(match.result) : null;
    },
    forgetFollowupAnalysis(rowId,email,basis) {
      db.prepare("DELETE FROM followup_analysis WHERE row_id=? AND email=? AND basis=?").run(rowId,email,basis);
    },
    saveFollowupAnalysis(rowId,email,basis,result) { saveAnalysis.run(rowId,email,basis,JSON.stringify(result)); },
    followupHidden(source,email) { return !!db.prepare("SELECT 1 FROM hidden_followups WHERE source=? AND email=?").get(source,email); },
    hideFollowup(source,email) { db.prepare("INSERT OR IGNORE INTO hidden_followups VALUES (?,?)").run(source,email); },
    getMeta,
    addEvent,
    lastNumberingCheck: () => db.prepare("SELECT at FROM events WHERE kind='numbering_summary' ORDER BY at DESC,id DESC LIMIT 1").get()?.at,
    recover() {
      transaction(() => {
        const result = db.prepare(
          "UPDATE runs SET status = 'interrupted', finished_at = ? WHERE status = 'running'",
        ).run(new Date().toISOString());
        if (result.changes) addEvent("recovered", "Восстановлено после остановки. Следующий цикл перечитает ECF.");
      });
    },
    setPaused(paused) {
      transaction(() => {
        putMeta("paused", paused);
        addEvent(paused ? "paused" : "resumed", paused ? "Автопроверка на паузе." : "Автопроверка возобновлена.");
      });
    },
    beginRun() {
      return Number(db.prepare(
        "INSERT INTO runs (started_at, status) VALUES (?, 'running')",
      ).run(new Date().toISOString()).lastInsertRowid);
    },
    failRun(runId, message) {
      transaction(() => {
        db.prepare("UPDATE runs SET finished_at = ?, status = 'error', detail = ? WHERE id = ?")
          .run(new Date().toISOString(), message, runId);
        addEvent("error", message);
      });
    },
    saveSheet(sheet, runId) {
      return transaction(() => {
        const baseline = getMeta("lastSyncAt") === null;
        const commentsBaseline = sheet.commentsLoaded === true && getMeta("commentsInitialized") !== true;
        const attachmentsBaseline = sheet.attachmentsLoaded === true && getMeta("attachmentsInitialized") !== true;
        const previous = new Map(db.prepare("SELECT id, hash, snapshot FROM rows").all().map(row => [row.id, row]));
        if (jarvis) observeNumbers(sheet.rows,previous,baseline);
        const now = new Date().toISOString();
        const old=getMeta("approvalTracking");
        if (approvalMonitorEnabled || old) {
          const next=observeApprovals(sheet.rows,old,now,getMeta("lastSyncAt"),
            id=>previous.has(id) ? JSON.parse(previous.get(id).snapshot) : null);
          if (JSON.stringify(old)!==JSON.stringify(next)) putMeta("approvalTracking",next);
        }
        let added = 0;
        let changed = 0;
        const commentChanges = { added: 0, edited: 0, removed: 0 };
        const attachmentChanges = { added: 0, edited: 0, removed: 0 };
        for (const row of sheet.rows) {
          const hash = digest(row);
          const before = previous.get(row.id);
          if (!before) {
            added += 1;
            if (!baseline) addEvent("row_added", "Обнаружена строка " + (row.ecnNumber || "без номера ECN") + ".", row.id);
          } else if (rowChanged(JSON.parse(before.snapshot), row)) {
            changed += 1;
            const oldStatus = JSON.parse(before.snapshot).status;
            let message = "Изменён ECN " + (row.ecnNumber || "без номера") + ".";
            if (oldStatus !== row.status) message += " Status: " + (oldStatus || "пусто") + " → " + (row.status || "пусто") + ".";
            addEvent("row_changed", message, row.id);
          }
          if (sheet.commentsLoaded === true) {
            if (commentsBaseline) {
              rememberSeen(row);
            } else {
              const oldComments = before ? commentFingerprints(JSON.parse(before.snapshot)) : {};
              const newComments = commentFingerprints(row);
              const addedIds=Object.keys(newComments).filter(id=>!Object.hasOwn(oldComments,id));
              const counts = {
                added: addedIds.length,
                edited: Object.keys(newComments).filter(id => Object.hasOwn(oldComments, id) && oldComments[id] !== newComments[id]).length,
                removed: Object.keys(oldComments).filter(id => !Object.hasOwn(newComments, id)).length,
              };
              for (const [kind, count] of Object.entries(counts)) {
                commentChanges[kind] += count;
                if (count) {
                  const label = { added: "Новых комментариев", edited: "Изменённых комментариев", removed: "Комментариев больше нет в ECF" }[kind];
                  // Keep the event and counters, but do not notify Telegram about
                  // our own reminders. A simultaneous human reply still counts.
                  const own=kind==="added" && ownReminders?.(row,addedIds);
                  addEvent(own ? "followup_recorded" : "comment_" + kind, "ECN " + (row.ecnNumber || "без номера") + ". " + label + ": " + count + ".", row.id);
                }
              }
            }
          }
          if (sheet.attachmentsLoaded === true && !attachmentsBaseline) {
            const oldAttachments = attachmentFingerprints(before ? JSON.parse(before.snapshot) : {});
            const newAttachments = attachmentFingerprints(row);
            const counts = {
              added: [...newAttachments.keys()].filter(id => !oldAttachments.has(id)).length,
              edited: [...newAttachments.keys()].filter(id => oldAttachments.has(id) && oldAttachments.get(id) !== newAttachments.get(id)).length,
              removed: [...oldAttachments.keys()].filter(id => !newAttachments.has(id)).length,
            };
            for (const [kind, count] of Object.entries(counts)) {
              attachmentChanges[kind] += count;
              if (count) {
                const label = { added: "Новых вложений", edited: "Изменённых вложений", removed: "Вложений больше нет в ECF" }[kind];
                addEvent("attachment_" + kind, "ECN " + (row.ecnNumber || "без номера") + ". " + label + ": " + count + ".", row.id);
              }
            }
          }
          db.prepare(
            "INSERT INTO rows (id, hash, snapshot) VALUES (?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET hash = excluded.hash, snapshot = excluded.snapshot",
          ).run(row.id, hash, JSON.stringify(row));
          previous.delete(row.id);
        }
        for (const [id, before] of previous) {
          const row = JSON.parse(before.snapshot);
          addEvent("row_removed", "Строка " + (row.ecnNumber || "без номера") + " больше не присутствует в ECF.", id);
          db.prepare("DELETE FROM rows WHERE id = ?").run(id);
          db.prepare("DELETE FROM comment_views WHERE row_id = ?").run(id);
        }
        if (jarvis) {
          // Two saves can share the same millisecond. Comparing sync times
          // alone cannot prove that the latest snapshot includes both sets.
          putMeta("workflowSnapshotComplete",sheet.commentsLoaded===true && sheet.attachmentsLoaded===true);
          checklists.observe(sheet.rows,sheet.commentsLoaded===true);
          saveTaskInputs(sheet.rows, taskContext(sheet.commentsLoaded || getMeta("commentsInitialized"), sheet.attachmentsLoaded || getMeta("attachmentsInitialized")));
        } else if (getMeta("jarvisAppliedContext")) {
          // A later enable must fence confirmations across a period with untracked snapshots, including A -> B -> A.
          putMeta("jarvisObservationEpoch", (getMeta("jarvisObservationEpoch") || 0) + 1);
          putMeta("jarvisAppliedContext", null);
        }
        putMeta("lastSyncAt", now);
        putMeta("sheet", { name: sheet.name, permalink: sheet.permalink || null, version: sheet.version, columnCount: sheet.columnCount, columns: sheet.columns || [], unavailableApprovals: sheet.unavailableApprovals, sheetDiscussionCount: sheet.sheetDiscussionCount || 0 });
        if (sheet.commentsLoaded === true) {
          putMeta("commentsInitialized", true);
          putMeta("commentsSyncAt", now);
          if (commentsBaseline) addEvent("comments_baseline", "Загружены существующие комментарии ECN: " + sheet.rows.reduce((sum, row) => sum + commentEntries(row).length, 0) + ". Отслеживание новых сообщений включено.");
        }
        if (sheet.attachmentsLoaded === true) {
          const unavailable = sheet.unavailableCommentAttachmentCount ?? 0;
          if (unavailable !== (getMeta("unavailableCommentAttachmentCount") ?? 0)) {
            putMeta("unavailableCommentAttachmentCount", unavailable);
            addEvent("attachments_availability", unavailable
              ? "В списке вложений Smartsheet есть файлы с недоступным исходным комментарием (" + unavailable + "). Их привязка будет проверена снова."
              : "В текущем списке вложений больше нет файлов с недоступным исходным комментарием.");
          }
          putMeta("attachmentsInitialized", true);
          putMeta("attachmentsSyncAt", now);
          if (attachmentsBaseline) addEvent("attachments_baseline", "Загружены существующие вложения ECN: " + sheet.rows.reduce((sum, row) => sum + (row.attachments || []).length, 0) + ". Отслеживание новых вложений включено.");
        }
        const summary = { total: sheet.rows.length, added: baseline ? 0 : added, changed, removed: previous.size, comments: commentChanges, attachments: attachmentChanges };
        db.prepare("UPDATE runs SET finished_at = ?, status = 'success', detail = ? WHERE id = ?")
          .run(now, JSON.stringify(summary), runId);
        addEvent(
          baseline ? "baseline" : "sync",
          baseline
            ? "Загружен первый снимок ECF. Строк: " + sheet.rows.length + "."
            : "ECF, комментарии и вложения проверены. Новых строк: " + added + ", изменённых: " + changed + ", отсутствующих: " + previous.size + ". Новых комментариев: " + commentChanges.added + ", вложений: " + attachmentChanges.added + ".",
        );
        return summary;
      });
    },
    latestCommentEvents: () => latestCommentEvents.all(),
    row,
    markCommentsSeen(id, revision) {
      return transaction(() => {
        const record = db.prepare("SELECT snapshot FROM rows WHERE id = ?").get(id);
        if (!record) return "missing";
        const row = JSON.parse(record.snapshot);
        if (commentRevision(row) !== revision) return "stale";
        rememberSeen(row);
        return "ok";
      });
    },
    state(followups) {
      const intake=jarvis && {...getMeta(intakeKey)};
      if (intake) for (const {rowId,number} of jarvis.api.manualIntakeRows()) intake[rowId]=number;
      const rows = readRows();
      const active = rows.filter(isActiveRow);
      const summaries = rows.map(({ fields, approvals, discussions, attachments, ...summary }) => {
        const { unreadCommentIds, ...comments } = summarizeComments({ discussions }, seenComments(summary.id));
        // Column metadata is shared at sheet level. The grid only needs populated display values.
        const gridValues = Object.fromEntries((fields || []).filter(f => f.value !== "" && f.value != null)
          .map(f => [f.columnId, f.value]));
        return { ...summary, ...comments, gridValues, attachmentCount: (attachments || []).length, active: isActiveRow(summary),
          ...(intake?.[summary.id] ? {numberedAI:jarvis.api.intakeState(summary.id,false)} : {}) };
      });
      return {
        followupCount: followups ? followups.list(active).length : 0,
        lastSyncAt: getMeta("lastSyncAt"),
        sheet: getMeta("sheet"),
        paused: getMeta("paused") === true,
        commentsLoaded: getMeta("commentsInitialized") === true,
        commentsSyncAt: getMeta("commentsSyncAt"),
        attachmentsLoaded: getMeta("attachmentsInitialized") === true,
        attachmentsSyncAt: getMeta("attachmentsSyncAt"),
        counts: {
          all: rows.length,
          active: active.length,
          withoutNumber: active.filter(row => !row.ecnNumber).length,
          initialReview: active.filter(row => row.status === "Initial Review").length,
          awaitingApprovals: active.filter(row => row.status === "Sent for Approvals").length,
          comments: summaries.reduce((sum, row) => sum + row.commentCount, 0),
          unreadComments: summaries.reduce((sum, row) => sum + row.unreadCommentCount, 0),
          attachments: summaries.reduce((sum, row) => sum + row.attachmentCount, 0),
          unavailableCommentAttachments: getMeta("unavailableCommentAttachmentCount") ?? 0,
        },
        rows: summaries.sort((a, b) => a.rowNumber - b.rowNumber),
        events: db.prepare("SELECT id, at, kind, row_id AS rowId, message FROM events ORDER BY at DESC,id DESC LIMIT 100").all(),
        lastRun: db.prepare("SELECT id, started_at AS startedAt, finished_at AS finishedAt, status, detail FROM runs ORDER BY started_at DESC,id DESC LIMIT 1").get() || null,
      };
    },
    close() {
      db.close();
    },
  };
}
