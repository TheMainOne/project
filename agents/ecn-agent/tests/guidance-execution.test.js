import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { openStore } from "../src/store.js";
import { createProjection } from "../src/operations/projection.js";
import { changed } from "../src/operations/model.js";
import { withLanguage } from "../src/i18n.js";
import { buildGuidanceStudy } from "../src/guidance/study.js";
import { guidanceCard, guidanceFor } from "../src/guidance/service.js";
import { EXECUTION_PREFIX } from "../src/guidance/execution.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

const kb={version:"v",sections:[30,32,39,43,48,49].map(id=>({id:"kb:handbook:"+id}))};
const base={id:"1000",ecnNumber:"20261222-01",status:"Initial Review",ecnType:"Change",
  description:"Replace existing packaging component with a new supplier alternative. Implement after depletion of current inventory."};
const config={sheetId:SHEET_ID,archiveSheetId:"8",jarvisEnabled:true,jarvisArchiveEnabled:true};
const all=plan=>plan.stages.flatMap(s=>s.items);
const step=(plan,id)=>all(plan).find(i=>i.id===id);
const card=(row,options={})=>guidanceCard({...base,...row},{kb,...options}).executionPlan;
const discussion=(text,createdAt="2026-12-22T15:00:00Z")=>[{id:"1",comments:[{id:"21",text,createdAt}]}];
function mockStore(row={...base}) {
  const memory=new Map();
  const get=key=>memory.get(key);
  return {row:()=>row,getMeta:get,shared:{get,update(key,fn){
    memory.set(key,fn(get(key)));
    return get(key);
  }},memory};
}
const save=(plan,action,decision="complete",reason="Reviewed with owner")=>({action,decision,reason,version:plan.version});

test("compound execution plan combines reasons, distinguishes signatures, and never executes a route",()=>{
  const plan=card({});
  assert.deepEqual(plan.stages.map(s=>s.id),["preApproval","implementation","review","notification","closure"]);
  assert.equal(plan.next.id,"preApproval");
  assert.equal(plan.total,new Set(all(plan).map(i=>i.id)).size);
  for (const id of ["planning","purchasing","bom","whereUsed","packagingSpec","packagingSpecApproval","drawings"])
    assert.ok(step(plan,id),id);
  assert.ok(step(plan,"customerImpact").sources.length>=3);
  assert.equal(step(plan,"customerNotification"),undefined);
  assert.equal(step(plan,"whereUsed").status,"required");
  assert.equal(step(plan,"verify").status,"blocked");
  assert.equal(card({status:"Sent for Approvals"}).next.id,"preApproval");
  const pending=card({status:"Approved",description:"Please update SAP.",implementation:"After Customer Approval"});
  assert.equal(pending.next.id,"customerSignoff");
  assert.equal(pending.next.stage,"notification");
});

test("conditional, waived and combined reviews do not silently become requirements or completed individual reviews",()=>{
  const plan=card({description:"If switching to a new vendor, update the BOM and create a new drawing. No customer notification is required.",
    fields:[{title:"Purchasing/Planning has reviewed",value:"true"}]});
  for (const id of ["drawings","bom","pir","purchasingPlanning"]) assert.equal(step(plan,id).status,"check",id);
  assert.equal(step(plan,"customerNotification").status,"notRequired");
  assert.notEqual(step(plan,"purchasing")?.status,"completed");
  const release=card({description:"Three manufacturing lots have been accepted, does not require the flag to inspect stock, and can be received in without the Q block."});
  assert.deepEqual(release.impacts.map(i=>i.id),["inspectionRelease"]);
  assert.deepEqual(step(release,"inspection").departments,["Quality"]);
  assert.equal(step(release,"qaBlock"),undefined);
  const adhesive=card({description:"Supplier needs to change the adhesive. This affects several SKUs.",implementation:"After Depletion of Stock"});
  assert.equal(step(adhesive,"planning").status,"check");
  assert.equal(step(adhesive,"purchasing").status,"check");
  assert.equal(step(adhesive,"pir"),undefined);
});

test("historical factor support excludes the current ECN and cannot close its work",()=>{
  const rows=new Map(Array.from({length:8},(_,i)=>[String(i),{
    ...base,id:String(i),closed:true,number:i===0 ? base.ecnNumber : "20260101-0"+i,
    discussions:discussion("BOM updated."),fields:[{title:"Purchasing has reviewed",value:"true"}],
  }]));
  const study=buildGuidanceStudy({rows,counts:{}},{...config,version:2,official:"v",sections:kb.sections});
  const plan=card({},{study});
  const bom=step(plan,"bom");
  assert.equal(bom.total,7);
  assert.equal(bom.count,7);
  assert.equal(bom.status,"likely");
  assert.ok(bom.examples.length && bom.examples.every(e=>e.archived && e.number!==base.ecnNumber));
  const waived=card({discussions:discussion("Purchasing review is not required.")},{study});
  assert.equal(step(waived,"purchasing").status,"notRequired");
});

test("decision basis is language independent, detects new evidence and protects concurrent updates",async()=>{
  const row={...base},store=mockStore(row);
  const read=(input,lang="ru")=>withLanguage(lang,async()=>(await guidanceFor(row.id,{store,config},input)).executionPlan);
  const first=await read();
  assert.equal(store.memory.size,0);
  const saved=await read(save(first,"planning","waive"),"en");
  assert.equal(step(saved,"planning").status,"notRequired");
  assert.equal(saved.history[0].label,"Planning review");
  assert.equal(saved.version,(await read()).version);
  await assert.rejects(read(save(first,"purchasing")),{status:409});
  row.discussions=discussion("BOM updated.");
  const refreshed=await read();
  assert.equal(step(refreshed,"planning").recheck,false);
  assert.equal(step(refreshed,"bom").status,"completed");
  await assert.rejects(read(save(saved,"purchasing")),{status:409});
  row.discussions=discussion("Please send to Planning for review.");
  const changed=await read();
  assert.equal(step(changed,"planning").recheck,true);
  assert.equal(step(changed,"planning").status,"check");
  const reset=await read(save(changed,"planning","reset",""));
  assert.ok(!step(reset,"planning").manual);
  assert.equal(reset.history.length,2);
  const original=store.shared.update;
  store.shared.update=(k,change)=>original(k,()=>change({revision:99}));
  await assert.rejects(read(save(reset,"planning")),{status:409});
  row.ecnNumber="20261222-99";
  assert.deepEqual((await read()).history,[]);
});

