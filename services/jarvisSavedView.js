import { isApprovalEligible } from "../agents/ecn-agent/src/approvals.js";
import { createApprovalMonitor } from "../agents/ecn-agent/src/approval-monitor/service.js";
import { createProactive } from "../agents/ecn-agent/src/proactive/service.js";
import { createFollowups } from "../agents/ecn-agent/src/followups.js";
import { createGuidanceQueue } from "../agents/ecn-agent/src/guidance/queue.js";
import { guidanceFor } from "../agents/ecn-agent/src/guidance/service.js";
import { t, withLanguage } from "../agents/ecn-agent/src/i18n.js";
import { localizeResponse } from "../agents/ecn-agent/src/locales/presentation.js";
import { createSavedStore } from "./jarvisSavedStore.js";
import { savedFollowup } from "./jarvisSavedFollowup.js";

const readOnly = () => t("Только просмотр сохранённых данных.", "Saved data is read-only.");

function detail(store, id) {
  const row = store.row(id);
  if (!row) return null;
  // The live card acknowledges unread comments by their revision. Viewing a
  // saved discussion must not acknowledge or submit anything.
  delete row.commentsRevision;
  const intake = store.intakeState(id);
  if (intake?.result) row.numberedAI = { ...intake, enabled: true };
  return row;
}

function assigned(row) {
  if (!row) return null;
  const lines = (row.approvals || []).filter(a => a.status || a.contacts?.length).map(a =>
    [a.department, a.contacts.map(c => c.name || c.email).join(", "), a.status].filter(Boolean).join(" · "));
  return { id: row.id, number: row.ecnNumber, basis: "saved", groups: [],
    notice: lines.join("\n") || t("Согласующие пока не назначены.", "No approvers assigned yet.") };
}

function notifications(context) {
  const { store, comments } = context;
  const { weekly, waiting, items, lastSyncAt } = createFollowups(context).overview(store.readRows());
  return { history: comments.notificationHistory(), weekly, waiting, lastSyncAt, running: false, error: "",
    manual: items.map(({ rowId, ecn, discussionId, sourceId, original, draft, due, topics, previousError }) => ({
      rowId, ecn, discussionId, sourceId, original, draft, due, previousError, blocked: readOnly(),
      recipients: [...new Set(topics.flatMap(topic => topic.recipients))],
    })) };
}

// Build the same public read models as the local UI without initializing a
// server, a scheduler, API clients, an outbox or a persistent database.
export function createSavedView({ tables, config }) {
  const { store, comments, canAutoSend, dispose } = createSavedStore({ tables, config });
  try {
    const lastSyncAt = store.getMeta("lastSyncAt");
    const timestamp = Date.parse(lastSyncAt);
    if (!Number.isFinite(timestamp)) throw new Error("No published ECN synchronization");
    const now = () => timestamp;
    const context = { store, comments, config, now, canAutoSend };
    const attempts = new Map((tables.approval_dispatch || []).map(r => [r.row_id, JSON.parse(r.body)]));
    const monitor = { status: () => ({ state: "stopped", manualOnly: true, running: false }) };
    const guidance = { config, store, followupIds: comments.followupIds };
    const queue = createGuidanceQueue(guidance);
    const cached = new Map();
    // The Replies filter in the live feed is based on incoming questions
    // and answers, not the unread count. Respect previously dismissed replies.
    function replies() {
      if (!config.jarvisProactiveEnabled) return [];
      const report = createProactive({ config, store, monitor, now }).overview();
      return report.items.filter(item => item.kind === "reply" && item.state === "active")
        .map(({ rowId, number, kind, state, title, priority }) => ({ rowId, number, kind, state, title, priority }));
    }

    async function build(path) {
      switch (path) {
        case "/api/state": {
          const active = (await build("/api/jarvis/proactive")).items.length;
          return {
            ...store.state(), sheetId: config.sheetId, displayName: config.displayName,
            saved: true, tokenConfigured: config.tokenConfigured, commentsWritable: false,
            ...(active ? { proactive: { active } } : {}),
            jarvisEnabled: config.jarvisEnabled, guidanceQueueEnabled: true, approvalsEnabled: true,
            approvalMonitorEnabled: config.jarvisApprovalMonitorEnabled !== false,
            followupsEnabled: true, followupAgentMode: config.followupAgent?.mode || "disabled",
            monitor: monitor.status(), numbering: { enabled: false }, pollSeconds: config.pollSeconds,
          };
        }
        case "/api/jarvis/proactive":
          return { items: replies(), lastSyncAt };
        case "/api/followup-agent":
          return savedFollowup(context);
        case "/api/approvals":
          return store.readRows().flatMap(row => {
            const state = attempts.get(row.id)?.state;
            const unconfirmed = state === "unconfirmed";
            return state !== "sent" && (isApprovalEligible(row) || unconfirmed)
              ? [{ id: row.id, number: row.ecnNumber, status: row.status, description: row.description, unconfirmed }] : [];
          });
        case "/api/jarvis/approval-monitor": {
          const report = createApprovalMonitor({ ...context, monitor,
            approvals: { getAttempt: id => attempts.get(id) } }).overview();
          return { ...report, remindersEnabled: false, items: report.items.map(item => ({
            ...item, canVerify: false, blocked: readOnly(), basis: "", operationId: "",
          })) };
        }
        case "/api/guidance-queue":
          return queue.overview();
        case "/api/notifications":
          return notifications(context);
        default: {
          const [, type, id] = /^\/api\/(rows|approvals|guidance)\/([1-9]\d{0,19})$/.exec(path) || [];
          if (type === "rows") return detail(store, id);
          if (type === "approvals") return assigned(store.row(id));
          if (type !== "guidance") return null;
          const guide = await guidanceFor(id, guidance);
          if (guide?.executionPlan) guide.executionPlan.editable = false;
          return guide;
        }
      }
    }

    return { dispose, read(path, query, language) {
      return withLanguage(language, async () => {
        // Never keep all full ECN cards in the dashboard cache.
        const key = language + path;
        let data = cached.get(key);
        if (!data) {
          data = localizeResponse(await build(path), language);
          if (data && !/\/\d+$/.test(path)) cached.set(key, data);
        }
        if (path === "/api/followup-agent" && query.summary === "1") {
          const { mode, summary, susanConfigured, limits, ai } = data;
          return { mode, lastSyncAt, summary, susanConfigured, limits, ai, readOnly: true };
        }
        return data;
      });
    } };
  } catch (error) {
    dispose();
    throw error;
  }
}
