import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { selectedApprovalEmails } from "../approvals.js";
import { CommentRequestError, validateComment } from "../comment-service.js";
import { AiError } from "../ai/attachments.js";
import { SmartsheetError } from "../smartsheet.js";
import { rowContentHash } from "./task-store.js";
import { policyMode } from "./policy-engine.js";

const ttl = 30 * 60_000;
const pending = "WAITING_FOR_USER";
const unresolved = new Set(["EXECUTING", "VERIFYING"]);
const fail = (status, message) => { throw new CommentRequestError(status, message); };
const staleMessage = "Версия ECN или срок подтверждения изменились. Проверь актуальную задачу.";

function checkKeys(value, allowed) {
  if (!value || typeof value !== "object" || Array.isArray(value) || Object.keys(value).some(k => !allowed.includes(k))) {
    fail(400, "Некорректные поля действия.");
  }
}

export function createActionExecutor({ config, store, comments, approvals, followups, reader, now = Date.now }) {
  const db = config.operations?.database("main") ?? new DatabaseSync(config.databasePath);
  db.exec(`
    PRAGMA busy_timeout=5000;
    PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS jarvis_actions (
      id TEXT PRIMARY KEY, version TEXT NOT NULL, taskId TEXT NOT NULL, rowId TEXT NOT NULL,
      sourceVersion TEXT NOT NULL, rowHash TEXT NOT NULL, type TEXT NOT NULL, payload TEXT NOT NULL,
      status TEXT NOT NULL, message TEXT NOT NULL, createdAt TEXT NOT NULL, expiresAt TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jarvis_actions_task ON jarvis_actions(taskId,createdAt);
    CREATE INDEX IF NOT EXISTS jarvis_actions_row ON jarvis_actions(rowId,type,status);
    CREATE TABLE IF NOT EXISTS jarvis_action_history (
      seq INTEGER PRIMARY KEY, actionId TEXT NOT NULL, at TEXT NOT NULL, status TEXT NOT NULL, message TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS jarvis_action_timeline ON jarvis_action_history(actionId,seq);
    CREATE TABLE IF NOT EXISTS jarvis_proposal_requests (requestKey TEXT PRIMARY KEY, actionId TEXT NOT NULL);
  `);
  const record = db.prepare("SELECT * FROM jarvis_actions WHERE id=?");
  const history = db.prepare("SELECT at,status,message FROM jarvis_action_history WHERE actionId=? ORDER BY at,seq");
  const active = new Map();
  let stopping = false;
  const timestamp = () => new Date(now()).toISOString();

  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
  }
  function log(id, status, message) {
    db.prepare("INSERT INTO jarvis_action_history(actionId,at,status,message) VALUES (?,?,?,?)").run(id,timestamp(),status,message);
  }
  function transition(id, status, message) {
    db.prepare("UPDATE jarvis_actions SET status=?,message=? WHERE id=?").run(status,message,id);
    log(id,status,message);
  }
  function dto(row) {
    const {rowHash, payload, ...action} = row;
    return { ...action, payload:JSON.parse(payload), history:history.all(row.id) };
  }
  function fetchRecord(id) {
    const row = typeof id === "string" && record.get(id);
    if (!row) fail(404,"Действие не найдено.");
    return row;
  }
  function detail(id) { return dto(fetchRecord(id)); }
  function refreshFollowups(rowId) {
    if (!config.jarvisCommunicationEnabled || !followups) return;
    const query="SELECT * FROM jarvis_actions WHERE status='WAITING_FOR_USER' AND type='comment.send' AND json_type(payload,'$.followup')='object'";
    transaction(()=>{
      const pending=rowId ? db.prepare(query+" AND rowId=?").all(rowId) : db.prepare(query).all();
      for (const action of pending) {
        const ref=JSON.parse(action.payload).followup, row=store.row(action.rowId);
        if (row && valid(action) && !followups.list([row]).some(i=>i.operationId===ref.operationId && i.basis===ref.basis))
          transition(action.id,"CANCELLED","Исходное напоминание снято или состав открытых вопросов изменился.");
      }
    });
  }
  function canAutoFollowup(item) {
    const records=db.prepare("SELECT status,payload FROM jarvis_actions WHERE rowId=? AND type='comment.send' AND status IN ('WAITING_FOR_USER','EXECUTING','VERIFYING','CANCELLED')")
      .all(item.rowId);
    return !records.some(r=>{
      const p=JSON.parse(r.payload);
      return unresolved.has(r.status) || (p.followup?.operationId===item.operationId &&
        (config.followupAgent?.mode==="auto" || p.followup.basis===item.basis)) ||
        (p.discussionId===item.discussionId && p.text===item.draft);
    });
  }
  function outstanding() {
    refreshFollowups();
    if (config.jarvisApprovalMemoryEnabled || config.jarvisArchiveContactsEnabled || config.jarvisLearningEnabled) {
      transaction(() => {
        for (const action of db.prepare("SELECT * FROM jarvis_actions WHERE type='approval.dispatch' AND status='WAITING_FOR_USER'").all()) {
          if (!valid(action)) transition(action.id,"STALE",staleMessage);
        }
      });
    }
    // A verification can be outstanding even after a newer row revision replaces the old task.
    return db.prepare(`SELECT a.taskId,
      MAX(a.status='WAITING_FOR_USER') AS needsConfirmation, MAX(a.status IN ('EXECUTING','VERIFYING')) AS needsVerification
      FROM jarvis_actions a JOIN jarvis_tasks t ON t.id=a.taskId
      LEFT JOIN jarvis_sources s ON s.row_id=a.rowId
      WHERE a.status IN ('EXECUTING','VERIFYING') OR (a.status='WAITING_FOR_USER' AND a.expiresAt>?
        AND a.sourceVersion=s.source_version AND t.status='COMPLETED')
      GROUP BY a.taskId`).all(timestamp());
  }
  function list(taskId) {
    if (config.jarvisCommunicationEnabled) {
      const task=store.tasks.get(taskId);
      if (task) refreshFollowups(task.rowId);
    }
    return transaction(() => db.prepare("SELECT * FROM jarvis_actions WHERE taskId=? ORDER BY rowid DESC").all(taskId).map(action => {
      if (action.status === pending && !valid(action)) {
        transition(action.id,"STALE",staleMessage);
        return detail(action.id);
      }
      return dto(action);
    }));
  }
  function checkVersion(action, input) {
    checkKeys(input, ["version"]);
    if (input.version !== action.version) fail(409,"Это подтверждение относится к другой версии предложения.");
  }
  function writable(type) {
    if (stopping) fail(503,"JARVIS завершает работу.");
    if (policyMode(type,config) !== "CONFIRM") fail(403,"Политика JARVIS запрещает это действие.");
    if (store.getMeta("paused")) fail(409,"Агент на паузе. Возобнови работу для отправки.");
    if (!config.token) fail(503,"Для записи нужен настроенный доступ к Smartsheet.");
  }
  function current(taskId, sourceVersion) {
    const task = typeof taskId === "string" && store.tasks.get(taskId);
    if (!task) fail(404,"Задача не найдена.");
    if (task.status !== "COMPLETED" || task.sourceVersion !== sourceVersion || store.tasks.currentVersion(task.rowId) !== sourceVersion) {
      fail(409,staleMessage);
    }
    return task;
  }
  function valid(action) {
    if (!(now() < Date.parse(action.expiresAt)) || store.tasks.currentVersion(action.rowId) !== action.sourceVersion ||
        store.tasks.get(action.taskId)?.status !== "COMPLETED") return false;
    if (action.type !== "approval.dispatch" || !(config.jarvisApprovalMemoryEnabled || config.jarvisArchiveContactsEnabled || config.jarvisLearningEnabled)) return true;
    try {
      const current = approvals.detail(action.rowId);
      return current.memory?.status !== "review" && current.basis === JSON.parse(action.payload).basis;
    } catch (error) {
      if (error instanceof AiError && error.status===409) return false;
      throw error;
    }
  }
  function normalize(type, payload, task, row, id) {
    if (type === "comment.send") {
      checkKeys(payload, ["text","discussionId","followup"]);
      const input = validateComment({ ...payload, operationId:id, rowId:task.rowId });
      if (input.discussionId && !row.discussions?.some(thread => thread.id === input.discussionId)) fail(409,"Обсуждение отсутствует в этой строке.");
      const result={text:input.text,discussionId:input.discussionId};
      if(payload.followup){
        if (config.jarvisCommunicationEnabled && policyMode("followup.send",config)==="DISABLED") fail(403,"Отправка напоминаний отключена.");
        checkKeys(payload.followup,["basis","operationId"]);
        const item=followups?.list([row]).find(i=>i.discussionId===input.discussionId && i.basis===payload.followup.basis &&
          i.operationId===payload.followup.operationId && !i.blocked);
        if(!item)fail(409,"Этот запрос follow-up уже изменился. Проверь текущую очередь.");
        result.followup={basis:item.basis,operationId:item.operationId};
      }
      return result;
    }
    checkKeys(payload, ["basis","contacts"]);
    const details = approvals.detail(task.rowId);
    if (payload.basis !== details.basis || details.attempt) fail(409,"Обнови предложение согласующих.");
    if (details.memory?.status==="review") fail(409,"Пересмотри поправку в актуальной заявке перед отправкой.");
    if (!Array.isArray(payload.contacts)) fail(400,"Проверь список согласующих.");
    for (const person of payload.contacts) checkKeys(person, ["department","email"]);
    const emails = selectedApprovalEmails(details.groups, payload.contacts);
    return { basis:details.basis, contacts:details.groups.map((g,i) => ({department:g.department,email:emails[i]})) };
  }
  function propose(input,requestKey) {
    checkKeys(input, ["taskId","sourceVersion","type","payload","replaces"]);
    writable(input.type);
    store.refreshJarvisSources?.();
    return transaction(() => {
      const {taskId,sourceVersion,type} = input;
      // A channel can recover between staging a draft and acknowledging its incoming message.
      if(requestKey){
        const prior=db.prepare("SELECT actionId FROM jarvis_proposal_requests WHERE requestKey=?").get(requestKey);
        if(prior)return detail(prior.actionId);
      }
      function remember(action){
        if(requestKey)db.prepare("INSERT INTO jarvis_proposal_requests VALUES (?,?)").run(requestKey,action.id);
        return action;
      }
      const task = current(taskId, sourceVersion);
      let content=input.payload;
      if (Object.hasOwn(input,"replaces")) {
        checkKeys(input.replaces,["id","version"]);
        const old=fetchRecord(input.replaces.id);
        if (old.taskId!==taskId || old.type!==type || old.version!==input.replaces.version || old.status!==pending || !valid(old)) {
          fail(409,"Черновик уже изменён или обработан. Открой текущую версию.");
        }
        const followup=JSON.parse(old.payload).followup;
        if(followup)content={...content,followup};
      }
      const row = store.row(task.rowId);
      const id = randomUUID();
      const payload = JSON.stringify(normalize(type,content,task,row,id));
      const previous = db.prepare("SELECT * FROM jarvis_actions WHERE rowId=? AND type=? AND status IN ('WAITING_FOR_USER','VERIFYING','EXECUTING','COMPLETED') ORDER BY rowid DESC").all(task.rowId,type);
      for (const action of previous) {
        const same = taskId === action.taskId && payload === action.payload;
        if (same && (action.status === "COMPLETED" || unresolved.has(action.status))) return remember(dto(action));
        if (unresolved.has(action.status)) fail(409,"Сначала сверь результат предыдущей отправки по этому ECN.");
        if (action.status !== pending) continue;
        if (same && valid(action)) return remember(dto(action));
        transition(action.id,"STALE","Подготовлена другая версия предложения или истёк срок подтверждения.");
      }
      const message = "Предложение ожидает подтверждения.";
      db.prepare("INSERT INTO jarvis_actions VALUES (?,?,?,?,?,?,?,?,?,?,?,?)").run(
        id,randomUUID(),taskId,task.rowId,sourceVersion,rowContentHash(row),type,payload,pending,message,timestamp(),new Date(now()+ttl).toISOString());
      log(id,pending,message);
      return remember(detail(id));
    });
  }
  function settle(action, status, message) {
    return transaction(() => {
      const previous = fetchRecord(action.id);
      if (unresolved.has(previous.status) && (previous.status !== status || previous.message !== message)) transition(action.id,status,message);
      return detail(action.id);
    });
  }
  async function checkedComment(action, receipt) {
    const payload = JSON.parse(action.payload);
    if (receipt?.id !== (payload.followup?.operationId || action.id) || receipt.status !== "sent" || !receipt.commentId || !receipt.discussionId) return false;
    if (payload.discussionId && receipt.discussionId !== payload.discussionId) return false;
    const threads = await reader.readRowDiscussions(action.rowId);
    return threads.some(thread => thread.id === receipt.discussionId &&
      thread.comments.some(comment => comment.id === receipt.commentId && comment.text === payload.text));
  }
  async function verifyOutcome(action) {
    try {
      if (action.type === "comment.send") {
        const operationId=JSON.parse(action.payload).followup?.operationId || action.id;
        const receipt = await comments.verify(action.rowId,operationId);
        if (receipt?.status === "rejected") return settle(action,"FAILED","Сервис комментариев отклонил отправку.");
        if (await checkedComment(action,receipt)) return settle(action,"COMPLETED","Комментарий подтверждён чтением обсуждения Smartsheet.");
      } else {
        const receipt = await approvals.verify(action.rowId,action.id);
        if (receipt?.operationId === action.id && receipt.state === "sent") return settle(action,"COMPLETED","Статус и согласующие подтверждены в Smartsheet.");
      }
    } catch {
      // The ledger or the remote read can be temporarily unavailable. Never repeat a write here.
    }
    return settle(action,"VERIFYING","Результат ещё не подтверждён. Доступна сверка без повторной отправки.");
  }
  async function execute(action) {
    const payload = JSON.parse(action.payload);
    let pastPreflight = false;
    let rejectedStatus = "FAILED";
    const preflight = async (checkedRow) => {
      writable(action.type);
      const live = checkedRow || await reader.readActionRow(action.rowId);
      if (config.operations) await config.operations.refresh();
      store.refreshJarvisSources?.();
      writable(action.type);
      if (!valid(action) || rowContentHash(live) !== action.rowHash) {
        rejectedStatus = "STALE";
        fail(409,staleMessage);
      }
      pastPreflight = true;
    };
    try {
      if (action.type === "comment.send") {
        const receipt = payload.followup
          ? await followups.act("confirm",{...payload.followup,text:payload.text,discussionId:payload.discussionId,rowId:action.rowId},preflight)
          : await comments.submit({ ...payload, rowId:action.rowId, operationId:action.id }, preflight);
        if (receipt?.status === "rejected") return settle(action,rejectedStatus,receipt.error || "Отправка отклонена.");
      } else {
        await approvals.confirm(action.rowId,payload,{operationId:action.id,beforeWrite:preflight});
      }
    } catch (error) {
      if (!pastPreflight) {
        const message = error instanceof AiError || error instanceof CommentRequestError || error instanceof SmartsheetError
          ? error.message : "Сверка исходных данных перед отправкой не завершилась.";
        return settle(action,rejectedStatus,message);
      }
      if (action.type === "approval.dispatch" && error instanceof AiError && error.status === 422 && !approvals.getAttempt(action.rowId)) {
        return settle(action,"FAILED","Smartsheet отклонил запись согласующих.");
      }
      if (action.type === "approval.dispatch" && error instanceof AiError && error.status === 409 && !approvals.getAttempt(action.rowId))
        return settle(action,"STALE",error.message);
      if (action.type === "approval.dispatch" && error instanceof AiError && error.status === 503 && !approvals.getAttempt(action.rowId))
        return settle(action,"FAILED",error.message);
    }
    return verifyOutcome(action);
  }
  function track(id, work) {
    const job = Promise.resolve().then(work).finally(() => active.delete(id));
    active.set(id,job);
    return job;
  }
  function confirm(id, input) {
    store.refreshJarvisSources?.();
    if (config.jarvisCommunicationEnabled) refreshFollowups(fetchRecord(id).rowId);
    const claimed = transaction(() => {
      const action = fetchRecord(id);
      checkVersion(action,input);
      if (action.status === "COMPLETED" || unresolved.has(action.status)) return false;
      if (action.status !== pending) fail(409,"Предложение больше не ожидает подтверждения.");
      writable(action.type);
      if (!valid(action)) {
        transition(id,"STALE",staleMessage);
        return false;
      }
      transition(id,"EXECUTING","Пользователь подтвердил эту версию. Зарегистрирована попытка отправки.");
      return true;
    });
    if (claimed) return track(id,() => execute(fetchRecord(id)));
    const action = detail(id);
    if (action.status === "STALE") fail(409,staleMessage);
    return active.get(id) || action;
  }
  function verify(id,input) {
    const action = fetchRecord(id);
    checkVersion(action,input);
    if (!unresolved.has(action.status)) return dto(action);
    if (stopping || policyMode("smartsheet.read",config) !== "AUTO") fail(503,"Сверка сейчас недоступна.");
    return active.get(id) || track(id,() => verifyOutcome(action));
  }
  function reject(id,input) {
    return transaction(() => {
      const action = fetchRecord(id);
      checkVersion(action,input);
      if (action.status === "CANCELLED") return dto(action);
      if (action.status !== pending) fail(409,"Предложение уже обработано.");
      transition(id,"CANCELLED","Пользователь отклонил предложение.");
      return detail(id);
    });
  }
  return {
    propose, confirm, verify, reject, detail, list, outstanding, refreshFollowups,canAutoFollowup,
    async close() {
      stopping = true;
      await Promise.allSettled([...active.values()]);
      db.close();
    },
  };
}
