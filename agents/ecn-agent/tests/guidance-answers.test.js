import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { openStore } from "../src/store.js";
import { withLanguage } from "../src/i18n.js";
import { guidanceFor } from "../src/guidance/service.js";
import { EXECUTION_PREFIX } from "../src/guidance/execution.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

const id="1000", key=EXECUTION_PREFIX+id;
const sections=[
  [20,"Source change catalog","Materials"],[21,"Source change custom","Materials, Quality"],
  [30,"Catalog packaging change","Engineering"],[31,"Custom packaging change","Engineering, Quality"],
].map(([line,name,departments])=>({document:"matrix",id:"kb:matrix:"+line,heading:"DWKID-7206 · строка "+line+" · "+name,
  text:"Pre-Approval: "+departments+"\nImplementation Review: Materials - Supply Chain\nCompletion Notification: Customer Service"}));
const step=(card,action)=>card.executionPlan.stages.flatMap(stage=>stage.items).find(item=>item.id===action);
const answer=(card,name)=>card.executionPlan.questions.find(q=>q.id===name)?.value;
const payload=(card,answers)=>({version:card.executionPlan.version,answers});

function setup(ctx,detail) {
  const config={sheetId:SHEET_ID,jarvisEnabled:true,knowledgeSource:{official:()=>({version:"test",sections})},
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  ctx.after(()=>store.close());
  const sheet=normalizedSheet();
  Object.assign(sheet,{commentsLoaded:true,attachmentsLoaded:true});
  const sync=patch=>{
    Object.assign(sheet.rows[0],patch);
    sheet.version++;
    store.saveSheet(sheet,store.beginRun());
  };
  sync({ecnNumber:"20261222-01",status:"Initial Review",ecnType:"Change",description:"Replace packaging material.",
    approvals:[],discussions:[],attachments:[]});
  const context={config,store,approvals:detail && {detail:()=>detail}};
  const read=(input,operation)=>guidanceFor(id,context,input,operation);
  const save=(card,answers)=>read(payload(card,answers),"answers");
  return {context,store,sync,read,save};
}

test("answers refine the proposed route and execution plan without editing a reviewed approval form or the sheet",async ctx=>{
  const detail={plan:{review:{status:"PASS"},choices:[{department:"Finance",email:"reviewer@example.test"}]}};
  const original=structuredClone(detail);
  const {store,read,save}=setup(ctx,detail);
  const row=store.row(id), initial=await read();
  assert.equal(store.getMeta(key),null);
  assert.deepEqual(initial.route.departments,["Finance"]);
  assert.deepEqual(initial.route.matrixRows,[30,31]);
  const custom=await save(initial,{productType:"custom",supplier:"no",pgs:"yes",drawing:"no"});
  assert.deepEqual(custom.route.matrixRows,[31]);
  assert.deepEqual(custom.route.departments,["Engineering","Quality"]);
  assert.equal(custom.route.manual,true);
  assert.equal(step(custom,"packagingSpec").status,"required");
  assert.equal(step(custom,"drawings").status,"notRequired");
  assert.equal(step(custom,"pir"),undefined);
  const sourced=await save(custom,{supplier:"yes",depletion:"yes"});
  assert.deepEqual(sourced.route.matrixRows,[21,31]);
  assert.equal(answer(sourced,"productType"),"custom");
  assert.equal(step(sourced,"stock").status,"required");
  for (const action of ["planning","purchasing","pir","sourceList"]) assert.equal(step(sourced,action).status,"check",action);
  assert.deepEqual(store.row(id),row);
  assert.deepEqual(detail,original);
  assert.deepEqual(store.getMeta(key).answers,{productType:"custom",supplier:"yes",pgs:"yes",drawing:"no",depletion:"yes"});
  assert.deepEqual(store.getMeta(key).history,[]);
});

test("a batch must be current and valid as a whole, and clearing one answer preserves the others",async ctx=>{
  const {read,save,store}=setup(ctx);
  const first=await read();
  const saved=await save(first,{supplier:"yes",productType:"catalog"});
  const previous=store.getMeta(key);
  await assert.rejects(save(first,{supplier:"no"}),{status:409});
  for (const answers of [{},{unknown:"yes",supplier:"no"},{productType:"yes"},{supplier:true},{customerConsent:"no"},
    {supplier:["yes"]},JSON.parse('{"__proto__":"yes"}')]) {
    await assert.rejects(save(saved,answers),{status:400});
  }
  assert.deepEqual(store.getMeta(key),previous);
  const partial=await save(saved,{supplier:""});
  assert.equal(answer(partial,"supplier"),"");
  assert.equal(answer(partial,"productType"),"catalog");
  assert.deepEqual(partial.route.matrixRows,[30]);
  assert.equal(step(partial,"pir"),undefined);
  const cleared=await save(partial,{productType:""});
  assert.deepEqual(cleared.route.matrixRows,first.route.matrixRows);
  assert.deepEqual(store.getMeta(key).answers,{});
  assert.ok((await read()).executionPlan.questions.every(q=>!q.value));
});

test("changes to the ECN invalidate answers even when the same questions still apply",async ctx=>{
  const {sync,read,save,store}=setup(ctx);
  const saved=await save(await read(),{supplier:"yes",productType:"custom"});
  const before=store.getMeta(key);
  sync({description:"Replace packaging material for the second lot."});
  const refreshed=await withLanguage("en",()=>read());
  assert.equal(answer(refreshed,"supplier"),"");
  assert.equal(answer(refreshed,"productType"),"");
  assert.ok(refreshed.warnings.some(w=>/scope.*changed/i.test(w)));
  assert.deepEqual(refreshed.route.matrixRows,[30,31]);
  assert.equal(step(refreshed,"pir"),undefined);
  await assert.rejects(save(saved,{supplier:"no"}),{status:409});
  assert.deepEqual(store.getMeta(key),before);
  await save(refreshed,{supplier:"no"});
  assert.deepEqual(store.getMeta(key).answers,{supplier:"no"});
  sync({ecnNumber:"20261222-02"});
  assert.equal(answer(await read(),"supplier"),"");
});

test("manual decisions survive unrelated answers and clears, but a changed requirement needs review",async ctx=>{
  const {read,save}=setup(ctx);
  const first=await read();
  const decision=await read({version:first.executionPlan.version,action:"packagingSpec",decision:"waive",reason:"Confirmed with owner"});
  await assert.rejects(save(first,{drawing:"yes"}),{status:409});
  const extra=await save(decision,{drawing:"yes"});
  const cleared=await save(extra,{drawing:""});
  for (const card of [extra,cleared]) {
    const item=step(card,"packagingSpec");
    assert.equal(item.recheck,false);
    assert.equal(item.status,"notRequired");
    assert.equal(item.manual.reason,"Confirmed with owner");
    assert.deepEqual(card.executionPlan.history,decision.executionPlan.history);
  }
  const changed=await save(cleared,{pgs:"yes"});
  assert.equal(step(changed,"packagingSpec").recheck,true);
  assert.equal(step(changed,"packagingSpec").status,"check");
  await assert.rejects(read({version:cleared.executionPlan.version,action:"packagingSpec",decision:"reset"}),{status:409});
});

test("HTTP answers require the local UI, support cross-language refresh and reject edits on a closed ECN",async ctx=>{
  const {context,store,sync}=setup(ctx);
  const server=createPanelServer(context);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  ctx.after(()=>server.close());
  const origin="http://127.0.0.1:"+server.address().port;
  const path=origin+"/api/guidance/"+id;
  const get=async()=>(await fetch(path+"?lang=en")).json();
  const send=(data,headers={})=>fetch(path+"/answers?lang=ru",{method:"POST",body:JSON.stringify(data),
    headers:{origin,"x-ecn-ui":"1","content-type":"application/json",...headers}});
  const first=await get(), input=payload(first,{productType:"custom",pgs:"yes"});
  assert.equal((await send(input,{origin:"https://invalid.example"})).status,403);
  assert.equal((await send(input,{"x-ecn-ui":"0"})).status,403);
  assert.equal((await send(input,{"content-type":"text/plain"})).status,415);
  assert.equal((await send(payload(first,{productType:"invalid"}))).status,400);
  assert.equal(store.getMeta(key),null);
  const response=await send(input);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("content-language"),"ru");
  const saved=await response.json();
  assert.equal(answer(saved,"productType"),"custom");
  assert.equal((await send(input)).status,409);
  const reopened=await get();
  assert.equal(reopened.executionPlan.version,saved.executionPlan.version);
  assert.deepEqual(reopened.route.matrixRows,[31]);
  assert.equal(step(reopened,"packagingSpec").status,"required");
  sync({status:"Complete and Closed"});
  assert.equal((await send(payload(await get(),{pgs:"no"}))).status,403);
  assert.equal(store.getMeta(key).revision,1);
});
