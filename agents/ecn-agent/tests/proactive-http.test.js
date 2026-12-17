import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createApprovalMonitor } from "../src/approval-monitor/service.js";
import { createCommentService } from "../src/comment-service.js";
import { jarvisSettings } from "../src/config.js";
import { createControl } from "../src/control/service.js";
import { createPanelServer } from "../src/http.js";
import { createProactive, PROACTIVE_KEY } from "../src/proactive/service.js";
import { openStore } from "../src/store.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

const inbox="/api/jarvis/proactive";
const confirm="/api/jarvis/approval-monitor/confirm";
const panel="/api/jarvis/control";
const decision=({id,basis},action,params)=>({id,basis,action,...params});
const reminder=item=>({rowId:item.rowId,department:item.department,text:item.draft,
  basis:item.reminderBasis,proactiveId:item.id,proactiveBasis:item.basis});

async function fixture(t,env={}) {
  t.mock.timers.enable({apis:["Date"],now:Date.parse("2026-12-11T17:00:00Z")});
  const config={...jarvisSettings({JARVIS_ENABLED:"true",JARVIS_APPROVAL_REMINDERS_ENABLED:"true",...env}),
    sheetId:SHEET_ID,token:"synthetic",language:"en",followupEmail:"owner@example.test",
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
  const sheet={...normalizedSheet(),commentsLoaded:true,attachmentsLoaded:true};
  const row=sheet.rows[0];
  row.status="Sent for Approvals";
  row.fields.push({columnId:"101",title:"Comment/Updates",value:"12/03/26 - Sent for approvals."});
  Object.assign(row.approvals[1],{contacts:[{email:"engineer@example.test"}],status:"Submitted"});
  row.discussions=[{id:"900",comments:[{id:"901",createdAt:"2026-12-09T12:00:00Z",
    text:"Please upload an updated drawing.",author:{email:config.followupEmail}}]}];
  row.attachments=[{id:"12",name:"drawing.pdf",parentType:"ROW",parentId:row.id,createdAt:"2026-12-10T12:00:00Z"}];
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true,approvalMonitorEnabled:true});
  const save=()=>store.saveSheet(sheet,store.beginRun());
  save();
  const monitor={status:()=>({state:"watching"})};
  const jarvis={getStatus:()=>({})};
  const calls={reads:[],posts:[]};
  const reader={
    async readActionRow(id){calls.reads.push(id);return structuredClone(row);},
    async readApprovalRow(id){return {...await this.readActionRow(id),attachments:[]};},
  };
  const writer={async postComment(input,receipt,check){
    await check();
    calls.posts.push(input);
    await receipt({discussionId:"990"});
    return {discussionId:"990",commentId:"991"};
  }};
  const comments=createCommentService({filename:":memory:",sheetId:SHEET_ID,store,writer,refresh(){}});
  const approvalMonitor=createApprovalMonitor({config,store,reader,comments,monitor,approvals:{getAttempt:()=>null}});
  const proactive=createProactive({config,store,monitor,approvalMonitor});
  const control=createControl({config,store,monitor,jarvis,deviceName:"Test"});
  const server=createPanelServer({config,store,monitor,jarvis,control,approvalMonitor,proactive});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    server.close();
    server.closeAllConnections();
    await comments.close();
    store.close();
  });
  const base="http://127.0.0.1:"+server.address().port;
  async function call(path,body,status=200,headers={}) {
    const response=await fetch(base+path,body===undefined ? {} : {method:"POST",body:JSON.stringify(body),
      headers:{Origin:base,"Content-Type":"application/json","X-ECN-UI":"1",...headers}});
    const value=await response.json();
    assert.equal(response.status,status,path+" "+(value.error || ""));
    return value;
  }
  const configure=(version,changes,status)=>call(panel,{version,confirmed:true,changes},status);
  const first=async()=>(await call(inbox)).items[0];
  return {store,calls,row,save,call,first,configure};
}

test("both dashboards refresh alert previews on a decision, language swap and new evidence",async t=>{
  const {call,first,row,save,calls}=await fixture(t);
  const item=await first();
  const preview=async()=>{
    const state=(await call("/api/state")).proactive;
    assert.deepEqual((await call("/api/jarvis/status")).proactive,state);
    return state;
  };
  const initial=await preview();
  assert.equal(initial.active,1);
  assert.equal(initial.urgent,1);
  assert.equal(initial.first.id,item.id);
  assert.doesNotMatch(JSON.stringify(initial),/@example|drawing\.pdf|draft|evidence/);
  await call("/api/language",{language:"ru"});
  assert.notEqual((await preview()).first.title,initial.first.title);
  const delayed=await call(inbox,decision(item,"snooze",{hours:4}));
  assert.deepEqual(await preview(),{active:0,urgent:0,snoozed:1,dismissed:0,first:null});
  await call(inbox,decision(item,"dismiss"),409);
  const restored=await call(inbox,decision(delayed.items[0],"restore"));
  assert.equal((await preview()).first.basis,restored.items[0].basis);
  await call(inbox,decision(restored.items[0],"dismiss"));
  assert.equal((await preview()).dismissed,1);
  t.mock.timers.tick(1000);
  row.attachments[0].name="revised.pdf";
  save();
  assert.equal((await preview()).active,1);
  assert.deepEqual(calls,{reads:[],posts:[]});
});

