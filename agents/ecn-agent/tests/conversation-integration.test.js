import assert from "node:assert/strict";
import { once } from "node:events";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { openStore } from "../src/store.js";
import { normalizedSheet,SHEET_ID } from "./fixtures.js";
import { policyMode } from "../src/core/policy-engine.js";
import { createControl } from "../src/control/service.js";

const coord="coord@example.test",buyer="buyer@example.test";
const when=day=>"2026-12-"+day+"T15:00:00Z";
const comment=(day,text,email=buyer)=>({id:"100"+day,createdAt:when(day),author:{email},text});
const request=()=>comment(10,"@buyer@example.test Please review open purchase orders.",coord);
const reply=()=>comment(15,"No open orders. We are good to proceed.");
const step=(task,action="purchasing")=>task.checklist.items.find(i=>i.action===action);
const find=(report,action="purchasing")=>report.items.find(i=>i.action===action);

async function panel(t,comments=[request()],{withControl=false,reminders=new Set()}={}) {
  t.mock.timers.enable({apis:["Date"],now:Date.parse(when(18))});
  const config={sheetId:SHEET_ID,jarvisEnabled:true,jarvisChatEnabled:false,followupEmail:coord,
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  const status={state:"watching"};
  const sheet={...normalizedSheet(),commentsLoaded:true,attachmentsLoaded:true};
  const [row]=sheet.rows;
  row.status="Approved";
  row.discussions=[{id:"71",comments}];
  row.attachments=[];
  const sync=()=>{t.mock.timers.tick(1000);store.saveSheet(sheet,store.beginRun());};
  sync();
  const jarvis={getStatus:()=>({}),listTasks:()=>[]}, monitor={status:()=>status};
  const control=withControl ? createControl({store,config,monitor,jarvis}) : undefined;
  const server=createPanelServer({store,config,monitor,jarvis,control,comments:{followupIds:()=>reminders}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));store.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const api=(path,body)=>fetch(origin+"/api/jarvis/"+path,body ? {method:"POST",body:JSON.stringify(body),
    headers:{Origin:origin,"Content-Type":"application/json","X-ECN-UI":"1"}} : {});
  const get=async path=>{const r=await api(path);assert.equal(r.status,200,path);return r.json();};
  const task=async()=>get("tasks/"+(await get("tasks"))[0].id);
  const decide=(task,decision)=>api("tasks/"+task.id+"/checklist",{action:"purchasing",version:task.sourceVersion,decision});
  return {row,store,sheet,status,sync,get,task,origin,api,config,decide};
}

test("same-thread Purchasing reply changes the live checklist and retires the reminder, never the ECN",async t=>{
  const {row,store,sync,get,task,origin,api,decide}=await panel(t);
  for (const path of ["/jarvis/conversations","/conversations.js","/conversations.css"])
    assert.equal((await fetch(origin+path)).status,200);
  assert.equal((await get("status")).conversationIntelligenceEnabled,true);
  assert.equal((await api("conversations",{send:true})).status,404);
  assert.equal((await api("conversations/send")).status,404);
  const waiting=await task();
  assert.equal(step(waiting).state,"requested");
  const before=find(await get("implementation-monitor"));
  assert.equal(before.phase,"waiting");
  assert.equal(before.owner,buyer);
  assert.match(before.draft,/buyer@example.test/);
  row.discussions[0].comments.push(reply());
  sync();
  const original=store.row(row.id);
  const report=await get("conversations");
  assert.equal(report.warning,"");
  assert.equal(report.items.length,1);
  const c=find(report);
  assert.equal(c.state,"completed");
  assert.match(c.reason,/заказов/);
  assert.equal(c.effect,"completed");
  assert.equal(c.replyId,reply().id);
  assert.equal(c.monitorActive,false);
  assert.equal(c.discussionId,"71");
  assert.match(c.next,/SAP/);
  assert.equal((await decide(waiting,"waive")).status,409);
  const done=await task();
  assert.equal(step(done).state,"completed");
  assert.equal(step(done,"verify").state,"blocked");
  assert.equal(step(done,"close").state,"blocked");
  assert.equal(find(await get("implementation-monitor")),undefined);
  store.setLanguage("en");
  assert.equal((await task()).sourceVersion,done.sourceVersion);
  assert.equal(find(await get("conversations")).label,"Purchasing review");
  assert.deepEqual(store.row(row.id),original);
});

test("edits, uncertainty, other threads and explicit blockers cannot silently complete the outstanding request",async t=>{
  const {row,sync,get,task}=await panel(t,[request(),reply()]);
  const [thread]=row.discussions;
  thread.comments[1].modifiedAt=when(16);
  for (const [text,state] of [["I will check tomorrow.","pending"],["Waiting for the supplier.","blocked"],["Thanks!","unclear"]]) {
    thread.comments[1].text=text; sync();
    const c=find(await get("conversations"));
    assert.equal(c.state,state);
    assert.equal(c.effect,"held");
    const monitor=find(await get("implementation-monitor"));
    assert.equal(monitor.phase,"review");
    assert.equal(monitor.draft,"");
    assert.equal(step(await task()).state,"unclear");
  }
  thread.comments.pop();
  row.discussions.push({id:"72",comments:[reply()]});
  sync();
  assert.equal(find(await get("conversations")).state,"open");
  assert.equal(step(await task()).state,"requested");
  row.discussions[1].comments.unshift(comment(12,"@buyer@example.test Please check open purchase orders.",coord));
  sync();
  assert.equal((await get("conversations")).items.length,2);
  assert.notEqual(step(await task()).state,"completed");
  assert.equal(find(await get("implementation-monitor")).owner,buyer);
});

test("a manual reopen survives an unrelated comment, and a later distinct request starts a new cycle",async t=>{
  const {row,sync,get,task,decide}=await panel(t,[request(),reply()]);
  assert.equal((await decide(await task(),"reopen")).status,200);
  row.discussions[0].comments.push(comment(17,"I added the file.",coord));sync();
  assert.equal(step(await task()).state,"open");
  assert.equal(find(await get("conversations")).effect,"manual");
  assert.equal(find(await get("implementation-monitor")).draft,"");
  assert.equal((await decide(await task(),"waive")).status,200);
  t.mock.timers.tick(86400000);
  row.discussions[0].comments.push(comment(19,"@buyer@example.test Please review open purchase orders.",coord));sync();
  assert.equal(step(await task()).state,"requested");
  assert.equal(find(await get("conversations")).sourceId,"10019");
  assert.equal(find(await get("implementation-monitor")).phase,"waiting");
});

test("a former recipient's explicit completion cannot clear a reassignment during ingestion",async t=>{
  const {row,get,task,api,sync}=await panel(t,[comment(10,"@buyer@example.test Please perform Purchasing review.",coord)]);
  const owner="replacement@example.test";
  const {id,action,version}=find(await get("implementation-monitor"));
  assert.equal((await api("implementation-monitor/assign",{id,version,action,owner,dueDate:null})).status,200);
  row.discussions[0].comments.push(comment(15,"Purchasing review completed."));
  sync();
  assert.equal(step(await task()).state,"unclear");
  const monitor=find(await get("implementation-monitor"));
  assert.equal(monitor.owner,owner);
  assert.equal(monitor.phase,"review");
  assert.equal(monitor.draft,"");
});

test("conflicting raw notes and detached confirmations cannot override a directed conversation",async t=>{
  const {row,sync,task,get}=await panel(t);
  row.discussions.push({id:"72",comments:[comment(14,"Purchasing review completed.","someone@example.test")]});
  sync();
  assert.equal(step(await task()).state,"conflict");
  assert.equal(find(await get("implementation-monitor")).draft,"");
  row.discussions.pop();
  row.discussions[0].comments.push(reply());
  row.fields.push({columnId:"9999",title:"Comment/Updates",value:"12/16/26 - Purchasing review pending."});
  sync();
  assert.equal(find(await get("conversations")).effect,"held");
  assert.equal(step(await task()).state,"conflict");
  assert.equal(find(await get("implementation-monitor")).phase,"review");
});

test("control can suspend and restore the derived view without losing the original request or manual decision",async t=>{
  const repeat=comment(12,request().text,coord);
  const {task,get,api,decide}=await panel(t,[request(),repeat,reply()],{withControl:true,reminders:new Set([repeat.id])});
  assert.equal(find(await get("conversations")).sourceId,request().id);
  const original=await task();
  assert.equal((await decide(original,"reopen")).status,200);
  async function toggle(value) {
    const {version}=await get("control");
    const r=await api("control",{version,confirmed:true,changes:{conversationIntelligence:value}});
    assert.equal(r.status,200);
    assert.equal((await r.json()).settings.find(s=>s.key==="conversationIntelligence").value,value);
  }
  await toggle("disabled");
  assert.equal((await api("conversations")).status,404);
  assert.equal(step(await task()).conversation,undefined);
  await toggle("auto");
  assert.equal(find(await get("conversations")).effect,"manual");
  assert.equal(step(await task()).manual.decision,"reopen");
});

test("incomplete sync, disabled policy and missing checklist do not invent conversation effects",async t=>{
  const {sheet,row,sync,status,store,api,get,config}=await panel(t,[request(),reply()]);
  assert.equal(policyMode("conversation.analyze",config),"AUTO");
  status.error="sensitive";
  const stale=await get("conversations");
  assert.ok(stale.warning);
  assert.equal(stale.items[0].next,"");
  assert.doesNotMatch(JSON.stringify(stale),/sensitive/);
  status.error="";
  sheet.commentsLoaded=false;sync();
  assert.deepEqual((await get("conversations")).items,[]);
  sheet.commentsLoaded=true;row.status="Initial Review";sync();
  const c=find(await get("conversations"));
  assert.equal(c.checklistActive,false);
  assert.equal(c.effect,"none");
  assert.deepEqual(await get("tasks"),[]);
  store.setPaused(true);
  assert.equal((await get("conversations")).paused,true);
  config.jarvisConversationIntelligenceEnabled=false;
  assert.equal(policyMode("conversation.analyze",config),"DISABLED");
  assert.equal((await api("conversations")).status,404);
  assert.equal((await get("status")).conversationIntelligenceEnabled,undefined);
});
