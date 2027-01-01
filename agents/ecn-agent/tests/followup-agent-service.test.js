import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createPanelServer} from "../src/http.js";
import {rawSheet,SHEET_ID} from "./fixtures.js";
import {openStore} from "../src/store.js";
import {createSmartsheetReader,normalizeDiscussions,normalizeSheet,FIELDS} from "../src/smartsheet.js";
import {createSmartsheetWriter} from "../src/smartsheet-write.js";
import {createCommentService,createWriteQueue} from "../src/comment-service.js";
import {createFollowupCell} from "../src/communication/followup-cell.js";
import {createFollowupAgent} from "../src/followup-agent/service.js";
import {followupAgentSettings} from "../src/config.js";
import {createFollowups} from "../src/followups.js";
import {createNotificationFeed} from "../src/notifications/feed.js";
import {dailyUsage} from "../src/followup-agent/ledger.js";

const recipient="john@example.org",owner="owner@example.org",susan="susan@example.org";
const original="@"+recipient+" Please update the drawing.";
const monday="2027-01-11T15:00:00Z";
const settings={ECN_FOLLOWUP_EMAIL:owner,ECN_FOLLOWUP_SUSAN_EMAILS:susan,ECN_FOLLOWUP_SUSAN_UNTIL:"2026-12-31"};
const choice=({id,version},action)=>({id,version,action});

function fixture(t,options={}) {
  t.mock.timers.enable({apis:["Date"],now:Date.parse(options.now || monday)});
  const dir=mkdtempSync(join(tmpdir(),"ecn-fu-agent-")),filename=join(dir,"db.sqlite");
  const raw=rawSheet(),row=raw.rows[0];
  row.cells.find(c=>c.columnId===Number(FIELDS.status)).value="Approved - Awaiting Further Action";
  row.modifiedAt="2026-12-28T15:00:00Z";
  const log={columnId:211,value:options.log || ""};
  raw.columns.push({id:211,title:"Comment/Updates",type:"TEXT_NUMBER"});
  row.cells.push(log);
  const thread={id:21,parentId:1000,parentType:"ROW",comments:[
    {id:31,createdAt:row.modifiedAt,createdBy:{email:options.author || susan},text:options.source || original},
  ]};
  const config={token:"fixture",sheetId:SHEET_ID,jarvisEnabled:true,pollSeconds:120,
    followupEmail:owner,followupDays:7,followupAiAuto:true,jarvisFollowupSendMode:"auto",
    publicDirectory:join(import.meta.dirname,"../public"),jarvisCommunicationEnabled:true,
    jarvisActionsEnabled:true,weeklyFollowups:true,followupAgent:followupAgentSettings({
      ...settings,JARVIS_FOLLOWUP_AGENT_AI:String(!!options.invoke),JARVIS_FOLLOWUP_AGENT_MODE:options.mode || "auto"})};
  if (options.invoke) Object.assign(config,{openaiModel:"fake-model",openaiKey:"fake",jarvisDailyLimit:25,jarvisMonthlyLimit:50});
  const store=openStore(filename,SHEET_ID,{jarvisEnabled:true,ownReminders:(r,ids)=>comments.ownReminders(r,ids,owner)});
  function sync(complete=true) {
    const sheet=normalizeSheet(raw);
    sheet.rows[0].discussions=normalizeDiscussions([thread,...(options.moreThreads || [])]);
    sheet.rows[0].attachments=[];
    sheet.commentsLoaded=true;
    sheet.attachmentsLoaded=complete;
    store.saveSheet(sheet,store.beginRun());
  }
  const writes=[],reads=[],posts=[];
  const reply=()=>thread.comments.push({id:888,text:"Updated the drawing.",createdAt:new Date().toISOString(),createdBy:{email:recipient}});
  async function fetchImpl(url,o) {
    const path=url.pathname.replace("/2.0/sheets/"+SHEET_ID,"");
    if (o.method==="PUT") {
      writes.push("PUT");
      if (options.rejectCell) return new Response(null,{status:403});
      const [change]=JSON.parse(o.body);
      assert.equal(change.id,1000);
      assert.equal(change.cells.length,1);
      assert.equal(change.cells[0].columnId,211);
      log.value=change.cells[0].value;
      row.modifiedAt=new Date().toISOString();
      return Response.json({});
    }
    if (o.method==="POST") {
      assert.equal(path,"/discussions/21/comments");
      const {text}=JSON.parse(o.body);
      writes.push("POST");
      posts.push(text);
      const result={id:900+thread.comments.length,discussionId:21,text,
        createdBy:{email:owner},createdAt:new Date().toISOString()};
      thread.comments.push(result);
      row.modifiedAt=new Date().toISOString();
      if (options.edit) log.value+="\n01/11/27 - Edited by someone else";
      if (options.lost) throw new Error("response lost");
      return Response.json({resultCode:0,message:"SUCCESS",result});
    }
    reads.push(path);
    if (path==="/2.0/users/me") return Response.json({email:options.account || owner});
    if (path==="/rows/1000") return Response.json({...row,sheetId:raw.id,columns:raw.columns,accessLevel:"ADMIN"});
    if (path==="/attachments") {
      const data=options.lateFile ? [{id:866,parentType:"ROW",parentId:1000,attachmentType:"FILE",
        name:"Revised drawing.pdf",createdAt:new Date().toISOString()}] : [];
      return Response.json({pageNumber:1,totalPages:1,totalCount:data.length,data});
    }
    if (path==="/rows/1000/discussions") {
      const data=[thread,...(options.moreThreads || [])];
      return Response.json({pageNumber:1,totalPages:1,totalCount:data.length,data});
    }
    if (path==="/discussions/21") {
      if (options.lateReply && thread.comments.length===1) reply();
      return Response.json(thread);
    }
    if (path.startsWith("/comments/")) {
      if (options.uncertain) return new Response(null,{status:404});
      return Response.json(thread.comments.find(c=>path==="/comments/"+c.id));
    }
    assert.fail(path);
  }
  const runExclusive=createWriteQueue(),reader=createSmartsheetReader({...config,fetchImpl});
  const cell=createFollowupCell({config,reader,fetchImpl,runExclusive});
  const writer=createSmartsheetWriter({...config,fetchImpl});
  const comments=createCommentService({filename,sheetId:SHEET_ID,store,writer,runExclusive,refresh(){}});
  const monitor={status:()=>({state:"watching"})};
  const deps={config,store,comments,reader,cell,monitor,canAutoSend:()=>true,invoke:options.invoke};
  const service=createFollowupAgent(deps);
  sync();
  t.after(async()=>{await service.close();await comments.close();store.close();rmSync(dir,{recursive:true,force:true});});
  return {service,view:()=>service.overview(),sync,writes,posts,reads,log,thread,reply,row,...deps};
}

