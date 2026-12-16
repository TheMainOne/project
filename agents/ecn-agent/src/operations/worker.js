import { parentPort, workerData } from "node:worker_threads";
import { connectOperations } from "./repository.js";
import { OperationalError, unavailable } from "./model.js";

const leases = new Map();
let connection;
function repository() {
  return (connection ??= connectOperations(workerData.settings, workerData.sheet).catch(error => {
    connection = null;
    throw error;
  }));
}
const renewals = setInterval(async () => {
  for (const lease of leases.values()) {
    try {
      if (!(await (await repository()).renew(lease))) leases.delete(lease.token);
    } catch {
      /* The server expiry still fences writes during a disconnect. */
    }
  }
}, 10000);
renewals.unref();

async function execute(method, input) {
  const repo = await repository();
  switch (method) {
    case "deviceStatus":
      return repo.deviceStatus(input);
    case "snapshot":
      return repo.snapshot(input);
    case "commit":
      return repo.commit(input);
    case "acquire": {
      const lease = await repo.acquire(input.role, input.dataset);
      if (lease) leases.set(lease.token, lease);
      return lease;
    }
    case "release":
      leases.delete(input.token);
      return repo.release(input);
    case "assertOwner":
      return repo.assertOwner(input.dataset, input.leases);
    case "close":
      clearInterval(renewals);
      await Promise.allSettled([...leases.values()].map(repo.release));
      await repo.close();
      return;
    default:
      throw unavailable();
  }
}
parentPort.on("message", async ({ method, input, port, signal }) => {
  try {
    port.postMessage({ ok: true, value: await execute(method, input) });
  } catch (error) {
    const safe = error instanceof OperationalError ? error : unavailable();
    port.postMessage({ ok: false, status: safe.status, message: safe.message });
  } finally {
    if (signal) {
      const flag = new Int32Array(signal);
      Atomics.store(flag, 0, 1);
      Atomics.notify(flag, 0);
    }
    port.close();
  }
});
