import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { createArchiveService } from "../src/archive/service.js";
import { chatFacts } from "../src/chat/facts.js";
import { withLanguage } from "../src/i18n.js";

const row={id:"101",ecnNumber:"20261209-03",priority:"Urgent",status:"Initial Review",description:"Create a drawing",
  itemNumber:"09873, 1008051",itemDescription:"Glass flask",createdAt:"2026-12-09T16:00:00Z",approvals:[],
  discussions:[{comments:[
    {author:{name:"Alice"},text:"Need a drawing",createdAt:"2026-12-09T16:00:00Z"},
    {author:{name:"Bob"},text:"Print supplied",createdAt:"2026-12-11T16:00:00Z"},
  ]}],attachments:[{name:"print.pdf",url:"https://invalid.example/temp?key=secret"}]};
const waiting={...row,id:"102",ecnNumber:"20261210-01",priority:"Standard",status:"Sent for Approvals",itemNumber:"10080512",discussions:[]};
const approved={...waiting,id:"103",ecnNumber:"20261210-02",status:"Approved"};
const store={readRows:()=>[row,waiting,approved],getMeta:()=>true};
const now=()=>new Date("2026-12-15T16:00:00Z");
const ask=(query,services={},lang="en")=>withLanguage(lang,()=>chatFacts({store,now,...services},query));
const forbidden=()=>assert.fail("read-only request tried to perform a write");

test("current ECNs, tasks, priorities and closure candidates are distinct",async()=>{
  const jarvis={listTasks:()=>[{rowId:row.id,status:"STALE"},{rowId:waiting.id,status:"BLOCKED",needsConfirmation:true}]};
  const summary=await ask({intent:"summary"},{jarvis});
  assert.match(summary.answer,/Active ECNs · 3/);
  assert.match(summary.answer,/Blocked or failed tasks 1/);
  for (const intent of ["urgent","initial"]) {
    const list=await ask({intent});
    assert.equal(list.rowId,row.id);
    assert.deepEqual(list.sources.map(s=>s.url),["/?row=101"]);
  }
  const cases=[approved,waiting,{...approved,id:"104",ecnNumber:"20261210-03",status:"Approved - Awaiting Further Action"},
    {...approved,id:"105",ecnNumber:"20261210-04",approvals:[{status:"Submitted",department:"Quality"}]}];
  const closure=await ask({intent:"closure"},{store:{readRows:()=>cases}});
  assert.equal(closure.rowId,approved.id);
  assert.match(closure.notice,/Check implementation/);
  assert.ok(!closure.answer.includes("20261210-04"));
});

test("scoped closure explains outstanding decisions, stale statuses and terminal requests",async()=>{
  const rowId=waiting.id;
  const inspect=(status,approvals=[])=>ask({intent:"closure",rowId},{approvalMonitor:{},store:{
    readRows:()=>[{...waiting,status,approvals}]}});
  const pending=await inspect("Sent for Approvals",[{department:"Quality",status:"Submitted"}]);
  assert.match(pending.answer,/Quality · Submitted/);
  assert.ok(pending.sources.some(s=>s.url==="/jarvis/approval-monitor?row=102"));
  assert.match((await inspect("Sent for Approvals",[{department:"Quality",status:"Approved"}])).answer,/has not updated/);
  assert.match((await inspect("Approved - Awaiting Further Action")).answer,/Further action/);
  assert.match((await inspect("Customer Notification - To be sent")).answer,/customer notification/);
  assert.match((await inspect("Complete and Closed")).answer,/no longer active/);
  assert.match((await inspect("Approved")).notice,/candidates only/);
});

test("approval filters include the exact business day boundary and never bypass reminder restrictions",async()=>{
  const item={rowId:"102",department:"Engineering",status:"pending",days:5,sinceSource:"observed",level:1,
    name:"Eng One",draft:"Hi @eng@example.test",basis:"secret",operationId:"secret"};
  const items=[item,{...item,department:"Quality",days:7,blocked:"Already sent"},
    {...item,department:"Finance",days:2,level:0,draft:""},{...item,department:"Operations",days:null,level:0,draft:""},
    {...item,department:"Pricing",status:"approved"}];
  const approvalMonitor={overview:()=>({items,remindersEnabled:true}),confirm:forbidden,verify:forbidden};
  const report=await ask({intent:"pending",department:"engineering",minDays:5},{approvalMonitor});
  assert.match(report.answer,/at least 5 business days/);
  assert.doesNotMatch(report.answer,/Quality/);
  assert.equal(report.rowId,"102");
  assert.ok(!report.drafts);
  const drafts=await ask({intent:"reminders",overdue:true},{approvalMonitor});
  assert.equal(drafts.drafts.length,1);
  assert.equal(drafts.drafts[0].text,item.draft);
  assert.equal(drafts.drafts[0].url,"/jarvis/approval-monitor?row=102&department=Engineering");
  assert.doesNotMatch(JSON.stringify(drafts),/secret|Pricing|Finance|Operations/);
  assert.match(drafts.answer,/Already sent/);
  const noSend=await ask({intent:"reminders",minDays:5},{approvalMonitor:{overview:()=>({items,remindersEnabled:false})}});
  assert.equal(noSend.drafts,undefined);
  assert.doesNotMatch(JSON.stringify(noSend),/@eng/);
  assert.match((await ask({intent:"pending"},{},"ru")).answer,/отключён/);
});

