import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";

async function fixture(t, { enabled = true, writes = true } = {}) {
  const task = { id:randomUUID(), rowId:"1000", sourceVersion:randomUUID(), status:"COMPLETED", history:[] };
  const action = { id:randomUUID(), taskId:task.id, version:randomUUID(), status:"WAITING_FOR_USER" };
  const calls = [];
  const jarvis = {
    getStatus:()=>({ enabled:true }), listTasks:()=>[task], getTask:id=>id === task.id ? task : null,
    retry:(id,version)=>{ calls.push(["retry",id,version]);return task; },
    actions:{
      list:id=>id === task.id ? [action] : [],
      propose:input=>{ calls.push(["propose",input]);return action; },
    },
  };
  for (const operation of ["confirm","verify","reject"]) {
    jarvis.actions[operation]=(id,input)=>{ calls.push([operation,id,input]);return action; };
  }
  const server = createPanelServer({
    config:{publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),jarvisActionsEnabled:writes},
    monitor:{status:()=>({})}, store:{state:()=>({})}, jarvis:enabled ? jarvis : undefined,
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections(); return new Promise(resolve=>server.close(resolve));});
  const base="http://127.0.0.1:"+server.address().port;
  const post=(path,body,options={})=>fetch(base+path,{
    method:"POST",headers:{Origin:base,"X-ECN-UI":"1","Content-Type":"application/json",...options},
    body:typeof body==="string" ? body : JSON.stringify(body),
  });
  return { jarvis, base, task, action, calls, post, taskPath:"/api/jarvis/tasks/"+task.id,
    actionPath:"/api/jarvis/actions/"+action.id };
}
test("Command Center serves its assets, task details and durable action history only with the core enabled",async t=>{
  const {base,task,taskPath,action}=await fixture(t);
  for(const [path,mime] of [["/jarvis","text/html"],["/jarvis.js","text/javascript"],["/jarvis.css","text/css"],["/approval-form.js","text/javascript"]]){
    const res=await fetch(base+path);
    assert.equal(res.status,200);assert.ok(res.headers.get("content-type").startsWith(mime));
  }
  assert.equal((await (await fetch(base+"/api/state")).json()).jarvisEnabled,true);
  assert.deepEqual(await (await fetch(base+"/api/jarvis/status")).json(),{enabled:true,actionsEnabled:true});
  assert.deepEqual(await (await fetch(base+"/api/jarvis/tasks")).json(),[task]);
  assert.deepEqual(await (await fetch(base+taskPath)).json(),task);
  assert.deepEqual(await (await fetch(base+taskPath+"/actions")).json(),[action]);
  assert.equal((await fetch(base+"/api/jarvis/tasks/"+randomUUID())).status,404);
  const off=await fixture(t,{enabled:false});
  for (const path of ["/jarvis","/jarvis.js","/api/jarvis/status","/api/jarvis/tasks"]) {
    assert.equal((await fetch(off.base+path)).status,404);
  }
  assert.equal((await (await fetch(off.base+"/api/state")).json()).jarvisEnabled,false);
});
test("staging a proposal cannot send it and every subsequent command requires its explicit proposal version",async t=>{
  const {post,task,taskPath,action,actionPath,calls}=await fixture(t);
  const proposals=[
    {sourceVersion:task.sourceVersion,type:"comment.send",payload:{text:"Synthetic comment"}},
    {sourceVersion:task.sourceVersion,type:"approval.dispatch",payload:{basis:"b".repeat(64),contacts:[{department:"Sample team",email:"test@example.invalid"}]}},
  ];
  for(const input of proposals) assert.equal((await post(taskPath+"/actions",input)).status,200);
  const approval={version:action.version};
  for(const command of ["confirm","reject","verify"]) assert.equal((await post(actionPath+"/"+command,approval)).status,200);
  assert.equal((await post(taskPath+"/retry",{version:task.sourceVersion})).status,200);
  assert.deepEqual(calls,[
    ...proposals.map(p=>["propose",{taskId:task.id,...p}]),
    ...["confirm","reject","verify"].map(command=>[command,action.id,approval]),["retry",task.id,task.sourceVersion],
  ]);
});
test("untrusted origins, malformed input, unknown operations and oversized requests never reach the executor", async t=>{
  const {base,post,task,taskPath,action,actionPath,calls}=await fixture(t);
  const url=actionPath+"/confirm", valid={version:action.version};
  assert.equal((await post(url,valid,{Origin:"https://example.invalid"})).status,403);
  assert.equal((await post(url,valid,{"X-ECN-UI":"0"})).status,403);
  assert.equal((await post(url,valid,{"Content-Type":"text/plain"})).status,415);
  assert.equal((await post(url,"{")).status,400);
  assert.equal((await post(url,{version:""})).status,400);
  assert.equal((await post(url,{...valid,auto:true})).status,400);
  assert.equal((await post(url," ".repeat(70000))).status,413);
  assert.equal((await fetch(base+url)).status,404);
  assert.equal((await post(actionPath+"/constructor",valid)).status,404);
  const input={sourceVersion:task.sourceVersion,type:"comment.send",payload:{text:"Test"}};
  for(const invalid of [{...input,taskId:randomUUID()},{...input,type:"sap.write"},{...input,payload:{text:"",override:true}}]){
    assert.equal((await post(taskPath+"/actions",invalid)).status,400);
  }
  assert.deepEqual(calls,[]);
});
test("disabling writes still allows an operator to verify a previous delivery or reject a pending proposal",async t=>{
  const {post,task,taskPath,action,actionPath,calls}=await fixture(t,{writes:false});
  const version={version:action.version};
  assert.equal((await post(taskPath+"/actions",{sourceVersion:task.sourceVersion,type:"comment.send",payload:{text:"Test"}})).status,403);
  assert.equal((await post(actionPath+"/confirm",version)).status,403);
  for(const op of ["verify","reject"]) assert.equal((await post(actionPath+"/"+op,version)).status,200);
  assert.deepEqual(calls.map(c=>c[0]),["verify","reject"]);
});
test("service failures propagate safe HTTP status without exposing private provider errors",async t=>{
  const {jarvis,post,task,taskPath}=await fixture(t);
  for(const [thrown,expected] of [[409,409],[500,500],[undefined,500]]){
    jarvis.retry=()=>{throw Object.assign(new Error("private upstream payload"),{status:thrown});};
    const res=await post(taskPath+"/retry",{version:task.sourceVersion});
    assert.equal(res.status,expected);
    assert.doesNotMatch((await res.json()).error,/private upstream/);
  }
});