test("historical addresses and cutoffs must be explicit, valid, distinct and bounded",()=>{
  assert.equal(followupAgentSettings({}).mode,"disabled");
  assert.throws(()=>followupAgentSettings({...settings,ECN_FOLLOWUP_SUSAN_UNTIL:""}));
  assert.throws(()=>followupAgentSettings({...settings,ECN_FOLLOWUP_SUSAN_UNTIL:"2026-02-31"}));
  assert.throws(()=>followupAgentSettings({...settings,ECN_FOLLOWUP_SUSAN_EMAILS:owner}));
  assert.throws(()=>followupAgentSettings({...settings,JARVIS_FOLLOWUP_DAILY_LIMIT:"0"}));
  assert.throws(()=>followupAgentSettings({...settings,JARVIS_FOLLOWUP_AGENT_MODE:"yes"}));
});

test("Susan's existing thread gets one verified reminder from the coordinator and a date",async t=>{
  const f=fixture(t);
  assert.equal(f.view().warning,"");
  assert.equal(f.view().summary.ready,1,JSON.stringify(f.view().items));
  const initial=f.view().items[0];
  await Promise.all([f.service.tick(),f.service.tick()]);
  assert.deepEqual(f.writes,["POST","PUT"],JSON.stringify([f.reads,f.view(),f.comments.followupReceipts()]));
  assert.deepEqual(f.posts,[initial.draft]);
  assert.equal(f.log.value,"12/28/26 & 01/11/27 - "+original);
  assert.equal(f.view().summary.sentToday,1);
  assert.equal(f.comments.followupReceipts()[0].dateLogged,true);
  f.sync();
  assert.deepEqual(f.store.latestCommentEvents(),[]);
  await f.service.tick();
  assert.deepEqual(f.writes,["POST","PUT"]);
  await assert.rejects(f.service.act({...choice(initial,"send"),draft:initial.draft}),{status:409});
});

test("shadow scans unchanged rows and replays locally, preserving decisions across service restarts",async t=>{
  const f=fixture(t,{mode:"shadow",author:owner});
  await f.service.tick();
  const item=f.view().items[0];
  assert.equal(item.initiator,"mine");
  assert.equal(item.canSend,false);
  assert.equal((await f.service.act({action:"replay"})).sampled,1);
  await assert.rejects(f.service.act({...choice(item,"send"),draft:item.draft}),{status:409});
  await f.service.act(choice(item,"snooze"));
  assert.equal(f.view().summary.waiting,1);
  await assert.rejects(f.service.act(choice(item,"skip")),{status:409});
  await f.service.act(choice(f.view().items[0],"restore"));
  await f.service.act(choice(f.view().items[0],"skip"));
  const restarted=createFollowupAgent(f);
  await restarted.tick();
  assert.equal(restarted.overview().summary.skipped,1);
  await restarted.close();
  assert.deepEqual([...f.reads,...f.writes],[]);
});

test("automatic delivery defers when a new response appears before POST",async t=>{
  const f=fixture(t,{lateReply:true});
  await f.service.tick();
  assert.ok(f.reads.includes("/discussions/21"),JSON.stringify(f.view()));
  assert.deepEqual(f.writes,[]);
  f.sync();
  await f.service.tick();
  assert.equal(f.view().summary.ready,0);
  assert.deepEqual(f.writes,[]);
});

test("incomplete, stale or unauthorized snapshots never reach the network",async t=>{
  const f=fixture(t);
  f.sync(false);
  await f.service.tick();
  assert.ok(f.view().warning);
  f.sync();
  t.mock.timers.tick(400000);
  await f.service.tick();
  assert.ok(f.view().warning);
  f.sync();
  f.config.jarvisActionsEnabled=false;
  await f.service.tick();
  assert.ok(f.view().warning);
  assert.deepEqual([...f.reads,...f.writes],[]);
});

