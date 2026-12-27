import { t } from "./i18n.js";

// Only read projections here. Preparing an approval or running a workflow
// belongs to the corresponding ECN action, never to a dashboard refresh.
export async function loadFeed(state, {signal, fetchImpl = fetch} = {}) {
  signal?.throwIfAborted();
  const sources = [];
  if (state.approvalsEnabled) sources.push(["queue", "/api/approvals"]);
  if (state.jarvisEnabled) {
    if (state.approvalMonitorEnabled) sources.push(["approvals", "/api/jarvis/approval-monitor"]);
    if (state.implementationMonitorEnabled) sources.push(["execution", "/api/jarvis/implementation-monitor"]);
    if (state.guidanceQueueEnabled) sources.push(["guidance", "/api/guidance-queue"]);
    if (state.proactive?.active > 0) sources.push(["proactive", "/api/jarvis/proactive"]);
  }
  const timeout = AbortSignal.timeout(12000);
  const requestSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const results = await Promise.all(sources.map(async ([name, url]) => {
    try {
      const response = await fetchImpl(url, {method:"GET", cache:"no-store", signal:requestSignal});
      return [name, response.ok ? await response.json() : null];
    } catch {
      return [name, null];
    }
  }));
  signal?.throwIfAborted();
  return buildFeed(state, Object.fromEntries(results));
}

const clean = value => String(value ?? "").trim().toLowerCase();
const urgent = item => clean(item.row.priority) === "urgent";
const downstream = /^(approved(\s*[-–—]\s*awaiting further action)?|customer notification(\s*[-–—].*)?)$/;
const compare = (a, b) => b.rank - a.rank || Number(urgent(b)) - Number(urgent(a)) ||
  (a.deadline?.dueDate || "9999-12-31").localeCompare(b.deadline?.dueDate || "9999-12-31") ||
  String(b.row.modifiedAt || b.row.createdAt || "").localeCompare(String(a.row.modifiedAt || a.row.createdAt || ""));

// A refresh may cross a Smartsheet sync. Do not join an old row to a new
// report, or a reused row ID to an approval for another ECN number.
function indexByRow(rows, items, idField = "rowId") {
  const groups = new Map();
  for (const item of items) {
    const id = String(item?.[idField]);
    const row = rows.get(id);
    if (!item || !row || clean(item.number) !== clean(row.ecnNumber)) continue;
    if (!groups.has(id)) groups.set(id, []);
    groups.get(id).push(item);
  }
  return groups;
}

function approvalAction(base, items, report) {
  const declined = items.find(item => item.status === "declined");
  const stuck = items.find(item => item.status === "stuck");
  const uncertain = items.find(item => item.operationId);
  const unknown = items.find(item => item.status === "unknown");
  const canRemind = item => item?.status === "pending" && item.level > 0 && report?.remindersEnabled &&
    !report.paused && !report.error && !item.blocked && !item.operationId && item.draft && item.basis;
  const outstanding = items.filter(item => item.status === "pending")
    .sort((a,b) => b.level - a.level || b.days - a.days);
  const pending = outstanding.find(canRemind) || outstanding[0];
  const waiting = !declined && !stuck && (!!pending || !items.length && clean(base.row.status) === "sent for approvals");
  const target = declined || stuck || uncertain || unknown || pending;
  if (!target && !waiting) return null;
  const late = waiting && pending?.level > 0;
  const detail = Boolean(declined || stuck || uncertain || unknown || late);
  const href = detail ? "/jarvis/approval-monitor?row=" + encodeURIComponent(base.id) +
    (target.department ? "&department=" + encodeURIComponent(target.department) : "") : null;
  let reason = t("Ожидаем решения", "Awaiting approval");
  if (declined) reason = t("Отказ в согласовании", "Approval declined");
  else if (stuck) reason = t("Все согласовали, статус не обновлён", "All approved, status unchanged");
  else if (uncertain) reason = t("Проверь отправку напоминания", "Check the reminder delivery");
  else if (unknown) reason = t("Проверь статус и согласующего", "Check the status and approver");
  else if (pending?.days != null) reason = t(`Ждём ответа · ${pending.days} раб. дн.`,
    `Waiting · ${pending.days} business day${pending.days === 1 ? "" : "s"}`);
  return {...base, kind:waiting ? "waiting" : "review", tab:"approvals", href, late,
    rank:declined || uncertain ? 95 : stuck || unknown ? 85 : late ? 70 : 10,
    label:canRemind(target) ? t("Напомнить", "Remind") : t("Проверить", "Review"),
    reason:target?.department ? target.department + " · " + reason : reason};
}

