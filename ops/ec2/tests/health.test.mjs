import test from "node:test";
import assert from "node:assert/strict";
import { probeHttp, stableHealth } from "../health.mjs";
import { agentWindow, pm2Status, restartAgent, root, workingHours } from "../host.mjs";
import { DeployError } from "../process.mjs";

const local = "http://127.0.0.1:3000";
const site = "https://cloudcompliance.duckdns.org";
const ready = local + "/api/ready";
const auth = site + "/api/auth/health";
const dashboard = site + "/api/jarvis/";
const workspace = dashboard + "app/";
const state = workspace + "api/state";
const css = "http://127.0.0.1:4310/jarvis.css";
const replies = {
  [ready]: () => Response.json({ ok: true }),
  [local + "/api/auth/health"]: () => new Response("OK"),
  [auth]: () => new Response("OK"),
  [dashboard]: () => new Response('<script type="module" src="./dashboard.js"></script>'),
  [workspace]: () => new Response(null, { status: 302,
    headers: { location: "/api/jarvis/?next=%2Fapi%2Fjarvis%2Fapp%2F" } }),
  [state]: () => Response.json({ error: "unauthorized" }, { status: 401, headers: { "x-jarvis-state": "login" } }),
  [css]: () => new Response("body {}", { headers: { "content-type": "text/css; charset=utf-8" } }),
};

test("probes use bounded GETs without credentials, redirects or ECN operations", async () => {
  for (const agent of [false, true]) {
    const urls = [];
    await probeHttp({ agent }, async (url, options) => {
      assert.equal(options.method ?? "GET", "GET");
      assert.equal(options.redirect, "manual");
      assert.ok(options.signal instanceof AbortSignal);
      const headers = new Headers(options.headers);
      assert.equal(headers.has("authorization") || headers.has("cookie"), false);
      urls.push(url);
      return replies[url]();
    });
    assert.deepEqual(urls, [ready, auth, dashboard, workspace, state, ...(agent ? [css] : [])]);
  }
});

test("only explicit legacy mode can check a version without /api/ready", async () => {
  const urls = [];
  await probeHttp({ legacy: true, agent: false }, async url => {
    urls.push(url);
    return replies[url]();
  });
  assert.deepEqual(urls, [local + "/api/auth/health", auth, dashboard, workspace, state]);
});

test("unexpected HTTP status, payload, login boundary or network error fails closed without leaks", async () => {
  for (const [broken, reply] of [
    [ready, () => new Response(null, { status: 404 })],
    [ready, () => Response.json({ ok: false })],
    [ready, () => new Response("PRIVATE")],
    [auth, () => new Response("OK", { status: 503 })],
    [auth, () => { throw new Error("PRIVATE"); }],
    [dashboard, () => new Response("PRIVATE")],
    [workspace, () => Response.redirect("https://example.invalid/PRIVATE", 302)],
    [state, () => Response.json({ data: "PRIVATE" })],
    [state, () => new Response("PRIVATE", { status: 401 })],
    [css, () => new Response("PRIVATE", { headers: { "content-type": "text/html" } })],
  ]) {
    await assert.rejects(probeHttp({ agent: true }, async url => (url === broken ? reply : replies[url])()),
      error => error instanceof DeployError && !error.message.includes("PRIVATE"), broken);
  }
});

const before = { pid: 40, restarts: 3, agent: 20 };
const after = { pid: 41, restarts: 4, agent: 21 };

function simulate(samples, options = {}) {
  let time = 0, next = 0;
  return stableHealth({
    before, restarted: true, agentRestarted: true, window: 8000, deadline: 32000,
    now: () => time, wait: async ms => { time += ms; },
    status: async () => samples[Math.min(next++, samples.length - 1)],
    probe: async () => {}, ...options,
  });
}

test("health waits for a new PID and restarts its stability window after a failed probe", async () => {
  const calls = [];
  const result = await simulate([before, after], {
    probe: async options => {
      calls.push(options);
      if (calls.length === 2) throw new DeployError("transient");
    },
  });
  assert.deepEqual(result, after);
  assert.deepEqual(calls, Array(5).fill({ agent: true, legacy: false }));
  const unchanged = { ...before, agent: 0 };
  assert.deepEqual(await simulate([unchanged], { restarted: false, agentRestarted: false }), unchanged);
});

