import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { normalizedSheet,SHEET_ID } from "./fixtures.js";
import { withLanguage } from "../src/i18n.js";
import { openStore } from "../src/store.js";
import { createPanelServer } from "../src/http.js";
import { createProactive } from "../src/proactive/service.js";
import { createImplementationMonitor } from "../src/implementation/monitor.js";
import { revision } from "../src/implementation/analysis.js";
import { CHECKLIST_PREFIX } from "../src/implementation/checklist.js";
import { monitorSettings } from "../src/approval-monitor/clock.js";
import { createProjection } from "../src/operations/projection.js";

const date=day=>"2026-12-"+day+"T17:00:00Z";
const item=(view,action="planning")=>view.items.find(i=>i.action===action);
const change=(i,owner="",dueDate=null)=>({id:i.id,version:i.version,action:i.action,owner,dueDate});
const request=(text,day="11")=>({text,id:"300"+day,createdAt:date(day),author:{email:"coord@example.test"}});

function fixture(t,{operations,readGuide}={}) {
  t.mock.timers.enable({apis:["Date"],now:Date.parse(date("18"))});
  const config={sheetId:SHEET_ID,jarvisEnabled:true,jarvisChatEnabled:false,jarvisProactiveEnabled:true,
    followupEmail:"coord@example.test",approvalMonitor:monitorSettings({JARVIS_APPROVAL_MONITOR_HOLIDAYS:"2026-12-14"}),
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true,operations});
  t.after(()=>store.close());
  const status={state:"watching"},monitor={status:()=>status};
  const sheet={...normalizedSheet(),commentsLoaded:true,attachmentsLoaded:true};
  const row=sheet.rows[0];
  row.status="Approved - Awaiting Further Action";
  row.ecnType="New";
  row.description="New MRO part for stockroom.";
  row.attachments=[];
  row.discussions=[{id:"71",comments:[request("Sent to @planner@example.test for Planning review. Purchasing review required.")]}];
  const sync=()=>store.saveSheet(sheet,store.beginRun());
  sync();
  const args={config,store,monitor};
  const service=createImplementationMonitor({...args,readGuide});
  const proactive=createProactive(args);
  return {...args,service,proactive,status,sheet,row,sync};
}

test("a dispatched review keeps the same deadline across signatures and Customer Service",async t=>{
  const {service,row,sync}=fixture(t);
  const first=item(await service.overview());
  for (const status of ["Sent for Packaging Spec Approvals","Sent for Customer Notification Approval",
    "Customer Notification - To be sent","Customer Service - Awaiting Further Action"]) {
    row.status=status;
    sync();
    const current=item(await service.overview());
    assert.equal(current.id,first.id);
    assert.equal(current.dueDate,first.dueDate);
    assert.equal(current.owner,first.owner);
  }
  row.status="Initial Review";
  sync();
  assert.equal(item(await service.overview()),undefined);
  row.status="Sent for Packaging Spec Approvals";
  row.discussions[0].comments=[request("Hi @planner@example.test, please complete the Planning Review for ECN 20261221-02. Thank you!")];
  sync();
  assert.equal(item(await service.overview()),undefined,"a different ECN cannot start this checklist");
  row.discussions[0].comments=[request("Hi @planner@example.test, please complete the Planning Review for ECN "+row.ecnNumber+". Thank you!")];
  sync();
  const restored=item(await service.overview());
  assert.equal(restored.owner,first.owner);
  assert.equal(restored.dueDate,first.dueDate);
});

