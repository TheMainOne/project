import test from "node:test";
import assert from "node:assert/strict";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";
import { createApprovalMonitor } from "../src/approval-monitor/service.js";
import { createCommentService } from "../src/comment-service.js";
import { policyMode } from "../src/core/policy-engine.js";
import { openStore } from "../src/store.js";
import { createProjection } from "../src/operations/projection.js";
import { changed } from "../src/operations/model.js";

const email="engineer@example.test";
const post=item=>({rowId:item.rowId,department:item.department,basis:item.basis,text:item.draft});
const at=d=>Date.parse("2026-12-"+String(d).padStart(2,"0")+"T17:00:00Z");
const comment=(text,from=email)=>({id:"508",author:{email:from},createdAt:"2026-12-10T14:00:00Z",text});

function fixture(t) {
  t.mock.timers.enable({apis:["Date"],now:at(11)});
  const sheet={...normalizedSheet(),commentsLoaded:true,attachmentsLoaded:true};
  const row=sheet.rows[0];
  row.status="Sent for Approvals";
  row.fields.push({columnId:"101",title:"Comment/Updates",value:"12/07/26 - Sent for approvals."});
  const [,eng,qa]=row.approvals;
  Object.assign(eng,{contacts:[{name:"Alex",email}],status:"Submitted"});
  Object.assign(qa,{contacts:[{email:"qa@example.test"}],status:"Approved"});
  const calls={reads:0,posts:[],checks:0,updates:0};
  const writer={
    async postComment(input,onReceipt,check) {
      await check();
      calls.posts.push(input);
      await onReceipt({discussionId:"909"});
      if (calls.loseResult) throw new Error("disconnected");
      return {discussionId:"909",commentId:"999"};
    },
    async verifyComment() {calls.checks++; return {discussionId:"909",commentId:"999"};},
  };
  const reader={async readApprovalRow() {calls.reads++;return structuredClone(row);}};
  const status={error:null};
  const approvals={getAttempt:()=>null};
  // Two independent projections use the production change format. A stale
  // write loses the same revision check as the MongoDB transaction.
  const commits=[];
  function laptop() {
    let revision=0;
    const db=createProjection("main",changes=>{
      if (revision!==commits.length) throw changed();
      commits.push(changes);
      revision++;
    });
    function refresh() {while(revision<commits.length) db.apply(commits[revision++],false);}
    refresh();
    const operations={database:()=>db.database,refresh};
    const config={sheetId:SHEET_ID,operations,token:"test",jarvisEnabled:true,jarvisApprovalMonitorEnabled:true,
      jarvisActionsEnabled:false,jarvisApprovalRemindersEnabled:true,followupEmail:"owner@example.test"};
    const store=openStore(null,SHEET_ID,{operations,approvalMonitorEnabled:true});
    const comments=createCommentService({operations,sheetId:SHEET_ID,store,writer,refresh(){calls.updates++;}});
    t.after(async()=>{await comments.close();store.close();db.dispose();});
    const service=createApprovalMonitor({config,store,comments,reader,monitor:{status:()=>status},approvals});
    const items=()=>service.overview().items;
    const current=()=>items().find(i=>i.department==="Engineering");
    return {service,config,store,comments,items,current,refresh,save:()=>store.saveSheet(sheet,store.beginRun())};
  }
  const one=laptop();
  one.save();
  return {...one,laptop,commits,sheet,row,eng,qa,status,calls,approvals,reader};
}

test("a successful snapshot tracks decisions, elapsed days, refusals and a stuck sheet without writing",t=>{
  const f=fixture(t);
  const batch=f.commits.at(-1);
  assert.ok(batch.some(c=>c.table==="meta" && c.row.key==="approvalTracking"));
  assert.ok(batch.some(c=>c.table==="rows"));
  assert.deepEqual(f.items().map(i=>[i.status,i.days,i.level]),[["pending",4,1],["approved",null,0]]);
  assert.equal(f.current().sinceSource,"log");
  assert.deepEqual(f.service.summary(),{pending:1,delayed:1,firstThreshold:3,declined:0,stuck:0,remindersEnabled:true});
  assert.match(f.current().draft,/@engineer@example.test/);
  t.mock.timers.tick(1000);
  f.row.fields.push({columnId:"102",title:"Quality Approval Date",value:"12/09/26"});
  f.eng.status="Approved";
  f.save();
  assert.deepEqual(f.items().map(i=>[i.status,i.days]),[["stuck",null],["approved",2],["approved",null]]);
  assert.equal(f.service.summary().stuck,1);
  f.eng.status="Submitted";
  f.qa.status="Declined";
  f.save();
  assert.equal(f.items()[0].status,"declined");
  assert.match(f.current().blocked,/отказ/);
  assert.equal(f.current().draft,"");
  f.row.status="Declined - Awaiting Further Action";
  f.qa.status="Approved";
  f.save();
  assert.equal(f.items()[0].status,"declined");
  f.row.status="Complete and Closed";
  f.save();
  assert.deepEqual(f.items(),[]);
  assert.deepEqual(f.store.getMeta("approvalTracking"),{});
  assert.equal(f.calls.reads+f.calls.posts.length,0);
});

test("unknown contacts and unavailable or empty decisions never become reminders",t=>{
  const f=fixture(t);
  f.eng.contacts.push({email:"other@example.test"});
  f.save();
  assert.equal(f.current().status,"unknown");
  f.eng.contacts.pop();
  f.eng.status="";
  f.save();
  assert.equal(f.current().status,"unknown");
  f.eng.status="Pending";
  f.qa.available=false;
  f.save();
  assert.equal(f.items()[0].status,"unknown");
  assert.equal(f.current().draft,"");
  f.row.approvals=[];
  f.save();
  assert.deepEqual(f.items().map(i=>i.status),["unknown"]);
});

