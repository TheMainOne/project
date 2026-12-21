import test from "node:test";
import assert from "node:assert/strict";
import { createFollowups } from "../src/followups.js";
import { normalizeDiscussions, normalizeSheet } from "../src/smartsheet.js";
import { openStore } from "../src/store.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

const own="coordinator@example.test", tanya="tanya@example.test";
const purchasing="Please review open purchase orders.";
const complete="No open orders. We are good to proceed.";
const request="@"+tanya+" "+purchasing;
const message=(id,text,email=own)=>({id,text,createdBy:{email},createdAt:"2026-11-18T"+(id-20)+":00:00Z"});
const thread=(id,...comments)=>({id,parentId:1000,parentType:"ROW",comments});
const topic=(quote=purchasing,question="Are there any open purchase orders?")=>({
  subject:quote,requestQuote:quote,requests:["C31"],evidence:[{id:"C31",quote}],
  status:"open",recipients:[tanya],reason:"No response.",question,
});

// Deliberately give the AI a blind spot. It validates every citation, yet
// regards all incoming comments as unrelated, including the real response.
async function fixture(t,threads,{topics=[topic()],reminders=[],...settings}={}) {
  const raw=rawSheet(),store=openStore(":memory:",SHEET_ID);
  const sheet=normalizeSheet(raw);
  sheet.rows[0].discussions=normalizeDiscussions(threads);
  sheet.commentsLoaded=true;
  store.saveSheet(sheet,store.beginRun());
  const attempts=[],writes=[],assignments={};
  store.checklists={assignmentsFor:()=>assignments};
  const config={token:"fixture",sheetId:SHEET_ID,followupEmail:own,followupDays:3,openaiKey:"fixture",openaiModel:"fixture",
    jarvisEnabled:true,jarvisCommunicationEnabled:true,jarvisActionsEnabled:true,jarvisFollowupSendMode:"auto",...settings};
  const service=createFollowups({store,config,canAutoSend:()=>true,now:()=>Date.UTC(2026,11,1),
    classify:async({data})=>({topics,nonRequests:[],unrelated:data.comments.filter(c=>!c.own || c.reminder).map(c=>c.id)}),
    reader:{readRowDiscussions:async()=>normalizeDiscussions(threads)},
    comments:{followupIds:()=>new Set(reminders),get:()=>null,async submit(input,preflight) {
      attempts.push(input);
      await preflight(raw.rows[0],threads.find(d=>String(d.id)===input.discussionId));
      writes.push(input);
      return {status:"sent"};
    }}});
  t.after(async()=>{await service.close();store.close();});
  const run=async manual=>{service.start(manual);await service.idle();};
  await run(true);
  const report=()=>service.overview(store.readRows(),true,3);
  assert.deepEqual(report().waiting,[]);
  return {service,config,report,attempts,writes,assignments,auto:()=>run(false)};
}

test("a verified same-thread answer retires the matching reminder, including a cached draft",async t=>{
  const f=await fixture(t,[thread(21,message(31,request),message(32,complete,tanya))],{jarvisConversationIntelligenceEnabled:false});
  const [draft]=f.report().items;
  assert.ok(draft);
  f.config.jarvisConversationIntelligenceEnabled=true;
  const report=f.report();
  assert.deepEqual(report.items,[]);
  assert.deepEqual(report.requests,[]);
  assert.deepEqual(report.awaitingRowIds,[]);
  assert.equal(report.audit[0].status,"resolved");
  assert.equal(report.audit[0].evidence.at(-1).id,"C32");
  await assert.rejects(async()=>f.service.act("confirm",{...draft,text:draft.draft}),{status:409});
  await f.auto();
  assert.deepEqual(f.attempts,[]);
  f.config.jarvisEnabled=false;
  assert.deepEqual(f.report().items,[draft]);
});