test("stale PID, crash loops, unstable agent and persistent HTTP failure cannot pass health", async () => {
  for (const samples of [
    [before], [{ ...after, restarts: 5 }], [after, { ...after, pid: 42 }],
    [after, { ...after, restarts: 5 }], [after, { ...after, agent: 22 }],
  ]) await assert.rejects(simulate(samples), DeployError);
  await assert.rejects(simulate([after], { restarted: false }), DeployError);
  await assert.rejects(simulate([{ ...after, agent: before.agent }]), DeployError);
  await assert.rejects(simulate([{ ...after, agent: 0 }, after, { ...after, agent: 22 }]), DeployError);
  await assert.rejects(simulate([{ ...after, agent: 0 }, after, { ...after, agent: 22 }],
    { agentRestarted: false, before: { ...before, agent: 0 } }), DeployError);
  await assert.rejects(simulate([after], { probe: async () => { throw new DeployError("offline"); } }), DeployError);
});

test("PM2 must run one online myapp with its pinned runtime, heap and restart limits", () => {
  const pm = {
    status: "online", restart_time: 3, pm_cwd: root, pm_exec_path: root + "/app.js",
    exec_interpreter: "/home/ec2-user/.nvm/versions/node/v22.20.0/bin/node",
    node_args: ["--max-old-space-size=512"], autorestart: true,
    min_uptime: 60000, max_restarts: 4, restart_delay: 5000,
  };
  const app = { name: "myapp", pid: 40, pm2_env: pm };
  assert.deepEqual(pm2Status([app, { name: "deploy-hook" }]), { pid: 40, restarts: 3 });
  for (const list of [[], [app, app], [{ ...app, pid: 0 }]]) assert.throws(() => pm2Status(list), DeployError);
  for (const override of [
    { status: "errored" }, { restart_time: null }, { exec_interpreter: "/usr/bin/node" },
    { pm_cwd: "/tmp" }, { pm_exec_path: "/tmp/app.js" }, { node_args: [] }, { autorestart: false },
    { min_uptime: 0 }, { max_restarts: 1000 }, { restart_delay: 0 },
  ]) assert.throws(() => pm2Status([{ ...app, pm2_env: { ...pm, ...override } }]), DeployError);
});

test("New York weekdays start at 08:00 and stop at 18:00 across both DST transitions", () => {
  for (const [day, hour] of [
    ["2026-03-06", 13], ["2026-03-09", 12], ["2026-10-30", 12], ["2026-11-02", 13],
  ]) {
    const start = Date.parse(day + "T" + hour + ":00:00Z");
    const end = start + 10 * 3600000;
    assert.deepEqual([start - 1, start, end - 1, end].map(workingHours), [false, true, true, false]);
    assert.deepEqual([start, start + 120000, end - 600001, end - 600000].map(agentWindow), [false, true, true, false]);
  }
  for (const day of ["2026-03-07", "2026-03-08", "2026-10-31", "2026-11-01"]) {
    assert.equal(workingHours(Date.parse(day + "T16:00:00Z")), false);
  }
});

test("agent restart checks the schedule again immediately before systemctl, including rollback", async () => {
  for (const [restoring, wasActive, pid, hours, operation] of [
    [false, true, 20, [false], null],
    [true, true, 0, [false], null],
    [false, true, 20, [true, false], null],
    [true, true, 0, [true, false], null],
    [false, false, 0, [true], null],
    [true, false, 0, [true], null],
    [false, true, 20, [true, true], "try-restart"],
    [true, true, 0, [true, true], "restart"],
  ]) {
    const calls = [];
    await restartAgent({
      restoring, wasActive, hours: () => hours.shift(), getPid: async () => pid,
      execute: async (command, args) => calls.push([command, ...args]),
    });
    assert.deepEqual(calls, operation
      ? [["/usr/bin/sudo", "-n", "/usr/bin/systemctl", operation, "jarvis-ecn.service"]] : []);
  }
});
