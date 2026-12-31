import { SmartsheetError } from "./smartsheet.js";
import { OperationalError } from "./operations/model.js";
import { usePreferredLanguage } from "./i18n.js";

export function createMonitor({ reader, store, pollSeconds, tokenConfigured, numberer, onSnapshotSaved, operations,
  automationAllowed = () => true }) {
  let timer = null;
  let running = null;
  let readingOnly = false;
  let stopped = false;
  let error = null;
  let lastNumberingError = null;
  let nextCheckAt = null;

  function schedule() {
    clearTimeout(timer);
    nextCheckAt = null;
    if (stopped || !tokenConfigured || (!operations && store.getMeta("paused"))) return;
    if (!automationAllowed()) {
      // Only check the local clock until the next working minute. No MongoDB
      // monitor lease, Smartsheet request or job preparation while idle.
      timer = usePreferredLanguage(() => setTimeout(poll, 60000 - Date.now() % 60000));
      return;
    }
    nextCheckAt = new Date(Date.now() + pollSeconds * 1000).toISOString();
    timer = usePreferredLanguage(()=>setTimeout(poll, pollSeconds * 1000));
  }

  function poll() {
    nextCheckAt = null;
    if (stopped || (!operations && store.getMeta("paused"))) return;
    if (!automationAllowed()) return schedule();
    if (readingOnly && running) {
      void running.then(poll);
      return;
    }
    if (!running) void runCycle(true,true);
  }

  async function readSnapshot() {
    const deadline = AbortSignal.timeout(90_000);
    try {
      return await reader.read(deadline);
    } catch (failure) {
      if (!(failure instanceof SmartsheetError) || failure.code !== "sheet_changed" || deadline.aborted || stopped) throw failure;
      // Retry the read after a concurrent edit. The numbering operation runs outside this retry.
      return reader.read(deadline);
    }
  }

  function runCycle(withNumbering,scheduled=false,allowPreparation=true) {
    if (stopped || !tokenConfigured) return Promise.resolve({ ok: false });
    const mayPrepare = allowPreparation && automationAllowed();
    if (withNumbering) {
      clearTimeout(timer);
      nextCheckAt = null;
    }
    readingOnly = !withNumbering;
    async function work() {
      if (stopped || (scheduled && !automationAllowed())) return {ok:false};
      if (operations) {
        // A read-only refresh, or a laptop with auto-numbering disabled, must
        // not postpone the next numbering pass indefinitely.
        const lastCheck = numberer && numberer.status?.().enabled!==false ? store.lastNumberingCheck() : store.getMeta("lastSyncAt");
        const elapsed = Date.now() - Date.parse(lastCheck);
        if (scheduled && (store.getMeta("paused") || (elapsed >= 0 && elapsed < pollSeconds*1000))) {
          error = null;
          return {ok:true};
        }
        store.recover();
      }
      let runId = store.beginRun();
      let snapshotSaved = false;
      try {
        const sheet = await readSnapshot();
        if (operations) await operations.refresh();
        let summary = store.saveSheet(sheet, runId);
        snapshotSaved = true;
        const pauseRequested = scheduled && operations && store.getMeta("paused");
        const numbering = withNumbering && numberer && !pauseRequested && automationAllowed() ? await numberer.run() : null;
        if (withNumbering) lastNumberingError = numbering?.error || null;
        if (numbering?.writes || numbering?.assigned) {
          runId = store.beginRun();
          const updated = await readSnapshot();
          if (operations) await operations.refresh();
          summary = store.saveSheet(updated, runId);
        }
        error = automationAllowed() ? lastNumberingError : null;
        if (mayPrepare && automationAllowed()) {
          if (operations) operations.detached(() => onSnapshotSaved?.());
          else onSnapshotSaved?.();
        }
        return { ok: !error, summary, ...(numbering ? { numbering } : {}) };
      } catch (failure) {
        error = failure instanceof SmartsheetError || failure instanceof OperationalError
          ? failure.message : "Не удалось сохранить результат проверки ECF.";
        if (operations) await operations.refresh();
        store.failRun(runId, error);
        if (withNumbering && numberer && !snapshotSaved) {
          store.addEvent("numbering_error", "Нумерация не началась. Не удалось получить снимок ECF. " + error);
        }
        return { ok: false, error };
      }
    }
    running = (operations ? operations.withLease("monitor",work,{ok:true,otherMonitor:true}) : work()).catch(failure => {
      error = failure instanceof OperationalError ? failure.message : "Не удалось записать журнал проверки.";
      if (!operations) stopped = true;
      return { ok: false, error };
    }).finally(() => {
      running = null;
      readingOnly = false;
      if (withNumbering) schedule();
    });
    return running;
  }

  function sync({readOnly = false} = {}) {
    if (readOnly || !automationAllowed()) return running || runCycle(false,false,false);
    if (!running) return runCycle(true);
    return readingOnly ? running.then(() => sync()) : running;
  }

  return {
    start() {
      if (!operations) store.recover();
      if (!automationAllowed()) return schedule();
      if (operations) { void runCycle(true,true); return; }
      if (!store.getMeta("paused")) void sync();
    },
    sync,
    refreshOnOpen() {
      // One user-initiated read on opening the site. Navigating between
      // JARVIS pages must not pull the full sheet for every page load.
      if (automationAllowed() || store.getMeta("paused")) return;
      const age = Date.now() - Date.parse(store.getMeta("lastSyncAt"));
      if (age >= 0 && age < Math.min(pollSeconds, 120) * 1000) return;
      return sync({readOnly:true});
    },
    async refreshAfterWrite() {
      const allowPreparation = automationAllowed();
      // A read already in flight may predate the submitted comment. Schedule a fresh read after it.
      if (running) await running;
      // A new cycle started after the comment can already see it.
      if (running) return running;
      const refresh = () => runCycle(false, false, allowPreparation);
      return operations ? operations.detached(refresh) : refresh();
    },
    setPaused(paused) {
      store.setPaused(paused);
      if (paused) {
        clearTimeout(timer);
        nextCheckAt = null;
        if (operations) schedule();
      } else if (!automationAllowed()) {
        // Clearing a user's pause must not start an automatic cycle tonight.
        schedule();
        void sync({ readOnly: true });
      } else {
        void sync();
      }
    },
    status() {
      const manualOnly = !automationAllowed();
      return {
        running: running !== null,
        manualOnly,
        nextCheckAt: manualOnly ? null : nextCheckAt,
        error,
        numbering: numberer?.status() || { enabled: false },
        state: !tokenConfigured ? "needs_token" : error ? "error" : running ? "syncing" : store.getMeta("paused") ? "paused" : "watching",
      };
    },
    async stop() {
      stopped = true;
      numberer?.stop();
      clearTimeout(timer);
      nextCheckAt = null;
      await running;
    },
  };
}
