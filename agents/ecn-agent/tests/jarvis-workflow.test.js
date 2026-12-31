import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { jarvisSettings, responsesEndpoint } from "../src/config.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { analysisContextVersion, createAgentRegistry } from "../src/core/agent-registry.js";
import { createReviewService } from "../src/ai/reviews.js";
import { createMonitor } from "../src/monitor.js";
import { openStore } from "../src/store.js";
import { normalizeSheet } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

function fixture(t, overrides = {}) {
  const dir = mkdtempSync(join(tmpdir(), "jarvis-workflow-"));
  const config = {
    ...jarvisSettings({ JARVIS_ENABLED: "true", JARVIS_AUTO_ANALYZE: "true" }),
    sheetId: SHEET_ID, openaiKey: "synthetic-key", openaiModel: "test-model",
    reviewDatabasePath: join(dir, "reviews.sqlite"), knowledgeDirectory: join(dir, "knowledge"),
    ...overrides,
  };
  let now = Date.UTC(2026, 0, 1, 12);
  const store = openStore(join(dir, "snapshot.sqlite"), SHEET_ID, {
    jarvisEnabled: true, jarvisContextVersion: () => analysisContextVersion(config), jarvisNow: () => now,
  });
  const input = rawSheet();
  let calls = 0;
  let failure = 0;
  const reviews = createReviewService({ config, store, fetchImpl: async (url, options) => {
    calls++;
    assert.equal(url, config.openaiResponsesUrl || "https://api.openai.com/v1/responses");
    if (failure) return new Response("sensitive provider diagnostic", {status: failure});
    const body = JSON.parse(options.body);
    assert.equal(body.store, false);
    const {sources} = JSON.parse(body.input[0].content[0].text);
    const analysis = { summary: {text: "Sample finding", sources: [sources[0].id]}, changes: [],
      approvers: [], questions: [], nextSteps: [], draftComment: "Check the sample." };
    return Response.json({status: "completed", output: [{type: "message", content: [{type: "output_text", text: JSON.stringify(analysis)}]}]});
  }});
  const reader = { read: async () => normalizeSheet(input) };
  const monitor = createMonitor({ reader, store, tokenConfigured: true, pollSeconds: 3600 });
  const core = createOrchestrator({config, store, reviews, monitor});
  t.after(async () => {
    await core.close(); await monitor.stop(); await reviews.close(); store.close();
    rmSync(dir, {recursive:true, force:true});
  });
  return { input, core, config, store, reviews, monitor, calls: () => calls,
    failWith: status => {failure = status;}, advance: ms => {now += ms;},
    async sync() { assert.equal((await monitor.sync()).ok, true); await core.wake(); },
    task: () => core.getTask(core.listTasks().find(task => task.status !== "STALE").id),
  };
}

test("snapshot to reviewed task uses the existing AI service once, including for manually numbered historical rows", async t => {
  const f = fixture(t, { openaiResponsesUrl: "https://approved.example.test/v1/responses" });
  await f.sync();
  const task = f.task();
  assert.equal(task.status, "COMPLETED");
  assert.equal(task.result.analysis.summary.text, "Sample finding");
  assert.ok(task.result.sources.find(s => s.id === task.result.analysis.summary.sources[0]));
  assert.deepEqual(task.history.map(h => h.status), ["QUEUED", "ANALYZING", "COMPLETED"]);
  await f.sync();
  assert.equal(f.core.listTasks().length, 1);
  assert.equal(f.calls(), 1);
  assert.deepEqual(f.core.getStatus().usage, { daily: 1, monthly: 1 });
  f.config.openaiModel = "new-test-model";
  await f.core.wake();
  assert.equal(f.core.getTask(task.id).status, "STALE");
  assert.equal(f.task().result.model, "new-test-model");
  assert.equal(f.calls(), 2);
});

test("disabled auto-analysis, missing key and pause keep work local; a manual review can fulfill a waiting task", async t => {
  const f = fixture(t, {jarvisAutoAnalyze: false});
  await f.sync();
  assert.equal(f.task().status, "WAITING_FOR_USER");
  const {id,sourceVersion,rowId} = f.task();
  f.config.jarvisAutoAnalyze = true;
  f.config.openaiKey = "";
  f.core.retry(id, sourceVersion); await f.core.wake();
  assert.equal(f.task().status, "WAITING_FOR_USER");
  assert.equal(f.calls(), 0);
  f.config.jarvisAutoAnalyze = false;
  f.config.openaiKey = "synthetic";
  const {basis} = f.reviews.status(rowId);
  await f.reviews.analyze(rowId, {basis, attachmentIds: []});
  f.store.setPaused(true);
  f.core.retry(id, sourceVersion); await f.core.wake();
  assert.equal(f.task().status, "QUEUED");
  f.store.setPaused(false);
  await f.core.wake();
  assert.equal(f.task().status, "COMPLETED");
  assert.equal(f.calls(), 1);
  assert.equal(f.core.getStatus().usage.daily, 0);
});

test("an explicit task retry after hours cannot drain the background queue", async t => {
  let open = true;
  const f = fixture(t, {automationAllowed: () => open});
  f.failWith(401); await f.sync();
  const failed = f.task();
  assert.equal(failed.status, "BLOCKED");
  f.failWith(0);
  open = false;
  f.input.rows.push(rawSheet({offset:1}).rows[0]);
  await f.sync();
  f.store.tasks.materialize();
  const next = f.core.listTasks().find(t => t.id !== failed.id);
  f.core.retry(failed.id, failed.sourceVersion);
  await f.core.wake();
  assert.equal(f.core.getTask(failed.id).status, "COMPLETED");
  assert.equal(f.core.getTask(next.id).attempts, 0);
  assert.equal(f.calls(), 2);
  open = true;
  await f.core.wake();
  assert.equal(f.core.getTask(next.id).status, "COMPLETED");
  assert.equal(f.calls(), 3);
});

