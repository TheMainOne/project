import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";
import { openStore } from "../src/store.js";
import { createProactive, PROACTIVE_KEY } from "../src/proactive/service.js";
import { createApprovalMonitor } from "../src/approval-monitor/service.js";
import { createFollowups } from "../src/followups.js";
import { buildHistory } from "../src/ai/followup-analysis.js";
import { createProjection } from "../src/operations/projection.js";

const owner="owner@example.test", reviewer="engineer@example.test";
const date=day=>"2026-12-"+String(day).padStart(2,"0")+"T17:00:00Z";
const comment=(text,email=owner,day=9)=>({id:String(400+day),createdAt:date(day),text,author:{email}});
const file=(day=10)=>({id:"11",name:"drawing @unsafe@example.test.pdf",parentId:"1000",parentType:"ROW",createdAt:date(day)});
const act=(item,action,extra)=>({id:item.id,basis:item.basis,action,...extra});
const english=fn=>withLanguage("en",fn);
const check=status=>e=>e.status===status && e.code==="PROACTIVE";

function createFixture(t,{shared=false}={}) {
  t.mock.timers.enable({apis:["Date"],now:Date.parse(date(11))});
  const sheet={...normalizedSheet(),commentsLoaded:true,attachmentsLoaded:true};
  const row=sheet.rows[0],status={state:"watching"};
  row.discussions=[];
  row.attachments=[];
  row.status="Sent for Approvals";
  row.fields.push({columnId:"101",title:"Comment/Updates",value:"12/03/26 - Sent for approvals."});
  const [,eng,qa]=row.approvals;
  Object.assign(eng,{contacts:[{name:"Alex",email:reviewer}],status:"Submitted"});
  Object.assign(qa,{contacts:[{email:"qa@example.test"}],status:"Approved"});
  const commits=[];
  function client() {
    let index=0;
    const db=shared && createProjection("main",chunk=>{
      assert.equal(index,commits.length);
      commits.push(chunk);
      index++;
    });
    const refresh=()=>{while(index<commits.length) db.apply(commits[index++],false);};
    refresh();
    const operations=db ? {database:()=>db.database,refresh} : undefined;
    const store=openStore(":memory:",SHEET_ID,{operations,jarvisEnabled:true,approvalMonitorEnabled:true});
    const config={sheetId:SHEET_ID,token:"synthetic",jarvisEnabled:true,jarvisProactiveEnabled:true,
      jarvisApprovalMonitorEnabled:true,jarvisApprovalRemindersEnabled:true,followupDays:1,followupEmail:owner};
    const monitor={status:()=>status};
    const comments={approvalReminders:()=>[],followupIds:()=>new Set(),get:()=>null,
      submit:()=>assert.fail("no messages"),verify:()=>assert.fail("no verification")};
    const approvalMonitor=createApprovalMonitor({config,store,monitor,comments,approvals:{getAttempt:()=>null}});
    const followups=createFollowups({config,store,comments,classify:()=>assert.fail("no external analysis")});
    const assistant=createProactive({config,store,monitor,approvalMonitor,followups,
      jarvis:{listTasks:()=>assert.fail("no action reconciliation")}});
    t.after(async()=>{await followups.close();store.close();if (db) db.dispose();});
    const view=()=>english(assistant.overview);
    const first=()=>view().items[0];
    return {store,config,assistant,approvalMonitor,view,first,refresh,save:()=>store.saveSheet(sheet,store.beginRun())};
  }
  const main=client();
  main.save();
  return {...main,client,commits,sheet,row,status,eng,qa};
}

test("proactive correlates delayed approval, approved departments and new file without forwarding untrusted text",t=>{
  const f=createFixture(t);
  f.row.discussions=[{id:"12",comments:[comment("Please provide the new drawing to @unsafe@example.test.")]}];
  f.row.attachments=[file()];
  f.save();
  const monitor=f.approvalMonitor.overview().items.find(i=>i.status==="pending");
  const item=f.first();
  assert.equal(item.kind,"approval");
  assert.equal(item.priority,"high");
  assert.equal(item.reminderBasis,monitor.basis);
  assert.match(item.url,/^\/jarvis\/approval-monitor\?row=1000&department=Engineering$/);
  assert.match(item.reason,/6 business days/);
  assert.match(item.draft,/@engineer@example.test/);
  assert.match(item.draft,/file was added/i);
  assert.doesNotMatch(item.draft,/unsafe|\.pdf|satisfies|verified/i);
  assert.ok(item.evidence.some(i=>i.detail==="Quality"));
  assert.ok(item.evidence.some(i=>i.detail.includes(file().name)));
  const ru=f.assistant.overview().items[0];
  assert.match(ru.title,/согласование/);
  assert.equal(ru.id,item.id);
  assert.equal(ru.basis,item.basis);
  assert.deepEqual(f.assistant.summary(),{active:1,urgent:1,snoozed:0,dismissed:0});
  assert.equal(f.assistant.preview().first.id,item.id);
  assert.equal(f.store.shared.get(PROACTIVE_KEY),null);
});

