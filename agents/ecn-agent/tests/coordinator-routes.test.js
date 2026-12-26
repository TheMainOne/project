import test from "node:test";
import assert from "node:assert/strict";
import { rawSheet, SHEET_ID } from "./fixtures.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { createApprovals } from "../src/approvals.js";
import { createLearning } from "../src/learning/service.js";
import { createKnowledgeRuntime } from "../src/knowledge/runtime.js";
import { digest } from "../src/ai/knowledge.js";
import { withLanguage } from "../src/i18n.js";
import { coordinatorDecision, validateCoordinatorRules } from "../src/routing/coordinator.js";

const five=["Marketing & Project Management","Engineering","Quality","Materials","Pricing"];
const official=digest("test-base");
const makePack=()=>({format:1,sheetId:SHEET_ID,official,version:1,confirmedAt:"2026-12-17T00:00:00Z",
  rules:["inspection-release","inspection-flag","cgs-new"].map(id=>({
    id,title:{ru:"Правило",en:"Rule"},reason:{ru:"Проверь согласующих",en:"Review approvers"},
    examples:["20260301-01"],departments:id==="cgs-new" ? five : ["Quality"],
  }))});
const pack=validateCoordinatorRules(makePack());
const release="Three manufacturing lots have been accepted, does not need to be flagged for inspection, and can be received in without the Q-block.";
const add="Please flag item for incoming inspection and add the below to the inspection text.\nCheck dimensions for the next three shipments.";
const newCgs='""""Please set up new part number for attached CGS order.\nCGS material number given and NDS cost below.';
const decision=(description,ecnType="Change",extra={})=>coordinatorDecision({
  status:"Initial Review",ecnNumber:"20261127-01",ecnType,description,...extra,
},pack);

test("only an explicit acceptance plus release or a routine flag qualifies for Quality",()=>{
  for (const text of [release,"3 lots accepted. Remove the incoming inspection flag.",
    "Three lots have been accepted. Remove from incoming inspection.",
    "Три партии приняты, снять флаг входного контроля."]) {
    const d=decision(text);
    assert.equal(d?.rule.id,"inspection-release",text);assert.equal(d.manual,false,text);
  }
  assert.equal(decision("Please remove this item from Incoming Inspection, as three lots have been accepted. Thank you!").manual,false);
  assert.equal(decision("Please remove this item from Incoming Inspection, as we have already completed inspections on three lots. Thank you!").manual,true);
  for (const text of [add,"Set the incoming inspection flag.", "Add incoming inspection text: Check height.",
    "Flag item for incoming inspection and add text.",
    "Установить флаг входного контроля и добавить текст."]) {
    const d=decision(text);
    assert.equal(d?.rule.id,"inspection-flag",text);assert.equal(d.manual,false,text);
  }
  for (const text of [
    "Remove from incoming inspection. Three inspections completed.",
    "Three manufacturing lots have been accepted. DO NOT REMOVE FROM INCOMING INSPECTION",
    "Three lots have not been accepted. Remove the incoming inspection flag.",
    release+" Please also remove PO text.",
    "Flag item for incoming inspection due to various visual and aesthetic defects.",
    add+" Also change the packaging.",add+" Look for holes in bottles.",
    "UPDATE PO TEXT AND FLAG FOR INCOMING INSPECTION",
    "Place item on incoming inspection due to possible packaging debris.",
    "Установить флаг входного контроля. Обнаружены дефекты.",
  ]) assert.equal(decision(text)?.manual,true,text);
  assert.equal(decision(add,"Change",{discussions:[{comments:[{text:"Extra work"}]}]}).manual,true);
  assert.equal(decision(add,"Change",{attachments:[{name:"QA_defects.pdf"}]}).manual,true);
  assert.equal(decision(add,"Change",{approvals:[{department:"Production",contacts:[{}]}]}).manual,true);
  assert.equal(decision(release,"Change",{status:"Approved"}),null);
  assert.equal(decision(release,"Delete"),null);
});

test("new CGS order includes Pricing, not every reference to CGS or a 934 code",()=>{
  for (const text of [newCgs,"Please set up these new part numbers for attached CGS order.",
    "Create a new Custom Glass Shop material number.","Создать новый номер материала по заказу CGS."]) {
    const d=decision(text,"New");
    assert.deepEqual(d?.rule.departments,five,text);assert.equal(d.manual,false);
  }
  assert.equal(decision(newCgs+" No pricing required.","New").manual,true);
  assert.equal(decision(newCgs,"Change"),null);
  assert.equal(decision("Create a drawing for a CGS item.","New"),null);
  assert.equal(decision("Set up new material 9340000000.","New"),null);
  assert.equal(decision("Check if we need a new CGS part number.","New"),null);
  assert.throws(()=>validateCoordinatorRules({...makePack(),rules:[...makePack().rules,...makePack().rules]}));
  const wrong=makePack();wrong.rules[0].departments=["not-an-approved-department"];
  assert.throws(()=>validateCoordinatorRules(wrong));
});

