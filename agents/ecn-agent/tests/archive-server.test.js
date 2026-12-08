import test from "node:test";
import assert from "node:assert/strict";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

test("archive dashboard is manual and only confirmed precedents reach the normal approval page",async t=>{
  const box=await createJarvisSandbox({archive:true});t.after(()=>box.close());await box.start();
  async function api(path,body,status=200){
    const res=await fetch(box.base+path,body===undefined ? {} : {method:"POST",headers:{Origin:box.base,"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify(body)});
    const data=await res.json();assert.equal(res.status,status,JSON.stringify(data));return data;
  }
  const base="/api/jarvis/archive";
  assert.equal((await api("/api/jarvis/status")).archiveEnabled,true);
  assert.equal((await fetch(box.base+"/jarvis/archive")).status,200);
  assert.equal((await api(base)).total,0);assert.deepEqual(box.state().archiveCalls,[]);
  const denied=await fetch(box.base+base+"/analyze",{method:"POST",body:"{}"});assert.equal(denied.status,403);
  assert.deepEqual(box.state().archiveCalls,[]);
  await api(base+"/analyze",{site:"0071"});
  const d=await api(base+"/8101");assert.equal(d.state,"draft");
  const selection={id:d.id,revision:d.revision};
  await api(base+"/edit",{...selection,statement:"Coordinator approved this example.",referenceId:d.referenceId});
  await api(base+"/publish",{items:[selection]},409);
  await t.waitFor(async()=> (await api("/api/approvals")).some(r=>r.id==="1000"),{timeout:6000});
  const before=await api("/api/approvals/1000");assert.equal(before.precedents,undefined);
  await api(base+"/publish",{items:[{id:d.id,revision:(await api(base+"/8101")).revision}]});
  const after=await api("/api/approvals/1000");assert.equal(after.basis,before.basis);
  const cases=after.precedents;
  assert.equal(cases[0].statement,"Coordinator approved this example.");
  assert.equal(cases[0].number,d.row.number);
  const calls=box.state().archiveCalls.length;await box.start();
  assert.equal((await api(base+"/8101")).state,"published");
  assert.equal(box.state().archiveCalls.length,calls);
  await api(base+"/revoke",{id:d.id,revision:(await api(base+"/8101")).revision});
  assert.equal((await api("/api/approvals/1000")).precedents,undefined);
  assert.deepEqual(box.state().writes,[]);
});
test("disabled archive cannot be triggered via the dashboard",async t=>{
  const box=await createJarvisSandbox();t.after(()=>box.close());await box.start();
  const path="/api/jarvis/archive";
  assert.equal((await fetch(box.base+"/jarvis/archive")).status,404);
  assert.equal((await fetch(box.base+path)).status,404);
  const res=await fetch(box.base+path+"/analyze",{method:"POST",headers:{Origin:box.base,"X-ECN-UI":"1","Content-Type":"application/json"},body:"{}"});
  assert.equal(res.status,404);assert.deepEqual(box.state().writes,[]);
});