test("a new scope needs a deliberate decision, and manual approval cannot change recipient",async t=>{
  const f=fixture(t);
  f.config.followupAgent.holidays=["2027-01-11"];
  await f.service.tick();
  assert.deepEqual(f.writes,[]);
  f.config.followupAgent.holidays=[];
  f.row.cells.find(c=>c.columnId===Number(FIELDS.description)).value="Replacement specification.";
  f.sync();
  await f.service.tick();
  const item=f.view().items[0];
  assert.equal(item.status,"review");
  assert.equal(item.canSend,true);
  await assert.rejects(f.service.act({...choice(item,"send"),draft:item.draft.replace(recipient,"other@example.org")}),{status:409});
  assert.deepEqual(f.writes,[]);
  const draft="@john@example.org Could you please confirm the status of the drawing?";
  const approved=f.service.act({...choice(item,"send"),draft});
  await assert.rejects(f.service.act({...choice(item,"send"),draft}),{status:409});
  assert.equal((await approved).status,"sent");
  assert.deepEqual(f.posts,[draft]);
});

test("a mismatched Smartsheet account stops delivery",async t=>{
  const f=fixture(t,{account:susan});
  await f.service.tick();
  assert.ok(f.view().warning);
  assert.deepEqual(f.reads,["/2.0/users/me"]);
  assert.deepEqual(f.writes,[]);
});

test("the next reminder uses the same thread, then stops for a decision after two",async t=>{
  const f=fixture(t);
  for(let i=0;i<3;i++) {
    if (i>0) t.mock.timers.tick(7*86400000);
    f.sync();
    await f.service.tick();
  }
  assert.deepEqual(f.writes,["POST","PUT","POST","PUT"],JSON.stringify(f.view()));
  assert.equal(f.log.value,"12/28/26 & 01/11/27 & 01/18/27 - "+original);
  assert.equal(f.view().items[0].status,"review");
  assert.equal(f.view().items[0].reminders,2);
});

for (const failure of ["lost","edit","rejectCell","uncertain"]) {
  test("no duplicate after "+failure+", even after the next due date",async t=>{
    const options={[failure]:true};
    const f=fixture(t,options);
    await f.service.tick();
    assert.equal(f.posts.length,1);
    options[failure]=false;
    f.sync();
    const restarted=createFollowupAgent(f);
    await restarted.tick();
    t.mock.timers.tick(8*86400000);
    f.sync();
    await restarted.tick();
    assert.equal(f.posts.length,1);
    assert.equal(restarted.overview().items[0].status,"held");
    if (failure==="uncertain") assert.equal(f.comments.followupReceipts()[0].status,"sent");
    if (failure==="edit") assert.equal(f.log.value,"\n01/11/27 - Edited by someone else");
    await restarted.close();
  });
}

test("failed cell preflight pauses just this request and retries once the hold expires",async t=>{
  const f=fixture(t);
  f.log.formula="=1";
  await f.service.tick();
  assert.equal(f.view().warning,"");
  assert.equal(f.view().summary.held,1);
  assert.deepEqual(f.writes,[]);
  delete f.log.formula;
  await f.service.tick();
  assert.deepEqual(f.writes,[]);
  t.mock.timers.tick(1801000);
  f.sync();
  await f.service.tick();
  assert.equal(f.posts.length,1);
});

test("old one-shot and weekly senders stand down in shadow and automatic modes",async t=>{
  const f=fixture(t,{mode:"shadow"});
  const old=createFollowups(f);
  try {
    for (const mode of ["auto","shadow"]) {
      f.config.followupAgent.mode=mode;
      for (const enabled of [true,false]) {
        f.config.weeklyFollowups=enabled;
        old.start(false);
        await old.idle();
        const view=old.overview(f.store.readRows());
        assert.equal(view.weekly.mode,"off");
        assert.equal(view.sendMode,"DISABLED");
      }
    }
    assert.deepEqual([...f.reads,...f.writes],[]);
  } finally {await old.close();}
});

test("web queue rejects cross-origin, forged and stale actions and keeps summary free of messages",async t=>{
  const f=fixture(t,{mode:"shadow"});
  const server=createPanelServer({...f,jarvis:{},followupAgent:f.service});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>server.close());
  const base="http://127.0.0.1:"+server.address().port;
  const path=base+"/api/followup-agent";
  const summary=await (await fetch(path+"?summary=1")).json();
  assert.equal(summary.summary.susan,1);
  assert.ok(!JSON.stringify(summary).includes(recipient));
  const item=(await (await fetch(path)).json()).items[0];
  const post=(input,origin=base,ui="1")=>fetch(path,{method:"POST",
    headers:{Origin:origin,"X-ECN-UI":ui,"Content-Type":"application/json"},body:JSON.stringify(input)});
  const skip=choice(item,"skip");
  assert.equal((await post(skip,"https://untrusted.test")).status,403);
  assert.equal((await post(skip,base,"0")).status,403);
  assert.equal((await post({...skip,recipient})).status,400);
  assert.equal((await post({...skip,data:"a".repeat(4200)})).status,413);
  assert.equal((await post(skip)).status,200);
  assert.equal((await post(skip)).status,409);
  assert.deepEqual([...f.reads,...f.writes],[]);
});

test("daily limits share legacy counts, reserve uncertain sends and reset at midnight in New York",async t=>{
  const f=fixture(t);
  const receipts=[
    {at:"2027-01-11T04:59:59Z",status:"sent"},
    {at:"2027-01-11T05:00:00Z",status:"sent"},
    {at:monday,status:"pending"},{at:monday,status:"uncertain"},{at:monday,status:"rejected"},
  ].map((r,i)=>({...r,id:"other"+i,rowId:"other",recipientList:[recipient,recipient]}));
  const usage=dailyUsage(receipts,Date.now());
  assert.equal(usage.used,3);
  assert.equal(usage.sent,0);
  assert.equal(usage.counts.get(recipient),3);
  const real=f.comments.followupReceipts;
  f.comments.followupReceipts=()=>[...real(),...receipts];
  await f.service.tick();
  assert.equal(f.view().summary.held,1);
  assert.deepEqual(f.writes,[]);
  receipts.forEach(op=>op.recipientList=["someone@example.org"]);
  f.config.followupAgent.total=3;
  await f.service.tick();
  assert.deepEqual(f.writes,[]);
  t.mock.timers.tick(86400000);
  f.sync();
  await f.service.tick();
  assert.equal(f.posts.length,1);
});

