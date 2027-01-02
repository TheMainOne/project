import { loadConfig } from "../agents/ecn-agent/src/config.js";
import { ECF_SHEET_ID } from "../agents/ecn-agent/src/sheet-ids.js";
import { createProjection } from "../agents/ecn-agent/src/operations/projection.js";
import { recordKey } from "../agents/ecn-agent/src/operations/model.js";
import { openStore } from "../agents/ecn-agent/src/store.js";
import { createCommentService } from "../agents/ecn-agent/src/comment-service.js";
import { createControl } from "../agents/ecn-agent/src/control/service.js";
import { createActionExecutor } from "../agents/ecn-agent/src/core/action-executor.js";

const controlled = ["jarvisDailyLimit", "jarvisMonthlyLimit", "followupAiAuto", "jarvisNumberedAnalysis",
  "jarvisApprovalMonitorEnabled", "jarvisImplementationMonitorEnabled", "jarvisConversationIntelligenceEnabled",
  "weeklyFollowups", "jarvisAutoApprovals", "jarvisActionsEnabled", "jarvisFollowupSendMode", "jarvisProactiveEnabled"];
const fields = [...controlled, "sheetId", "language", "displayName", "pollSeconds", "followupAgent",
  "followupEmail", "followupDays", "jarvisEnabled", "jarvisCommunicationEnabled", "jarvisCommunicationModel",
  "openaiModel", "openaiResponsesUrl", "approvalMonitor", "autoNumber"];

// The saved verdict depends on the exact models, endpoint and coordinator list.
// Its eligibility check only needs to know whether AI is configured. Never pass
// credentials, connection settings, paths or an operations runtime to the reader.
export function savedConfig(source = loadConfig()) {
  const config = { openaiKey: Boolean(source.openaiKey), tokenConfigured: Boolean(source.token),
    automationAllowed: () => false };
  for (const field of fields) config[field] = source[field];
  return config;
}

export function createSavedStore({ tables, config }) {
  const sheetId = config.sheetId || ECF_SHEET_ID;
  const view = createProjection("main", () => {});
  try {
    // Initialize the schema *before* loading the published rows. Opening an
    // already populated worker store would also observe checklists and tasks.
    const operations = { database: () => view.database };
    // Freeze the AI usage day along with the rest of the saved report.
    const sync = tables.meta?.find(entry => entry.key === "lastSyncAt");
    const time = sync ? Date.parse(JSON.parse(sync.value)) : NaN;
    const store = openStore(":memory:", sheetId, { operations, jarvisEnabled: true,
      jarvisNow: Number.isFinite(time) ? () => time : Date.now });
    const ledger = createCommentService({ operations, sheetId, store });
    // Reuse only the predicate for overlapping decisions. The reader has no
    // writer, live API client, action endpoint or permission to dispatch.
    const { canAutoFollowup: canAutoSend } = createActionExecutor({
      config: { operations, followupAgent: config.followupAgent }, store,
    });
    const changes = [];
    for (const [table, records] of Object.entries(tables)) {
      for (const row of records) changes.push({ table, key: recordKey("main", table, row), row });
    }
    view.apply(changes, true);
    view.database.exec("PRAGMA query_only=ON");
    const savedSheet = store.getMeta("sheetId");
    if (savedSheet && savedSheet !== sheetId) throw new Error("Unexpected ECN sheet");

    // Resolve the same overrides as the worker, without starting its heartbeat.
    // Retain scalar values only, so the config can outlive the SQLite view.
    const effective = { ...config, token: config.tokenConfigured };
    createControl({ config: effective, store });
    for (const field of controlled) config[field] = effective[field];
    const { get, followupIds, followupReceipts, approvalReminders, notificationHistory, ownReminders } = ledger;
    return {
      store, canAutoSend,
      comments: { get, followupIds, followupReceipts, approvalReminders, notificationHistory, ownReminders },
      dispose: view.dispose,
    };
  } catch (error) {
    view.dispose();
    throw error;
  }
}
