import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {createPanelServer} from "../src/http.js";
import {openStore} from "../src/store.js";
import {normalizeSheet} from "../src/smartsheet.js";
import {withLanguage} from "../src/i18n.js";
import {createGuidanceQueue} from "../src/guidance/queue.js";
import {guidanceFor} from "../src/guidance/service.js";
import {buildFeed,loadFeed} from "../public/work-feed.js";
import {renderList} from "../public/work-layout.js";
import {rawSheet,SHEET_ID} from "./fixtures.js";

function fixture(t,statuses,settings={}) {
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  t.after(()=>store.close());
  const config={sheetId:SHEET_ID,jarvisEnabled:true,...settings};
  const sheet=normalizeSheet(rawSheet({count:statuses.length}));
  sheet.commentsLoaded=sheet.attachmentsLoaded=true;
  for (const [i,row] of sheet.rows.entries()) {
    Object.assign(row,{status:statuses[i],ecnType:"Change",approvals:[{department:"Quality",status:"Approved"}]});
  }
  const sync=()=>store.saveSheet(sheet,store.beginRun());
  sync();
  const queue=createGuidanceQueue({store,config});
  return {store,config,sheet,queue,sync};
}

test("the read-only queue follows the same plan for specialist stages without a monitor record",async t=>{
  const {queue,store,config}=fixture(t,["Sent for Packaging Spec Approvals","Sent for Customer Notification Approval",
    "Customer Notification - To be sent","Customer Notification - Awaiting Response","Customer Service - Awaiting Further Action",
    "ON HOLD","Initial Review","Sent for Approvals","Complete and Closed","Deleted/Canceled"]);
  assert.equal(store.checklists.any(),false);
  const before=store.readRows();
  const [report,coalesced]=await Promise.all([queue.overview(),queue.overview()]);
  assert.equal(report,coalesced);
  assert.equal(report.partial,false);
  assert.deepEqual(report.items.map(i=>i.action),["packagingSpecApproval","customerNotificationApproval",
    "customerNotification","customerResponse","customerService","hold"]);
  for (const item of report.items) {
    const {executionPlan}=await guidanceFor(item.rowId,{store,config});
    assert.equal(item.label,executionPlan.next.label);
    assert.equal(item.action,executionPlan.next.id);
  }
  const feed=buildFeed({rows:before},{guidance:report});
  assert.equal(feed.tasks.length,5);
  assert.equal(feed.hold.length,1);
  assert.equal(feed.attention.some(item=>item.kind==="hold"),false);
  assert.equal(feed.waiting.length,1);
  assert.equal(await queue.overview(),report);
  const en=await withLanguage("en",()=>queue.overview());
  assert.equal(en.items[0].label,"Check packaging specification signatures");
  assert.notEqual(en.items[0].label,report.items[0].label);
  assert.deepEqual(store.readRows(),before);
  assert.equal(store.checklists.any(),false);
});

test("the panel advertises a read-only queue that feeds My Tasks when the implementation monitor is empty",async t=>{
  const {config,store}=fixture(t,["Sent for Packaging Spec Approvals","Customer Notification - To be sent","ON HOLD"],{
    jarvisChatEnabled:false,language:"en",publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))
  });
  const server=createPanelServer({config,store,jarvis:{},monitor:{status:()=>({state:"watching"})}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));});
  const origin="http://127.0.0.1:"+server.address().port;
  const get=(path,options)=>fetch(origin+path,options);
  const state=await (await get("/api/state")).json();
  assert.equal(state.guidanceQueueEnabled,true);
  assert.ok(state.guidanceQueueStamp);
  const feed=await loadFeed(state,{fetchImpl:get});
  assert.deepEqual(feed.unavailable,[]);
  assert.equal(feed.tasks.length,2);
  assert.equal(feed.hold.length,1);
  assert.equal(feed.byId.get("1000").reason,"Check packaging specification signatures");
  assert.equal(feed.byId.get("1001").plan.action,"customerNotification");
  assert.equal((await get("/api/guidance-queue",{method:"POST",headers:{Origin:origin,"X-ECN-UI":"1"}})).ok,false);
});