test("closure is gated by actual approval, complete sync and final verification, never waived",async()=>{
  const row={...base,description:"Add Quality Text: verify label."};
  const store=mockStore(row);
  const get=async input=>(await guidanceFor(row.id,{config,store},input)).executionPlan;
  const start=await get();
  await assert.rejects(get(save(start,"verify")),{status:400});
  row.status="Approved - Awaiting Further Action";
  row.attachmentsLoaded=false;
  const partial=await get(save(await get(),"inspection"));
  assert.equal(step(partial,"verify").status,"blocked");
  row.attachmentsLoaded=true;
  const ready=await get();
  assert.equal(ready.next.id,"verify");
  await assert.rejects(get(save(ready,"verify","waive")),{status:400});
  const done=await get(save(ready,"verify"));
  assert.equal(done.next.id,"close");
  await assert.rejects(get(save(done,"close")),{status:400});
  row.discussions=discussion("Please check the revision.");
  assert.equal((await get()).next.id,"verify");
  for (const status of ["Complete and Closed","Deleted/Canceled","Declined"]) {
    row.status=status;
    const closed=await get();
    assert.equal(closed.next,null);
    assert.equal(closed.editable,false);
    await assert.rejects(get(save(closed,"inspection")),{status:403});
  }
});

test("checklist decisions are respected until a later request, and follow-up marks stay separate",async()=>{
  const row={...base,status:"Approved"};
  const store=mockStore(row);
  const list={number:base.ecnNumber,revision:5,manual:{planning:{decision:"complete",at:"2026-12-01T00:00:00Z"}}};
  store.memory.set("jarvisChecklist/v1/1000",list);
  const read=async input=>(await guidanceFor(row.id,{store,config},input)).executionPlan;
  assert.equal(step(await read(),"planning").status,"completed");
  row.discussions=discussion("Please send to Planning for review.");
  const current=await read();
  assert.notEqual(step(current,"planning").status,"completed");
  await read(save(current,"planning","waive"));
  assert.equal(list.manual.planning.decision,"complete");
  assert.equal(list.revision,5);
});

test("the operational projection publishes only the decision and rolls back an unacknowledged write",ctx=>{
  const commits=[];
  let fail=false;
  const projection=createProjection("main",changes=>{
    if (fail) throw changed();
    commits.push(changes);
  });
  const store=openStore(null,SHEET_ID,{operations:{database:()=>projection.database},jarvisEnabled:true});
  ctx.after(()=>{store.close();projection.dispose();});
  const plan=card({},{store,enabled:true});
  const key=EXECUTION_PREFIX+base.id;
  const input=save(plan,"planning","waive");
  fail=true;
  assert.throws(()=>card({},{store,enabled:true,input}),{status:409});
  assert.equal(store.getMeta(key),null);
  fail=false;
  card({},{store,enabled:true,input});
  const commit=commits.at(-1);
  assert.equal(commit.length,1);
  assert.equal(commit[0].table,"meta");
  assert.equal(commit[0].row.key,key);
  assert.equal(JSON.parse(commit[0].row.value).manual.planning.decision,"waive");
  assert.ok(!commit[0].row.value.includes(base.description));
});

test("local HTTP decision endpoint requires trusted UI, bounded valid JSON and current version, and persists via shared store",async ctx=>{
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  const sheet=normalizedSheet();
  Object.assign(sheet,{commentsLoaded:true,attachmentsLoaded:true});
  Object.assign(sheet.rows[0],base,{discussions:[],attachments:[]});
  store.saveSheet(sheet,store.beginRun());
  const server=createPanelServer({store,config:{...config,publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  ctx.after(()=>{server.close();store.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const path=origin+"/api/guidance/1000";
  const get=async()=>(await (await fetch(path+"?lang=en")).json()).executionPlan;
  const post=(data,headers={})=>fetch(path+"/decision?lang=ru",{method:"POST",body:JSON.stringify(data),
    headers:{"content-type":"application/json","x-ecn-ui":"1",origin,...headers}});
  const start=await get(), input=save(start,"purchasing");
  assert.equal(store.getMeta(EXECUTION_PREFIX+"1000"),null);
  assert.equal((await post(input,{origin:"https://invalid.example"})).status,403);
  assert.equal((await post(input,{"x-ecn-ui":"0"})).status,403);
  assert.equal((await post(input,{"content-type":"text/plain"})).status,415);
  for (const data of [null,[],{...input,reason:" "},{...input,reason:"a".repeat(501)},{...input,secret:"no"},
    {...input,action:"preApproval"},{...input,decision:"send"},{...input,action:"__proto__"}])
    assert.equal((await post(data)).status,400);
  assert.equal((await post({...input,reason:"X".repeat(8193)})).status,413);
  assert.equal((await post(input)).status,200);
  assert.equal((await post(input)).status,409);
  assert.equal(step(await get(),"purchasing").status,"completed");
  assert.equal(store.getMeta(EXECUTION_PREFIX+"1000").revision,1);
  assert.deepEqual(store.row("1000").status,"Initial Review");
});
