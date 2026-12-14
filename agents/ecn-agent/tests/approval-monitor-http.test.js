import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";

const path = "/api/jarvis/approval-monitor";
const assets = [
  ["/jarvis/approval-monitor","text/html"],
  ["/approval-monitor.js","text/javascript"],
  ["/approval-monitor.css","text/css"],
];
const recipient = {rowId:"1000",department:"Engineering"};
const confirm = {...recipient,basis:"a".repeat(64),text:"@engineer@example.test Please review ECN 20261201-01."};
const verify = {...recipient,operationId:"a3f1a2b3-4532-4789-baaa-123456789012"};

async function fixture(t, enabled=true) {
  const calls = [];
  const overview = {thresholds:[3,5,10],items:[{...recipient,status:"pending",days:6}]};
  const approvalMonitor = {
    summary() {return {pending:1,delayed:1,remindersEnabled:true};},
    overview() { calls.push(["overview"]); return overview; },
    async confirm(input) { calls.push(["confirm",input]); return {status:"uncertain"}; },
    async verify(input) { calls.push(["verify",input]); return {status:"sent"}; },
  };
  const server = createPanelServer({
    config:{publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),
      jarvisEnabled:true,jarvisApprovalMonitorEnabled:enabled,jarvisActionsEnabled:true},
    jarvis:{getStatus:()=>({enabled:true}),actions:{}},
    approvalMonitor:enabled ? approvalMonitor : undefined,
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    const closed = once(server,"close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const base = "http://127.0.0.1:"+server.address().port;
  const get = route => fetch(base+route);
  function post(command,input,overrides={}) {
    const headers = new Headers({Origin:base,"Content-Type":"application/json","X-ECN-UI":"1"});
    for (const [key,value] of Object.entries(overrides)) {
      if (value===null) headers.delete(key);
      else headers.set(key,value);
    }
    return fetch(base+path+"/"+command,{method:"POST",headers,
      body:typeof input==="string" ? input : JSON.stringify(input)});
  }
  return {get,post,calls,overview};
}

test("approval monitoring serves its dashboard and reading it never sends reminders",async t=>{
  const {get,calls,overview} = await fixture(t);
  const status=await (await get("/api/jarvis/status")).json();
  assert.equal(status.approvalMonitorEnabled,true);
  assert.deepEqual(status.approvalSummary,{pending:1,delayed:1,remindersEnabled:true});
  for (const [route,mime] of assets) {
    const response = await get(route);
    assert.equal(response.status,200,route);
    assert.equal(response.headers.get("content-type").split(";")[0],mime);
    const body = await response.text();
    assert.ok(body.trim().length);
    if (mime==="text/html") {
      assert.match(body,/\/approval-monitor\.js/);
      assert.match(body,/\/approval-monitor\.css/);
    }
  }
  const response = await get(path);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  assert.deepEqual(await response.json(),overview);
  assert.deepEqual(calls,[["overview"]]);
});

test("a confirmed reminder and verification are separate operations and forward exactly the selected inputs",async t=>{
  const {post,calls} = await fixture(t);
  const sent = await post("confirm",confirm);
  assert.equal(sent.status,200);
  assert.deepEqual(await sent.json(),{status:"uncertain"});
  const checked = await post("verify",verify);
  assert.equal(checked.status,200);
  assert.deepEqual(await checked.json(),{status:"sent"});
  assert.deepEqual(calls,[["confirm",confirm],["verify",verify]]);
});

test("approval reminders require the local origin and UI header, reject extra fields and unknown commands",async t=>{
  const {get,post,calls} = await fixture(t);
  for (const [operation,body] of [["confirm",confirm],["verify",verify]]) {
    for (const override of [{Origin:null},{Origin:"https://example.invalid"},{"X-ECN-UI":null},{"X-ECN-UI":"0"}]) {
      assert.equal((await post(operation,body,override)).status,403);
    }
    assert.equal((await post(operation,body,{"Content-Type":"text/plain"})).status,415);
    assert.equal((await post(operation,"{")).status,400);
    assert.equal((await post(operation,recipient)).status,400);
    assert.equal((await post(operation,{...body,rowId:"not-a-row"})).status,400);
    assert.equal((await post(operation,{...body,department:" "})).status,400);
    assert.equal((await post(operation,{...body,email:"other@example.test"})).status,400);
    assert.equal((await get(path+"/"+operation)).status,404);
    assert.equal((await post(operation+"/other",body)).status,404);
  }
  assert.equal((await post("confirm",{...confirm,basis:"invalid"})).status,400);
  assert.equal((await post("confirm",{...confirm,text:"a".repeat(10001)})).status,400);
  assert.equal((await post("verify",{...verify,operationId:"invalid"})).status,400);
  assert.equal((await post("send",confirm)).status,404);
  assert.deepEqual(calls,[]);
});

test("disabling the approval monitor removes its assets and API while Command Center remains available",async t=>{
  const {get,post,calls} = await fixture(t,false);
  const status = await (await get("/api/jarvis/status")).json();
  assert.equal(status.enabled,true);
  assert.equal(Boolean(status.approvalMonitorEnabled),false);
  for (const [route] of assets) assert.equal((await get(route)).status,404,route);
  assert.equal((await get(path)).status,404);
  assert.equal((await post("confirm",confirm)).status,404);
  assert.equal((await post("verify",verify)).status,404);
  assert.deepEqual(calls,[]);
});