test("ON HOLD suspends deadlines, edits and notifications and preserves the same cycle on resumption",async t=>{
  const {service,row,sync,store,proactive}=fixture(t);
  const list=store.checklists;
  await service.assign(change(item(await service.overview()),"planner@example.test","2026-12-16"));
  const first=list.list()[0];
  list.act(first.id,{version:first.sourceVersion,action:"sap",decision:"complete"});
  const prior=list.get(first.id).checklist.history;
  assert.ok(prior.length);
  const {items}=await service.overview();
  const assigned=item({items});
  assert.equal(assigned.overdue,true);
  row.status="ON HOLD";
  sync();
  assert.deepEqual((await service.overview()).items,[]);
  assert.deepEqual(proactive.overview(items).items,[],"stale monitor results do not surface");
  assert.equal(list.any(),false);
  assert.equal(list.hasRow(row.id),false);
  assert.deepEqual(list.assignmentsFor(row.id),{});
  assert.throws(()=>list.get(first.id),{status:404});
  await assert.rejects(service.assign(change(assigned,"other@example.test")));
  sync();
  row.status="Approved - Awaiting Further Action";
  sync();
  const resumed=item(await service.overview());
  assert.equal(resumed.id,assigned.id);
  assert.equal(resumed.owner,assigned.owner);
  assert.equal(resumed.customDueDate,"2026-12-16");
  assert.deepEqual(list.get(first.id).checklist.history,prior);
  assert.equal(list.get(first.id).checklist.items.find(i=>i.action==="sap").state,"completed");
  await assert.rejects(service.assign(change(assigned,"other@example.test")),{status:409});
  row.status="ON HOLD";
  sync();
  row.ecnNumber="20261222-07";
  row.status="Approved";
  sync();
  assert.notEqual(item(await service.overview()).id,assigned.id);
  assert.equal(item(await service.overview()).customDueDate,null);
  assert.equal(list.list()[0].id===first.id,false);
});

test("monitor separates sent work from possible work, respects business dates and disables drafts on stale snapshots",async t=>{
  const {service,store,status,sheet,sync}=fixture(t);
  const result=await service.overview();
  assert.deepEqual(result.summary,{total:3,ecns:1,overdue:1,waiting:1,needsReview:0,unassigned:2});
  const plan=item(result),purchase=item(result,"purchasing");
  assert.equal(plan.owner,"planner@example.test");
  assert.equal(plan.ownerSource,"discussion");
  assert.equal(plan.sinceSource,"discussion");
  assert.equal(plan.days,4);
  assert.equal(plan.dueDate,"2026-12-17");
  assert.equal(plan.level,1);
  assert.match(plan.draft,/@planner@example.test.*Planning review/);
  assert.equal(purchase.phase,"todo");
  assert.equal(purchase.since,null);
  assert.equal(purchase.dueDate,null);
  assert.equal(purchase.draft,"");
  assert.equal(purchase.owner,"");
  const translated=await withLanguage("en",()=>service.overview());
  assert.match(item(translated).label,/Check the Planning/);
  assert.equal(item(translated).version,plan.version);
  store.setPaused(true);
  assert.equal(item(await service.overview()).draft,"");
  store.setPaused(false);
  status.error="private details";
  assert.equal(item(await service.overview()).draft,"");
  assert.doesNotMatch(JSON.stringify(await service.overview()),/private details/);
  status.error="";
  t.mock.timers.tick(8*3600*1000);
  assert.ok((await service.overview()).warning);
  assert.equal(item(await service.overview()).draft,"");
  sheet.commentsLoaded=false;sync();
  assert.equal(item(await service.overview()).phase,"review");
  assert.equal(item(await service.overview()).draft,"");
});

test("a required review without dispatch has no waiting clock or draft, even with an assigned owner",async t=>{
  const {service,row,sync}=fixture(t);
  row.ecnType="Change";
  row.description="Please remove this item from Incoming Inspection, as we have already completed inspections on three lots. Thank you!";
  row.discussions[0].comments=[];
  sync();
  const get=async()=>item(await service.overview(),"purchasing");
  const review=await get();
  assert.equal(review.state,"required");
  assert.equal(review.phase,"todo");
  assert.equal(review.dueDate,null);
  await service.assign(change(review,"buyer@example.test"));
  const assigned=await get();
  assert.equal(assigned.phase,"todo");
  assert.equal(assigned.since,null);
  assert.equal(assigned.draft,"");
  row.discussions[0].comments.push(request("Sent to @buyer@example.test for Purchasing review."));
  sync();
  assert.equal((await get()).phase,"waiting");
  row.discussions[0].comments.push(request("Purchasing review completed.","16"));
  sync();
  assert.equal(await get(),undefined);
});

