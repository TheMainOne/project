import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as tick } from "node:timers/promises";
import { createReviewComposer } from "../public/work-review.js";
import { mountCard } from "../public/work-card.js";
import { guidanceCard } from "../src/guidance/service.js";

const {JSDOM}=await import("jsdom").catch(e=>{
  if (e.code==="ERR_MODULE_NOT_FOUND" && e.message.includes("'jsdom'")) return {};
  throw e;
});
const ui={skip:!JSDOM && "Requires project root dependencies"};
const row={id:"41",ecnNumber:"20261226-01",status:"Approved",ecnType:"Change",site:"0071",
  description:"Please remove this item from Incoming Inspection, as we have already completed inspections on three lots."};
const email="review@example.test";
function fixture(t,changes={}) {
  const {window}=new JSDOM("<main><section></section></main>");
  window.HTMLDialogElement.prototype.showModal=function(){this.open=true;};
  const previous={document:globalThis.document,confirm:globalThis.confirm};
  Object.assign(globalThis,{document:window.document,confirm:()=>false});
  const main=document.querySelector("main");
  const container=main.querySelector("section");
  const find=selector=>main.querySelector(selector);
  const log=[];
  const preview={basis:"version",number:row.ecnNumber,department:"Purchasing",email,action:"purchasing",
    operationId:"op",text:"Hi @"+email+", please complete the Purchasing Review for ECN "+row.ecnNumber+". Thank you!",
    contacts:[{email,name:"Buyer",reason:"<em>owner</em>"}],...changes};
  const guide=guidanceCard(row,{kb:{version:"a",sections:[]}});
  t.mock.method(globalThis,"fetch",async (path,init)=>{
    if (path==="/api/rows/41") return Response.json(row);
    if (path.startsWith("/api/guidance/")) return Response.json(guide);
    const method=path.split("/").at(-1);
    log.push({method,input:JSON.parse(init.body)});
    return Response.json(method==="prepare" ? preview : {status:"sent"});
  });
  const composer=createReviewComposer(main,row.id,()=>{});
  t.after(()=>{
    composer.destroy();
    window.close();
    for (const [key,value] of Object.entries(previous)) {
      if (value===undefined) delete globalThis[key]; else globalThis[key]=value;
    }
  });
  const render=()=>composer.render(container,guide.executionPlan,true);
  const input=(selector,value)=>{
    const el=find(selector);
    el.value=value;
    el.dispatchEvent(new window.Event("input",{bubbles:true}));
  };
  return {main,find,log,composer,render,input,guide};
}

test("overview keeps required actions visible, groups routine checks and links to two editable plan questions",ui,async t=>{
  const {main,find,log,guide}=fixture(t);
  const plan=guide.executionPlan;
  plan.editable=true;
  plan.questions=["planningReview","sap","bom"].map((id,i)=>({id,label:id+"?",value:"",targets:[id],rank:(i+1)%3,
    options:[{value:"yes",label:"Yes"},{value:"no",label:"No"}]}));
  plan.impactAnalysis.push({id:"documents",status:"check",label:"Verify attachments"});
  guide.analysisOutdated=true;
  const page={id:row.id,tab:"overview",page:"workspace",state:{rows:[row]},feed:{byId:new Map(),waiting:[]}};
  const card=mountCard(main,page,{refresh(){},notify(){}});
  t.after(()=>card.destroy());
  await tick();
  const buttons=main.querySelectorAll('#overview button[data-do^="focusQuestion:"]');
  assert.deepEqual([...buttons].map(b=>b.dataset.do),["focusQuestion:planningReview","focusQuestion:sap"]);
  assert.match(find("#overview .workLink").textContent,/Purchasing/);
  assert.match(find("#overview details").textContent,/Verify attachments/);
  assert.equal(find("#overview details").open,false);
  assert.match(find("#overview [role=status]").textContent,/OpenAI/);
  assert.ok(find('#plan select[data-question="planningReview"]'));
  assert.deepEqual(log,[]);
});