function taskAction(base, steps, report) {
  // The implementation monitor already orders open steps by due date,
  // escalation level and priority. A single ECN can have several steps.
  const step = steps.find(item => item.overdue) || steps[0];
  if (!step && (report || !downstream.test(clean(base.row.status)))) return null;
  const late = !!step?.overdue;
  const reason = step?.label || t("Проверить выполнение изменений", "Check implementation");
  const due = late && step.dueDate === report.today ? t("Срок сегодня", "Due today") : t("Срок наступил", "Due now");
  return {...base, kind:"task", rank:late ? 75 : step?.phase === "review" ? 50 : 20, late,
    reason:late ? due + " · " + reason : reason, label:t("Открыть план", "Open plan"), tab:"plan"};
}

function planAction(base, plan, steps, report) {
  const held = plan.stage === "hold";
  const open = held || plan.action === "refresh" ? [] :
    steps.filter(step => !plan.resolved?.includes(step.action));
  const current = open.find(step => step.action === plan.action);
  // Keep a second step's deadline visible without assigning its owner,
  // due date or dispatch instruction to the plan's next step.
  const nearest = open.filter(step=>step.dueDate).sort((a,b)=>a.dueDate.localeCompare(b.dueDate))[0];
  const deadline = current?.overdue ? current : open.find(step => step.overdue) ||
    (current?.dueDate ? current : nearest || current);
  const late = !!deadline?.overdue;
  const due = late && deadline.dueDate === report?.today ? t("Срок сегодня","Due today") : t("Срок наступил","Due now");
  const rank = held ? 0 : late ? 75 : plan.stepStatus === "required" ? 60 :
    plan.stepStatus === "check" || current?.phase === "review" ? 50 : 20;
  return {...base, kind:held ? "hold" : "task", tab:"plan", label:t("Открыть план","Open plan"),
    reason:late && deadline === current ? due+" · "+plan.label : plan.label,
    rank, late, plan, deadline:deadline && {dueDate:deadline.dueDate, owner:deadline.owner,
      other:deadline !== current ? deadline.label : ""}};
}

function signalAction(base, signal) {
  const reason = signal.title || signal.reason;
  if (signal.state !== "active" || !reason) return null;
  if (signal.kind === "reply") {
    return {...base, kind:"reply", rank:signal.priority === "high" ? 80 : 60,
      reason, label:t("Прочитать", "Read"), tab:"comments"};
  }
  if (signal.kind === "followup") {
    return {...base, kind:"review", rank:55, reason, label:t("Проверить", "Review"),
      href:"/followups?row=" + encodeURIComponent(base.id)};
  }
  // A missing referenced attachment points back to the source row instead
  // of to the routing form. Never pass an arbitrary signal URL to the UI.
  if (signal.kind === "intake" && signal.url === "/?row=" + encodeURIComponent(base.id)) {
    return {...base, kind:"review", rank:80, reason, label:t("Открыть файлы", "View files"), tab:"files"};
  }
  // Approval, intake and implementation signals duplicate the dedicated
  // queues. In particular, an intake signal is never permission to send.
  if (signal.kind !== "task" || !signal.id) return null;
  return {...base, kind:"review", rank:signal.priority === "high" ? 65 : 45, reason,
    label:t("Проверить", "Review"), href:"/jarvis/proactive?id=" + encodeURIComponent(signal.id)};
}

