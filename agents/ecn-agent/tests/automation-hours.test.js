import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { setImmediate } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { inAutomationHours } from "../src/automation-hours.js";
import { createPanelServer } from "../src/http.js";
import { createMonitor } from "../src/monitor.js";
import { openStore } from "../src/store.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

function fixture(t, { allowed = inAutomationHours, gate, operations } = {}) {
  const store = openStore(":memory:", SHEET_ID);
  const calls = [];
  const monitor = createMonitor({
    store, operations, automationAllowed: allowed, tokenConfigured: true, pollSeconds: 120,
    reader: { async read() {
      calls.push("sheet");
      if (gate) await gate.promise;
      return normalizedSheet();
    } },
    numberer: {
      status: () => ({ enabled: allowed() }),
      async run() { calls.push("number"); return { writes: 0 }; },
      stop() {},
    },
    onSnapshotSaved: () => calls.push("prepare"),
  });
  t.after(async () => { await monitor.stop(); store.close(); });
  return { monitor, store, calls };
}

test("overnight start and manual reads leave automation idle until 08:00 New York", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-30T12:57:00Z") });
  let leases = 0;
  const { monitor, store, calls } = fixture(t, { operations: {
    withLease: async (name, work) => { assert.equal(name, "monitor"); leases++; return work(); },
    refresh: async () => {}, detached: work => work(),
  } });
  monitor.start();
  t.mock.timers.tick(120000);
  await setImmediate();
  assert.equal(leases, 0);
  assert.equal(monitor.status().manualOnly, true);
  assert.equal(monitor.status().nextCheckAt, null);
  const opening = monitor.refreshOnOpen();
  assert.equal(monitor.refreshOnOpen(), opening);
  await opening;
  await monitor.refreshOnOpen();
  assert.deepEqual(calls, ["sheet"]);
  assert.equal(store.state().counts.initialReview, 1);
  await monitor.sync();
  await monitor.refreshAfterWrite();
  assert.deepEqual(calls, ["sheet", "sheet", "sheet"]);
  t.mock.timers.tick(60000);
  await setImmediate();
  assert.equal(monitor.status().manualOnly, false);
  assert.deepEqual(calls.slice(3), ["sheet", "number", "prepare"]);
  assert.equal(monitor.status().nextCheckAt, "2026-12-30T13:02:00.000Z");
  assert.ok(!store.getMeta("paused"));
});

test("a poll scheduled before closing cannot start outside the window", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-30T22:58:00Z") });
  const { monitor, calls } = fixture(t);
  monitor.start();
  await setImmediate();
  assert.deepEqual(calls, ["sheet", "number", "prepare"]);
  t.mock.timers.tick(120000);
  await setImmediate();
  assert.equal(monitor.status().manualOnly, true);
  assert.deepEqual(calls, ["sheet", "number", "prepare"]);
  await monitor.sync();
  assert.deepEqual(calls.slice(3), ["sheet"]);
});

test("a read straddling either boundary cannot run numbering or preparation", async t => {
  for (const from of [true, false]) {
    let working = from;
    const gate = Promise.withResolvers();
    const { monitor, calls } = fixture(t, { allowed: () => working, gate });
    const read = monitor.sync();
    working = !working;
    gate.resolve();
    assert.equal((await read).ok, true);
    assert.deepEqual(calls, ["sheet"]);
  }
});

test("an existing user pause survives the night and still permits explicit reads", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-30T12:59:00Z") });
  const { monitor, store, calls } = fixture(t);
  store.setPaused(true);
  monitor.start();
  await monitor.refreshOnOpen();
  t.mock.timers.tick(60000);
  await setImmediate();
  assert.deepEqual(calls, []);
  await monitor.sync({ readOnly: true });
  assert.deepEqual(calls, ["sheet"]);
  assert.equal(monitor.status().state, "paused");
});

test("clearing a user pause at night refreshes once and resumes automation only in the morning", async t => {
  t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: Date.parse("2026-12-30T12:59:00Z") });
  const { monitor, store, calls } = fixture(t);
  store.setPaused(true);
  monitor.start();
  monitor.setPaused(false);
  await setImmediate();
  assert.deepEqual(calls, ["sheet"]);
  assert.equal(monitor.status().manualOnly, true);
  t.mock.timers.tick(60000);
  await setImmediate();
  assert.deepEqual(calls, ["sheet", "sheet", "number", "prepare"]);
});

test("off-hours workspace and sync API keep reads separate from scheduled work", async t => {
  let working = false;
  const allowed = () => working;
  const { monitor, store, calls } = fixture(t, { allowed });
  const server = createPanelServer({
    monitor, store,
    config: { token: "test", sheetId: SHEET_ID, pollSeconds: 120, automationAllowed: allowed,
      publicDirectory: fileURLToPath(new URL("../public/", import.meta.url)) },
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  const base = "http://127.0.0.1:" + server.address().port;
  const post = path => fetch(base + "/api/" + path, {
    method: "POST", headers: { Origin: base, "X-ECN-UI": "1" },
  });
  assert.match(await (await fetch(base)).text(), /<html data-ecn-manual /);
  assert.equal((await (await fetch(base + "/api/state")).json()).monitor.manualOnly, true);
  assert.deepEqual(calls, []);
  assert.equal((await post("sync?onOpen=1")).status, 202);
  assert.equal((await post("sync?onOpen=1")).status, 202);
  assert.equal((await post("sync")).status, 202);
  assert.equal((await post("pause")).status, 409);
  assert.equal((await post("resume")).status, 409);
  assert.deepEqual(calls, ["sheet", "sheet"]);
  store.setPaused(true);
  assert.equal((await post("resume")).status, 202);
  assert.equal(store.getMeta("paused"), false);
  assert.deepEqual(calls, ["sheet", "sheet", "sheet"]);
  working = true;
  assert.doesNotMatch(await (await fetch(base)).text(), /data-ecn-manual/);
  assert.equal((await post("sync?onOpen=1")).status, 202);
  assert.equal((await post("sync?readOnly=1")).status, 202);
  assert.deepEqual(calls, ["sheet", "sheet", "sheet", "sheet"]);
});
