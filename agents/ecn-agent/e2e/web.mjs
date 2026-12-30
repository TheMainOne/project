// Run with Node 24 and Chrome from a checkout with both npm projects installed.
// The real web gateway and ECN UI use disposable services on loopback only.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { chromium } from "playwright";
import { createJarvisRouter } from "../../../api/jarvis.js";
import { createJarvisAccess } from "../../../services/jarvisAccess.js";
import { dashboardData } from "../../../services/jarvisSnapshot.js";
import { generateJarvisPassword } from "../../../script/jarvisPassword.js";
import { createPanelServer } from "../src/http.js";
import { openStore } from "../src/store.js";
import { jarvisSettings } from "../src/config.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { createLearning } from "../src/learning/service.js";
import { rawSheet, SHEET_ID } from "../tests/fixtures.js";
import { normalizeSheet } from "../src/smartsheet.js";

function stop(server) {
  if (!server.listening) return;
  server.close();
  server.closeAllConnections();
}

test("work on an ECN through Cloud Compliance, then fall back to monitoring", async t => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-browser-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "dashboard.json");
  const password = await generateJarvisPassword({ file });
  const config = {
    ...jarvisSettings({ JARVIS_ENABLED: "true" }), sheetId: SHEET_ID, language: "ru",
    publicDirectory: fileURLToPath(new URL("../public/", import.meta.url)),
    token: "test-only", openaiKey: "", pollSeconds: 120, autoNumber: false,
  };
  const store = openStore(":memory:", SHEET_ID, { jarvisEnabled: true });
  t.after(() => store.close());
  const sheet = normalizeSheet(rawSheet());
  store.saveSheet(sheet, store.beginRun());
  const monitor = { status: () => ({ state: "watching", running: false }) };
  const jarvis = createOrchestrator({ config, store, monitor });
  const learning = createLearning({ store, config });
  const writes = [];
  const comments = { submit: async input => {
    writes.push(input);
    return { status: "sent", commentId: "1234", attachmentIds: ["77"] };
  } };
  const approvals = {
    list: () => sheet.rows.map(r => ({ id: r.id, number: r.ecnNumber, status: r.status })),
    openDetail: id => ({
      id, number: store.row(id).ecnNumber, basis: "b".repeat(64),
      groups: [{ id: "eng", department: "Engineering", current: "one@example.test", restricted: true,
        options: [{ email: "one@example.test" }, { email: "two@example.test" }] }],
    }),
    confirm: (id, input) => {
      writes.push(input);
      return { state: "sent", number: store.row(id).ecnNumber };
    },
  };
  const worker = createPanelServer({ config, store, monitor, jarvis, learning, approvals, comments });
  worker.listen(0, "127.0.0.1");
  t.after(() => stop(worker));
  await once(worker, "listening");
  const reader = async () => {
    const data = dashboardData({ rows: sheet.rows.map(r => ({ id: r.id, snapshot: JSON.stringify(r) })),
      meta: [], comment_operations: [], runs: [], events: [] }, Date.now());
    Object.assign(data.snapshot, { state: worker.listening ? "watching" : "off_hours", now: new Date().toISOString() });
    return data;
  };
  const app = express();
  const server = app.listen(0, "127.0.0.1");
  t.after(() => stop(server));
  await once(server, "listening");
  const origin = "http://127.0.0.1:" + server.address().port;
  const base = origin + "/api/jarvis/";
  app.use("/api/jarvis", createJarvisRouter({
    access: createJarvisAccess({ file }), agentPort: worker.address().port, origin, reader,
  }));

  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("**/*", route => {
    if (route.request().url().startsWith(base)) return route.continue();
    errors.push(route.request().url());
    return route.abort();
  });
  async function signIn(path, target) {
    await page.goto(base + path);
    await page.fill("#password", password);
    await page.click("form button");
    await page.waitForURL(base + target);
    await page.waitForSelector("#rail .navitem");
  }
  await signIn("", "app/");
  await page.click('[data-do="nav:approvals"]');
  await page.waitForURL(base + "app/approvals");
  await page.reload();
  await page.click('[data-do="nav:workspace"]');
  await page.click("tr.trow");
  await page.click('#row-tabs [data-do="tab:comments"]');
  await page.fill(".wd-compose textarea", "Test upload");
  await page.setInputFiles(".wd-compose input[type=file]", {
    name: "hello.txt", mimeType: "text/plain", buffer: Buffer.from("local only"),
  });
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/comments") && r.ok()),
    page.click('.wd-compose [type="submit"]')]);
  assert.equal(writes[0].file.bytes.toString(), "local only");
  await page.click('#row-tabs [data-do="tab:approvals"]');
  await page.selectOption("#recipient-eng", "two@example.test");
  await page.click('[data-do="submit"]');
  await page.waitForSelector(".wa-confirm[open]");
  assert.equal(writes.length, 1);
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/confirm") && r.ok()),
    page.click(".wa-confirm .primary")]);
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[1].contacts, [{ department: "Engineering", email: "two@example.test" }]);

  await page.click("#jarvis-account a");
  await page.click("#heading .primary");
  await page.waitForSelector("#rail .navitem");
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/language") && r.ok()),
    page.click('#language-switch [lang="en"][aria-pressed="false"]')]);
  await page.waitForSelector('html[lang="en"] #rail .navitem');
  await page.click('[data-do="nav:workspace"]');
  await page.click('a[href="/api/jarvis/app/sheet"]');
  await page.waitForSelector("#view-table[aria-pressed=true]");
  await page.click("#view-cards");
  await page.waitForSelector("#view-cards[aria-pressed=true]");
  await page.click("#jarvis-account button");
  await page.waitForSelector("#password");
  const deep = "app/approvals?row=1000&tab=overview";
  await signIn(deep, deep);
  await page.waitForSelector("#row-tabs");
  stop(worker);
  await page.goto(base + "app/");
  await page.waitForSelector("#mode");
  assert.equal(page.url(), base + "?monitor=1&offline=1");
  assert.deepEqual(errors, []);
});
