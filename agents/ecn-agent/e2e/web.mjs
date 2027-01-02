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
import { normalizeDiscussions, normalizeSheet } from "../src/smartsheet.js";

function stop(server) {
  if (!server.listening) return;
  server.close();
  server.closeAllConnections();
}

test("Cloud Compliance serves the live workspace or saved ECN conversations when the worker stops", async t => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-browser-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "dashboard.json");
  const password = await generateJarvisPassword({ file });
  let businessHours = false;
  const config = {
    ...jarvisSettings({ JARVIS_ENABLED: "true", JARVIS_NUMBERED_ANALYSIS: "true" }), sheetId: SHEET_ID, language: "ru",
    publicDirectory: fileURLToPath(new URL("../public/", import.meta.url)),
    token: "test-only", openaiKey: "", pollSeconds: 120, autoNumber: true,
    automationAllowed: () => businessHours,
  };
  const store = openStore(":memory:", SHEET_ID, { jarvisEnabled: true, numberedAnalysisEnabled: () => true });
  t.after(() => store.close());
  const sheet = normalizeSheet(rawSheet());
  store.saveSheet(normalizeSheet(rawSheet({ count: 0 })), store.beginRun());
  store.saveSheet(sheet, store.beginRun());
  const syncs = [], analyses = [];
  let opened = 0;
  const monitor = {
    status: () => ({ state: "watching", running: false, manualOnly: !businessHours, numbering: { enabled: true } }),
    refreshOnOpen: () => { opened++; },
    sync: options => syncs.push(options),
  };
  const workflow = { overview: () => ({ enabled: true, mode: "shadow", manualOnly: !businessHours, items: [] }) };
  const jarvis = createOrchestrator({ config, store, monitor, workflow });
  jarvis.requestIntake = (id, version) => {
    analyses.push({ id, version });
    return { status: "QUEUED", sourceVersion: version };
  };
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
    Object.assign(data.snapshot, { state: !worker.listening ? "offline" : businessHours ? "watching" : "off_hours", now: new Date().toISOString() });
    if (!worker.listening) Object.assign(data.snapshot, { scheduled: false, commentsAt: "2026-11-17T15:00:00Z" });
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
  await page.waitForSelector("html[data-ecn-manual] #health.manual");
  assert.equal(opened, 1);
  assert.match(await page.textContent("#health"), /Ручной режим/);
  await page.click("#health");
  assert.match(await page.textContent("#sync-details"), /08:00–18:00/);
  assert.equal(await page.locator('[data-do="control:pause"]').count(), 0);
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/sync?readOnly=1") && r.ok()),
    page.click('[data-do="control:refresh"]')]);
  assert.deepEqual(syncs, [{ readOnly: true }]);
  await page.click('[data-do="nav:approvals"]');
  await page.waitForURL(base + "app/approvals");
  await page.reload();
  await page.click('[data-do="nav:workspace"]');
  await page.click("tr.trow");
  await page.waitForSelector('[data-do="intake"]:enabled');
  assert.match(await page.textContent("#overview"), /В очереди на рабочее время/);
  assert.deepEqual(analyses, []);
  page.once("dialog", dialog => dialog.accept());
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/jarvis/intake/1000") && r.status() === 202),
    page.click('[data-do="intake"]')]);
  assert.deepEqual(analyses, [{ id: "1000", version: jarvis.intakeVersion("1000") }]);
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

  const beforeMonitor = opened;
  await page.click("#jarvis-account a");
  await page.waitForSelector(".health h2");
  assert.match(await page.textContent(".health h2"), /Ручной режим/);
  assert.equal(opened, beforeMonitor);
  await page.click("#heading .primary");
  await page.waitForSelector("#rail .navitem");
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/language") && r.ok()),
    page.click('#language-switch [lang="en"][aria-pressed="false"]')]);
  await page.waitForSelector('html[lang="en"] #rail .navitem');
  assert.match(await page.textContent("#health"), /Manual mode/);
  await page.click('[data-do="nav:workspace"]');
  await page.click('a[href="/api/jarvis/app/sheet"]');
  await page.waitForSelector("#view-table[aria-pressed=true]");
  await page.waitForSelector('#connection[data-state="manual"]');
  assert.equal(await page.isVisible("#pause"), false);
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/sync?readOnly=1") && r.ok()),
    page.click("#sync")]);
  assert.deepEqual(syncs, [{ readOnly: true }, { readOnly: true }]);
  await page.click("#view-cards");
  await page.waitForSelector("#view-cards[aria-pressed=true]");
  await page.goto(base + "app/jarvis/orchestrator");
  await page.waitForSelector("#dashboard:not([hidden])");
  assert.equal(await page.textContent("#mode"), "On demand");
  assert.equal(await page.textContent("#refresh"), "Refresh from Smartsheet");
  await Promise.all([page.waitForResponse(r => r.url().endsWith("/api/sync?readOnly=1") && r.ok()),
    page.click("#refresh")]);
  assert.deepEqual(syncs, Array(3).fill({ readOnly: true }));
  await page.click("#jarvis-account button");
  await page.waitForSelector("#password");
  const beforeDay = opened;
  businessHours = true;
  const deep = "app/approvals?row=1000&tab=overview";
  await signIn(deep, deep);
  await page.waitForSelector("#row-tabs");
  assert.equal(opened, beforeDay);
  assert.match(await page.textContent("#health"), /Agent online/);
  await page.click("#health");
  await page.waitForSelector('[data-do="control:pause"]');
  // Keep the tab and sync dialog open across the end of the shift.
  businessHours = false;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await page.waitForSelector('[data-do="control:refresh"]');
  assert.equal(await page.locator('[data-do="control:pause"]').count(), 0);
  assert.equal(opened, beforeDay);
  stop(worker);

  // An overnight snapshot can contain more than the five most recent replies.
  const row = sheet.rows[0];
  row.discussions = normalizeDiscussions([1, 2].map(id => ({
    id, parentType: "ROW", parentId: row.id, title: "Thread " + id,
    comments: Array.from({ length: 4 }, (_, i) => ({
      id: id * 10 + i, createdAt: `2026-11-17T14:0${i * 2 + id}:00Z`,
      createdBy: { name: "Author " + id },
      text: `Thread ${id} reply ${i} <b>R&D</b> "чертёж"`,
    })),
  })));
  const expected = row.discussions.flatMap(thread => thread.comments.map(c => c.text));
  const posts = [], navigations = [];
  page.on("request", request => {
    if (request.method() === "POST") posts.push(request.url());
    if (request.isNavigationRequest()) navigations.push(request.url());
  });
  async function checkSavedComments() {
    const visible = page.locator("dialog[open] .comment:visible");
    await visible.nth(expected.length - 1).waitFor();
    const texts = await visible.allTextContents();
    assert.equal(texts.length, expected.length);
    for (const text of expected) assert.ok(texts.some(body => body.includes(text)), text);
  }

  await page.goto(base + "app/");
  const savedRow = page.locator(`#rows [data-row="${row.id}"]`);
  await savedRow.waitFor();
  assert.equal(page.url(), base + "?monitor=1&offline=1");
  await page.click('[data-page="overview"]');
  await page.waitForSelector(".health h2");
  navigations.length = 0;
  await page.click('#heading [data-action="workspace"]');
  await savedRow.click();
  await page.click('dialog[open] [data-action="overview"]');
  await page.click('dialog[open] [data-action="comments"]');
  await checkSavedComments();
  await page.fill("#commentQuery", "aUtHoR 2");
  assert.equal(await page.locator(".thread:visible").count(), 1);
  assert.equal(await page.locator(".comment:visible").count(), 4);
  await page.fill("#commentQuery", "Thread 1 reply 0");
  assert.equal(await page.locator(".comment:visible").count(), 1);
  const reloaded = page.waitForResponse(r => r.url() === base + "rows/" + row.id && r.ok());
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await reloaded;
  assert.equal(await page.inputValue("#commentQuery"), "Thread 1 reply 0");
  await page.fill("#commentQuery", "");
  await checkSavedComments();
  assert.deepEqual(navigations, []);

  await page.setViewportSize({ width: 360, height: 760 });
  await page.goto(base + `app/?view=workspace&row=${row.id}&tab=comments`);
  await checkSavedComments();
  assert.equal(await page.locator(".modalbody").evaluate(el => el.scrollWidth <= el.clientWidth), true);
  assert.equal(await page.locator("dialog a[href*='/app/']").count(), 0);
  assert.match(await page.textContent("#mode"), /Read-only/);
  assert.deepEqual(posts, []);
  assert.deepEqual(errors, []);
});
