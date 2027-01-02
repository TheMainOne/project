import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { createJarvisRouter } from "../api/jarvis.js";
import { createJarvisAccess } from "../services/jarvisAccess.js";
import { generateJarvisPassword } from "../script/jarvisPassword.js";

test("private web panel serves only its shell without login and never exposes worker endpoints", async t => {
  const root = await mkdtemp(join(tmpdir(), "jarvis-router-"));
  const file = join(root, "test.json");
  const app = express();
  let calls = 0, offline = false;
  const reader = async () => {
    calls++;
    if (offline) throw new Error("database details");
    return { snapshot: { rows: [{ id: "71" }] }, details: new Map([["71", { number: "TEST" }]]) };
  };
  app.use("/api/jarvis", createJarvisRouter({ reader, access: createJarvisAccess({ file }),
    savedReader: async (path, query, language) => {
      if (offline) throw new Error("private saved view failure");
      return { path, language, lastSyncAt: "2027-01-01T22:59:00Z" };
    } }));
  const server = app.listen(0, "127.0.0.1");
  t.after(async () => {
    server.close();
    await rm(root, { recursive: true, force: true });
  });
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port + "/api/jarvis/";
  const get = (url, headers) => fetch(base + url, { headers });
  const post = (url, body, extra) => fetch(base + url, {
    method: "POST", body, headers: { Origin: "https://cloudcompliance.duckdns.org", "Content-Type": "application/json", ...extra },
  });

  const shell = await get("");
  assert.equal(shell.status, 200);
  assert.match(shell.headers.get("content-security-policy"), /frame-ancestors 'none'/);
  assert.doesNotMatch(await shell.text(), /TEST/);
  for (const name of ["dashboard.css", "dashboard.js", "icons.js"]) assert.equal((await get(name)).status, 200);
  assert.equal((await get("snapshot")).status, 503);
  assert.equal((await get(".env")).status, 404);
  const password = await generateJarvisPassword({ file });
  const body = JSON.stringify({ password });
  assert.equal((await get("snapshot")).status, 401);
  assert.equal((await get("rows/71")).status, 401);
  assert.equal((await get("saved/api/followup-agent")).status, 401);
  assert.equal((await post("login", body, { Origin: "https://untrusted.example" })).status, 403);
  const invalid = await post("login", '{"password":"not closed');
  assert.equal(invalid.status, 400);
  assert.doesNotMatch(await invalid.text(), /not closed/);
  assert.equal(calls, 0);
  const login = await post("login", body);
  assert.equal(login.status, 200);
  const cookie = login.headers.get("set-cookie").split(";")[0];
  assert.equal((await get("snapshot", { cookie, Origin: "https://untrusted.example" })).status, 403);
  assert.equal(calls, 0);
  const overview = await get("snapshot", { cookie });
  assert.match(overview.headers.get("cache-control"), /no-store/);
  assert.deepEqual(await overview.json(), { rows: [{ id: "71" }], savedWorkspace: true });
  const report = await get("saved/api/followup-agent", { cookie, "Accept-Language": "en" });
  assert.equal(report.headers.get("x-jarvis-state"), "saved");
  assert.equal(report.headers.get("x-jarvis-last-sync"), "2027-01-01T22:59:00.000Z");
  assert.equal((await report.json()).language, "en");
  assert.equal((await get("saved/api/state", { cookie, "Sec-Fetch-Site": "same-site" })).status, 403);
  assert.equal((await post("saved/api/followup-agent", "{}", { cookie })).status, 403);
  assert.equal((await get("saved/api/sync", { cookie })).status, 404);
  assert.equal((await get("saved/api/rows/71/comments", { cookie })).status, 404);
  assert.deepEqual(await (await get("rows/71", { cookie })).json(), { number: "TEST" });
  assert.equal((await get("rows/72", { cookie })).status, 404);
  assert.equal((await post("snapshot", "{}", { cookie })).status, 404);
  assert.equal((await post("sync", "{}", { cookie })).status, 404);
  offline = true;
  assert.deepEqual(await (await get("saved/api/state", { cookie })).json(), { error: "snapshot_unavailable" });
  const failure = await get("snapshot", { cookie });
  assert.equal(failure.status, 503);
  assert.deepEqual(await failure.json(), { error: "snapshot_unavailable" });
  assert.equal((await post("logout", "{}", { cookie })).status, 200);
  assert.equal((await get("snapshot", { cookie })).status, 401);
});