test("only the independent confirmation policy enables posting, with exact recipient and complete snapshot",async t=>{
  const f=fixture(t);
  const input=post(f.current());
  assert.equal(policyMode("approval.remind",f.config),"CONFIRM");
  f.config.jarvisApprovalRemindersEnabled=false;
  f.config.jarvisActionsEnabled=true;
  assert.equal(policyMode("approval.remind",f.config),"DISABLED");
  assert.ok(f.current().blocked);
  await assert.rejects(f.service.confirm(input),{status:403});
  f.config.jarvisApprovalRemindersEnabled=true;
  for(const text of [input.text+" @other@example.test",input.text.replace(".test",".test.extra"),"No mention",input.text+" @all"])
    await assert.rejects(f.service.confirm({...input,text}),{status:400});
  f.store.setPaused(true);
  await assert.rejects(f.service.confirm(input),{status:409});
  f.store.setPaused(false);
  f.status.error="test";
  await assert.rejects(f.service.confirm(input),{status:409});
  f.status.error="";
  t.mock.timers.tick(1000);
  f.sheet.commentsLoaded=false;
  f.save();
  await assert.rejects(f.service.confirm(input),{status:409});
  assert.equal(f.calls.reads+f.calls.posts.length,0);
});

test("the second laptop cannot publish a competing draft, even when its snapshot predates the claim",async t=>{
  const f=fixture(t), other=f.laptop();
  const input=post(f.current());
  assert.deepEqual(post(other.current()),input);
  const result=f.service.confirm({...input,text:input.text+" Thanks again."});
  await assert.rejects(other.service.confirm(input),{status:409});
  assert.equal((await result).status,"sent");
  other.refresh();
  assert.match(other.current().blocked,/уже было/);
  await assert.rejects(other.service.confirm(input),{status:409});
  assert.equal(f.calls.posts.length,1);
  assert.equal(f.calls.posts[0].text,input.text+" Thanks again.");
  assert.equal(f.calls.posts[0].discussionId,null);
  assert.equal(f.calls.reads,1);
  assert.equal(f.calls.updates,1);
  assert.ok(other.comments.followupIds(f.row,"owner@example.test").has("999"));
  assert.ok(f.store.state().events.some(event=>event.kind==="approval_reminder_sent"));
  t.mock.timers.setTime(at(14));
  assert.equal(f.current().level,2);
  assert.match(f.current().blocked,/двух рабочих/);
  t.mock.timers.setTime(at(15));
  assert.equal(f.current().blocked,"");
  assert.equal(f.calls.posts.length,1);
  assert.equal((await f.service.confirm(post(f.current()))).status,"sent");
  assert.notEqual(f.calls.posts[0].operationId,f.calls.posts[1].operationId);
});

test("manual requests and an approver asking for information are shown with evidence",t=>{
  const f=fixture(t);
  f.row.discussions=[{id:"11",comments:[comment("Hi @"+email+", please approve this ECN.","owner@example.test")]}];
  f.save();
  assert.match(f.current().blocked,/уже было/);
  assert.equal(f.current().lastReminderAt,"2026-12-10T14:00:00Z");
  f.row.discussions[0].comments=[comment("I need more information before I can approve.")];
  f.save();
  assert.match(f.current().blocked,/уточнение/);
  assert.ok(f.current().comments[0].reason);
  assert.equal(f.current().draft,"");
});

test("a changed snapshot invalidates preview, a changed live row rejects before the POST and permits a new preview",async t=>{
  const f=fixture(t);
  const old=post(f.current());
  f.row.description="new description";
  f.save();
  await assert.rejects(f.service.confirm(old),{status:409});
  assert.equal(f.calls.reads,0);
  for(const change of [
    row=>row.status="Approved",
    row=>row.approvals[1].contacts[0].email="another@example.test",
    row=>row.approvals[1].status="Approved",
    row=>row.discussions=[{id:"77",comments:[comment("new details")]}],
    ()=>{throw Error("read failed");},
  ]) {
    const input=post(f.current());
    f.reader.readApprovalRow=async()=>{const row=structuredClone(f.row);change(row);return row;};
    assert.equal((await f.service.confirm(input)).status,"rejected");
    await assert.rejects(f.service.confirm(input),{status:409});
  }
  f.reader.readApprovalRow=async()=>structuredClone(f.row);
  assert.equal(f.calls.posts.length,0);
  assert.equal((await f.service.confirm(post(f.current()))).status,"sent");
  assert.equal(f.calls.posts.length,1);
});

test("an unresolved receipt blocks even the next threshold and verification never repeats a POST",async t=>{
  const f=fixture(t);
  f.calls.loseResult=true;
  assert.equal((await f.service.confirm(post(f.current()))).status,"uncertain");
  t.mock.timers.setTime(at(21));
  const {rowId,department,operationId,canVerify,level,draft}=f.current();
  assert.equal(level,3);
  assert.equal(canVerify,true);
  assert.equal(draft,"");
  await assert.rejects(f.service.verify({rowId,department:"Quality",operationId}),{status:404});
  f.config.jarvisApprovalRemindersEnabled=false;
  assert.equal((await f.service.verify({rowId,department,operationId})).status,"sent");
  assert.equal(f.calls.checks,1);
  assert.equal(f.calls.posts.length,1);
  assert.equal(f.current().canVerify,false);
});