test("blocked, vague and promised responses stay available for human review without sending",async t=>{
  for (const reply of ["Do not proceed. There are open purchase orders.","Thanks!","I will check tomorrow."]) {
    const f=await fixture(t,[thread(21,message(31,request),message(32,reply,tanya))]);
    const report=f.report();
    assert.equal(report.requests[0].status,"uncertain",reply);
    assert.equal(report.requests[0].evidence.at(-1).id,"C32");
    assert.deepEqual(report.items,[]);
    assert.throws(()=>f.service.act("email-draft",{...report.requests[0],audience:"colleague"}),{status:409});
    await f.auto();
    assert.deepEqual(f.attempts,[]);
  }
});

test("a recorded external answer keeps its precedence over an ambiguous reply",async t=>{
  const f=await fixture(t,[thread(21,message(31,request),message(32,"Thanks!",tanya))]);
  const [item]=f.report().requests;
  f.service.act("answer",{...item,channel:"teams",note:"Confirmed in Teams"});
  const report=f.report();
  assert.equal(report.audit[0].answer.channel,"teams");
  assert.equal(report.audit[0].status,"resolved");
  assert.deepEqual(report.requests,[]);
});

test("a second topic from the same comment keeps its own draft and recipient",async t=>{
  const other="What color should the label be?";
  const f=await fixture(t,[thread(21,message(31,request+" "+other),message(32,complete,tanya))],
    {topics:[topic(),topic(other,other)]});
  const report=f.report();
  assert.equal(report.audit[0].status,"resolved");
  assert.equal(report.items[0].draft,"@"+tanya+" "+other);
  assert.deepEqual(report.requests.map(q=>q.subject),[other]);
});

test("a detached reply cannot retire another thread's purchase order request",async t=>{
  const f=await fixture(t,[thread(21,message(31,request)),thread(22,message(32,complete,tanya))]);
  assert.equal(f.report().items[0].topics[0].subject,purchasing);
});

test("generated reminders cannot replace the original request in the classic follow-up queue",async t=>{
  const f=await fixture(t,[thread(21,message(31,request),message(32,request),message(33,complete,tanya))],
    {jarvisCommunicationEnabled:false,reminders:["32"]});
  const report=f.report();
  assert.deepEqual(report.items,[]);
  assert.equal(report.audit[0].status,"resolved");
  assert.equal(report.audit[0].sourceId,"31");
  assert.equal(report.audit[0].evidence.at(-1).id,"C33");
});

test("generic questions still use the verified AI decision",async t=>{
  const other="Please check the label color.",question="What color should the label be?";
  const f=await fixture(t,[thread(21,message(31,"@"+tanya+" "+other),message(32,"Another topic entirely.",tanya))],
    {topics:[topic(other,question)]});
  await f.auto();
  assert.equal(f.writes.length,1);
  assert.equal(f.writes[0].text,"@"+tanya+" "+question);
});

test("an implementation reassignment during preflight stops a draft even with an unchanged AI basis",async t=>{
  const f=await fixture(t,[thread(21,message(31,request))]);
  const [draft]=f.report().items;
  await assert.rejects(async()=>f.service.act("confirm",{...draft,text:draft.draft},async()=>{
    f.assignments.purchasing={owner:"other@example.test"};
  }),{status:409});
  assert.equal(f.attempts.length,1);
  assert.deepEqual(f.writes,[]);
  assert.equal(f.report().audit[0].status,"uncertain");
});

test("live replies invalidate an old snapshot before either a confirmed or automatic post",async t=>{
  for (const mode of ["confirm","automatic"]) {
    const threads=[thread(21,message(31,request))],f=await fixture(t,threads);
    const [draft]=f.report().items;
    assert.ok(draft);
    threads[0].comments.push(message(32,complete,tanya));
    if (mode==="automatic") await f.auto();
    else await assert.rejects(async()=>f.service.act(mode,{...draft,text:draft.draft}),{status:409});
    assert.equal(f.attempts.length,1);
    assert.deepEqual(f.writes,[]);
    assert.deepEqual(f.report().items,[]);
    assert.equal(f.report().waiting.length,1);
  }
});
