import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { createPanelServer } from "../src/http.js";
import { FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { openStore } from "../src/store.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

const tasksPath = "/api/jarvis/tasks";
const checklistTask = task => task.type === "ecn.implementation";
const step = (task, action) => task.checklist.items.find(item => item.action === action);

async function fixture(t, { writes = false, knowledgeSource } = {}) {
  const config = {
    publicDirectory: fileURLToPath(new URL("../public/", import.meta.url)),
    jarvisEnabled: true, jarvisChatEnabled: false, jarvisActionsEnabled: writes,
    jarvisArchiveEnabled: Boolean(knowledgeSource), knowledgeSource,
  };
  const store = openStore(":memory:", SHEET_ID, { jarvisEnabled: true });
  const monitor = { status: () => ({ state: "watching" }) };
  const proposals = [];
  const actions = {
    outstanding: () => [], list: () => [], close() {},
    propose(input) { proposals.push(input); return { id: randomUUID() }; },
  };
  const jarvis = createOrchestrator({ config, store, monitor, reviews: {}, actions });
  const server = createPanelServer({ config, store, monitor, jarvis, learning: knowledgeSource && {} });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await jarvis.close();
    store.close();
  });
  const base = "http://127.0.0.1:" + server.address().port;
  const get = async path => {
    const response = await fetch(base + path);
    assert.equal(response.status, 200, path);
    return response.json();
  };
  const post = (path, body, headers = {}) => fetch(base + path, {
    method: "POST",
    headers: { Origin: base, "X-ECN-UI": "1", "Content-Type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  function sync(status = "Approved", planning = "Sent for Planning review.") {
    const raw = rawSheet();
    raw.rows[0].cells.find(cell => String(cell.columnId) === FIELDS.status).value = status;
    const sheet = normalizeSheet(raw);
    sheet.commentsLoaded = sheet.attachmentsLoaded = true;
    sheet.rows[0].discussions = [{
      id: "2222", parentId: "1000", parentType: "ROW",
      comments: [{
        id: "3333", discussionId: "2222", createdAt: "2026-12-01T10:00:00Z",
        text: planning + " Purchasing review required. Please update SAP.",
      }],
    }];
    store.saveSheet(sheet, store.beginRun());
  }
  sync();
  store.tasks.materialize();
  const tasks = await get(tasksPath);
  const checklists = tasks.filter(checklistTask);
  assert.equal(checklists.length, 1);
  const [task] = checklists;
  const path = tasksPath + "/" + task.id;
  const decision = { version: task.sourceVersion, action: "planning", decision: "complete" };
  return { base, get, post, sync, store, jarvis, proposals, tasks, task, path, decision };
}

test("an approved row exposes one checklist in Command Center alongside ordinary tasks", async t => {
  const { base, get, post, sync, jarvis, tasks, task, path, decision } = await fixture(t);
  const asset = await fetch(base + "/checklist.js");
  assert.equal(asset.status, 200);
  assert.match(asset.headers.get("content-type"), /^text\/javascript/);
  assert.ok((await asset.text()).trim());
  assert.deepEqual(tasks.filter(item => !checklistTask(item)).map(item => item.id), jarvis.listTasks().map(item => item.id));
  assert.equal(task.rowId, "1000");
  assert.equal((await get("/api/rows/1000")).checklistActive, true);
  assert.equal(task.status, "WAITING_FOR_USER");
  assert.match(task.sourceVersion, /^[a-f0-9]{64}$/);
  const detail = await get(path);
  assert.equal(detail.sourceVersion, task.sourceVersion);
  assert.equal(detail.checklist.commentsAvailable, true);
  assert.equal(task.progress.total, detail.checklist.items.length);
  for (const action of ["planning", "purchasing", "sap", "verify", "close"]) {
    assert.ok(step(detail, action), action);
  }
  assert.ok(step(detail, "planning").evidence.some(entry => /Planning review/.test(entry.quote)));
  assert.deepEqual(step(detail, "close").allowed, []);
  sync();
  assert.deepEqual((await get(tasksPath)).filter(checklistTask).map(item => item.id), [task.id]);
  sync("Complete and Closed");
  assert.equal((await get("/api/rows/1000")).checklistActive, undefined);
  assert.equal((await get(tasksPath)).filter(checklistTask).length, 0);
  assert.equal((await fetch(base + path)).status, 404);
  assert.equal((await post(path + "/checklist", decision)).status, 404);
});

test("a newer Smartsheet comment supersedes a stale panel without erasing unrelated decisions", async t => {
  const { get, post, sync, path, decision } = await fixture(t);
  const url = path + "/checklist";
  assert.equal((await post(url, { ...decision, action: "purchasing" })).status, 200);
  const opened = await get(path);
  sync("Approved - Awaiting Further Action", "Planning review completed.");
  const current = await get(path);
  assert.equal(current.id, opened.id);
  assert.notEqual(current.sourceVersion, opened.sourceVersion);
  assert.equal(step(current, "planning").state, "completed");
  assert.equal(step(current, "purchasing").manual.decision, "complete");
  const stale = { ...decision, version: opened.sourceVersion, action: "sap" };
  assert.equal((await post(url, stale)).status, 409);
  assert.deepEqual(await get(path), current);
});

test("a decision rechecks archive availability even if the panel has cached its previous rules", async t => {
  let available = true;
  const head = { official: "synthetic" };
  const knowledgeSource = {
    implementationHead: () => head,
    async implementationSnapshot() {
      if (!available) throw new Error("private storage details");
      return { head, study: null, review: null };
    },
  };
  const { get, post, path, decision } = await fixture(t, { knowledgeSource });
  const original = await get(path);
  assert.equal(original.checklist.warning, "");
  available = false;
  assert.equal((await post(path + "/checklist", decision)).status, 409);
  const offline = await get(path);
  assert.notEqual(offline.sourceVersion, original.sourceVersion);
  assert.ok(offline.checklist.warning);
  assert.doesNotMatch(offline.checklist.warning, /private storage details/);
  assert.deepEqual(offline.checklist.history, []);
});

test("manual progress is versioned, survives a poll and never modifies the original ECN or schedules a send", async t => {
  const { get, post, sync, store, jarvis, proposals, task, path, decision } = await fixture(t);
  const before = store.row(task.rowId);
  const queue = jarvis.listTasks();
  const url = path + "/checklist";
  const responses = await Promise.all([post(url, decision), post(url, decision)]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 409]);
  assert.deepEqual(await responses.find(r => r.ok).json(), { ok: true });
  sync();
  const detail = await get(path);
  assert.notEqual(detail.sourceVersion, task.sourceVersion);
  assert.equal(step(detail, "planning").state, "completed");
  assert.equal(step(detail, "planning").manual.decision, "complete");
  assert.equal(detail.checklist.history.length, 1);
  assert.equal((await post(url, { ...decision, action: "purchasing" })).status, 409);
  assert.deepEqual(await get(path), detail);
  assert.deepEqual(store.row(task.rowId), before);
  assert.deepEqual(jarvis.listTasks(), queue);
  assert.deepEqual(proposals, []);
});