test("a dismissed old request stays dismissed after the handover",async t=>{
  const f=fixture(t);
  f.store.hideFollowup("31",owner);
  await f.service.tick();
  assert.equal(f.view().summary.skipped,1);
  assert.deepEqual(f.reads,[]);
});

test("respects the implementation checklist's recipient, waiting date and manual completion",async t=>{
  const f=fixture(t);
  const real=f.store.getMeta, checklist={number:"20261117-01",assignments:{drawings:{owner:"someone@example.org"}}};
  f.store.getMeta=key=>key==="jarvisChecklist/v1/1000" ? checklist : real(key);
  await f.service.tick();
  assert.equal(f.view().summary.held,1);
  checklist.assignments.drawings={owner:recipient,dueDate:"2027-01-11"};
  await f.service.tick();
  assert.equal(f.view().summary.waiting,1);
  checklist.cutoffs={drawings:"2027-01-03T12:00:00Z"};
  await f.service.tick();
  assert.equal(f.view().summary.skipped,1);
  assert.deepEqual(f.reads,[]);
});

test("no reminder notices on Telegram, a simultaneous real reply is still observable",async t=>{
  const f=fixture(t);
  const task={id:"task",status:"READY",rowId:"1000"};
  const jarvis={listTasks:()=>[task],getStatus:()=>({})};
  const reminder={rowId:"1000",sourceId:"31"};
  const followups={overview:()=>({items:[reminder],audit:[{...reminder,status:"resolved"}]})};
  const feed=createNotificationFeed({...f,jarvis,followups});
  await f.service.tick();
  f.reply();
  f.sync();
  const facts=feed.collect();
  assert.ok(facts.some(x=>x.kind==="discussion"));
  assert.ok(!facts.some(x=>["followup","answered"].includes(x.kind)));
  assert.equal(feed.currentNotice({key:"followup/1000/31",rowId:"1000"}),false);
});

test("an outdated request version and a failed lease can never authorize a POST",async t=>{
  const f=fixture(t);
  const item=f.view().items[0];
  const input={...choice(item,"send"),draft:item.draft};
  f.config.operations={withLease:async(_role,_work,busy)=>busy};
  await assert.rejects(f.service.act(input),{status:409});
  f.config.operations={withLease:async(_role,work)=>work(),refresh:async()=>{},
    assertOwner:async()=>{throw new Error("lease lost");}};
  await f.service.act(input);
  assert.deepEqual(f.writes,[]);
  f.reply();
  f.sync();
  await assert.rejects(f.service.act(input),{status:409});
  assert.deepEqual(f.writes,[]);
});

test("a newly uploaded file blocks delivery even if the row timestamp did not change",async t=>{
  const f=fixture(t,{lateFile:true});
  await f.service.tick();
  assert.ok(f.reads.includes("/attachments"));
  assert.deepEqual(f.writes,[]);
});

test("disabling the permission mid-analysis prevents any cache update or further model calls",async t=>{
  const calls=[];
  let f;
  f=fixture(t,{invoke:syntheticAI(calls,()=>{f.config.followupAiAuto=false;})});
  await f.service.tick();
  assert.equal(f.view().ai.enabled,false);
  assert.equal(calls.length,1);
  assert.equal(f.store.getMeta("jarvisFollowupAI/v1/1000"),null);
  assert.deepEqual(f.writes,[]);
});

test("the model cannot route around an explicit assignment by changing the topic",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls,d=>{
    d.topic="other";
    if (d.draft) d.draft="@john@example.org Could you please share an update on the request above?";
  })});
  const real=f.store.getMeta;
  f.store.getMeta=key=>key==="jarvisChecklist/v1/1000" ?
    {number:"20261117-01",assignments:{drawings:{owner:"someone@example.org"}}} : real(key);
  await f.service.tick();
  await f.service.tick();
  assert.equal(f.view().summary.ready,0);
  assert.deepEqual(f.writes,[]);
});

test("a paraphrased log entry requires independent evidence and a unique same-day task match",async t=>{
  const calls=[];
  const text="@john@example.org Please update the drawings.";
  const log="12/28/26 - "+text;
  const f=fixture(t,{log,invoke:syntheticAI(calls,(d,_role,packet)=>{
    const record=packet.records.find(r=>r.kind==="field" && r.label==="Comment/Updates");
    d.evidence.push({id:record.id,quote:text});
  })});
  await f.service.tick();
  assert.equal(f.view().summary.ready,1,JSON.stringify(f.view()));
  await f.service.tick();
  assert.deepEqual(f.writes,["POST","PUT"]);
  assert.equal(f.log.value,"12/28/26 & 01/11/27 - "+text);
});

test("a new reply before dispatch invalidates both stages and recomputes the verdict from fresh evidence",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls,(d,role,packet)=>{
    const reply=packet.records.find(r=>r.id==="888");
    if (reply) {
      noMessage(d,"resolved");
      d.evidence.push({id:"888",quote:reply.text});
    }
  })});
  await f.service.tick();
  assert.equal(f.view().summary.ready,1);
  f.reply();
  f.sync();
  await f.service.tick();
  assert.equal(f.view().summary.ready,0);
  assert.deepEqual(f.writes,[]);
});

