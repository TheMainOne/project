import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { mountApprovals } from "../public/work-approvals.js";
import { mountCard } from "../public/work-card.js";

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

test("the ECN card requests a fresh analysis after confirmation and updates the form without dispatch",ui,async t=>{
  const {window}=new JSDOM("<main></main>");
  const root=window.document.querySelector("main");
  const previous={document:globalThis.document,Option:globalThis.Option,confirm:globalThis.confirm};
  const ecn={...row,intakeVersion:"v1",attachments:[{id:"12"}],intakeBudget:{daily:15,dailyLimit:50,monthly:36,monthlyLimit:200}};
  const page={id:row.id,tab:"approvals",page:"approvals",state:{rows:[ecn]},feed:{byId:new Map([[row.id,{eligible:true,row:ecn}]]),waiting:[]}};
  const writes=[],dialogs=[];
  let confirmed=false,limited=false;
  Object.assign(globalThis,{document:window.document,Option:window.Option,confirm:m=>{dialogs.push(m);return confirmed;}});
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    if (init.method==="POST") {
      writes.push({path,body:JSON.parse(init.body)});
      if (limited) return Response.json({error:"Daily limit reached"},{status:429});
      ecn.intakeVersion="v2";
      ecn.numberedAI={status:"ANALYZING",sourceVersion:"v2",enabled:true};
      return Response.json({status:"QUEUED",sourceVersion:"v2"},{status:202});
    }
    if (path==="/api/rows/1000") return Response.json(ecn);
    if (path==="/api/approvals/1000") return Response.json(ecn.numberedAI?.result ?
      {...detail,groups:detail.groups.map(g=>({...g,current:""})),plan:{numberedAI:true,choices:ecn.numberedAI.result.intake.choices}}:detail);
    return Response.json({error:"No guidance"},{status:404});
  });
  const find=selector=>root.querySelector(selector);
  const view=mountCard(root,page,{notify(){},refresh(){}});
  t.after(()=>{
    view.destroy();window.close();
    for (const [key,value] of Object.entries(previous)) {
      if(value===undefined) delete globalThis[key];else globalThis[key]=value;
    }
  });
  await tick();
  assert.match(find("[data-do=intake]").textContent,/OpenAI/);
  const recipient=find("#recipient-1");
  recipient.value="b@example.org";
  recipient.dispatchEvent(new window.Event("input",{bubbles:true}));
  await view.analyze();
  assert.match(dialogs[0],/15\/50.*36\/200/);
  assert.match(dialogs[0],/Несохранённые/);
  assert.equal(writes.length,0);
  confirmed=limited=true;
  await view.analyze();
  assert.equal(find("#recipient-1").value,"b@example.org");
  assert.match(find("[role=alert]").textContent,/Daily limit/);
  limited=false;
  await Promise.all([view.analyze(),view.analyze()]);
  assert.equal(writes.length,2);
  assert.deepEqual(writes[1],{path:"/api/jarvis/intake/1000",body:{version:"v1",confirmed:true}});
  assert.ok(find("[data-do=intake]").disabled);
  assert.equal(find("[data-do=submit]"),null);
  const choices=[{department:"Engineering",email:"b@example.org",reason:"Drawing <test>"}];
  ecn.numberedAI={...ecn.numberedAI,status:"COMPLETED",result:{id:"test-result",model:"test",coverage:[],sources:[],
    intake:{choices,manual:true,observations:[{readable:true,text:"Verified"}],total:1,sections:88},
    analysis:{summary:{text:"Test",sources:[]},questions:[],approvers:[],nextSteps:[]}}};
  await view.update(true);await tick();
  assert.equal(find("#recipient-1").value,"b@example.org");
  assert.match(find("[data-do=intake]").textContent,/Повторить/);
  page.tab="overview";view.switchTab();
  assert.match(find("#overview").textContent,/b@example.org/);
  assert.equal(find("#overview test"),null);
  assert.equal(writes.length,2);
});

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

const routeCheck={
  status:"confirmed",modelMismatch:true,reason:"Incoming Inspection · 3 lots accepted",
  evidence:["Inspection log <img src=x>"],
  history:{eligible:9,confirmed:8,strong:true,routes:[{departments:["Quality"],count:8,examples:["20260311-03"]}]},
};