test("optional checklist actions and waivers round-trip with the version supplied by the panel", async t => {
  const { get, post, path } = await fixture(t);
  let detail = await get(path);
  const update = async (action, decision) => {
    const version = detail.sourceVersion;
    const response = await post(path + "/checklist", { version, action, decision });
    assert.equal(response.status, 200, decision);
    detail = await get(path);
    assert.notEqual(detail.sourceVersion, version);
    assert.equal(detail.checklist.history[0].decision, decision);
  };
  const [{ action }] = detail.checklist.available;
  await update(action, "add");
  assert.ok(step(detail, action).allowed.includes("remove"));
  await update(action, "remove");
  assert.equal(step(detail, action), undefined);
  await update("purchasing", "waive");
  assert.equal(step(detail, "purchasing").state, "notRequired");
  await update("purchasing", "reopen");
  assert.equal(step(detail, "purchasing").manual.decision, "reopen");
  await update("purchasing", "reset");
  assert.equal(step(detail, "purchasing").state, "requested");
  assert.equal(step(detail, "purchasing").manual, null);
});

test("checklist writes require a trusted request, current task and valid decision", async t => {
  const { get, post, path, tasks, decision } = await fixture(t);
  const url = path + "/checklist";
  const before = await get(path);
  assert.equal((await post(url, decision, { Origin: "https://example.invalid" })).status, 403);
  assert.equal((await post(url, decision, { "X-ECN-UI": "0" })).status, 403);
  assert.equal((await post(url, decision, { "Content-Type": "text/plain" })).status, 415);
  for (const invalid of [
    { ...decision, version: "" }, { ...decision, send: true }, { ...decision, action: "constructor" },
    { ...decision, decision: "send" }, { ...decision, action: "close" }, { ...decision, action: "verify" },
  ]) {
    const res = await post(url, invalid);
    assert.equal(res.status, 400, JSON.stringify(invalid));
  }
  const ordinary = tasks.find(item => !checklistTask(item));
  assert.ok(ordinary);
  for (const id of [randomUUID(), ordinary.id]) {
    assert.equal((await post(tasksPath + "/" + id + "/checklist", decision)).status, 404);
  }
  assert.deepEqual(await get(path), before);
});

test("checklists cannot be retried, scheduled or dispatched through generic task commands", async t => {
  const { get, post, path, proposals } = await fixture(t, { writes: true });
  const before = await get(path);
  assert.deepEqual(await get(path + "/actions"), []);
  // Use a valid generic task version so validation alone cannot reject the request.
  const version = randomUUID();
  for (const [operation, input] of [
    ["retry", { version }],
    ["deadline", { version, previousDueDate: null, dueDate: "2027-03-16" }],
    ["actions", { sourceVersion: version, type: "comment.send", payload: { text: "Test" } }],
    ["actions", { sourceVersion: version, type: "approval.dispatch", payload: {
      basis: "a".repeat(64), contacts: [{ department: "Quality", email: "test@example.invalid" }],
    } }],
  ]) {
    const res = await post(path + "/" + operation, input);
    assert.equal(res.status, 409, operation);
  }
  assert.deepEqual(proposals, []);
  assert.deepEqual(await get(path), before);
});
