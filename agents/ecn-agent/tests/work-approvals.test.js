import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { mountApprovals } from "../public/work-approvals.js";

// jsdom is installed in the project root, outside the standalone agent.
const { JSDOM } = await import("jsdom").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !error.message.includes("'jsdom'")) throw error;
  return {};
});
const ui = { skip: !JSDOM && "Requires the project root dependencies" };
const row = { id:"1000", ecnNumber:"20261223-01", status:"Initial Review" };
const detail = {
  id:row.id, number:row.ecnNumber, basis:"original",
  groups:[
    { id:"1", department:"Engineering", restricted:true, current:"a@example.org", options:[
      {email:"a@example.org",name:"Alex"}, {email:"b@example.org",name:"Blair"}
    ] },
    { id:"2", department:"Quality", restricted:false, current:"", options:[] },
    { id:"3", department:"Materials", restricted:true, current:"c@example.org", options:[] }
  ],
  plan:{ choices:[{department:"Engineering",email:"a@example.org",reason:"Drawing update"}] }
};

function setup(t,request,ecn=row) {
  const { window }=new JSDOM('<div id="editor"></div>');
  const doc=window.document;
  Object.assign(window.HTMLDialogElement.prototype,{
    showModal(){this.open=true;},
    close(){this.open=false;this.dispatchEvent(new window.Event("close"));}
  });
  window.HTMLElement.prototype.scrollIntoView=()=>{};
  const previous={document:globalThis.document,Option:globalThis.Option};
  Object.assign(globalThis,{document:doc,Option:window.Option});
  const writes=[];
  t.mock.method(globalThis,"fetch",async (url,init)=>{
    const path=url.slice("/api/approvals".length);
    if (init.method==="POST") writes.push({path,body:JSON.parse(init.body),header:init.headers["X-ECN-UI"]});
    return request(path);
  });
  const state={writes,sent:0,find:selector=>doc.querySelector(selector)};
  const view=mountApprovals(state.find("#editor"),ecn,{
    onReady(next){state.action=next;},
    onSent(){state.sent++;}
  });
  t.after(()=>{
    view.destroy();
    window.close();
    for (const [key,value] of Object.entries(previous)) {
      if (value===undefined) delete globalThis[key];
      else globalThis[key]=value;
    }
  });
  state.change=(selector,value)=>{
    const field=state.find(selector);
    field.value=value;
    field.dispatchEvent(new window.Event("input",{bubbles:true}));
  };
  return state;
}

test("ECN workspace reviews the edited list and dispatches only on explicit confirmation",ui,async t=>{
  const s=setup(t,path=>Response.json(path==="/1000" ? detail : {state:"sent",number:row.ecnNumber}));
  await tick();
  s.change("#recipient-1","b@example.org");
  s.find(".other-departments .department-toggle input").click();
  await tick();
  assert.equal(s.action.disabled,true);
  s.change("#recipient-2","qa@example.org");
  s.find("#recipient-3").closest(".approval-department").querySelector(".department-toggle input").click();
  await tick();
  assert.equal(s.action.disabled,false);
  s.action.submit();
  const confirmation=s.find("dialog").textContent;
  for (const email of ["b@example.org","qa@example.org","c@example.org"]) assert.ok(confirmation.includes(email));
  s.find("dialog button").click();
  assert.deepEqual(s.writes,[]);
  s.action.submit();
  s.find("dialog .primary").click();
  await tick();
  assert.deepEqual(s.writes,[{path:"/1000/confirm",header:"1",body:{basis:"original",contacts:[
    {department:"Engineering",email:"b@example.org"},
    {department:"Quality",email:"qa@example.org"},
    {department:"Materials",email:""}
  ]}}]);
  assert.equal(s.sent,1);
  assert.equal(s.action,null);
});

test("unconfirmed ECN dispatch is verified via the ledger without resending",ui,async t=>{
  const s=setup(t,path=>{
    if(path==="/1000/confirm")return Response.json({error:"Unknown result"},{status:409});
    if(path==="")return Response.json([{id:row.id,unconfirmed:true}]);
    if(path==="/1000/verify")return Response.json({state:"sent",number:row.ecnNumber});
    return Response.json(detail);
  });
  await tick();
  const stale=s.action;
  stale.submit();
  s.find("dialog .primary").click();
  await tick();
  assert.equal(s.sent,0);
  assert.equal(s.action,null);
  stale.submit();
  assert.equal(s.find("dialog"),null);
  s.find(".wa-content button.primary").click();
  await tick();
  assert.equal(s.sent,1);
  assert.deepEqual(s.writes.map(w=>w.path),["/1000/confirm","/1000/verify"]);
});

test("an ECN beyond Initial Review displays recorded responses without a dispatch action",ui,t=>{
  const s=setup(t,()=>assert.fail("No approval call expected"),{...row,status:"Sent for Approvals",
    approvals:[{department:"Engineering",contacts:[{name:"Alex"}],status:"Approved"}]});
  assert.match(s.find(".wa-response").textContent,/Engineering.*Alex.*Approved/);
  assert.equal(s.action,null);
});