test("reviewer disagreement triggers a fourth independent check and leaves unresolved decisions to the coordinator",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls,(d,role)=>{
    if (["review","arbitrate"].includes(role)) {
      noMessage(d,"uncertain");
      d.reason="Two contacts claim different ownership.";
    }
  })});
  await f.service.tick();
  assert.deepEqual(calls.map(c=>c.role),["investigate","draft","review","arbitrate"]);
  assert.equal(f.view().summary.review,1);
  assert.equal(f.view().items[0].ai.stage,"disputed");
  await f.service.tick();
  assert.deepEqual(f.writes,[]);
  assert.equal(calls.length,4);
  const item=f.view().items[0];
  assert.equal(item.canSend,true);
  assert.equal((await f.service.act({...choice(item,"send"),draft:item.draft})).status,"sent");
  assert.equal(f.posts.length,1);
});

test("a fourth verification may reconcile a wording difference without asking the coordinator",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls,(d,role)=>{
    if (role==="review") d.draft="@john@example.org Could you please confirm the status of the drawing?";
  })});
  await f.service.tick();
  assert.deepEqual(calls.map(c=>c.role),["investigate","draft","review","arbitrate"]);
  assert.equal(f.view().summary.ready,1);
  await f.service.tick();
  assert.deepEqual(f.posts,[draft]);
});

test("the cached AI approval is discarded if the conversation changes during review",async t=>{
  const calls=[];
  let f;
  f=fixture(t,{invoke:syntheticAI(calls,(_,role)=>{
    if (role==="review") {f.reply(); f.sync();}
  })});
  await f.service.tick();
  assert.equal(calls.length,3);
  assert.equal(f.view().summary.ready,0);
  assert.deepEqual(f.writes,[]);
  assert.ok(!f.store.getMeta("jarvisFollowupAI/v1/1000").results.review);
});

test("a cached AI approval cannot bypass a later response, a change to the model, or a stale card",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls),lateReply:true});
  await f.service.tick();
  const item=f.view().items[0];
  f.config.followupAgent.reviewerModel="replacement";
  assert.equal(f.view().summary.analyzing,1);
  await assert.rejects(f.service.act({...choice(item,"send"),draft:item.draft}),{status:409});
  await f.service.tick();
  assert.equal(calls.length,6);
  await f.service.tick();
  assert.ok(f.reads.includes("/discussions/21"));
  assert.deepEqual(f.writes,[]);
});

test("all coordinator requests on one ECN use one packet per role, with repeats attached to the newer request",async t=>{
  const calls=[];
  const later="2026-12-30T16:00:00Z";
  const extra={id:22,parentId:1000,parentType:"ROW",comments:[{id:34,createdAt:later,
    createdBy:{email:owner},text:original}]};
  const f=fixture(t,{source:assigned,moreThreads:[extra],invoke:syntheticAI(calls,d=>{
    if (d.sourceId==="31") {
      noMessage(d,"duplicate");
      d.primaryId="34";
      d.evidence.push({id:"34",quote:original});
    }
  })});
  await f.service.tick();
  assert.equal(calls.length,3,JSON.stringify(f.view()));
  for (const call of calls) assert.deepEqual(call.packet.requests.map(r=>r.sourceId),["31","34"]);
  assert.equal(f.view().summary.skipped,1);
  assert.equal(f.view().summary.ready,1,JSON.stringify(f.view()));
  assert.equal(f.view().items.find(i=>i.sourceId==="34").ai.grouped,1);
});

test("an unsupported citation fails closed, holds budgeted retries, and can be requeued without immediate spend",async t=>{
  const calls=[];
  let broken=true;
  const f=fixture(t,{invoke:syntheticAI(calls,(d,role)=>{
    if (broken && role==="review") d.evidence[0].quote="Fabricated text not in the source";
  })});
  await f.service.tick();
  assert.equal(f.view().ai.failed,1);
  assert.equal(f.view().summary.held,1);
  await f.service.tick();
  assert.equal(calls.length,3);
  await assert.rejects(f.service.act({action:"retry-ai",draft:"arbitrary override"}),{status:400});
  broken=false;
  await f.service.act({action:"retry-ai"});
  assert.equal(calls.length,3);
  t.mock.timers.tick(241000);
  f.sync();
  await f.service.tick();
  assert.equal(f.view().summary.ready,1);
  assert.deepEqual(calls.map(c=>c.role),["investigate","draft","review","review"]);
  assert.deepEqual(f.writes,[]);
});

test("stored citations and generated recipients are revalidated on every load",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls)});
  await f.service.tick();
  f.store.shared.update("jarvisFollowupAI/v1/1000",state=>{
    state.results.review.decisions[0].recipient="not-in-the-thread@example.org";
    return state;
  });
  await f.service.tick();
  assert.equal(f.view().ai.failed,1);
  assert.deepEqual(f.writes,[]);
  assert.equal(calls.length,3);
});

test("prior manual exclusions never spend AI quota or become a suggestion",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls)});
  f.store.hideFollowup("31",owner);
  await f.service.tick();
  assert.equal(f.view().ai.total,0);
  assert.equal(f.view().summary.skipped,1);
  assert.equal(calls.length,0);
});

test("neither a later coordinator withdrawal in another thread nor an inconsistent topic can be outvoted",async t=>{
  const calls=[];
  const other={id:22,parentId:1000,parentType:"ROW",comments:[{id:34,createdAt:"2026-12-29T16:00:00Z",
    createdBy:{email:owner},text:"Please disregard my previous request."}]};
  const f=fixture(t,{moreThreads:[other],invoke:syntheticAI(calls)});
  await f.service.tick();
  await f.service.tick();
  assert.equal(f.view().summary.ready,0);
  assert.deepEqual(f.writes,[]);
});

