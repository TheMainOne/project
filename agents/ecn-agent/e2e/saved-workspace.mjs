// Run with Node 24, Chrome and dependencies installed for both npm projects.
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import express from "express";
import { chromium } from "playwright";
import { createJarvisRouter } from "../../../api/jarvis.js";
import { createJarvisAccess } from "../../../services/jarvisAccess.js";
import { generateJarvisPassword } from "../../../script/jarvisPassword.js";
import { createSavedView } from "../../../services/jarvisSavedView.js";
import { savedConfig } from "../../../services/jarvisSavedStore.js";
import { followupAgentSettings, jarvisSettings } from "../src/config.js";
import { FIELDS, normalizeDiscussions, normalizeSheet } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "../tests/fixtures.js";

const sync = "2027-01-01T22:59:00Z";
const request = "@drawing@example.test Please update the drawing.";

function savedWorkspace() {
  const source = rawSheet({ count: 2 });
  const first = source.rows[0];
  first.cells.find(c => c.columnId === Number(FIELDS.status)).value = "Approved - Awaiting Further Action";
  source.columns.push({ id: 211, title: "Comment/Updates", type: "TEXT_NUMBER" });
  first.cells.push({ columnId: 211, value: "" });
  const { rows, ...sheet } = normalizeSheet(source);
  const susan = "susan@example.test";
  rows[0].discussions = normalizeDiscussions([{
    id: 21, parentType: "ROW", parentId: first.id,
    comments: [{ id: 31, createdBy: { email: susan }, createdAt: first.modifiedAt, text: request }],
  }]);
  const config = savedConfig({
    ...jarvisSettings({ JARVIS_ENABLED: "true" }),
    token: "test-only", sheetId: SHEET_ID, pollSeconds: 120,
    followupDays: 7, followupEmail: "owner@example.test",
    followupAgent: followupAgentSettings({
      JARVIS_FOLLOWUP_AGENT_MODE: "shadow", JARVIS_FOLLOWUP_AGENT_AI: "false",
      ECN_FOLLOWUP_SUSAN_EMAILS: susan, ECN_FOLLOWUP_SUSAN_UNTIL: "2026-12-31",
    }),
  });
  const meta = { sheet, sheetId: SHEET_ID, lastSyncAt: sync, commentsInitialized: true,
    commentsSyncAt: sync, workflowSnapshotComplete: true, attachmentsInitialized: true, attachmentsSyncAt: sync };
  return createSavedView({ config, tables: {
    meta: Object.entries(meta).map(([key, value]) => ({ key, value: JSON.stringify(value) })),
    rows: rows.map(row => ({ id: row.id, hash: "fixture", snapshot: JSON.stringify(row) })),
  } });
}

test("saved JARVIS opens Susan’s follow-up and discussion without starting a worker or enabling writes", async t => {
  const dir = await mkdtemp(join(tmpdir(), "jarvis-saved-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "test.json");
  const password = await generateJarvisPassword({ file });
  const view = savedWorkspace();
  t.after(view.dispose);
  const app = express();
  const gateway = app.listen(0, "127.0.0.1");
  t.after(() => gateway.close());
  await once(gateway, "listening");
  const origin = "http://127.0.0.1:" + gateway.address().port;
  const base = origin + "/api/jarvis/";
  const errors = [];
  const worker = createServer((req, res) => {
    errors.push("request reached worker: " + req.url);
    res.writeHead(503).end();
  });
  worker.listen(0, "127.0.0.1");
  await once(worker, "listening");
  const agentPort = worker.address().port;
  worker.close();
  await once(worker, "close");
  app.use("/api/jarvis", createJarvisRouter({
    access: createJarvisAccess({ file }), agentPort, origin, savedReader: view.read,
  }));

  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (response.status() >= 400 && response.url() !== base + "session") errors.push(response.url());
  });
  await page.route("**/*", route => {
    const req = route.request();
    if (!req.url().startsWith(base)) {
      errors.push(req.url());
      return route.abort();
    }
    if (req.method() !== "GET" && req.url() !== base + "login") errors.push(req.method() + " " + req.url());
    return route.continue();
  });
  await page.goto(base + "app/");
  await page.fill("#password", password);
  await page.click("form button");
  await page.waitForSelector("html[data-ecn-saved] #rail .navitem");
  assert.match(await page.textContent("#health"), /Только просмотр/);
  assert.match(await page.textContent("#jarvis-saved-sync"), /17:59/);
  await page.waitForSelector(".agent-summary .count");
  await page.click('#rail a[href$="/jarvis/followup-agent"]');
  await page.click('[data-filter="ready"]');
  await page.selectOption("#initiator", "susan");
  await page.fill("#query", "drawing");
  assert.equal(await page.textContent("#count"), "1 / 1");
  assert.match(await page.textContent("#detail"), /Susan/);
  assert.ok((await page.textContent("#detail")).includes(request));
  assert.equal(await page.locator("#detail [data-action], #replay:enabled").count(), 0);
  await page.click('#language-switch [lang="en"]');
  await page.waitForSelector('html[lang="en"] #detail-title');
  assert.match(await page.textContent("#jarvis-saved"), /Read-only/);
  await page.click('#detail a[href*="tab=comments"]');
  await page.waitForSelector(".wd-thread");
  assert.ok((await page.textContent(".wd-thread")).includes(request));
  assert.equal(await page.locator(".wd-compose:visible, .wd-reply:visible").count(), 0);

  await page.click('[data-do="nav:notifications"]');
  await page.waitForSelector(".notify-tabs button");
  assert.equal(await page.isVisible(".notify-error"), false);
  await page.click('[data-do="nav:workspace"]');
  await page.click('tr.trow[data-do="open:1001:overview"]');
  await page.click('#row-tabs [data-do="tab:approvals"]');
  await page.waitForSelector(".wa-fold");
  assert.equal(await page.locator("form:visible, [data-do=submit]:visible").count(), 0);
  await page.setViewportSize({ width: 360, height: 760 });
  await page.click('[data-do="menu"]');
  await page.click('[data-do="nav:approvals"]');
  await page.click('a[href*="approval-monitor"]');
  await page.waitForSelector("#dashboard");
  assert.match(await page.textContent("h1"), /Approval monitoring/);

  // A morning restart must not turn an already open snapshot into a live editor.
  worker.listen(agentPort, "127.0.0.1");
  t.after(() => worker.close());
  await once(worker, "listening");
  const result = await page.evaluate(async () => [
    (await fetch("/api/state")).headers.get("X-Jarvis-State"),
    (await fetch("/api/pause", { method: "POST" })).status,
    (await fetch(new Request("/api/jarvis/app/api/pause", { method: "POST" }))).status,
  ]);
  assert.deepEqual(result, ["saved", 403, 403]);
  assert.deepEqual(errors, []);
});
