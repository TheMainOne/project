import assert from "node:assert/strict";
import test from "node:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createApprovals, approvalApi, destination } from "../src/approvals.js";
import { createCommentService, createWriteQueue } from "../src/comment-service.js";
import { createActionExecutor } from "../src/core/action-executor.js";
import { policyMode } from "../src/core/policy-engine.js";
import { FIELDS, APPROVALS, createSmartsheetReader } from "../src/smartsheet.js";
import { createSmartsheetWriter } from "../src/smartsheet-write.js";
import { openStore } from "../src/store.js";
import { rawSheet } from "./fixtures.js";

async function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"jarvis-actions-"));
  const config = { databasePath:join(dir,"local.sqlite"), knowledgeDirectory:dir, sheetId:"12345678",
    token:"test", openaiModel:"test", jarvisEnabled:true, jarvisActionsEnabled:true };
  const raw = rawSheet();
  raw.id = Number(config.sheetId);
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c => String(c.id) === id), {
    type:"CONTACT_LIST", validation:true, contactOptions:[{name:"Test Operator", email:"test@example.org"}],
  });
  raw.columns.find(c => String(c.id) === FIELDS.status).options = ["Initial Review",destination];
  const remote = {raw, threads:[], attachments:[], writes:[], hideComments:false, loseReceipt:false};
  const page = data => Response.json({pageNumber:1,totalPages:data.length ? 1 : 0,totalCount:data.length,data});
  const fetchImpl = async (address,options) => {
    const path = new URL(address).pathname;
    if (options.method === "POST" && path.endsWith("/rows/1000/discussions")) {
      const body = JSON.parse(options.body);
      const tid = 6001 + remote.threads.length;
      const thread = {id:tid,parentType:"ROW",parentId:1000,comments:[{id:tid+100,discussionId:tid,text:body.comment.text}]};
      remote.threads.push(thread); remote.writes.push(body);
      if (remote.loseReceipt) throw new Error("lost");
      return Response.json({resultCode:0,message:"SUCCESS",result:thread});
    }
    if (options.method === "PUT" && path.endsWith("/rows")) {
      const body = JSON.parse(options.body);
      assert.equal(body[0].id,1000);
      for (const cell of body[0].cells) {
        const old = raw.rows[0].cells.find(c => c.columnId === cell.columnId);
        if (old) Object.assign(old,cell);
        else raw.rows[0].cells.push(cell);
      }
      remote.writes.push(body); return Response.json({resultCode:0});
    }
    assert.equal(options.method || "GET","GET");
    if (path.endsWith("/discussions")) return page(remote.hideComments ? [] : remote.threads);
    if (path.endsWith("/attachments")) return page(remote.attachments);
    if (path.endsWith("/rows/1000")) return Response.json({...raw.rows[0],sheetId:raw.id,columns:raw.columns});
    assert.equal(path,"/2.0/sheets/" + config.sheetId);
    return Response.json(raw);
  };
  const reader = createSmartsheetReader({...config, fetchImpl});
  const store = openStore(config.databasePath,config.sheetId,{jarvisEnabled:true});
  const sync = async () => store.saveSheet(await reader.read(),store.beginRun());
  await sync();store.tasks.materialize();
  const task = store.tasks.claim();
  store.tasks.finish(task.id,task.claimToken,{status:"COMPLETED",result:{basis:"synthetic"}});
  const runExclusive = createWriteQueue();
  const comments = createCommentService({filename:config.databasePath,sheetId:config.sheetId,store,
    writer:createSmartsheetWriter({...config,fetchImpl}),refresh:async()=>{},runExclusive});
  const approvals = createApprovals({config,store,reader,api:approvalApi(config,fetchImpl),runExclusive,refresh:async()=>{}});
  let time = Date.now();
  const create = () => createActionExecutor({config,store,comments,approvals,reader,now:()=>time});
  let service = create();
  t.after(async () => {
    await service.close();await comments.close();await approvals.close();store.close();rmSync(dir,{recursive:true,force:true});
  });
  function propose(payload={text:"Please review."},type="comment.send") {
    return service.propose({taskId:task.id,sourceVersion:task.sourceVersion,type,payload});
  }
  return { config, remote, store, task, approvals, sync, propose, create,
    get actions(){return service;}, advance:ms=>{time+=ms;},
    async restart(){await service.close(); service=create();} };
}

