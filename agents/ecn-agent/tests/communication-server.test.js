import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

test("the running server restores communication choices, filters by row and never sends email drafts",{timeout:30000},async t=>{
  const sandbox=await createJarvisSandbox({communication:true});t.after(()=>sandbox.close());await sandbox.start();
  const get=async path=>(await fetch(sandbox.base+path)).json();
  const route="/api/followups",view=()=>get(route+"?row=1000");
  const post=(action,body)=>fetch(sandbox.base+route+"/"+action,{method:"POST",headers:{Origin:sandbox.base,"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify(body)});
  const system=await get("/api/jarvis/status");
  assert.equal(system.communicationEnabled,true);assert.ok(system.agents.some(a=>a.id==="communication-agent"));
  assert.equal((await fetch(sandbox.base+"/communication.js")).status,200);
  for(let n=0;n<120 && !(await view()).lastSyncAt;n++)await delay(40);
  assert.equal((await post("analyze",{})).status,202);
  let result;
  for(let n=0;n<120;n++){result=await view();if(result.requests.length)break;await delay(40);}
  assert.equal(result.requests.length,2,JSON.stringify(result.waiting));assert.equal(result.sendMode,"CONFIRM");
  assert.equal((await get(route+"?row=1200")).requests.length,0);
  assert.equal((await fetch(sandbox.base+route+"?row=invalid")).status,400);
  const [first,second]=result.requests;
  const mark={rowId:first.rowId,key:first.key,basis:first.basis,channel:"teams",note:"Private synthetic note."};
  assert.equal((await post("answer",mark)).status,200);
  const style={tone:"direct",greeting:"Hello,",closing:"Thank you,"};
  assert.equal((await post("preferences",style)).status,200);
  await sandbox.start();
  const restored=await view();assert.equal(restored.answers[0].note,mark.note);assert.deepEqual(restored.style,style);
  assert.deepEqual(restored.requests.map(q=>q.key),[second.key]);assert.equal(restored.items.length,1);
  const q=restored.requests[0];
  const draft=await (await post("email-draft",{rowId:q.rowId,key:q.key,basis:q.basis,audience:"supplier"})).json();
  assert.equal(draft.to,"");assert.match(draft.body,/Hello,/);assert.doesNotMatch(draft.body,/Private synthetic note/);
  assert.deepEqual(sandbox.state().writes,[]);assert.deepEqual(sandbox.state().communicationCalls,["synthetic-communication"]);
});