const assigned="Sent to @john@example.org to have the drawings created.";
const draft="@john@example.org Could you please share an update on the drawings?";
function syntheticAI(calls,change=()=>{}) {
  return async({role,packet,model})=>{
    calls.push({role,packet,model});
    const decisions=packet.requests.map(r=>{
      const source=packet.records.find(c=>c.id===r.sourceId);
      const answer={sourceId:r.sourceId,outcome:"open",primaryId:"",recipient,roles:r.recipients.map(email=>({
        email,role:email===recipient ? "assignee" : "cc"})),topic:"drawings",reason:"Waiting for drawings.",
        evidence:[{id:r.sourceId,quote:source.text}],promiseDay:"",draft:role==="investigate" ? "" : draft};
      change(answer,role,packet);
      return answer;
    });
    return {decisions};
  };
}
const noMessage=(answer,outcome)=>Object.assign(answer,{outcome,draft:"",recipient:"",promiseDay:""});

test("a partial reply stays visible without a draft and is revisited on a new snapshot",async t=>{
  const calls=[],partial="I have created the drawings. The extra review is still in progress.";
  const extra={id:22,parentId:1000,parentType:"ROW",comments:[{id:34,createdAt:"2026-12-29T16:00:00Z",
    createdBy:{email:recipient},text:partial}]};
  const f=fixture(t,{source:assigned+" Please review if needed.",moreThreads:[extra],invoke:syntheticAI(calls,(d,role,packet)=>{
    const later=packet.records.find(c=>c.id==="888");
    noMessage(d,later ? "resolved" : "uncertain");
    d.roles=[{email:recipient,role:later ? "answered" : "uncertain"}];
    d.reason="Rechecked the drawing request.";
    d.evidence.push(later ? {id:later.id,quote:later.text} : {id:"34",quote:partial});
  })});
  await f.service.tick();
  const view=f.view(), item=view.items[0];
  assert.equal(view.summary.watching,1);
  assert.equal(view.summary.review,0);
  assert.deepEqual(item.ai.mentions,[recipient]);
  assert.equal(item.ai.stage,"watching");
  assert.equal(item.canSend,false);
  assert.equal(item.draft,"");
  await assert.rejects(f.service.act({...choice(item,"send"),draft}),{status:409});
  await f.service.act(choice(item,"snooze"));
  assert.equal(f.view().summary.waiting,1);
  await f.service.act(choice(f.view().items[0],"restore"));
  assert.equal(f.view().summary.watching,1);
  await f.service.tick();
  assert.equal(calls.length,3);
  f.reply();
  f.sync();
  assert.equal(f.view().summary.analyzing,1);
  await f.service.tick();
  assert.equal(f.view().summary.resolved,1);
  assert.equal(calls.length,5);
  assert.deepEqual(f.writes,[]);
});

test("watching has a fixed deadline even if the agent restarts or gets another snapshot",async t=>{
  const calls=[],reply="I started the drawings. Checking the remaining details.";
  const thread={id:22,parentId:1000,parentType:"ROW",comments:[{id:34,createdAt:"2026-12-29T16:00:00Z",
    createdBy:{email:recipient},text:reply}]};
  const f=fixture(t,{source:assigned,moreThreads:[thread],invoke:syntheticAI(calls,d=>{
    noMessage(d,"uncertain");
    d.evidence.push({id:"34",quote:reply});
  })});
  await f.service.tick();
  const original=f.view().items[0];
  assert.equal(original.status,"watching");
  assert.equal(original.due,"2027-01-18T15:00:00.000Z");
  t.mock.timers.tick(86400000);
  f.sync();
  const restarted=createFollowupAgent(f);
  await restarted.tick();
  assert.equal(restarted.overview().items[0].due,original.due);
  t.mock.timers.tick(6*86400000);
  f.sync();
  await restarted.tick();
  const after=restarted.overview().items[0];
  assert.equal(after.status,"review");
  assert.equal(after.draft,"");
  assert.equal(after.canSend,false);
  await restarted.tick();
  assert.equal(restarted.overview().summary.review,1);
  assert.equal(calls.length,3);
  assert.deepEqual(f.writes,[]);
  await restarted.close();
});

for (const outcome of ["management","uncertain"]) {
  test("a decision without a substantive answer stays visible to the coordinator: "+outcome,async t=>{
    const calls=[];
    const f=fixture(t,{invoke:syntheticAI(calls,d=>{ noMessage(d,outcome); })});
    await f.service.tick();
    assert.equal(f.view().summary.review,1);
    assert.equal(f.view().summary.watching,0);
    assert.deepEqual(f.writes,[]);
  });
}

function isolatedFixture(t,change) {
  const calls=[];
  const extra={id:22,parentId:1000,parentType:"ROW",comments:[
    {id:34,createdAt:"2026-12-29T16:00:00Z",createdBy:{email:owner},text:original}]};
  const response={id:23,parentId:1000,parentType:"ROW",comments:[
    {id:35,createdAt:"2026-12-30T16:00:00Z",createdBy:{email:recipient},text:"The drawing was updated."}]};
  const f=fixture(t,{source:assigned,mode:"shadow",moreThreads:[extra,response],invoke:syntheticAI(calls,(d,role,packet)=>{
    noMessage(d,"resolved");
    d.roles=[{email:recipient,role:"answered"}];
    d.evidence.push({id:"35",quote:"The drawing was updated."});
    if (d.sourceId==="31" && !packet.originalRequestIds) {
      noMessage(d,"uncertain");
      d.reason="Unverified evidence. An independent check is required.";
      d.topic="other";
      d.roles=[];
      d.evidence.length=1;
    }
    change?.(d,role,packet);
  })});
  return {...f,calls};
}

