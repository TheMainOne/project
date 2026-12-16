import { AsyncLocalStorage } from "node:async_hooks";
import { MessageChannel, receiveMessageOnPort, Worker } from "node:worker_threads";
import { OperationalError, unavailable, families } from "./model.js";
import { createProjection } from "./projection.js";

function workerClient(settings, sheet) {
  // TLS settings belong to the process. Node rejects --use-system-ca as a worker flag.
  const worker = new Worker(new URL("./worker.js", import.meta.url), {
    workerData: { settings, sheet },
    execArgv: [],
  });
  let lost = false;
  worker.on("error", () => {
    lost = true;
  });
  worker.on("exit", () => {
    lost = true;
  });
  function unpack(result) {
    if (!result) throw unavailable();
    if (!result.ok) throw new OperationalError(result.status, result.message);
    return result.value;
  }
  function request(method, input, signal) {
    if (lost) throw unavailable();
    const { port1, port2 } = new MessageChannel();
    worker.postMessage({ method, input, port: port2, signal }, [port2]);
    return port1;
  }
  return {
    async call(method, input) {
      const port = request(method, input);
      try {
        return unpack(
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => reject(unavailable()), 60000);
            port.once("message", message => {
              clearTimeout(timer);
              resolve(message);
            });
            port.once("close", () => {
              clearTimeout(timer);
              reject(unavailable());
            });
          }),
        );
      } finally {
        port.close();
      }
    },
    sync(method, input) {
      const flag = new Int32Array(new SharedArrayBuffer(4));
      const port = request(method, input, flag.buffer);
      try {
        if (Atomics.wait(flag, 0, 0, 45000) === "timed-out") throw unavailable();
        return unpack(receiveMessageOnPort(port)?.message);
      } finally {
        port.close();
      }
    },
    terminate: () => worker.terminate(),
  };
}

export async function openOperations(settings, sheet) {
  const client = workerClient(settings, sheet);
  const scope = new AsyncLocalStorage();
  const views = new Map();
  let dataset,
    revisions = {},
    pending,
    invalid = false,
    writes = 0;
  const current = () => ({ dataset, revisions: { ...revisions } });
  function persist(family, changes) {
    if (invalid) throw unavailable();
    writes++;
    try {
      revisions[family] = client.sync("commit", {
        dataset,
        family,
        changes,
        revision: revisions[family],
        leases: scope.getStore() || [],
      });
    } catch (error) {
      invalid = true;
      throw error;
    }
  }
  for (const family of families)
    views.set(
      family,
      createProjection(family, changes => persist(family, changes)),
    );
  async function pull() {
    for (;;) {
      const before = writes;
      const state = await client.call("snapshot", current());
      // An interrupted commit can also have reached MongoDB. Never clear the
      // write barrier using a snapshot that predates that attempt.
      if (before !== writes) continue;
      try {
        for (const [family, changes] of Object.entries(state.changes)) views.get(family).apply(changes, state.reset);
      } catch (error) {
        dataset = undefined;
        invalid = true;
        throw error;
      }
      dataset = state.dataset;
      revisions = state.revisions;
      invalid = false;
      return;
    }
  }
  function refresh() {
    return (pending ??= pull().finally(() => {
      pending = null;
    }));
  }
  async function withLease(role, work, whenBusy) {
    const held = scope.getStore() || [];
    if (held.some(lease => lease.role === role)) return work();
    await refresh();
    const lease = await client.call("acquire", { dataset, role });
    if (!lease) return whenBusy;
    try {
      await refresh(); // Include the previous owner's last acknowledged work.
      if (lease.dataset !== dataset) throw unavailable();
      return await scope.run([...held, lease], work);
    } finally {
      await client.call("release", lease).catch(() => {});
    }
  }
  async function close() {
    try {
      await client.call("close");
    } finally {
      await client.terminate();
      for (const view of views.values()) view.dispose();
    }
  }
  try {
    await refresh();
  } catch (error) {
    await client.terminate();
    for (const view of views.values()) view.dispose();
    throw error;
  }
  return {
    database: family => views.get(family).database,
    deviceStatus:device=>client.call("deviceStatus",{dataset,device}),
    refresh,
    withLease,
    detached: work => scope.run([], work),
    assertOwner: () => client.call("assertOwner", { dataset, leases: scope.getStore() || [] }),
    close,
  };
}