for (const department of ["Purchasing","Planning"]) test(department+" dispatch to another reviewer suspends reminders to the saved owner",async t=>{
  const {row,service,sync}=fixture(t);
  const get=async()=>item(await withLanguage("en",()=>service.overview()),department.toLowerCase());
  row.discussions[0].comments=[request(department+" Review required.")];
  sync();
  await service.assign(change(await get(),"original@example.test"));
  t.mock.timers.tick(60*1000);
  row.discussions[0].comments.push({...request("Hi @actual@example.test, please complete the "+department+" Review for ECN "+
    row.ecnNumber+". Thank you!","18"),createdAt:new Date().toISOString()});
  t.mock.timers.tick(7*24*3600*1000);
  sync();
  const conflict=await get();
  assert.equal(conflict.phase,"review");
  assert.equal(conflict.draft,"");
  assert.match(conflict.next,/actual@example.test/);
  await service.assign(change(conflict,"actual@example.test"));
  const corrected=await get();
  assert.equal(corrected.phase,"waiting");
  assert.match(corrected.draft,/@actual@example.test/);
});

test("the assigned owner's later reply suppresses the draft and requests a human check",async t=>{
  const {row,service,sync}=fixture(t);
  const first=item(await service.overview());
  await service.assign(change(first,"delegate@example.test"));
  row.discussions[0].comments.push({...request("Reviewed, no impact.","17"),author:{email:"delegate@example.test"}});
  sync();
  const updated=item(await withLanguage("en",()=>service.overview()));
  assert.equal(updated.phase,"review");
  assert.equal(updated.owner,"delegate@example.test");
  assert.equal(updated.draft,"");
  assert.match(updated.next,/owner replied/);
});

test("confirmed rules become tasks only while applicable, without manufacturing a recipient or a request date",async t=>{
  const rule={key:"sample",status:"pending",topic:"mro",mixed:false,site:"",action:"pricing",eligible:true,reason:"Verified"};
  const {service}=fixture(t,{readGuide:async()=>({proposals:[rule]})});
  assert.equal(item(await service.overview(),"pricing"),undefined);
  rule.status="approved";
  const suggestion=item(await service.overview(),"pricing");
  assert.equal(suggestion.state,"recommended");
  assert.equal(suggestion.owner,"");
  assert.equal(suggestion.dueDate,null);
  assert.equal(suggestion.phase,"todo");
  assert.equal(suggestion.ruleKey,rule.key);
  assert.equal(suggestion.draft,"");
  rule.status="revoked";
  await assert.rejects(service.assign(change(suggestion,"person@example.org")),{status:409});
  assert.equal(item(await service.overview(),"pricing"),undefined);
});