test("alert decisions require the local UI, exact inputs and current evidence",async t=>{
  const {call,first,row,save,store,calls}=await fixture(t);
  const item=await first();
  const dismiss=decision(item,"dismiss");
  await call(inbox,dismiss,403,{Origin:"https://other.example.test"});
  await call(inbox,dismiss,403,{"X-ECN-UI":""});
  await call(inbox,dismiss,415,{"Content-Type":"text/plain"});
  await call(inbox,decision(item,"snooze",{hours:1}),400);
  await call(inbox,{...dismiss,text:"untrusted"},400);
  await call(inbox,decision(item,"send"),400);
  await call(inbox,decision(item,"restore"),409);
  row.attachments=[];
  save();
  await call(inbox,dismiss,409);
  await call(confirm,reminder(item),409);
  assert.equal(store.shared.get(PROACTIVE_KEY),null);
  assert.deepEqual(calls,{reads:[],posts:[]});
});

test("the control panel can suspend alerts independently from monitoring and reminders",async t=>{
  const {call,first,configure,calls}=await fixture(t);
  const item=await first();
  assert.ok(item.draft);
  assert.equal((await configure(0,{proactive:"disabled"})).proactiveEnabled,false);
  await call(inbox,undefined,403);
  await call(inbox,decision(item,"dismiss"),403);
  await call(confirm,reminder(item),403);
  assert.equal((await call("/api/state")).proactive,null);
  const dashboard=await call("/api/jarvis/status");
  assert.equal(dashboard.proactive,null);
  assert.equal(dashboard.approvalSummary.remindersEnabled,true);
  await configure(1,{proactive:"advisory",reminders:"disabled"});
  assert.equal((await first()).draft,"");
  await call(confirm,reminder(item),409);
  await configure(2,{monitoring:"disabled"});
  assert.equal((await call("/api/state")).proactive.active,0);
  assert.deepEqual(calls,{reads:[],posts:[]});
});

test("the control panel cannot grant disabled proactive access",async t=>{
  const {call,configure}=await fixture(t,{JARVIS_PROACTIVE_ENABLED:"false"});
  assert.equal((await call(panel)).proactiveEnabled,false);
  await configure(0,{proactive:"advisory"},403);
  await call(inbox,undefined,403);
  assert.equal((await call("/api/state")).proactive,null);
});

test("a fresh approval decision at the source stops a previously reviewed reminder",async t=>{
  const {first,call,row,calls}=await fixture(t);
  const draft=reminder(await first());
  // Only the fake remote row changes. The local snapshot still matches.
  row.approvals[1].status="Approved";
  assert.equal((await call(confirm,draft)).status,"rejected");
  assert.deepEqual(calls,{reads:[row.id],posts:[]});
});

test("a contextual reminder rechecks the file in Smartsheet immediately before posting",async t=>{
  const {first,call,row,calls}=await fixture(t);
  const draft=reminder(await first());
  row.attachments[0].name="different.pdf";
  assert.equal((await call(confirm,draft)).status,"rejected");
  assert.deepEqual(calls,{reads:[row.id],posts:[]});
});

test("reviewed handoff keeps the current row, department and recipient and posts at most once",async t=>{
  const {first,call,calls}=await fixture(t);
  const item=await first();
  const draft=reminder(item);
  assert.match(draft.text,/file was added/i);
  await call(confirm,{...draft,proactiveBasis:undefined},400);
  await call(confirm,{...draft,rowId:"2222"},409);
  await call(confirm,{...draft,department:"Quality"},409);
  await call(confirm,{...draft,basis:"a".repeat(64)},409);
  await call(confirm,{...draft,text:draft.text+" @other@example.test"},400);
  const deferred=await call(inbox,decision(item,"dismiss"));
  await call(confirm,draft,409);
  const restored=await call(inbox,decision(deferred.items[0],"restore"));
  await call(confirm,draft,409);
  assert.deepEqual(calls,{reads:[],posts:[]});
  assert.equal((await call("/api/state")).proactive.active,1);
  const edited=reminder(restored.items[0]);
  edited.text+=" Please check the revision.";
  assert.equal((await call(confirm,edited)).status,"sent");
  assert.equal((await call("/api/state")).proactive.active,0);
  await call(confirm,edited,409);
  assert.deepEqual(calls.reads,[item.rowId]);
  assert.equal(calls.posts.length,1);
  assert.equal(calls.posts[0].text,edited.text);
  assert.equal((await call(inbox)).summary.active,0);
});