test("single-row facts refuse ambiguous IDs and show only current, attributable recommendations",async()=>{
  const approvals={openDetail:forbidden,generate:forbidden,confirm:forbidden,detail:id=>{
    assert.equal(id,"101");
    return {plan:{choices:[{department:"Engineering",reason:"CSD request",source:"Guide 7"},
      {department:"Quality",reason:"Inspection",source:"Guide 8"}]}};
  }};
  const query={intent:"why",ecn:row.ecnNumber,department:"Engineering"};
  const suggestion=await ask(query,{approvals});
  assert.match(suggestion.answer,/CSD request · Guide 7/);
  assert.doesNotMatch(suggestion.answer,/Quality/);
  const beforeDispatch=await ask({...query,intent:"pending"},{approvals});
  assert.match(beforeDispatch.answer,/CSD request · Guide 7/);
  assert.match(beforeDispatch.notice,/suggestion before dispatch/);
  assert.match((await ask({...query,intent:"pending",overdue:true},{approvals})).answer,/disabled/);
  const memory={status:"case",record:{contacts:[{department:"Engineering",email:"eng@example.test"}],reason:"Manual review"}};
  const manual=await ask(query,{approvals:{detail:()=>({memory})}});
  assert.match(manual.answer,/Manual review/);
  assert.match(manual.answer,/eng@example.test/);
  const duplicate=await ask(query,{store:{readRows:()=>[row,{...row,id:"999"}]},approvals});
  assert.match(duplicate.answer,/ambiguous/);
  assert.equal(duplicate.rowId,undefined);
  assert.match((await ask({intent:"row",rowId:"102",ecn:row.ecnNumber})).answer,/not found/);
  assert.match((await ask({intent:"row",rowId:"101"})).answer,/Create a drawing/);
});

test("material history reads only saved current archive cases, matches exact item codes and respects date boundaries",async t=>{
  const db=new DatabaseSync(":memory:");
  const archive=createArchiveService({knowledgeSource:{official:()=>({version:"current"})}},
    {snapshot:forbidden,version:forbidden},db);
  t.after(()=>archive.close());
  const insert=db.prepare("INSERT INTO archive_cases VALUES (?, 'hash','current',1,?,?)");
  const add=(id,completed,itemNumber,state="draft")=>insert.run(id,state,JSON.stringify({row:{
    number:"20261102-"+id,site:"0001",description:"Retired",itemNumber,completed}}));
  add("11","2026-12-09","1008051");
  add("12","2026-12-08","1008051");
  add("13","2026-12-10","1008051","stale");
  add("14","2026-12-10","1008051-B");
  const query={intent:"material",material:"1008051",daysBack:7};
  const answer=await ask(query,{archive});
  assert.match(answer.answer,/Matching ECNs · 2/);
  assert.match(answer.answer,/20261102-11/);
  assert.match(answer.answer,/20261209-03/);
  assert.doesNotMatch(answer.answer,/20261102-1[234]|20261210/);
  assert.equal(answer.rowId,undefined);
  assert.ok(answer.sources.some(s=>s.url==="/jarvis/archive?q=20261102-11"));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM archive_runs").get().n,0);
  const offline=await ask(query);
  assert.equal(offline.rowId,row.id);
  assert.match(offline.notice,/Archive unavailable/);
});

test("only read-only follow-up and SAP APIs are used, and outdated SAP steps are never shown",async()=>{
  const followups={act:forbidden,start:forbidden,overview:()=>({items:[{rowId:row.id,topics:[{subject:"New print"}]}],waiting:[{}]})};
  const report=await ask({intent:"followups"},{followups});
  assert.match(report.answer,/New print/);
  assert.match(report.notice,/awaiting review/);
  const query={intent:"sap",rowId:row.id},latest={status:"SOURCE_CHECKED",plan:{steps:[{instruction:"Check materials"}]}};
  const sap={analyze:forbidden,start:forbidden,status:()=>({latest})};
  assert.match((await ask(query,{sap})).answer,/Check materials/);
  sap.status=()=>({latest,stale:true});
  assert.doesNotMatch((await ask(query,{sap})).answer,/Check materials/);
  assert.match((await ask(query)).answer,/disabled/);
});

test("conversation and file searches expose author, excerpt and safe local references only",async()=>{
  const files=await ask({intent:"attachments",rowId:row.id});
  assert.match(files.answer,/print.pdf/);
  assert.doesNotMatch(JSON.stringify(files),/secret/);
  const comments=await ask({intent:"comments",ecn:row.ecnNumber});
  assert.ok(comments.answer.indexOf("Print supplied")<comments.answer.indexOf("Need a drawing"));
  const matches=await ask({intent:"search",search:"bOB"});
  assert.match(matches.answer,/Bob · Print supplied/);
  assert.doesNotMatch(matches.answer,/Alice/);
  assert.equal(matches.rowId,row.id);
  const rows=Array.from({length:42},(_,n)=>({...row,id:String(n+1)}));
  const long=await ask({intent:"initial"},{store:{readRows:()=>rows}});
  assert.equal(long.sources.length,30);
  assert.match(long.notice,/subset/);
  assert.equal(long.rowId,undefined);
});
