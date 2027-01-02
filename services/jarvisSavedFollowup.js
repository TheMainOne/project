import { createFollowupAgent } from "../agents/ecn-agent/src/followup-agent/service.js";
import { t } from "../agents/ecn-agent/src/i18n.js";

// The ledger records transitions, not complete cards. Rebuild them from the
// same evidence and validated AI cache as the live panel, at the saved instant.
// Let the planner evaluate the real action conflicts before denying all sends.
export function savedFollowup({ store, comments, config, canAutoSend, now = Date.now }) {
  const sync = Date.parse(store.getMeta("lastSyncAt"));
  const at = Number.isFinite(sync) ? sync : now();
  const agent = createFollowupAgent({
    store, comments, canAutoSend, now: () => at,
    config: {
      ...config, operations: undefined, automationAllowed: () => false,
      token: Boolean(config.tokenConfigured), openaiKey: Boolean(config.openaiKey),
    },
    monitor: { status: () => ({ state: "stopped" }) },
    invoke: () => { throw new Error("Saved follow-up reports cannot run AI"); },
  });

  // Only the synchronous projection is used. Neither the worker nor any of
  // the action handlers are started or made available to the calling router.
  const report = agent.overview();
  const notice = t("Только просмотр. Показаны результаты на момент последней синхронизации.",
    "Read-only. Showing results as of the last sync.");
  report.readOnly = true;
  report.warning = [notice, report.warning].filter(Boolean).join(" ");
  if (report.ai) report.ai.running = false;
  for (const item of report.items) item.canSend = false;
  return report;
}