test("isolated validation failures get a bounded focused review with all records and shared limits",async t=>{
  const f=isolatedFixture(t);
  f.config.jarvisDailyLimit=4;
  await f.service.tick();
  assert.equal(f.calls.length,3);
  assert.equal(f.view().summary.resolved,1);
  assert.equal(f.view().summary.analyzing,1);
  assert.equal(f.view().ai.rechecking,1);
  assert.equal(f.view().summary.review,0);
  const saved=f.store.getMeta("jarvisFollowupAI/v1/1000").results;
  await f.service.tick();
  assert.equal(f.calls.length,4);
  assert.deepEqual(f.calls[3].packet.originalRequestIds,["31","34"]);
  assert.deepEqual(f.calls[3].packet.requests.map(r=>r.sourceId),["31"]);
  assert.deepEqual(f.calls[3].packet.records,f.calls[0].packet.records);
  assert.equal(f.view().ai.used,4);
  assert.equal(f.view().summary.resolved,1);
  f.config.jarvisDailyLimit=5;
  const restarted=createFollowupAgent(f);
  await restarted.tick();
  assert.equal(f.calls.length,5);
  assert.equal(restarted.overview().summary.resolved,2);
  assert.equal(f.view().ai.processed,1);
  assert.equal(f.view().ai.rechecking,0);
  assert.deepEqual(f.store.getMeta("jarvisFollowupAI/v1/1000").results.review,saved.review);
  await restarted.close();
  await f.service.tick();
  assert.equal(f.calls.length,5);
  assert.deepEqual(f.writes,[]);
});

test("a malformed retry cannot erase an independent original result",async t=>{
  const f=isolatedFixture(t);
  await f.service.tick();
  await f.service.tick();
  f.store.shared.update("jarvisFollowupAI/v1/1000",v=>{
    v.results.recheck.results.review.decisions[0].evidence[0][1]=-1;
    return v;
  });
  assert.equal(f.view().ai.failed,1);
  assert.equal(f.view().summary.resolved,1);
  assert.equal(f.view().summary.held,1);
  await f.service.act({action:"retry-ai"});
  assert.equal(f.view().summary.resolved,1);
  assert.equal(f.view().summary.analyzing,1);
  assert.equal(f.calls.length,5);
  assert.deepEqual(f.writes,[]);
});

test("a second isolated failure does not recursively spend the allowance",async t=>{
  const f=isolatedFixture(t,(d,role,packet)=>{
    if (!packet.originalRequestIds) return;
    noMessage(d,"uncertain");
    d.reason="Unverified evidence. An independent check is required.";
    d.roles=[];
    d.topic="other";
    d.evidence.length=1;
  });
  for (let n=0;n<5;n++) await f.service.tick();
  assert.equal(f.calls.length,6);
  assert.equal(f.view().ai.rechecking,0);
  assert.equal(f.view().summary.ready,0);
  assert.deepEqual(f.writes,[]);
});

test("a narrow retry may not override earlier completion or authorize a manual fallback",async t=>{
  const f=isolatedFixture(t,(d,role,packet)=>{
    if (d.sourceId!=="31") return;
    if (packet.originalRequestIds) {
      d.outcome="open";
      d.recipient=recipient;
      d.roles=[{email:recipient,role:"assignee"}];
      d.evidence.length=1;
      d.draft=role==="investigate" ? "" : draft;
    } else if (role==="investigate") {
      d.outcome="resolved";
      d.roles=[{email:recipient,role:"answered"}];
      d.evidence.push({id:"35",quote:"The drawing was updated."});
    }
  });
  await f.service.tick();
  await f.service.tick();
  const item=f.view().items.find(i=>i.sourceId==="31");
  assert.equal(item.status,"review");
  assert.equal(item.draft,"");
  assert.equal(f.view().summary.ready,0);
  assert.equal(f.view().summary.resolved,1);
  assert.deepEqual(f.writes,[]);
});

test("a partial customer delivery report requires a decision, not an automatic reminder",async t=>{
  const calls=[],answer="The message was sent to 3 of 4 recipients.";
  const f=fixture(t,{source:"@"+recipient+" Please send the customer notification.",invoke:syntheticAI(calls,d=>{
    noMessage(d,"uncertain");
    d.topic="customerNotification";
    d.evidence.push({id:"888",quote:answer});
  })});
  f.thread.comments.push({id:888,text:answer,createdAt:"2026-12-29T16:00:00Z",createdBy:{email:recipient}});
  f.sync();
  await f.service.tick();
  const item=f.view().items[0];
  assert.equal(item.status,"review");
  assert.equal(item.draft,"");
  assert.equal(item.canSend,false);
  assert.equal(f.view().summary.watching,0);
  assert.deepEqual(f.writes,[]);
});