test("the assistant never bypasses blocked reminders, even after a file was attached",t=>{
  const f=createFixture(t);
  f.row.discussions=[{id:"12",comments:[comment("Please provide an updated drawing before I can approve.",reviewer)]}];
  f.row.attachments=[file()];
  f.save();
  const blocked=f.first();
  assert.match(blocked.blocked,/issue|clarification/);
  assert.equal(blocked.draft,"");
  assert.equal(blocked.reminderBasis,"");
  assert.ok(blocked.evidence.some(i=>i.detail.includes(file().name)));
  f.row.attachments=[file(8)];f.save();
  assert.ok(!f.first().evidence.some(i=>i.detail.includes(file().name)));
  f.row.discussions=[];f.save();
  f.config.jarvisApprovalRemindersEnabled=false;
  assert.equal(f.first().draft,"");
  f.config.jarvisApprovalMonitorEnabled=false;
  assert.equal(f.assistant.preview().first,null);
});

test("incoming files do not imply a request for an irrelevant, expired or negated note",t=>{
  const f=createFixture(t);
  f.row.attachments=[file()];
  for (const entry of [
    comment("I approve the drawing."),
    comment("Please review the attached drawing."),
    comment("We no longer need the drawing."),
    comment("Please send the drawing for ECN 20261001-04."),
    comment("Please upload a drawing.",owner,2),
    comment("Please upload a drawing.",owner,11),
    {...comment("Please upload a drawing."),modifiedAt:date(11)},
  ]) {
    f.row.discussions=[{id:"12",comments:[entry]}];
    f.save();
    assert.doesNotMatch(f.first().draft,/file was added/i);
  }
  f.row.discussions=[{id:"12",comments:[comment("Hi @"+reviewer+", please approve this ECN.",owner,10)]}];
  f.save();
  assert.equal(f.assistant.summary().active,0);
});

test("shared dismissal, snooze and restore survive refresh and refuse stale decisions",t=>{
  const f=createFixture(t,{shared:true});
  const other=f.client(),initial=f.first(),count=f.commits.length;
  assert.deepEqual(initial,other.first());
  assert.equal(f.commits.length,count);
  const sleep=act(initial,"snooze",{hours:4});
  const deferred=f.assistant.act(sleep).items[0];
  assert.equal(deferred.state,"snoozed");
  assert.equal(Date.parse(deferred.until)-Date.now(),4*3600000);
  other.refresh();
  assert.throws(()=>other.assistant.act(sleep),check(409));
  assert.equal(other.assistant.preview().first,null);
  t.mock.timers.tick(4*3600000);
  f.save();
  assert.equal(f.first().state,"active");
  assert.throws(()=>f.assistant.act(act(deferred,"restore")),check(409));
  const saved=f.assistant.act(act(f.first(),"dismiss")).items[0];
  assert.equal(saved.state,"dismissed");
  assert.doesNotMatch(JSON.stringify(f.store.shared.get(PROACTIVE_KEY)),/engineer|review|20261117|Quality|drawing/i);
  other.refresh();
  assert.equal(other.first().state,"dismissed");
  assert.equal(other.assistant.act(act(saved,"restore")).summary.active,1);
  f.refresh();
  assert.equal(f.first().state,"active");
  assert.notEqual(f.first().basis,initial.basis);
});

test("reopening depends on evidence and escalation, not sync time or display language",t=>{
  const f=createFixture(t);
  f.row.discussions=[{id:"12",comments:[comment("Нужен обновлённый чертёж.")]}];f.save();
  const dismissed=f.assistant.act(act(f.first(),"dismiss")).items[0];
  t.mock.timers.setTime(Date.parse(date(14)));
  f.row.modifiedAt=date(14);f.save();
  assert.equal(f.first().state,"dismissed");
  f.row.attachments=[file(13)];f.save();
  assert.equal(f.first().state,"active");
  assert.throws(()=>f.assistant.act(act(dismissed,"restore")),check(409));
  f.assistant.act(act(f.first(),"dismiss"));
  t.mock.timers.setTime(Date.parse(date(17)));f.save();
  assert.equal(f.first().state,"active");
  const active=f.first();
  f.eng.status="Approved";f.save();
  assert.throws(()=>f.assistant.act(act(active,"dismiss")),check(409));
  assert.match(f.first().title,/All approved/);
  f.row.status="Complete and Closed";f.save();
  assert.equal(f.assistant.preview().first,null);
});

