import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { openStore } from "../src/store.js";
import { jarvisSettings } from "../src/config.js";
import { createControl } from "../src/control/service.js";
import { createLearning } from "../src/learning/service.js";
import { createPanelServer } from "../src/http.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { rawSheet,SHEET_ID } from "./fixtures.js";
import { normalizeSheet } from "../src/smartsheet.js";
import { requestStructured } from "../src/ai/openai.js";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

async function start(t) {
  const config={...jarvisSettings({JARVIS_ENABLED:"true",JARVIS_ARCHIVE_ENABLED:"true",JARVIS_SAP_PLAN_ENABLED:"true"}),sheetId:SHEET_ID,language:"en",publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),openaiKey:"",pollSeconds:120,autoNumber:false};
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  const sheet=normalizeSheet(rawSheet({count:3}));
  for(const row of sheet.rows) Object.assign(row,{ecnType:"Change",description:"Update the drawing revision for the 125 mL flask.",itemNumber:"1008051"});
  store.saveSheet(sheet,store.beginRun());
  const monitor={status:()=>({state:"watching",running:false})};
  const jarvis=createOrchestrator({config,store,monitor});
  const learning=createLearning({store,config});
  const control=createControl({store,config,monitor,jarvis,learning,deviceName:"Test Laptop"});
  const stub={status:id=>({id}),openDetail:id=>({id})};
  const server=createPanelServer({config,store,monitor,jarvis,control,learning,approvals:stub,reviews:stub,sap:stub});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const base="http://127.0.0.1:"+server.address().port;
  t.after(async()=>{
    server.close();
    server.closeAllConnections();
    await jarvis.close();
    store.close();
  });
  const call=async(path,body,status=200,origin=base)=>{
    const res=await fetch(base+path,body===undefined ? {} : {method:"POST",headers:{
      Origin:origin,"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
    const data=await res.json();
    assert.equal(res.status,status,path+" "+JSON.stringify(data.error));
    return data;
  };
  const ask=async question=>(await call("/api/jarvis/chat",{
    threadId:randomUUID(),requestId:randomUUID(),previousRequestId:null,question,useAi:false
  })).turns[0];
  return {store,call,ask};
}

const url="/api/jarvis/learning";
const correction="Check the latest revision with Engineering.";
const advice="Review the latest approved drawing before the SAP update.";

test("full server saves corrections with the action ledger enabled and reloads both modules after restart",{timeout:30000},async t=>{
  const box=await createJarvisSandbox({approvalMemory:true,approvalRouting:true});
  t.after(()=>box.close());
  await box.start();
  const api=async (path,body)=>{
    const res=await fetch(box.base+path,body ? {method:"POST",body:JSON.stringify(body),
      headers:{Origin:box.base,"Content-Type":"application/json","X-ECN-UI":"1"}} : {});
    const value=await res.json();
    assert.equal(res.status,200,JSON.stringify(value.error));
    return value;
  };
  let task;
  for(let tries=0;tries<160 && !task;tries++) {
    task=(await api("/api/jarvis/tasks")).find(item=>item.status==="COMPLETED");
    if(!task) await delay(40);
  }
  assert.ok(task);
  const rowId=task.rowId;
  const current=await api(url+"?rowId="+rowId);
  await api(url+"/correct",{rowId,kind:"approval",revision:current.revision,basis:current.selected.basis,
    text:correction,reason:"Print changed."});
  const control="/api/jarvis/control";
  await api(control,{version:0,confirmed:true,changes:{dailyLimit:12}});
  await box.start();
  const panel=await api(control);
  assert.equal(panel.learning.corrections,1);
  assert.equal(panel.settings.find(s=>s.key==="dailyLimit").value,12);
  assert.equal((await api(url)).corrections[0].text,correction);
  assert.deepEqual((await api("/api/jarvis/tasks/"+task.id)).learningGuide,[]);
  assert.deepEqual(box.state().writes,[]);
});

test("reviewed corrections reach matching rows, review tools and scoped chat, and can be suspended and revoked",async t=>{
  const {store,call,ask}=await start(t);
  const before=store.readRows();
  for (const rowId of ["1000","1001"]) {
    const {revision,selected}=await call(url+"?rowId="+rowId);
    const input={rowId,basis:selected.basis,revision,kind:"sap",text:correction,reason:"Print changed."};
    await call(url+"/correct",input,403,"https://example.com");
    await call(url+"/correct",input);
    await call(url+"/correct",input,409);
  }
  const view=await call(url);
  const [{id,basis,status}]=view.rules;
  assert.equal(status,"candidate");
  assert.deepEqual((await call("/api/rows/1002")).learningGuide,[]);
  assert.ok(!(await ask("What have you learned for ECN 20261117-03?")).answer.includes(correction));
  const initialStamp=(await call("/api/state")).learningStamp;
  await call(url+"/publish",{revision:view.revision,id,basis,text:advice});
  assert.notEqual((await call("/api/state")).learningStamp,initialStamp);
  assert.equal((await call("/api/jarvis/chat?rowId=1002")).learningEnabled,true);
  for (const path of ["/api/rows/1002","/api/rows/1002/ai-review","/api/rows/1002/sap-plan","/api/approvals/1002"]) {
    const {learningGuide}=await call(path);
    assert.equal(learningGuide[0].text,advice);
    assert.equal(learningGuide[0].sources.length,2);
  }
  for (const question of ["What have you learned for ECN 20261117-03?","Что ты запомнил для ECN 20261117-03?","ECN 20261117-03"]) {
    const reply=await ask(question);
    assert.ok(reply.answer.includes(advice),reply.answer);
    assert.equal(reply.mode,"local");
    assert.ok(reply.sources.some(s=>s.url==="/jarvis/learning?rowId=1002&category=sap" && s.detail.includes("20261117-01")));
  }
  for (const question of ["New ECNs","ECN 20261117-04","What have you learned?","Comments for ECN 20261117-03"])
    assert.ok(!(await ask(question)).answer.includes(advice));
  const control="/api/jarvis/control";
  await call(control,{confirmed:true,version:0,changes:{learning:"disabled"}});
  await call(url,undefined,403);
  assert.equal((await call("/api/rows/1002")).learningGuide,undefined);
  assert.match((await ask("What have you learned for ECN 20261117-03?")).answer,/disabled/);
  await call(control,{confirmed:true,version:1,changes:{learning:"advisory"}});
  const active=await call(url);
  assert.equal(active.rules[0].status,"published");
  await call(url+"/revoke",{revision:active.revision,id,basis:active.rules[0].basis});
  assert.deepEqual((await call("/api/rows/1002")).learningGuide,[]);
  assert.ok(!(await ask("ECN 20261117-03")).answer.includes(advice));
  assert.deepEqual(store.readRows(),before);
});

test("the control panel shows only reported token counts, separately from the background allowance",async t=>{
  const {call}=await start(t);
  for (const usage of [{input_tokens:40,output_tokens:5},{input_tokens:-1,output_tokens:2},null,{input_tokens:22,output_tokens:4}]) {
    const fetchImpl=async()=>Response.json({status:"completed",usage,
      output:[{type:"message",content:[{type:"output_text",text:'{"result":"private output"}'}]}]});
    await requestStructured({model:"test-model",key:"mock-secret",content:[{type:"input_text",text:"private prompt"}],fetchImpl});
  }
  const panel=await call("/api/jarvis/control");
  assert.deepEqual(panel.sessionTokens,[{model:"test-model",responses:2,input:62,output:9}]);
  assert.deepEqual(panel.usage,{daily:0,monthly:0});
  assert.doesNotMatch(JSON.stringify(panel),/mock-secret|private prompt|private output/);
});

test("learning rejects unknown routes and writes without valid evidence",async t=>{
  const {call}=await start(t);
  await call(url+"/constructor",{},404);
  await call(url+"/correct/extra",{},404);
  await call(url+"?rowId=9999",undefined,404);
  await call(url+"/correct",{rowId:"1000",kind:"approval",revision:0,basis:"fake",text:"Route",reason:"Print"},400);
  assert.equal((await call(url)).revision,0);
});
