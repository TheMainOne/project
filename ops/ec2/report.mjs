import { run, Deferred, Resources, safeMessage } from "./process.mjs";

export function reporter({ telegram, execute = run, log = console.log }) {
  let outgoing = Promise.resolve();
  function report(message) {
    log(new Date().toISOString(), message);
    if (!telegram) return;
    // The legacy notifier can throw, hang, or log an entire HTTP error. Isolate it.
    outgoing = outgoing.then(() => execute(process.execPath, ["ec2/notify.mjs", message], { timeout: 6000 }))
      .catch(() => log(new Date().toISOString(), "Telegram недоступен"));
  }
  function failed(error) {
    if (error instanceof Deferred) return report("Отложено. " + error.message);
    report((error instanceof Resources ? "Деплой отменён. " : "Ошибка. ") + safeMessage(error));
  }
  return { report, failed, flushed: () => outgoing };
}