test("AI reviews a handover in shadow once and reuses evidence across restart, polling and mode changes",async t=>{
  const calls=[];
  const f=fixture(t,{mode:"shadow",source:assigned,invoke:syntheticAI(calls)});
  f.config.followupAgent.reviewerModel="second-model";
  assert.equal(f.view().summary.analyzing,1);
  assert.equal(f.view().summary.review,0);
  assert.deepEqual(calls,[]);
  await f.service.tick();
  assert.deepEqual(calls.map(c=>c.role),["investigate","draft","review"],JSON.stringify(f.view()));
  assert.equal(calls.at(-1).model,"second-model");
  const report=f.view();
  assert.equal(report.summary.ready,1,JSON.stringify(report));
  assert.equal(report.ai.processed,1);
  assert.equal(report.ai.used,3);
  assert.equal(report.items[0].canSend,false);
  assert.equal(report.items[0].recipient,recipient);
  assert.equal(report.items[0].ai.evidence[0].text,assigned);
  assert.equal(report.items[0].proof,undefined);
  assert.ok(!JSON.stringify(f.store.getMeta("jarvisFollowupAI/v1/1000")).includes(assigned));
  assert.deepEqual([...f.writes,...f.reads],[]);
  f.sync();
  await f.service.tick();
  assert.equal(calls.length,3);
  await f.service.close();
  f.config.followupAgent.mode="auto";
  const restarted=createFollowupAgent(f);
  await restarted.tick();
  assert.equal(calls.length,3);
  assert.deepEqual(f.posts,[draft],JSON.stringify(restarted.overview()));
  assert.equal(f.log.value,"12/28/26 & 01/11/27 - "+assigned);
  await restarted.close();
});

test("only the verified assignee receives the POST even if Susan was copied, multiline log is preserved",async t=>{
  const calls=[];
  const source=original+"\nCC: @"+susan;
  const f=fixture(t,{author:owner,source,invoke:syntheticAI(calls),log:"12/01/26 - Unrelated note."});
  await f.service.tick();
  assert.equal(f.view().summary.ready,1,JSON.stringify(f.view()));
  assert.deepEqual(f.writes,[]);
  f.sync();
  await f.service.tick();
  assert.deepEqual(f.posts,[draft],JSON.stringify(f.view()));
  assert.equal(f.log.value,"12/01/26 - Unrelated note.\n12/28/26 & 01/11/27 - "+source.replace("\n"," "));
  assert.deepEqual(f.comments.followupReceipts()[0].recipientList,[recipient]);
});

test("a later answer in another thread resolves a handover without drafting or writing",async t=>{
  const calls=[],answer="The drawings have been updated.";
  const extra={id:22,parentId:1000,parentType:"ROW",comments:[{id:34,createdAt:"2026-12-29T16:00:00Z",
    createdBy:{email:recipient},text:answer}]};
  const f=fixture(t,{source:assigned,moreThreads:[extra],invoke:syntheticAI(calls,d=>{
    noMessage(d,"resolved");
    d.roles=[{email:recipient,role:"answered"}];
    d.evidence.push({id:"34",quote:answer});
    d.reason="The designer confirmed the update.";
  })});
  await f.service.tick();
  assert.deepEqual(calls.map(c=>c.role),["investigate","review"]);
  assert.equal(f.view().summary.resolved,1,JSON.stringify(f.view()));
  await f.service.tick();
  assert.equal(f.view().items[0].ai.evidence[1].text,answer);
  assert.deepEqual([...f.reads,...f.writes],[]);
});

test("shared allowance pauses after a stage and resumes exactly where the review stopped",async t=>{
  const calls=[];
  const f=fixture(t,{mode:"shadow",invoke:syntheticAI(calls)});
  f.config.jarvisDailyLimit=1;
  await f.service.tick();
  assert.deepEqual(calls.map(c=>c.role),["investigate"]);
  assert.equal(f.view().summary.analyzing,1);
  assert.ok(f.view().ai.message);
  assert.equal(f.view().items[0].draft,"");
  await f.service.tick();
  assert.equal(calls.length,1);
  f.config.jarvisDailyLimit=10;
  f.config.jarvisMonthlyLimit=2;
  const restarted=createFollowupAgent(f);
  await restarted.tick();
  assert.equal(calls.length,2);
  f.config.jarvisMonthlyLimit=5;
  await restarted.tick();
  assert.deepEqual(calls.map(c=>c.role),["investigate","draft","review"]);
  assert.equal(restarted.overview().ai.processed,1);
  await restarted.close();
});

test("no fallback send when the communication policy, key or shared allowance is unavailable",async t=>{
  const calls=[];
  const f=fixture(t,{invoke:syntheticAI(calls)});
  f.config.followupAiAuto=false;
  await f.service.tick();
  assert.equal(f.view().ai.enabled,false);
  assert.equal(f.view().summary.held,1);
  f.config.followupAiAuto=true;
  f.config.openaiKey="";
  await f.service.tick();
  f.config.openaiKey="fake";
  f.config.jarvisMonthlyLimit=0;
  await f.service.tick();
  assert.equal(f.view().ai.used,0);
  assert.deepEqual([...calls,...f.writes],[]);
});

test("requests become due without a row edit, across office hours and a holiday",async t=>{
  const f=fixture(t,{now:"2027-01-01T20:00:00Z"});
  await f.service.tick();
  assert.equal(f.view().summary.waiting,1);
  f.config.followupAgent.holidays=["2027-01-04"];
  t.mock.timers.tick(3*86400000);
  f.sync();
  await f.service.tick();
  assert.deepEqual(f.reads,[]);
  t.mock.timers.tick(86400000);
  f.sync();
  await f.service.tick();
  assert.equal(f.posts.length,1);
});

test("a late disabling of actions in Control cancels preflight before the write",async t=>{
  const f=fixture(t);
  f.config.operations={refresh:async()=>{f.config.jarvisActionsEnabled=false;},assertOwner:async()=>{}};
  await f.service.tick();
  assert.ok(f.reads.includes("/attachments"));
  assert.deepEqual(f.writes,[]);
});
