import assert from "node:assert/strict";
import test from "node:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { createApprovals } from "../src/approvals.js";
import { digest } from "../src/ai/knowledge.js";
import { openStore } from "../src/store.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

function fixture(t,{jarvis=true}={}) {
  const dir=mkdtempSync(join(tmpdir(),"approval-reviewed-"));
  mkdirSync(join(dir,"versions"));
  const env={jarvisEnabled:jarvis,jarvisAutoApprovals:jarvis,jarvisApprovalReviewEnabled:true,
    jarvisDailyLimit:1,jarvisMonthlyLimit:20,openaiKey:"dummy",openaiModel:"synthetic",databasePath:join(dir,"state.sqlite"),
    knowledgeDirectory:dir,token:"fake"};
  let now=Date.UTC(2026,0,1), bytes="Synthetic attachment A", attachments=[], service;
  const store=openStore(env.databasePath,SHEET_ID,{jarvisEnabled:jarvis,jarvisNow:()=>now});
  const raw=rawSheet(),calls=[],downloads=[];
  raw.columns.find(c=>String(c.id)===FIELDS.status).options=["Initial Review","Sent for Approvals"];
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id),
    {type:"CONTACT_LIST",validation:true,contactOptions:[{email:"engineer@example.test"}]});
  function publish(revision) {
    const kb={format:1,documents:[{id:"m",kind:"procedure",title:"Example matrix",revision,file:"m.csv"}],
      sections:[{id:"kb:m:1",document:"m",heading:"DWKID-7206 · строка 5 · Example change",
        text:"Pre-Approval: Engineering\nImplementation Review: Quality\nCompletion Notification: нет отметок YES"}]};
    const version=digest(kb);
    writeFileSync(join(dir,"versions",version+".json"),JSON.stringify(kb));
    writeFileSync(join(dir,"active.json"),JSON.stringify({version}));
  }
  function sheet() {
    const s=normalizeSheet(raw);
    s.rows[0].attachments=attachments;s.rows[0].discussions=[];
    return {...s,attachmentsLoaded:true,commentsLoaded:true};
  }
  const sync=()=>store.saveSheet(sheet(),store.beginRun());
  publish("A");sync();
  const reader={async getAttachment(id){downloads.push(id);return {...attachments.find(f=>f.id===id),url:"https://test.smartsheet.com/file"};},
    async readActionContext(){
      const s=sheet();return {row:{...s.rows[0],attachmentsLoaded:true,commentsLoaded:true},columns:s.columns,raw:{...raw.rows[0],columns:raw.columns}};
    }};
  const args={config:env,store,reader,api:{read:reader.readActionContext,put(){assert.fail("Unexpected remote write");}},
    refresh:async()=>{},runExclusive:work=>work(),fetchImpl:async()=>new Response(bytes),
    async requestRouting(opts){
      calls.push(opts.name);
      const {facts}=JSON.parse(opts.content[0].text);
      const fact=facts.find(f=>f.kind==="file_text") || facts.find(f=>f.id==="field:"+FIELDS.description);
      return {matrix:[{rule:"kb:m:1",fact:fact.id,factQuote:fact.text,location:fact.kind==="file_text" ? "line 1" : "",reason:"Synthetic match"}],
        assignments:[],questions:[]};
    }};
  service=createApprovals(args);
  t.after(async()=>{await service.close();store.close();rmSync(dir,{recursive:true,force:true});});
  return {calls,downloads,env,raw,store,args,publish,sync,get app(){return service;},
    addFile(){attachments=[{id:"77",name:"sample.txt",attachmentType:"FILE",parentType:"ROW",parentId:"1000",sizeInKb:1}];sync();},
    setBytes(s){bytes=s;},advance(){now+=86400000;},async restart(){await service.close();service=createApprovals(args);}};
}
test("background budget is reserved per actual model call and the independent step resumes after restart",async t=>{
  const f=fixture(t);
  await f.app.start();
  assert.deepEqual(f.calls,["ecn_approval_analyst"]);
  assert.equal(f.app.detail("1000").plan.review.status,"PENDING");
  assert.deepEqual(f.app.detail("1000").plan.choices,[]);
  await f.restart();await f.app.start();
  assert.deepEqual(f.calls,["ecn_approval_analyst"]);
  f.advance();await f.app.start();
  assert.deepEqual(f.calls,["ecn_approval_analyst","ecn_approval_independent"]);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:2});
  const result=f.app.detail("1000");assert.equal(result.plan.review.status,"PASS");
  f.publish("B");
  assert.equal(f.app.detail("1000").plan,null);
  assert.throws(()=>f.app.generate("1000",true,{input:{basis:result.basis}}),{status:409});
});
test("explicit file selection, content changes and stale edit confirmations remain bound to the same evidence",async t=>{
  const f=fixture(t);f.addFile();
  await f.app.generate("1000",true);assert.deepEqual(f.downloads,[]);
  const initial=f.app.detail("1000");
  const input={basis:initial.basis,attachmentIds:["77"]};
  await f.app.generate("1000",true,{input});
  const withFile=f.app.detail("1000");
  assert.equal(withFile.plan.stages[0].departments[0].evidence[0].fact.id,"file:77");
  assert.deepEqual(f.downloads,["77"]);assert.notEqual(initial.basis,withFile.basis);
  await f.app.start();assert.deepEqual(f.downloads,["77"]);
  const contacts=withFile.groups.map(g=>({department:g.department,email:g.department==="Engineering" ? "engineer@example.test" : ""}));
  f.setBytes("Synthetic attachment B");
  await assert.rejects(f.app.confirm("1000",{basis:withFile.basis,contacts}),{status:409});
  await f.app.generate("1000",true,{input:{...input,basis:withFile.basis}});
  const updated=f.app.detail("1000");assert.notEqual(updated.basis,withFile.basis);
  assert.equal(updated.plan.rules[0].fact.quote,"Synthetic attachment B");
  assert.throws(()=>f.app.generate("1000",true,{input:{attachmentIds:["outside-this-row"]}}),{status:409});
  assert.throws(()=>f.app.generate("1000",true,{input:{attachmentIds:["77","77"]}}),{status:400});
  assert.equal(f.app.getAttempt("1000"),null);
});
test("a newly numbered ECN still gets its staged route with the Command Center off and uses the daily budget",async t=>{
  const f=fixture(t,{jarvis:false});
  assert.equal(f.store.tasks,null);
  f.args.ledger={assignments:()=>[{rowId:"1000",number:f.store.row("1000").ecnNumber,state:"assigned"}]};
  await f.restart();await f.app.start();assert.deepEqual(f.calls,["ecn_approval_analyst"]);
  await f.app.start();assert.equal(f.calls.length,1);
  f.advance();await f.app.start();
  assert.equal(f.app.detail("1000").plan.review.status,"PASS");
  assert.deepEqual(f.calls,["ecn_approval_analyst","ecn_approval_independent"]);
});
test("overlapping requests share one run and old evidence cannot land after the ECN is edited",async t=>{
  const f=fixture(t);f.addFile();
  const entered=Promise.withResolvers(),release=Promise.withResolvers(),original=f.args.requestRouting;
  f.args.requestRouting=async opts=>{entered.resolve();await release.promise;return original(opts);};
  await f.restart();
  const first=f.app.generate("1000",true);await entered.promise;
  const second=f.app.generate("1000",true);assert.equal(first,second);
  assert.throws(()=>f.app.generate("1000",true,{input:{attachmentIds:["77"]}}),{status:409});
  f.raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS.description).value="A materially different request";
  f.sync();release.resolve();
  await assert.rejects(first,{status:409});
  assert.equal(f.app.detail("1000").plan,null);
  await f.app.generate("1000",true);
  assert.equal(f.app.detail("1000").plan.rules[0].fact.quote,"A materially different request");
});
test("a missing model or missing rules leaves manual selection available and does not invent a department",async t=>{
  const f=fixture(t);f.env.openaiKey="";
  await f.app.generate("1000",true);let result=f.app.detail("1000");
  assert.equal(result.plan.review.status,"BLOCKED");assert.equal(result.groups.length,APPROVALS.length);
  rmSync(join(f.env.knowledgeDirectory,"active.json"));
  await f.app.generate("1000",true);result=f.app.detail("1000");
  assert.equal(result.plan.review.status,"NEEDS_HUMAN_REVIEW");
  assert.deepEqual(result.plan.choices,[]);assert.match(result.plan.questions[0],/Test-only description/);
  assert.deepEqual(f.calls,[]);
});
