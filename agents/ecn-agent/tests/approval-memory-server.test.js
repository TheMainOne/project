import test from "node:test";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { APPROVALS, FIELDS } from "../src/smartsheet.js";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

function panelApi(box) {
  return async (path, body, expectedStatus = 200) => {
    const response = await fetch(box.base + path, body === undefined ? {} : {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-ECN-UI": "1", Origin: box.base },
      body: JSON.stringify(body),
    });
    const data = await response.json();
    assert.equal(response.status, expectedStatus, JSON.stringify(data));
    return data;
  };
}

test("direct confirmation of a saved selection sends one update for a row with no discussions", async t => {
  const box = await createJarvisSandbox({ approvalMemory: true });
  t.after(() => box.close());
  await box.start();
  const api = panelApi(box);
  await t.waitFor(async () => (await api("/api/approvals")).some(row => row.id === "1000"));

  const path = "/api/approvals/1000";
  const detail = await api(path);
  const departments = ["Marketing & Project Management", "Engineering", "Quality", "Materials", "Production"];
  const email = "reviewer@example.test";
  const contacts = detail.groups.map(({ department }) => ({
    department, email: departments.includes(department) ? email : "",
  }));
  const saved = await api(path + "/memory", {
    action: "save", reason: "Packaging change", revision: detail.memory.revision, contacts,
  });
  assert.equal(saved.memory.status, "case");
  assert.deepEqual(box.state().threads, []);
  assert.deepEqual(box.state().writes, []);

  const confirmation = { basis: saved.basis, contacts: saved.memory.record.contacts };
  assert.equal((await api(path + "/confirm", confirmation)).state, "sent");
  await api(path + "/confirm", confirmation, 409);
  const writes = box.state().writes;
  assert.equal(writes.length, 1);
  assert.equal(writes[0].type, "approval");
  const values = Object.fromEntries(writes[0].cells.map(cell => [cell.columnId, cell.value]));
  assert.deepEqual(values, {
    [FIELDS.status]: "Sent for Approvals",
    ...Object.fromEntries(APPROVALS.filter(([department]) => departments.includes(department)).map(([, id]) => [id, email])),
  });
});

test("review, Command Center and the ordinary approval API share private corrections and enforce current confirmation", {timeout:45000},async t=>{
  const box=await createJarvisSandbox({approvalMemory:true,approvalRouting:true});
  t.after(()=>box.close());
  box.addRowWhileStopped();box.addRowWhileStopped();await box.start();
  const api=panelApi(box);
  async function save(id,department) {
    const path="/api/approvals/"+id, state=await api(path);
    return api(path+"/memory",{action:"save",reason:"Synthetic private decision",revision:state.memory.revision,
      contacts:selection(state,department)});
  }
  function selection(state,department) {
    return state.groups.map(g=>({department:g.department,email:g.department===department ? "reviewer@example.test" : ""}));
  }
  let task;
  for(let i=0;i<140 && !task;i++) {
    task=(await api("/api/jarvis/tasks")).find(t=>t.rowId==="1000" && t.status==="COMPLETED");
    if(!task)await delay(50);
  }
  assert.ok(task);
  assert.equal((await api("/api/jarvis/status")).approvalMemoryEnabled,true);
  const path="/api/approvals/1000", actions="/api/jarvis/tasks/"+task.id+"/actions";
  const stage=(state,department,status=200)=>api(actions,{type:"approval.dispatch",sourceVersion:task.sourceVersion,
    payload:{basis:state.basis,contacts:selection(state,department)}},status);
  const verify=action=>"/api/jarvis/actions/"+action.id+"/confirm";
  const before=await api(path);
  const old=await stage(before,"Engineering");
  await save("1001","Quality");
  const second=await save("1002","Quality");
  const rule={action:"publish",revision:second.memory.revision,token:second.memory.suggestion.token};
  const denied=await fetch(box.base+"/api/approvals/1002/memory",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(rule)});
  assert.equal(denied.status,403);
  await api("/api/approvals/1002/memory",rule);
  const awaitingReview=await api(path);
  assert.equal(awaitingReview.memory.status,"review");
  assert.equal((await api(actions)).find(a=>a.id===old.id).status,"STALE");
  await api(verify(old),{version:old.version},409);
  assert.deepEqual(box.state().writes,[]);
  assert.deepEqual(box.state().routingCalls || [],[]);
  const reviewed=await api(path+"/analyze",{basis:awaitingReview.basis,attachmentIds:[]});
  assert.equal(reviewed.plan.review.status,"PASS");
  assert.equal(reviewed.memory.status,"review");
  assert.match(reviewed.memory.problems.join(" "),/по процедуре/);
  await stage(reviewed,"Quality",409);
  await api(path+"/confirm",{basis:reviewed.basis,contacts:selection(reviewed,"Quality")},409);
  await save("1001","Engineering");
  const revised=await save("1002","Engineering");
  await api("/api/approvals/1002/memory",{action:"publish",revision:revised.memory.revision,token:revised.memory.suggestion.token});
  assert.equal((await api(path)).memory.status,"rule");
  const decided=await save("1000","Engineering");
  await box.start();
  const current=await api(path);
  assert.equal(current.basis,decided.basis);
  assert.equal(current.memory.record.reason,"Synthetic private decision");
  const final=await stage(current,"Engineering");
  assert.deepEqual(box.state().writes,[]);
  assert.equal((await api(verify(final),{version:final.version})).status,"COMPLETED");
  assert.equal(box.state().writes.length,1);
  const [confirmed]=(await api("/api/approvals/memory")).rules;
  assert.equal(confirmed.uses[0].id,"1000");
  await api("/api/approvals/memory",{action:"revoke",key:confirmed.key,version:confirmed.version});
  await api("/api/approvals/memory",{action:"revoke",key:confirmed.key,version:confirmed.version},409);
  assert.equal(box.state().writes.length,1);
});