test("policy defaults deny writes, unknown actions and unapproved analyses", () => {
  for (const name of ["comment.send","approval.dispatch","sap.modify","__proto__"]) assert.equal(policyMode(name,{jarvisEnabled:true}),"DISABLED");
  assert.equal(policyMode("ecn.analyze",{jarvisEnabled:true,jarvisAutoAnalyze:true}),"AUTO");
  assert.equal(policyMode("ecn.analyze",{jarvisEnabled:true}),"DISABLED");
  assert.equal(policyMode("smartsheet.read",{jarvisEnabled:true}),"AUTO");
  assert.equal(policyMode("comment.send",{jarvisEnabled:true,jarvisActionsEnabled:true}),"CONFIRM");
});

test("immutable confirmation survives restart, edited draft supersedes old and repeated clicks post once", async t => {
  const f = await fixture(t);
  assert.throws(()=>f.propose({text:"sample"},"sap.modify"),{status:403});
  assert.throws(()=>f.propose({text:"draft",extra:"injection"}),{status:400});
  assert.throws(()=>f.propose({text:"reply",discussionId:"9999"}),{status:409});
  const first=f.propose();assert.equal(f.propose().id,first.id);
  const second=f.propose({text:"Edited draft"});
  assert.equal(f.actions.detail(first.id).status,"STALE");
  assert.throws(()=>f.actions.confirm(second.id,{version:first.version}),{status:409});
  assert.throws(()=>f.actions.confirm(first.id,{version:first.version}),{status:409});
  assert.equal(f.remote.writes.length,0);
  await f.restart();assert.equal(f.actions.detail(second.id).status,"WAITING_FOR_USER");
  const confirm = () => f.actions.confirm(second.id,{version:second.version});
  const [sent,replay] = await Promise.all([confirm(),confirm()]);
  assert.equal(sent.status,"COMPLETED");assert.equal(replay.status,"COMPLETED");
  assert.deepEqual(f.remote.writes,[{comment:{text:"Edited draft"}}]);
  await f.restart();
  assert.equal((await confirm()).status,"COMPLETED");
  assert.deepEqual(f.actions.detail(second.id).history.map(h=>h.status),["WAITING_FOR_USER","EXECUTING","COMPLETED"]);
});

test("replaying a Telegram draft after restart cannot replace a newer web edit",async t=>{
  const f=await fixture(t);
  const input={taskId:f.task.id,sourceVersion:f.task.sourceVersion,type:"comment.send",payload:{text:"Original"}};
  const first=f.actions.propose(input,"12345/123");
  const replacement=f.actions.propose({...input,replaces:{id:first.id,version:first.version},payload:{text:"User edit"}});
  await f.restart();
  const replay=f.actions.propose(input,"12345/123");
  assert.equal(replay.id,first.id);assert.equal(replay.status,"STALE");
  assert.deepEqual(f.actions.list(f.task.id).filter(a=>a.status==="WAITING_FOR_USER").map(a=>a.id),[replacement.id]);
  assert.deepEqual(f.remote.writes,[]);
});