test("decisions refresh the cached queue even before another sheet sync",async t=>{
  const {store,config,queue}=fixture(t,["Approved"]);
  const first=await queue.overview();
  const stamp=queue.stamp();
  const [{rowId,action}]=first.items;
  const {executionPlan}=await guidanceFor(rowId,{store,config});
  const updated=await guidanceFor(rowId,{store,config},{action,version:executionPlan.version,
    decision:"complete",reason:"Verified by the coordinator"});
  assert.notEqual(queue.stamp(),stamp);
  const second=await queue.overview();
  assert.equal(second.lastSyncAt,first.lastSyncAt);
  assert.ok(second.items[0].resolved.includes(action));
  assert.equal(second.items[0].action,updated.executionPlan.next.id);
  assert.notEqual(second.items[0].action,action);
});

test("partial archives fail once per batch, never per ECN, and stale reports are not joined",async t=>{
  let reads=0;
  const {queue,store}=fixture(t,["Approved","Sent for Packaging Spec Approvals","ON HOLD"],{
    jarvisArchiveEnabled:true,knowledgeSource:{implementationHead:()=>{throw new Error("unavailable");},
      guidanceStudy:async()=>{reads++;throw new Error("unavailable");}}});
  const report=await queue.overview();
  assert.equal(reads,1);
  assert.equal(report.partial,true);
  assert.equal(report.items.length,3);
  const feed=buildFeed({rows:store.readRows(),lastSyncAt:"changed"},{guidance:report});
  assert.deepEqual(feed.unavailable,["guidance"]);
  assert.deepEqual(feed.tasks.map(i=>i.id),["1000"],"only the previous generic Approved fallback remains");
  assert.equal(feed.tasks[0].plan,undefined);
  assert.equal(feed.hold.length,1);
});

test("the feed separates a different step's deadline and skips dates for resolved or held work",async()=>{
  const rows=["Approved","Approved","ON HOLD"].map((status,index)=>({id:String(index),ecnNumber:"item"+index,status}));
  const plans=rows.map(({id,ecnNumber,status})=>({rowId:id,number:ecnNumber,status,stage:status==="Approved"?"implementation":"hold",
    action:"purchasing",stepStatus:"required",label:"Purchasing Review",resolved:["sap"]}));
  const execution=plans.flatMap(({rowId,number})=>[
    {rowId,number,action:"sap",label:"SAP",overdue:true,dueDate:"2026-12-01"},
    {rowId,number,action:"planning",label:"Planning",owner:"planner",overdue:rowId!=="0",
      dueDate:rowId==="0"?"2026-12-26":"2026-12-23"},
    {rowId,number,action:"purchasing",label:"Purchasing",owner:"buyer"},
  ]);
  const paths=[];
  const feed=await loadFeed({rows,jarvisEnabled:true,implementationMonitorEnabled:true,guidanceQueueEnabled:true},{
    fetchImpl:async (path,options)=>{
      paths.push(path);
      assert.equal(options.method,"GET");
      return Response.json({items:path==="/api/guidance-queue"?plans:execution});
    }});
  assert.deepEqual(paths.sort(),["/api/guidance-queue","/api/jarvis/implementation-monitor"]);
  assert.deepEqual(feed.tasks.map(i=>i.id),["1","0"]);
  assert.deepEqual(feed.late.map(i=>i.id),["1"]);
  assert.equal(feed.late[0].reason,"Purchasing Review");
  assert.deepEqual(feed.late[0].deadline,{owner:"planner",other:"Planning",dueDate:"2026-12-23"});
  assert.equal(feed.tasks[1].deadline.dueDate,"2026-12-26");
  assert.equal(feed.hold[0].deadline,undefined);
  const html=renderList({page:"tasks",state:{},filter:"tasks",feed});
  assert.match(html,/queue:hold/);
  assert.match(html,/open:1:plan/);
  assert.doesNotMatch(html,/open:1:overview/);
  assert.match(html,/Planning · Срок 23\.12\.(?:20)?26 · planner/);
  assert.doesNotMatch(html,/Срок 01\.12\./);
});
