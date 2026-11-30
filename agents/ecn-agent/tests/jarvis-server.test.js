import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { APPROVALS, FIELDS } from "../src/smartsheet.js";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

test("normal server startup delivers a reviewed snapshot, persists confirmation across process restart and verifies both writes", {timeout:30000}, async t=>{
  const sandbox=await createJarvisSandbox();
  t.after(()=>sandbox.close());
  await sandbox.start();
  async function api(path,body) {
    const res=await fetch(sandbox.base+path,body===undefined ? {} : {method:"POST",headers:{
      Origin:sandbox.base,"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
    const result=await res.json();
    assert.equal(res.status,200,JSON.stringify(result));
    return result;
  }
  const tasks="/api/jarvis/tasks";
  async function currentTask(exceptId) {
    for (let tries=0;tries<250;tries++) {
      const match=(await api(tasks)).find(task=>task.status==="COMPLETED" && task.id!==exceptId);
      if (match) return match;
      await delay(30);
    }
    assert.fail("A fresh analysis did not reach the dashboard.");
  }
  assert.equal((await api("/api/state")).jarvisEnabled,true);
  assert.equal((await fetch(sandbox.base+"/jarvis")).status,200);
  const first=await currentTask();
  const detail=await api(tasks+"/"+first.id);
  assert.equal(detail.canPrepareApproval,true);
  assert.equal(detail.dueDate,null);
  assert.equal((await api(tasks+"/"+first.id+"/deadline",{version:first.sourceVersion,previousDueDate:null,dueDate:"2027-01-12"})).dueDate,"2027-01-12");
  assert.equal(detail.result.analysis.summary.text,"Synthetic review result");
  assert.ok(detail.result.sources.find(source=>source.id===detail.result.analysis.summary.sources[0]));
  const comment=await api(tasks+"/"+first.id+"/actions",{type:"comment.send",sourceVersion:first.sourceVersion,payload:{text:"Edited by operator"}});
  assert.equal(comment.status,"WAITING_FOR_USER");
  assert.equal((await api(tasks)).find(t=>t.id===first.id).needsConfirmation,true);
  assert.deepEqual(sandbox.state().writes,[]);
  await sandbox.start();
  assert.equal((await api(tasks+"/"+first.id)).dueDate,"2027-01-12");
  assert.equal((await api(tasks+"/"+first.id+"/actions"))[0].version,comment.version);
  assert.equal(sandbox.state().analyses,1);
  const confirm=action=>api("/api/jarvis/actions/"+action.id+"/confirm",{version:action.version});
  assert.equal((await confirm(comment)).status,"COMPLETED");
  assert.equal((await confirm(comment)).status,"COMPLETED");
  assert.equal((await api(tasks)).find(t=>t.id===first.id).needsConfirmation,false);
  const second=await currentTask(first.id);
  const approval=await api("/api/approvals/"+second.rowId);
  const contacts=approval.groups.map(g=>({department:g.department,email:g.department==="Engineering"?"reviewer@example.test":""}));
  const dispatch=await api(tasks+"/"+second.id+"/actions",{type:"approval.dispatch",sourceVersion:second.sourceVersion,payload:{basis:approval.basis,contacts}});
  assert.equal(dispatch.status,"WAITING_FOR_USER");
  assert.equal(sandbox.state().writes.length,1);
  assert.equal((await confirm(dispatch)).status,"COMPLETED");
  assert.equal((await confirm(dispatch)).status,"COMPLETED");
  const engineeringId=Number(APPROVALS.find(([department])=>department==="Engineering")[1]);
  assert.deepEqual(sandbox.state().writes,[{type:"comment",text:"Edited by operator"},
    {type:"approval",cells:[{columnId:Number(FIELDS.status),value:"Sent for Approvals",strict:true},
      {columnId:engineeringId,value:"reviewer@example.test",strict:true}]}]);
  const finalTask=await currentTask(second.id);
  assert.equal((await api(tasks+"/"+finalTask.id)).canPrepareApproval,false);
});