test("pause, policy, expiry, cancellation and changed source fence even a previously staged action", async t => {
  const f=await fixture(t),action=f.propose(),v={version:action.version};
  f.store.setPaused(true);assert.throws(()=>f.actions.confirm(action.id,v),{status:409});
  f.store.setPaused(false);f.config.jarvisActionsEnabled=false;
  assert.throws(()=>f.actions.confirm(action.id,v),{status:403});
  f.config.jarvisActionsEnabled=true;f.advance(31*60000);
  assert.throws(()=>f.actions.confirm(action.id,v),{status:409});assert.equal(f.actions.detail(action.id).status,"STALE");
  const second=f.propose();assert.equal(f.actions.reject(second.id,{version:second.version}).status,"CANCELLED");
  assert.throws(()=>f.actions.confirm(second.id,{version:second.version}),{status:409});
  const third=f.propose();
  f.remote.raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS.description).value="Changed";
  await f.sync();assert.throws(()=>f.actions.confirm(third.id,{version:third.version}),{status:409});
  assert.throws(()=>f.propose(),{status:409});assert.equal(f.remote.writes.length,0);
});

test("live attachment between snapshot and click blocks a comment inside the shared writer queue", async t=>{
  const f=await fixture(t),action=f.propose();
  f.remote.attachments.push({id:5001,parentId:1000,parentType:"ROW",attachmentType:"FILE",name:"sample.txt"});
  assert.equal((await f.actions.confirm(action.id,{version:action.version})).status,"STALE");
  assert.equal(f.remote.writes.length,0);
});

test("unknown POST result remains verifiable after restart and fences new proposals", async t=>{
  const f=await fixture(t),action=f.propose(),v={version:action.version};
  f.remote.loseReceipt=true;
  assert.equal((await f.actions.confirm(action.id,v)).status,"VERIFYING");
  await f.restart();assert.equal((await f.actions.confirm(action.id,v)).status,"VERIFYING");
  assert.throws(()=>f.propose({text:"another"}),{status:409});
  assert.equal((await f.actions.verify(action.id,v)).status,"VERIFYING");
  assert.equal(f.remote.writes.length,1);
});

test("comment receipt requires positive row readback; verification is read-only even if writes disabled", async t=>{
  const f=await fixture(t),action=f.propose(),v={version:action.version};
  f.remote.hideComments=true;
  assert.equal((await f.actions.confirm(action.id,v)).status,"VERIFYING");
  await f.restart();f.config.jarvisActionsEnabled=false;f.remote.hideComments=false;
  assert.equal((await f.actions.verify(action.id,v)).status,"COMPLETED");
  assert.equal(f.remote.writes.length,1);
});

test("crash after intent but before a service receipt never triggers a second dispatch", async t=>{
  const f=await fixture(t),action=f.propose();
  const db=new DatabaseSync(f.config.databasePath);
  db.prepare("UPDATE jarvis_actions SET status='EXECUTING' WHERE id=?").run(action.id);db.close();
  await f.restart();
  assert.equal((await f.actions.confirm(action.id,{version:action.version})).status,"EXECUTING");
  assert.equal((await f.actions.verify(action.id,{version:action.version})).status,"VERIFYING");
  assert.equal(f.remote.writes.length,0);
});

test("approvals use existing contact validation and verified dispatch bound to the action ID", async t=>{
  const f=await fixture(t),detail=f.approvals.detail(f.task.rowId);
  const payload={basis:detail.basis,contacts:detail.groups.map(g=>({department:g.department,email:g.department==="Engineering"?"test@example.org":""}))};
  const invalid=structuredClone(payload);invalid.contacts[0].email="outside@example.org";
  assert.throws(()=>f.propose(invalid,"approval.dispatch"),{status:400});
  const a=f.propose(payload,"approval.dispatch"),v={version:a.version};
  assert.equal(f.remote.writes.length,0);
  assert.equal((await f.actions.confirm(a.id,v)).status,"COMPLETED");
  const receipt=f.approvals.getAttempt(f.task.rowId);
  assert.equal(receipt.operationId,a.id);assert.equal(receipt.state,"sent");
  assert.equal(f.remote.writes.length,1);
  assert.equal(f.remote.raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS.status).value,destination);
  await assert.rejects(f.approvals.verify(f.task.rowId,"another-operation"),{status:409});
});