test("review requests appear on overview and action plan, never before approval",ui,async t=>{
  const {find,main,log}=fixture(t);
  const page={id:row.id,tab:"overview",page:"approvals",state:{rows:[row],reviewRequestsEnabled:true},
    feed:{byId:new Map(),waiting:[]}};
  const card=mountCard(main,page,{refresh(){},notify(){}});
  await tick();
  assert.match(find("#review-requests").textContent,/Purchasing Review/);
  for (const tab of ["overview","plan","approvals"]) {
    page.tab=tab;
    card.switchTab();
    assert.equal(find("#review-requests").hidden,tab==="approvals");
  }
  assert.deepEqual(log,[]);
  card.destroy();
  const panel=document.createElement("section");
  const c=createReviewComposer(main,row.id,()=>{});
  for (const status of ["Initial Review","Sent for Approvals","ON HOLD"]) {
    const guide=guidanceCard({...row,status},{kb:{version:"a",sections:[]}});
    c.render(panel,guide.executionPlan,true);
    assert.equal(panel.children.length,0);
  }
});

test("changing the recipient preserves an edited draft across a refresh and only explicit confirmation sends",ui,async t=>{
  const {find,composer,log,input,render}=fixture(t);
  render();
  find("section button").click();
  await tick();
  assert.deepEqual(log.map(x=>x.method),["prepare"]);
  assert.equal(find("dialog em"),null);
  input("#review-body",find("#review-body").value+" My note.");
  input("#review-email","new@example.test");
  render();
  assert.equal(composer.hasDraft(),true);
  assert.equal(composer.canLeave(),false);
  assert.match(find("#review-body").value,/@new@example.test.*My note/);
  find("dialog .primary").click();
  assert.equal(log.length,1);
  assert.match(find(".reviewPreview").textContent,/new@example.test/);
  const send=find("dialog .primary");
  send.click();
  send.click();
  await tick();
  assert.equal(log.length,2);
  assert.equal(log[1].input.confirmed,true);
  assert.equal(log[1].input.email,"new@example.test");
  assert.match(log[1].input.text,/My note/);
  assert.equal(composer.hasDraft(),false);
});

test("optional checks require attestation and a closed draft never posts",ui,async t=>{
  const {find,log,render}=fixture(t,{needsConfirmation:true});
  render();
  find("section button").click();
  await tick();
  find("dialog .primary").click();
  assert.equal(find(".reviewPreview").hidden,true);
  find("dialog [type=checkbox]").checked=true;
  find("dialog .primary").click();
  assert.equal(find(".reviewPreview").hidden,false);
  find("dialog .panelHead button").click();
  assert.equal(find("dialog"),null);
  assert.equal(log.length,1);
});

test("an uncertain request offers receipt verification without a second send",ui,async t=>{
  const {find,log,render}=fixture(t,{blocked:"Pending confirmation",canVerify:true});
  render();
  find("section button").click();
  await tick();
  assert.equal(find("#review-body"),null);
  find("dialog .pad button").click();
  await tick();
  assert.deepEqual(log.map(x=>x.method),["prepare","verify"]);
  assert.equal(log[1].input.operationId,"op");
});

test("delivery and the review clock replace the send button after sync",ui,t=>{
  const {find,composer,log}=fixture(t);
  const container=find("section");
  const plan=guidanceCard(row,{kb:{version:"a",sections:[]}}).executionPlan;
  const current={reviewStatuses:{purchasing:"sent"},reviewDeadlines:[
    {action:"purchasing",owner:email,phase:"waiting",dueDate:"2026-12-29",overdue:true}]};
  composer.render(container,plan,true,current);
  assert.equal(find("section button"),null);
  assert.match(find(".reviewDue").textContent,/review@example.test/);
  assert.match(find(".reviewDue").textContent,/29/);
  assert.match(find("section a").href,/implementation-monitor\?rowId=41/);
  current.reviewDeadlines[0]={action:"purchasing",phase:"review",next:"Read the reply"};
  composer.render(container,plan,true,current);
  assert.match(container.textContent,/Read the reply/);
  assert.equal(find(".reviewDue"),null);
  assert.deepEqual(log,[]);
});
