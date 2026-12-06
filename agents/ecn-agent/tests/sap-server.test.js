import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";
import { bom, material, plant } from "./support/sap-fixture.js";

const path="/api/rows/1000/sap-plan";
test("SAP plan endpoint is opt-in and the disabled agent is absent from the registry",async t=>{
  const sandbox=await createJarvisSandbox();t.after(()=>sandbox.close());await sandbox.start();
  assert.equal((await fetch(sandbox.base+path)).status,404);
  const state=await (await fetch(sandbox.base+"/api/state")).json();
  assert.equal(state.sapPlanEnabled,false);
  const jarvis=await (await fetch(sandbox.base+"/api/jarvis/status")).json();
  assert.ok(!jarvis.agents.some(a=>a.id==="sap-master-data"));
});
test("the normal server exposes per-ECN sourced SAP plans, accepts only local requests and restores the same plan after restart",{timeout:30000},async t=>{
  const sandbox=await createJarvisSandbox({sapPlans:true});t.after(()=>sandbox.close());await sandbox.start();
  const get=async p=>(await fetch(sandbox.base+p)).json();
  const post=(body,origin=sandbox.base)=>fetch(sandbox.base+path,{method:"POST",headers:{Origin:origin,"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify(body)});
  let initial;
  for(let n=0;n<120 && !initial?.basis;n++) {initial=await get(path);if(!initial.basis)await delay(40);}
  assert.ok(initial?.basis);assert.equal(initial.latest,null);
  const payload={basis:initial.basis,attachmentIds:[]};
  assert.equal((await post(payload,"https://example.test")).status,403);
  assert.equal((await post({...payload,attachmentIds:["800"]})).status,400);
  assert.equal((await post({...payload,basis:"a".repeat(64)})).status,409);
  assert.equal((await fetch(sandbox.base+path,{method:"PUT"})).status,404);
  assert.equal((await get("/api/state")).sapPlanEnabled,true);
  const jarvis=await get("/api/jarvis/status");assert.ok(jarvis.agents.some(a=>a.taskType==="sap.plan"));
  const response=await post(payload),result=await response.json();assert.equal(response.status,200,JSON.stringify(result));
  assert.equal(result.latest.status,"PASS");
  const [step]=result.latest.plan.steps;
  assert.deepEqual([step.material.quote,step.plant.quote,step.rule.id],[material,plant,bom.id]);
  await sandbox.start();const restored=await get(path);assert.deepEqual(restored.latest,result.latest);
  assert.deepEqual(sandbox.state().sapCalls,[{role:"ecn_sap_analyst",model:"test"},{role:"ecn_sap_independent",model:"synthetic-verifier"}]);
  assert.deepEqual(sandbox.state().writes,[]);
});