export function buildFeed(state, sources = {}) {
  const feed = {new:[], waiting:[], tasks:[], hold:[], late:[], replies:[], attention:[], byId:new Map(), unavailable:[]};
  const rows = new Map(state.rows.map(row => [String(row.id), row]));
  const index = {};
  for (const key of ["queue", "approvals", "execution", "guidance", "proactive"]) {
    const report = sources[key];
    const items = key === "queue" ? report : report?.items;
    const stale = report?.lastSyncAt && state.lastSyncAt && report.lastSyncAt !== state.lastSyncAt;
    if (stale || !Array.isArray(items)) {
      if (report !== undefined || (key === "proactive" && state.proactive?.unavailable)) feed.unavailable.push(key);
      index[key] = new Map();
    } else {
      if (report?.partial) feed.unavailable.push(key);
      index[key] = indexByRow(rows, items, key === "queue" ? "id" : "rowId");
    }
  }
  const execution = feed.unavailable.includes("execution") ? null : sources.execution;
  for (const [id,row] of rows) {
    const entry = index.queue.get(id)?.[0];
    const unconfirmed = entry?.unconfirmed === true;
    const eligible = !!entry && !unconfirmed && row.active !== false && !!clean(row.ecnNumber) &&
      clean(row.status) === "initial review" && clean(entry.status) === "initial review";
    const base = {id, row, unconfirmed, eligible, kind:"other", rank:0, late:false, reason:row.status || "",
      label:t("Открыть", "Open"), tab:"overview", href:null};
    feed.byId.set(id, base);
    if (row.active === false && !unconfirmed) continue;
    const plan = index.guidance.get(id)?.find(p => p.action && p.label && clean(p.status) === clean(row.status));
    if (!unconfirmed && /^on\s+hold$/.test(clean(row.status))) {
      if (clean(row.ecnNumber)) {
        const item = planAction(base,plan?.stage === "hold" ? plan : {stage:"hold",action:"hold",
          label:t("Проверить причину паузы","Check the hold reason"),sources:["Smartsheet"]},[]);
        feed.byId.set(id,item);
        feed.hold.push(item);
      }
      continue;
    }
    const signals = (index.proactive.get(id) || []).map(signal => signalAction(base, signal)).filter(Boolean).sort(compare);
    const reply = signals.find(signal => signal.kind === "reply");
    if (reply) feed.replies.push(reply);
    if (eligible || unconfirmed) {
      const missing = signals.find(signal => signal.tab === "files");
      const item = {...base, kind:unconfirmed ? "review" : "new", rank:unconfirmed ? 100 : 90, tab:"approvals",
        reason:unconfirmed ? t("Отправка не подтверждена", "Dispatch unconfirmed") :
          entry.memoryStatus === "review" ? t("Проверь поправку", "Review the correction") : missing?.reason || t("Новая ECN", "New ECN"),
        label:unconfirmed ? t("Сверить отправку", "Verify dispatch") : t("На согласование", "Review approvers")};
      feed.new.push(item);
      feed.attention.push(item);
      feed.byId.set(id, item);
      continue;
    }
    const approval = approvalAction(base, index.approvals.get(id) || [], sources.approvals);
    const steps = index.execution.get(id) || [];
    const task = plan ? planAction(base,plan,steps,execution) : taskAction(base,steps,execution);
    const first = [approval, task, signals[0]].filter(Boolean).sort(compare)[0];
    if (!first) continue;
    if (approval?.kind === "waiting") feed.waiting.push(approval);
    if (task) feed.tasks.push(task);
    const due = [approval,task].filter(item => item?.late).sort(compare)[0];
    if (due) feed.late.push(due);
    feed.byId.set(id, first);
    if (first.rank >= 45 || urgent(first)) feed.attention.push(first);
  }
  for (const list of [feed.new, feed.waiting, feed.tasks, feed.hold, feed.late, feed.replies, feed.attention]) list.sort(compare);
  return feed;
}