test("both ECN tabs separate checked Pre-Approval from AI notes, later roles and archive choices",ui,async t=>{
  const {window}=new JSDOM("<main></main>");
  const root=window.document.querySelector("main");
  const previous={document:globalThis.document,Option:globalThis.Option};
  Object.assign(globalThis,{document:window.document,Option:window.Option});
  const choices=[{department:"Quality",email:"qa@example.org",reason:"Three lots",source:"Coordinator"}];
  const intake={choices,routeCheck,observations:[],total:0,sections:88};
  const note=text=>({text,sources:[]});
  const analysis={summary:note("Review log"),changes:[note("Remove the flag")],questions:[note("Check PO text")],
    approvers:[note("Pre-Approval · Materials"),note("Implementation Review · Materials")],nextSteps:[note("Update SAP")]};
  const ecn={...row,numberedAI:{status:"COMPLETED",enabled:true,result:{id:"same",model:"test",coverage:[],sources:[],analysis,intake}}};
  const page={id:row.id,tab:"overview",page:"workspace",state:{rows:[ecn]},feed:{byId:new Map([[row.id,{eligible:true,row:ecn}]]),waiting:[]}};
  const requests=[];
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    requests.push(init.method);
    if (path==="/api/rows/1000") return Response.json(ecn);
    if (path==="/api/approvals/1000") return Response.json({
      ...detail,groups:detail.groups.map(g=>({...g,current:""})),plan:{...intake,numberedAI:true}
    });
    return Response.json({error:"No guidance"},{status:404});
  });
  const view=mountCard(root,page,{notify(){},refresh(){}});
  t.after(()=>{
    view.destroy();window.close();
    for (const [key,value] of Object.entries(previous)) {
      if(value===undefined) delete globalThis[key];else globalThis[key]=value;
    }
  });
  await tick();
  const find=selector=>root.querySelector(selector);
  const overview=find("#overview");
  const check=find("#overview .route-check");
  assert.match(check.textContent,/Pre-Approval.*Quality/);
  assert.match(check.querySelector(".route-review").textContent,/Предложение ИИ/);
  assert.match(check.textContent,/8\/9/);
  assert.match(check.textContent,/20260311-03/);
  assert.equal(check.querySelector("img"),null);
  assert.doesNotMatch(check.textContent,/Materials|SAP|Check PO text/);
  assert.match(overview.querySelector("section.review-notes").textContent,/Remove the flag/);
  assert.equal(overview.querySelector("details.review-notes[open]"),null);
  assert.doesNotMatch(overview.textContent,/Pre-Approval · Materials/);
  assert.ok(Array.from(overview.querySelectorAll(".review-notes:not([open])"))
    .some(n=>n.textContent.includes("Implementation Review · Materials")));
  page.tab="approvals";view.switchTab();await tick();
  assert.equal(find("#editor .route-check").textContent,check.textContent);
  assert.equal(find("#recipient-2").value,"qa@example.org");
  assert.equal(find("#recipient-3").disabled,true);
  // Updating a verification on an unchanged result ID must refresh the form.
  intake.routeCheck={status:"unverified",reason:"Changed evidence",evidence:[]};
  await view.update(true);await tick();
  assert.match(find("#editor .route-check").textContent,/Changed evidence/);
  assert.equal(find("#recipient-2").disabled,true);
  assert.equal(find("#editor .route-check .flag"),null);
  assert.ok(!requests.includes("POST"));
});

test("unverified routes preserve sheet assignments without preselecting archived or raw AI recipients",ui,async t=>{
  const data={...detail,groups:detail.groups.map(g=>g.department==="Engineering"?g:{...g,current:""}),
    learnedRoute:{departments:["Quality"],conflicts:false},
    plan:{numberedAI:true,choices:[{department:"Materials",email:"c@example.org"}],
      routeCheck:{...routeCheck,status:"unverified",reason:"Conflicting scope"}}};
  const s=setup(t,()=>Response.json(data));
  await tick();
  assert.match(s.find(".route-check").textContent,/Conflicting scope/);
  assert.match(s.find(".panelHead").textContent,/Smartsheet · Engineering/);
  assert.equal(s.find("#recipient-1").value,"a@example.org");
  assert.equal(s.find("#recipient-1").disabled,false);
  assert.equal(s.find("#recipient-2").disabled,true);
  assert.equal(s.find("#recipient-3").disabled,true);
  assert.deepEqual(s.writes,[]);
});

test("an unconfirmed draft is visible for review but neither the draft nor learned roles become recipients",ui,async t=>{
  const groups=detail.groups.map(g=>({...g,current:""}));
  const plan={numberedAI:true,choices:[{department:"Quality",email:"qa@example.org"}],
    routeCheck:{...routeCheck,status:"review",reason:"Verify scope"}};
  const data={...detail,groups,plan,learnedRoute:{departments:["Engineering"],conflicts:false}};
  const s=setup(t,()=>Response.json(data));
  await tick();
  assert.match(s.find(".route-departments").textContent,/Quality/);
  assert.equal(s.find(".department-toggle input:checked"),null);
  assert.equal(s.find("#recipient-2").disabled,true);
  assert.deepEqual(s.writes,[]);
});

test("manual review keeps an explicit ECN correction separate from the route proposal",ui,async t=>{
  const groups=detail.groups.map(g=>({...g,current:""}));
  const contacts=groups.map(g=>({department:g.department,email:g.department==="Engineering"?"b@example.org":""}));
  const record={kind:"case",version:1,at:"2026-12-20",reason:"Case-specific review",sources:[],contacts};
  const plan={numberedAI:true,choices:[{department:"Quality",email:"qa@example.org"}],
    routeCheck:{...routeCheck,status:"review",reason:"Scope needs checking"}};
  const data={...detail,groups,plan,memory:{status:"case",record,problems:[]}};
  const s=setup(t,()=>Response.json(data));
  await tick();
  assert.match(s.find(".route-check").textContent,/Scope needs checking/);
  assert.match(s.find(".panelHead").textContent,/поправка/);
  assert.equal(s.find("#recipient-1").value,"b@example.org");
  assert.equal(s.find("#recipient-1").disabled,false);
  assert.equal(s.find("#recipient-2").disabled,true);
  assert.deepEqual(s.writes,[]);
});
