import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { APPROVALS, FIELDS } from "../src/smartsheet.js";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

test("normal server persists a reviewed route, stages edited recipients, and writes only after explicit confirmation", {timeout:30000},async t=>{
  const sandbox=await createJarvisSandbox({approvalRouting:true});
  t.after(()=>sandbox.close());await sandbox.start();
  async function api(path,body,code=200) {
    const response=await fetch(sandbox.base+path,body===undefined ? {} : {method:"POST",headers:{
      Origin:sandbox.base,"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
    const data=await response.json();assert.equal(response.status,code,JSON.stringify(data));return data;
  }
  let task;
  for(let i=0;i<160 && !task;i++) {
    task=(await api("/api/jarvis/tasks")).find(t=>t.status==="COMPLETED");
    if(!task)await delay(40);
  }
  assert.ok(task);
  const path="/api/approvals/"+task.rowId, original=await api(path);
  assert.equal(original.plan,null);
  const analyzed=await api(path+"/analyze",{basis:original.basis,attachmentIds:[]});
  assert.equal(analyzed.plan.review.status,"PASS");
  assert.deepEqual(analyzed.plan.choices.map(c=>c.department),["Engineering"]);
  assert.deepEqual(analyzed.plan.stages.map(p=>p.departments[0].department),["Engineering","Quality","Materials"]);
  assert.deepEqual(sandbox.state().writes,[]);
  await sandbox.start();
  const reviewed=await api(path);assert.equal(reviewed.basis,analyzed.basis);
  assert.deepEqual(sandbox.state().routingCalls,["ecn_approval_analyst","ecn_approval_independent"]);
  assert.equal((await api("/api/jarvis/status")).approvalReviewEnabled,true);
  const contacts=reviewed.groups.map(g=>({department:g.department,email:g.department==="Production" ? "reviewer@example.test" : ""}));
  await api(path+"/confirm",{basis:original.basis,contacts},409);
  const action=await api("/api/jarvis/tasks/"+task.id+"/actions",{type:"approval.dispatch",sourceVersion:task.sourceVersion,
    payload:{basis:reviewed.basis,contacts}});
  assert.equal(action.status,"WAITING_FOR_USER");assert.deepEqual(sandbox.state().writes,[]);
  assert.equal((await api("/api/jarvis/actions/"+action.id+"/confirm",{version:action.version})).status,"COMPLETED");
  const production=Number(APPROVALS.find(([name])=>name==="Production")[1]);
  assert.deepEqual(sandbox.state().writes,[{type:"approval",cells:[
    {columnId:Number(FIELDS.status),value:"Sent for Approvals",strict:true},
    {columnId:production,value:"reviewer@example.test",strict:true},
  ]}]);
});