test("manual owner and deadline survive new comments and Mongo projection reload but not completion or a new ECN",async t=>{
  const commits=[];
  const projection=createProjection("main",updates=>commits.push(updates));
  t.after(()=>projection.dispose());
  const {service,store,row,sync,config,monitor}=fixture(t,{operations:{database:()=>projection.database}});
  const original=item(await service.overview());
  const edit=change(original,"Buyer@EXAMPLE.test","2026-12-29");
  assert.deepEqual(await service.assign(edit),{ok:true});
  await assert.rejects(service.assign(edit),{status:409});
  const [saved]=commits.at(-1);
  assert.equal(saved.row.key,CHECKLIST_PREFIX+row.id);
  assert.doesNotMatch(saved.row.value,/Sent to/);
  row.discussions[0].comments.push(request("Attached the document.","16"));
  sync();
  const later=item(await service.overview());
  assert.equal(later.owner,"buyer@example.test");
  assert.equal(later.ownerSource,"manual");
  assert.equal(later.customDueDate,edit.dueDate);
  assert.equal(later.overdue,false);
  assert.equal(later.draft,"");
  const replica=createProjection("main",()=>{});
  t.after(()=>replica.dispose());
  for(const changes of commits) replica.apply(changes,false);
  const mirror=openStore(null,SHEET_ID,{jarvisEnabled:true,operations:{database:()=>replica.database}});
  const shared=createImplementationMonitor({store:mirror,config,monitor});
  assert.deepEqual(item(await shared.overview()),later);
  mirror.close();
  await service.assign(change(later));
  const restored=item(await service.overview());
  assert.equal(restored.owner,original.owner);
  assert.equal(restored.dueDate,original.dueDate);
  await service.assign(change(restored,"planner2@example.test","2026-12-21"));
  row.fields.push({columnId:"099",title:"Planning has Reviewed",value:true});
  sync();
  assert.equal(item(await service.overview()),undefined);
  assert.equal(store.getMeta(CHECKLIST_PREFIX+row.id).assignments.planning,undefined);
  const buying=item(await service.overview(),"purchasing");
  await service.assign(change(buying,"buyer@example.test","2026-12-16"));
  row.ecnNumber="20261218-02";sync();
  assert.equal(item(await service.overview(),"purchasing").assignedOwner,"");
  row.status="Complete and Closed";sync();
  assert.equal((await service.overview()).items.length,0);
});

test("a manual completion followed by a different request cannot reuse the former date and owner",async t=>{
  const {service,store,row,sync}=fixture(t);
  const first=item(await service.overview());
  store.checklists.act(first.id,{version:first.version,action:"planning",decision:"complete"});
  assert.equal(item(await service.overview()),undefined);
  t.mock.timers.tick(1000*60*60*72);
  row.discussions[0].comments.push(request("Sent to @newplanner@example.test for Planning review.","21"));
  sync();
  const next=item(await service.overview());
  assert.equal(next.owner,"newplanner@example.test");
  assert.equal(next.days,0);
  assert.equal(next.draft,"");
});

test("the assistant links to a due action, supports dismissal, and suppresses the matching Follow-up duplicate",async t=>{
  const {service,store,proactive,config,monitor}=fixture(t);
  const {items}=await service.overview();
  const alert=proactive.overview(items).items.find(i=>i.kind==="implementation");
  assert.equal(alert.priority,"high");
  assert.match(alert.url,/implementation-monitor\?rowId=1000&action=planning/);
  assert.ok(alert.evidence.some(e=>e.detail==="planner@example.test"));
  const dismissed=proactive.act({id:alert.id,basis:alert.basis,action:"dismiss"},items);
  assert.ok(dismissed.items.some(i=>i.id===alert.id && i.state==="dismissed"));
  const followups={list:()=>[{rowId:"1000",sourceId:"30011",basis:"sample",due:date("16"),original:"Planning review"}]};
  const combined=createProactive({config,store,monitor,followups}).overview(items);
  assert.equal(combined.items.filter(i=>i.kind==="followup").length,1);
  assert.equal(combined.items.filter(i=>i.kind==="implementation").length,0);
});

