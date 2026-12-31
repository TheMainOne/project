import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../src/ai/knowledge.js";
import { AiError } from "../src/ai/attachments.js";
import { createSapService } from "../src/sap/service.js";
import { FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { openStore } from "../src/store.js";
import { SHEET_ID } from "./fixtures.js";
import { bom, bomPlan, knowledge, rawSapSheet, ref, replacement } from "./support/sap-fixture.js";

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),"sap-plan-state-"));mkdirSync(join(dir,"versions"));
  const config={sheetId:SHEET_ID,jarvisEnabled:true,jarvisSapPlanEnabled:true,jarvisAutoSapPlans:true,
    jarvisDailyLimit:1,jarvisMonthlyLimit:10,openaiKey:"synthetic",openaiModel:"planner",jarvisSapReviewModel:"checker",
    reviewDatabasePath:join(dir,"reviews.sqlite"),knowledgeDirectory:dir,token:"synthetic"};
  let now=Date.UTC(2026,0,1),files=[],bytes="Sample revision A",app;
  const raw=rawSapSheet(),calls=[],downloads=[];
  const store=openStore(join(dir,"state.sqlite"),SHEET_ID,{jarvisEnabled:true,jarvisNow:()=>now});
  function sync() {
    const sheet=normalizeSheet(raw);sheet.rows[0].attachments=files;sheet.rows[0].discussions=[];
    store.saveSheet({...sheet,attachmentsLoaded:true,commentsLoaded:true},store.beginRun());
  }
  function publish(sections,revision="A") {
    const kb=knowledge(sections,revision),version=digest(kb);
    writeFileSync(join(dir,"versions",version+".json"),JSON.stringify(kb));
    writeFileSync(join(dir,"active.json"),JSON.stringify({version}));
  }
  const args={config,store,now:()=>now,reader:{async getAttachment(id){
    downloads.push(id);return {...files.find(file=>file.id===id),url:"https://test.smartsheet.com/download"};
  }},fetchImpl:async()=>new Response(bytes),async request({name,content}) {
    calls.push(name);const {facts}=JSON.parse(content[0].text);
    const result=bomPlan(facts.find(f=>f.id==="field:"+FIELDS.description).text),file=facts.find(f=>f.kind==="file_text");
    if (file) result.steps[0].fact=ref(file.id,file.text,"line 1");
    return result;
  }};
  publish([bom]);sync();app=createSapService(args);
  const status=()=>app.status("1000"),run=(ids=[])=>app.analyze("1000",{basis:status().basis,attachmentIds:ids});
  t.after(async()=>{await app.close();store.close();rmSync(dir,{force:true,recursive:true});});
  return {config,store,calls,downloads,args,publish,sync,status,run,get app(){return app;},
    setField(key,value){raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS[key]).value=value;sync();},
    addFile(){files=[{id:"84",name:"sample.txt",attachmentType:"FILE",parentType:"ROW",parentId:"1000",sizeInKb:1}];sync();},
    setBytes(value){bytes=value;},advance(){now+=86400000;},async restart(){await app.close();app=createSapService(args);}};
}
test("an automatic SAP plan pauses at closing time and a manual review can finish it",async t=>{
  const f=setup(t),normal=f.args.request;
  let allowed=false;
  f.config.jarvisDailyLimit=10;
  f.config.automationAllowed=()=>allowed;
  f.args.request=async input=>{allowed=false;return normal(input);};
  await f.restart();
  await f.app.start();
  assert.deepEqual(f.calls,[]);
  allowed=true;
  await f.app.start();
  assert.deepEqual(f.calls,["ecn_sap_analyst"]);
  assert.equal(f.status().latest.status,"PENDING");
  await f.run();
  assert.deepEqual(f.calls,["ecn_sap_analyst","ecn_sap_independent"]);
  assert.equal(f.status().latest.status,"PASS");
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:1});
});
test("budget-limited SAP work resumes its blind review after a restart and debits the shared budget for each call",async t=>{
  const f=setup(t);await f.app.start();
  assert.deepEqual(f.calls,["ecn_sap_analyst"]);assert.equal(f.status().latest.status,"PENDING");
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:1});
  assert.equal(f.store.tasks.reserveApproval("1000","another-task",{dailyLimit:1,monthlyLimit:10}),false);
  await f.restart();await f.app.start();assert.equal(f.calls.length,1);
  f.advance();await f.app.start();
  assert.deepEqual(f.calls,["ecn_sap_analyst","ecn_sap_independent"]);assert.equal(f.status().latest.status,"PASS");
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:2});
  await f.app.start();assert.equal(f.calls.length,2);
});
test("manual plans survive restart, expose stale inputs, and avoid paying again for identical inputs",async t=>{
  const f=setup(t),before=await f.run();
  assert.equal(before.latest.status,"PASS");assert.deepEqual(f.store.tasks.budgetUsage(),{daily:0,monthly:0});
  f.advance();await f.restart();const again=await f.run();
  assert.equal(again.latest.updatedAt,before.latest.updatedAt);assert.equal(f.calls.length,2);
  f.publish([bom],"B");assert.equal(f.status().stale,true);
  assert.throws(()=>f.app.analyze("1000",{basis:before.basis,attachmentIds:[]}),{status:409});
  await f.run();assert.equal(f.status().stale,false);assert.equal(f.calls.length,4);
  f.config.jarvisSapReviewModel="checker-b";await f.restart();assert.equal(f.status().stale,true);
});
test("only chosen row files are read and a content change creates a distinct plan",async t=>{
  const f=setup(t);f.addFile();await f.run();assert.deepEqual(f.downloads,[]);
  const first=await f.run(["84"]);
  assert.equal(first.latest.plan.steps[0].fact.id,"file:84");
  assert.equal(first.latest.plan.steps[0].fact.quote,"Sample revision A");
  await f.app.start();assert.deepEqual(f.downloads,["84"]);
  f.setBytes("Sample revision B");
  const next=await f.run(["84"]);assert.equal(next.latest.plan.steps[0].fact.quote,"Sample revision B");
  assert.equal(f.calls.length,6);await f.run(["84"]);assert.equal(f.calls.length,6);
  await assert.rejects(f.run(["85"]),{status:400});
});
test("a verified simple lookup uses one specialist, a change in the same area still gets an independent review",async t=>{
  const f=setup(t);f.setField("description","Check the component list.");
  assert.equal((await f.run()).latest.status,"SOURCE_CHECKED");assert.deepEqual(f.calls,["ecn_sap_analyst"]);
  f.setField("description","Check the component list and replace the seal.");
  assert.equal((await f.run()).latest.status,"PASS");assert.equal(f.calls.at(-1),"ecn_sap_independent");
});
test("missing procedures ask for the applicable rule; restoring credentials resumes a previously blocked case",async t=>{
  const f=setup(t);f.publish([]);f.config.openaiKey="";
  const missing=await f.run();assert.equal(missing.latest.status,"NEEDS_HUMAN_REVIEW");
  assert.ok(missing.latest.plan.questions[0].includes(replacement));assert.deepEqual(f.calls,[]);
  f.publish([bom]);assert.equal((await f.run()).latest.status,"BLOCKED");
  assert.match(f.status().latest.note,/OPENAI_API_KEY/);
  f.config.openaiKey="synthetic";await f.restart();await f.app.start();assert.equal(f.calls.length,1);
});
test("a paused agent or an unnumbered row does not start background work",async t=>{
  const f=setup(t);f.store.setPaused(true);await f.app.start();assert.deepEqual(f.calls,[]);
  f.store.setPaused(false);f.setField("ecnNumber","");await f.app.start();assert.deepEqual(f.calls,[]);
  f.setField("ecnNumber","20260101-01");f.config.jarvisAutoSapPlans=false;await f.app.start();assert.deepEqual(f.calls,[]);
});
test("a failed reviewer call preserves the analyst result and resumes from the reviewer when the provider recovers",async t=>{
  const f=setup(t),normal=f.args.request;let fail=true;
  f.config.jarvisDailyLimit=10;
  f.args.request=async opts=>{
    if (fail && opts.name==="ecn_sap_independent") {
      fail=false;f.calls.push(opts.name);throw Object.assign(new AiError(502,"Synthetic outage"),{retryable:true});
    }
    return normal(opts);
  };
  await f.restart();await f.app.start();
  assert.equal(f.status().latest.status,"BLOCKED");await f.app.start();assert.equal(f.calls.length,2);
  f.advance();await f.restart();await f.app.start();assert.equal(f.status().latest.status,"PASS");
  assert.deepEqual(f.calls,["ecn_sap_analyst","ecn_sap_independent","ecn_sap_independent"]);
});
test("concurrent requests for one snapshot share the run; an edited ECN cannot receive the in-flight plan",async t=>{
  const f=setup(t);f.addFile();
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),original=f.args.request;
  f.args.request=async opts=>{entered.resolve();await release.promise;return original(opts);};await f.restart();
  const first=f.run();await entered.promise;assert.equal(first,f.run());
  assert.throws(()=>f.run(["84"]),{status:409});
  f.setField("description","Replace a different component.");release.resolve();
  await assert.rejects(first,{status:409});
  assert.equal(f.status().stale,true);assert.equal(f.status().latest.plan,null);
  assert.equal((await f.run()).latest.plan.steps[0].fact.quote,"Replace a different component.");
});