async function fixture(t,review) {
  const data=makePack(),head={official,coordinatorRoutes:digest(data)};
  const runtime=createKnowledgeRuntime({
    requiredHead:async()=>({...head}),official:async version=>({version,documents:[],sections:[]}),
    json:async id=>{assert.equal(id,digest(data));return data;},
    readRows:async()=>({approval_memory:[],approval_memory_uses:[]}),
  });
  await runtime.refresh();
  const config={sheetId:SHEET_ID,knowledgeSource:runtime,databasePath:":memory:",jarvisEnabled:true,
    jarvisApprovalReviewEnabled:review,jarvisLearningEnabled:true,jarvisApprovalMemoryEnabled:true,openaiKey:"unused",token:"unused"};
  const raw=rawSheet();
  for(const [,id] of APPROVALS)Object.assign(raw.columns.find(c=>String(c.id)===id),{
    type:"CONTACT_LIST",contactOptions:[{name:"User",email:"user@example.org"}],
  });
  const local=normalizeSheet(raw),row=local.rows[0];
  const store={row:()=>row,readRows:()=>[row],getMeta:key=>key==="sheet" ? local : true,addEvent(){},
    shared:{get:()=>null,revision:()=>0}};
  const learning=createLearning({config,store});
  const calls=[];
  const unexpected=async()=>{calls.push("external");throw new Error("No external requests expected");};
  const api={put:unexpected},reader={readActionContext:unexpected};
  const approvals=createApprovals({config,store,runExclusive:fn=>fn(),analyze:unexpected,requestRouting:unexpected,
    api,reader,refresh:async()=>{},guidance:r=>learning.guidance(r)});
  t.after(async()=>{await approvals.close();await runtime.close();});
  function set(description,ecnType="Change"){
    row.ecnType=ecnType;row.description=description;
    row.fields.find(f=>f.columnId===FIELDS.description).value=description;
  }
  const columns=raw.columns;
  columns.find(c=>String(c.id)===FIELDS.status).options=["Initial Review","Sent for Approvals"];
  const live={row,columns:local.columns,raw:{...raw.rows[0],columns}};
  return {runtime,head,config,set,approvals,calls,learning,row,api,reader,live};
}

for(const review of [true,false]) test("coordinator decisions work offline, reviewed routing = "+review,async t=>{
  const {runtime,head,config,set,approvals,calls,learning,row}=await fixture(t,review);
  set(newCgs,"New");
  const a=approvals.detail(row.id);
  assert.deepEqual(a.plan.choices.map(c=>c.department),five);
  assert(a.plan.choices.every(c=>!c.email));
  assert.equal(a.plan.review.status,"RULE_APPLIED");
  assert.equal(a.plan.stages[1].assessed,false);
  assert.equal(a.plan.stages[2].assessed,false);
  assert.equal(learning.overview().rules.length,3);
  assert.equal(learning.summary().active,3);
  assert.equal(learning.guidance(row)[0].title,"Правило");
  const en=withLanguage("en",()=>approvals.detail(row.id));
  assert.equal(en.plan.note,"Review approvers");assert.equal(en.basis,a.basis);
  await approvals.generate(row.id,true,{input:{basis:a.basis}});
  set(release);
  const b=approvals.detail(row.id);
  assert.deepEqual(b.plan.choices.map(c=>c.department),["Quality"]);
  set(add+" Inspect for cracks.");
  const c=approvals.detail(row.id);
  assert.deepEqual(c.plan.choices,[]);
  assert.equal(c.plan.review.status,"NEEDS_HUMAN_REVIEW");
  assert.deepEqual(approvals.readyPlans([row]),[]);
  await approvals.generate(row.id,false);
  assert.deepEqual(learning.guidance(row)[0].departments,[]);
  set(release);config.jarvisLearningEnabled=false;
  assert.equal(approvals.detail(row.id).plan,null);
  config.jarvisLearningEnabled=true;
  head.official=digest("revised");await runtime.refresh();
  assert.equal(approvals.detail(row.id).plan,null);
  assert.equal(learning.summary().active,0);
  head.official=official;delete head.coordinatorRoutes;
  await assert.rejects(approvals.confirm(row.id,{basis:b.basis,contacts:[]}),{status:409});
  assert.equal(approvals.detail(row.id).plan,null);
  assert.deepEqual(calls,[]);
});

test("confirmation checks the current request and honors the edited departments",async t=>{
  const {set,approvals,calls,row,api,reader,live}=await fixture(t,false);
  set(newCgs,"New");
  const initial=approvals.detail(row.id);
  const contacts=initial.groups.map(g=>({department:g.department,
    email:["Quality","Production"].includes(g.department) ? "user@example.org" : ""}));
  const input={basis:initial.basis,contacts};
  reader.readActionContext=async()=>({...live,row:{...row,discussions:[{comments:[{id:"7",text:"Additional work"}]}]}});
  await assert.rejects(approvals.confirm(row.id,input),{status:409});
  assert.deepEqual(calls,[]);
  reader.readActionContext=async()=>live;
  api.put=async(id,cells)=>{
    calls.push(cells);
    row.status="Sent for Approvals";
    for (const a of row.approvals) {
      const email=contacts.find(c=>c.department===a.department).email;
      a.contacts=email ? [{email}] : [];
    }
  };
  api.read=async()=>live;
  assert.equal((await approvals.confirm(row.id,input)).state,"sent");
  assert.equal(calls.length,1);
  assert.deepEqual(calls[0].map(c=>String(c.columnId)),[FIELDS.status,APPROVALS[2][1],APPROVALS[5][1]]);
  const [result]=approvals.learningExamples();
  assert.deepEqual(result.suggested,five);
  assert.deepEqual(result.departments,["Quality","Production"]);
});
