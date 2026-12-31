import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApprovals, isApprovalEligible, recommend } from "../src/approvals.js";
import { jarvisSettings } from "../src/config.js";
import { digest } from "../src/ai/knowledge.js";
import { openStore } from "../src/store.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

function setup(t) {
  const directory = mkdtempSync(join(tmpdir(), "jarvis-preapproval-"));
  const kb = {format:1, documents:[{id:"test",kind:"procedure",title:"Sample procedure",revision:"A"}],
    sections:[{id:"kb:test:1",document:"test",heading:"Synthetic sample",text:"Synthetic sample requires Engineering pre-approval."}]};
  const version = digest(kb);
  mkdirSync(join(directory,"versions"));
  writeFileSync(join(directory,"versions",version+".json"),JSON.stringify(kb));
  writeFileSync(join(directory,"active.json"),JSON.stringify({version}));
  const config = {...jarvisSettings({JARVIS_ENABLED:"true"}), sheetId:SHEET_ID, databasePath:join(directory,"state.sqlite"),
    knowledgeDirectory:directory, openaiKey:"dummy", openaiModel:"test", jarvisDailyLimit:1, jarvisMonthlyLimit:2};
  let time = Date.UTC(2026,0,1);
  const store = openStore(config.databasePath,SHEET_ID,{jarvisEnabled:true,jarvisNow:()=>time});
  const raw = rawSheet({count:4});
  for (const [,id] of APPROVALS) {
    Object.assign(raw.columns.find(c => String(c.id) === id), {type:"CONTACT_LIST",validation:true,
      contactOptions:[{name:"Reviewer",email:"reviewer@example.test"}]});
  }
  raw.rows[2].cells.find(c=>String(c.columnId)===FIELDS.status).value="Approved";
  raw.rows[3].cells.find(c=>String(c.columnId)===FIELDS.ecnNumber).value="";
  const sync = () => store.saveSheet(normalizeSheet(raw),store.beginRun());
  sync();
  const calls = [];
  const analyze = input => recommend({...input,fetchImpl:async (_url,options)=>{
    calls.push(input.row.id);
    const {fields,rules} = JSON.parse(JSON.parse(options.body).input[0].content[0].text);
    const result = {note:"",choices:[{recipient:{department:"Engineering",email:"reviewer@example.test"},
      reason:"Synthetic rule",field:fields[0].id,rule:rules[0].id}]};
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]}]});
  }});
  const makeService = () => createApprovals({config,store,analyze,runExclusive:work=>work()});
  let service = makeService();
  t.after(async () => {await service.close();store.close();rmSync(directory,{recursive:true,force:true});});
  return {config,store,raw,calls,sync,get service(){return service;},advance:days=>{time+=days*86400000;},
    async restart(){await service.close();service=makeService();}};
}

test("outside working hours only manual approval preparation runs and queued automatic reviews leave the form available",async t=>{
  const f=setup(t);
  let allowed=false;
  f.config.automationAllowed=()=>allowed;
  f.config.jarvisAutoApprovals=true;
  await f.service.start();
  assert.deepEqual(f.calls,[]);
  await f.service.generate("1000",true);
  assert.deepEqual(f.calls,["1000"]);
  f.config.jarvisNumberedAnalysis=true;
  f.store.intakeState=()=>({status:"QUEUED",requested:false,sourceVersion:"queued"});
  assert.equal(f.service.detail("1001").busy,false);
  assert.match(f.service.detail("1001").notice,/вручную|manual/);
  f.store.intakeState=()=>({status:"QUEUED",requested:true,sourceVersion:"queued"});
  assert.equal(f.service.detail("1001").busy,true);
  allowed=true;
  f.store.intakeState=()=>null;
  await f.service.start();
  assert.deepEqual(f.calls,["1000","1001"]);
});

test("expanded selection prepares manually numbered Initial Review rows without a numbering ledger, bounded by shared quotas", async t => {
  assert.equal(isApprovalEligible({ecnNumber:1,status:" Initial Review "}),true);
  assert.equal(isApprovalEligible({ecnNumber:" ",status:"Initial Review"}),false);
  const f=setup(t);
  await f.service.start();
  assert.equal(f.service.detail("1000").plan,null);
  f.config.jarvisAutoApprovals=true;
  f.store.setPaused(true);
  await f.service.start();
  assert.deepEqual(f.calls,[]);
  f.store.setPaused(false);
  await Promise.all([f.service.start(),f.service.start()]);
  assert.deepEqual(f.calls,["1000"]);
  assert.equal(f.service.detail("1000").plan.choices[0].email,"reviewer@example.test");
  assert.equal(f.service.detail("1001").plan,null);
  f.store.tasks.materialize();
  const task=f.store.tasks.claim();
  assert.equal(f.store.tasks.reserveAnalysis(task.id,task.claimToken,{dailyLimit:1,monthlyLimit:2}),false);
  await f.restart();await f.service.start();
  assert.deepEqual(f.calls,["1000"]);
  f.advance(1);await f.service.start();
  assert.deepEqual(f.calls,["1000","1001"]);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:2});
  f.raw.rows[0].cells.at(-1).value="Changed synthetic sample";
  f.sync();f.advance(1);await f.service.start();
  assert.equal(f.service.detail("1000").plan,null);
  assert.deepEqual(f.calls,["1000","1001"]);
  f.advance(32);await f.service.start();
  assert.deepEqual(f.calls,["1000","1001","1000"]);
});

test("analysis reservations block approval calls while an explicit manual recommendation stays available", async t => {
  const f=setup(t);
  f.config.jarvisAutoApprovals=true;
  f.store.tasks.materialize();
  const task=f.store.tasks.claim();
  assert.equal(f.store.tasks.reserveAnalysis(task.id,task.claimToken,{dailyLimit:1,monthlyLimit:2}),true);
  await f.service.start();
  assert.deepEqual(f.calls,[]);
  await f.service.generate("1000",true);
  await f.service.start();
  assert.deepEqual(f.calls,["1000"]);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:1});
});