test("closing time between claim and provider call defers the task without spending any budget", async t => {
  let open = true;
  const f = fixture(t, {automationAllowed: () => open});
  const analyze = f.reviews.analyze;
  f.reviews.analyze = (...args) => {open=false;return analyze(...args);};
  await f.sync();
  assert.equal(f.task().status, "WAITING_FOR_USER");
  assert.equal(f.calls(), 0);
  assert.equal(f.core.getStatus().usage.daily, 0);
  f.reviews.analyze = analyze;
  open = true;
  await f.core.wake();
  assert.equal(f.task().status, "COMPLETED");
  assert.equal(f.calls(), 1);
});

test("automatic request cap blocks new calls and resumes after a UTC day boundary", async t => {
  const f = fixture(t, {jarvisDailyLimit: 1});
  await f.sync();
  f.input.rows[0].cells.at(-1).value = "Revised synthetic description";
  await f.sync();
  assert.equal(f.task().status, "WAITING_FOR_USER");
  assert.equal(f.calls(), 1);
  f.advance(86400000);
  await f.core.wake();
  assert.equal(f.task().status, "COMPLETED");
  assert.equal(f.calls(), 2);
});

test("a background analysis uses a bounded attachment inventory and a distinct cache from manual file selections", async t => {
  const f=fixture(t);
  const sheet=normalizeSheet(f.input);
  sheet.attachmentsLoaded=true;
  sheet.rows[0].attachments=Array.from({length:45},(_,i)=>({id:String(8100+i),parentType:"ROW",parentId:"1000",
    name:"Sample "+i+".pdf",attachmentType:"FILE",mimeType:"application/pdf",sizeInKb:1,url:"https://example.invalid/private-download"}));
  f.store.saveSheet(sheet,f.store.beginRun());
  await f.core.wake();
  const task=f.task();
  assert.equal(task.status,"COMPLETED");
  const metadata=task.result.sources.filter(s=>s.kind==="attachment_metadata");
  assert.equal(metadata.length,40);
  assert.ok(metadata.every(s=>s.text.includes("application/pdf")));
  assert.doesNotMatch(JSON.stringify(task.result),/private-download/);
  assert.deepEqual(task.result.attachmentIds,[]);
  assert.ok(task.result.coverage.some(s=>s.includes("40 из 45")));
  const manual=await f.reviews.analyze(task.rowId,{basis:task.result.basis,attachmentIds:[]});
  assert.equal(manual.reused,false);
  assert.equal(manual.latest.sources.some(s=>s.kind==="attachment_metadata"),false);
  assert.equal(f.calls(),2);
});

test("provider throttling defers a retry and rejected credentials block until operator intervention", async t => {
  const f = fixture(t);
  f.failWith(429); await f.sync(); await f.core.wake();
  assert.equal(f.task().status, "QUEUED"); assert.equal(f.calls(), 1);
  f.advance(60000); f.failWith(401); await f.core.wake();
  assert.equal(f.task().status, "BLOCKED");
  assert.doesNotMatch(f.task().reason, /sensitive/);
  f.failWith(0); const task = f.task();
  f.core.retry(task.id, task.sourceVersion); await f.core.wake();
  assert.equal(f.task().status, "COMPLETED");
});

test("feature defaults and approved endpoint configuration fail closed", () => {
  const defaults = jarvisSettings({});
  assert.equal(defaults.jarvisEnabled, false);
  assert.equal(defaults.jarvisActionsEnabled, false);
  assert.equal(defaults.jarvisAutoAnalyze, false);
  assert.equal(defaults.jarvisAutoApprovals, false);
  assert.throws(() => jarvisSettings({JARVIS_ENABLED: "yes"}));
  assert.throws(() => jarvisSettings({JARVIS_AI_DAILY_REQUESTS: "-1"}));
  assert.equal(responsesEndpoint(""), undefined);
  assert.equal(responsesEndpoint("https://approved.example.test/v1/responses"), "https://approved.example.test/v1/responses");
  for (const url of ["http://example.test", "https://usr:pw@example.test", "https://example.test?token=x", "https://example.test/#x"]) {
    assert.throws(() => responsesEndpoint(url));
  }
});

test("an analysis from a previous handler version cannot fulfill a current task from cache",async t=>{
  const f=fixture(t);
  f.store.saveSheet(normalizeSheet(f.input),f.store.beginRun());
  const rowId=String(f.input.rows[0].id);
  const {basis}=f.reviews.status(rowId);
  const archived=await f.reviews.analyze(rowId,{basis,attachmentIds:[]},{analystVersion:0});
  const registry=createAgentRegistry(f.reviews);
  let reservations=0;
  const run=()=>registry.forTask("ecn.analysis").run({rowId},()=>{reservations++;},()=>{});
  const current=await run();
  assert.notEqual(current.id,archived.latest.id);
  assert.notEqual(current.analystVersion,archived.latest.analystVersion);
  assert.equal((await run()).id,current.id);
  assert.equal(f.calls(),2);
  assert.equal(reservations,1);
});