test("detects direct questions, exact recipients and incoming replies once per thread",t=>{
  const f=createFixture(t);
  f.row.status="Approved";
  f.eng.status="Approved";
  f.row.discussions=[
    {id:"1",comments:[comment("@"+owner+" can you confirm?",reviewer,7),comment("Yes",owner,8)]},
    {id:"2",comments:[comment("@"+owner+".other please send the print.",reviewer)]},
    {id:"3",comments:[comment("@"+owner+" could you review ECN 20261201-05?",reviewer)]},
    {id:"4",comments:[comment("@"+owner+" please confirm dimensions.",reviewer)]},
    {id:"5",comments:[comment("Please check the tolerance.",owner,5),comment("I found the data.",reviewer,8)]}
  ];
  f.save();
  const replies=f.view().items.filter(i=>i.kind==="reply");
  assert.equal(replies.length,2);
  assert.ok(!f.view().items.some(i=>i.kind==="closure"));
  assert.match(replies[0].title,/question/);
  assert.equal(replies[0].priority,"high");
  assert.match(replies[1].title,/reply/);
  assert.equal(replies[1].url,"/?row=1000");
  f.row.discussions[3].comments.push(comment("Confirmed.",owner,10));f.save();
  assert.equal(f.view().items.filter(i=>i.kind==="reply").length,1);
  assert.ok(f.view().items.some(i=>i.kind==="closure"));
  f.config.followupEmail="";
  assert.ok(!f.view().items.some(i=>i.kind==="reply"));
});

test("an open follow-up suppresses closure, and verified resolution restores a review-only check",t=>{
  const f=createFixture(t);
  f.row.status="Approved";f.eng.status="Approved";
  const source=comment("Please check the drawing.");
  f.row.discussions=[{id:"12",comments:[source]}];
  f.save();
  const history=buildHistory(f.row,f.config);
  f.store.saveFollowupAnalysis(f.row.id,owner,history.basis,[{status:"open",since:Date.parse(source.createdAt),
    sourceId:source.id,discussionId:"12",original:source.text,recipients:[reviewer],question:"Could you check the drawing?"}]);
  assert.equal(f.first().kind,"followup");
  assert.equal(f.first().url,"/followups?row=1000");
  assert.equal(f.view().items.length,1);
  f.store.saveFollowupAnalysis(f.row.id,owner,history.basis,[]);
  assert.equal(f.first().kind,"closure");
  assert.match(f.first().suggestion,/SAP/);
  assert.equal(f.first().draft,"");
});

test("task backlog, intake attachment and workflow checks open the relevant local views",t=>{
  const f=createFixture(t);
  f.eng.status="Declined";f.save();
  assert.match(f.first().title,/declined/);
  f.row.status="Initial Review";f.row.description="Using the attached print please create a CSD.";f.save();
  assert.match(f.first().title,/attachments/);
  f.row.attachments=[file()];f.save();
  assert.equal(f.first().url,"/approvals?row=1000");
  f.store.tasks.materialize();
  const task=f.store.tasks.claim();
  f.store.tasks.finish(task.id,task.claimToken,{status:"FAILED",reason:"Retryable error."});
  const issue=f.first();
  assert.equal(issue.kind,"task");
  assert.equal(issue.url,"/jarvis?task="+task.id);
  assert.equal(issue.evidence.at(-1).detail,"Retryable error.");
  f.store.tasks.retry(task.id,task.sourceVersion);
  f.store.tasks.setDeadline(task.id,task.sourceVersion,null,"2026-12-09");
  assert.equal(f.first().priority,"high");
  assert.match(f.first().title,/overdue/);
});

test("a stale, partial or paused snapshot disallows drafts and the off switch blocks all actions",t=>{
  const f=createFixture(t);
  const original=f.first();
  f.store.setPaused(true);
  assert.ok(f.view().warning);
  assert.equal(f.first().draft,"");
  assert.throws(()=>f.assistant.act(act(original,"dismiss")),check(409));
  f.store.setPaused(false);
  t.mock.timers.tick(3600000);
  assert.equal(f.first().draft,"");
  f.sheet.attachmentsLoaded=false;f.save();
  assert.match(f.view().warning,/sync/);
  assert.equal(f.first().reminderBasis,"");
  f.config.jarvisProactiveEnabled=false;
  assert.equal(f.assistant.summary().active,0);
  assert.throws(()=>f.assistant.act(act(original,"dismiss")),check(403));
  assert.throws(()=>f.assistant.overview(),check(403));
});

test("proactive actions accept only an existing alert, strict shape and supported durations",t=>{
  const f=createFixture(t);
  const item=f.first();
  for (const bad of [null,[],{},act(item,"dismiss",{hours:4}),act(item,"snooze"),act(item,"snooze",{hours:"24"}),
    act(item,"snooze",{hours:1}),act(item,"confirm"),act(item,"send"),act(item,"dismiss",{id:"__proto__"})])
    assert.throws(()=>f.assistant.act(bad),check(400));
  assert.throws(()=>f.assistant.act(act(item,"restore")),check(409));
  assert.throws(()=>f.assistant.act(act(item,"dismiss",{id:"0".repeat(64)})),check(409));
  assert.equal(f.store.shared.get(PROACTIVE_KEY),null);
});