test("an individual Learning 4.0 decision updates the monitor, checklist and assistant without a sheet sync",async t=>{
  const {store,config,monitor,proactive,row}=fixture(t);
  const study={format:1,revision,sheetId:SHEET_ID,archiveSheetId:"456",official:"v1",version:1,
    cases:Array.from({length:12},(_,i)=>({
      number:"20260801-"+String(i+1).padStart(2,"0"),topic:"mro",site:"",mixed:false,
      description:"New MRO part for stockroom.",states:{pricing:"completed"},
      evidence:[{action:"pricing",source:"discussion",state:"completed",at:"2026-08-04",quote:"Pricing review completed."}],
    }))};
  let head={official:"v1",implementationStudy:"s1"},review=null;
  config.jarvisArchiveEnabled=true;
  config.archiveSheetId="456";
  config.knowledgeSource={
    implementationHead:()=>head,
    implementationSnapshot:async()=>({study,review,head}),
    async commitImplementation(expected,change) {
      assert.equal(expected,head);
      review=change;
      head={...head,implementationReview:"v"+review.events.length};
    },
  };
  const server=createPanelServer({store,config,monitor,proactive,learning:{guidance:()=>null},jarvis:{getStatus:()=>({})}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const origin="http://127.0.0.1:"+server.address().port;
  const api=async(path,body)=>{
    const r=await fetch(origin+"/api/jarvis/"+path,body ? {method:"POST",body:JSON.stringify(body),
      headers:{Origin:origin,"Content-Type":"application/json","X-ECN-UI":"1"}} : {});
    assert.equal(r.status,200,path);
    return r.json();
  };
  const before=store.row(row.id);
  const first=await api("implementation");
  const [proposal]=first.proposals;
  assert.equal(proposal.reliability.level,"strong");
  assert.equal(item(await api("implementation-monitor"),"pricing"),undefined);
  const decide=(token,action)=>api("implementation/decide",{token,key:proposal.key,action,reason:"Synthetic review"});
  await decide(first.token,"approve");
  const suggested=item(await api("implementation-monitor"),"pricing");
  assert.equal(suggested.ruleKey,proposal.key);
  assert.equal(suggested.phase,"todo");
  assert.equal(suggested.draft,"");
  assert.equal((await api("tasks/"+suggested.id)).checklist.items.find(i=>i.action==="pricing").state,"recommended");
  const hasAlert=async()=>(await api("proactive")).items.some(i=>i.url?.includes("action=pricing"));
  assert.ok(await hasAlert());
  await decide((await api("implementation")).token,"revoke");
  assert.equal(item(await api("implementation-monitor"),"pricing"),undefined);
  assert.equal(await hasAlert(),false);
  assert.deepEqual(store.row(row.id),before);
});

test("monitor HTTP surface requires trusted, versioned assignments, with no send or sheet mutation endpoint",async t=>{
  const {store,config,monitor,proactive}=fixture(t);
  const jarvis={getStatus:()=>({})};
  const server=createPanelServer({store,config,monitor,proactive,jarvis});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const origin="http://127.0.0.1:"+server.address().port;
  const path="/api/jarvis/implementation-monitor";
  const get=async url=>{const r=await fetch(origin+url);assert.equal(r.status,200,url);return r.json();};
  const post=(input,headers={},command="assign")=>fetch(origin+path+"/"+command,{method:"POST",
    headers:{"Content-Type":"application/json",Origin:origin,"X-ECN-UI":"1",...headers},body:JSON.stringify(input)});
  for (const file of ["/jarvis/implementation-monitor","/implementation-monitor.js","/implementation-monitor.css"]) {
    assert.equal((await fetch(origin+file)).status,200);
  }
  const status=await get("/api/jarvis/status");
  const start=await get(path);
  assert.deepEqual(status.implementationSummary,start.summary);
  assert.ok((await get("/api/jarvis/proactive")).items.some(i=>i.kind==="implementation"));
  const before=store.row("1000");
  const edit=change(item(start),"review@example.test","2026-12-31");
  assert.equal((await post(edit,{Origin:"https://outside.invalid"})).status,403);
  assert.equal((await post(edit,{"X-ECN-UI":""})).status,403);
  assert.equal((await post(edit,{"Content-Type":"text/plain"})).status,415);
  for (const changes of [{action:"close"},{action:"constructor"},{owner:"hi"},{owner:"two@example.com,other@example.com"},
    {dueDate:"2026-02-30"},{dueDate:[]},{version:"bad"},{text:"extra"},{send:true}])
    assert.equal((await post({...edit,...changes})).status,400,JSON.stringify(changes));
  assert.equal((await post(edit,{},"send")).status,404);
  const updates=await Promise.all([post(edit),post(edit)]);
  assert.deepEqual(updates.map(r=>r.status).sort(),[200,409]);
  assert.equal(item(await get(path)).owner,edit.owner);
  assert.deepEqual(store.row("1000"),before);
});
