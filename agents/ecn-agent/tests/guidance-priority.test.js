import test from "node:test";
import assert from "node:assert/strict";
import {withLanguage} from "../src/i18n.js";
import {allAnswerLabels,clarify,clarifySteps,focusQuestions} from "../src/guidance/questions.js";
import {guidanceFor} from "../src/guidance/service.js";
import {openStore} from "../src/store.js";
import {normalizedSheet,SHEET_ID} from "./fixtures.js";

const ranked=questions=>questions.filter(q=>q.rank).sort((a,b)=>a.rank-b.rank).map(q=>q.id);
const status=(plan,id)=>plan.stages.flatMap(stage=>stage.items).find(item=>item.id===id)?.status;

test("two open review decisions take priority and retain stable question order",()=>{
  const info=clarify({description:"Replace packaging material.",ecnType:"Change"});
  const work=new Map([["purchasing",{status:"likely"}],["planning",{status:"check"}],
    ["sap",{status:"check"}],["bom",{status:"check"}]]);
  clarifySteps(info,{},work);
  const before=structuredClone(info.questions);
  const questions=focusQuestions(info.questions,work);
  assert.deepEqual(ranked(questions),["purchasingReview","planningReview"]);
  assert.deepEqual(questions.map(({rank,...q})=>q),before);
  assert.ok(questions.find(q=>q.id==="pgs").targets.includes("packagingSpecApproval"));
  work.get("planning").manual={decision:"complete"};
  work.get("purchasing").recheck=true;
  assert.deepEqual(ranked(focusQuestions(info.questions,work)),["bom","sap"]);
});

test("no direct decision for a mandatory step, a conflicting finding or a confirmed request",()=>{
  const work=new Map([["purchasing",{status:"required",reviewRule:"inspection-release"}],
    ["planning",{status:"check"}],["sap",{status:"check",conflict:true}],
    ["bom",{status:"check",waiverBlocked:true}],["spec",{status:"completed"}],
    ["drawingApproval",{status:"check"}]]);
  const info={questions:[],effects:[]};
  const answers={purchasingReview:"no",planningReview:"yes",signDrawing:"yes"};
  for (let attempt=0;attempt<2;attempt++)
    clarifySteps(info,answers,work,[{action:"planning",state:"pending"}]);
  assert.deepEqual(info.questions.map(q=>q.id),["signDrawing"]);
  assert.deepEqual(info.effects.map(e=>[e.id,e.status]),[["drawingApproval","required"]]);
  assert.deepEqual(ranked(focusQuestions(info.questions,work)),[]);
});

test("only validated, relevant answers with localized labels reach the model",()=>{
  const answers={purchasingReview:"no",planningReview:"yes",sap:"maybe",spec:true,other:"free text",productType:"custom"};
  const available=[{id:"planningReview"},{id:"sap"},{id:"spec"},{id:"other"},{id:"productType"}];
  const get=lang=>withLanguage(lang,()=>allAnswerLabels(answers,available));
  for (const lang of ["en","ru"]) assert.deepEqual(get(lang).map(({id,value})=>[id,value]),
    [["productType","custom"],["planningReview","yes"]]);
  assert.equal(get("ru")[1].label,"Да");
  assert.equal(get("en")[1].label,"Yes");
  assert.match(get("en")[1].question,/Planning Review/);
  assert.deepEqual(allAnswerLabels(Object.create(answers)),[]);
});

test("an explicit review answer replaces only the tentative hint for that action",()=>{
  const row={description:"Replace packaging material.",ecnType:"Change"};
  const answers={supplier:"yes",purchasingReview:"no",dimensions:"yes",verifySap:"no"};
  const info=clarify(row,answers);
  clarifySteps(info,answers,new Map());
  assert.deepEqual(info.effects.filter(e=>e.id==="purchasing").map(e=>e.status),["notRequired"]);
  assert.deepEqual(info.effects.filter(e=>e.id==="verifySap").map(e=>e.status),["required","notRequired"]);
  assert.ok(info.impacts.some(i=>i.id==="vendor"));
});

test("direct review answers survive reload, clear independently, and expire when the request changes",async t=>{
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  t.after(()=>store.close());
  const sheet=normalizedSheet();
  const row=sheet.rows[0];
  Object.assign(sheet,{commentsLoaded:true,attachmentsLoaded:true});
  Object.assign(row,{ecnNumber:"20261222-01",status:"Initial Review",ecnType:"Change",
    description:"Replace packaging material.",approvals:[],discussions:[],attachments:[]});
  const sync=()=>{sheet.version++;store.saveSheet(sheet,store.beginRun());};
  sync();
  const ctx={config:{sheetId:SHEET_ID,jarvisEnabled:true},store};
  const load=async(plan,answers)=>(await guidanceFor(row.id,ctx,plan && {version:plan.version,answers},plan && "answers")).executionPlan;
  const initial=store.row(row.id);
  const scoped=await load(await load(),{supplier:"yes",depletion:"yes"});
  assert.deepEqual(ranked(scoped.questions),["purchasingReview","planningReview"]);
  const decided=await load(scoped,{purchasingReview:"yes",planningReview:"no"});
  assert.equal(status(decided,"purchasing"),"required");
  assert.equal(status(decided,"planning"),"notRequired");
  await assert.rejects(load(scoped,{purchasingReview:"no"}),{status:409});
  const reloaded=await withLanguage("en",()=>load());
  assert.equal(reloaded.version,decided.version);
  assert.equal(reloaded.questions.find(q=>q.id==="planningReview").value,"no");
  const reset=await load(reloaded,{planningReview:""});
  assert.equal(status(reset,"planning"),"check");
  assert.equal(status(reset,"purchasing"),"required");
  assert.equal(ranked(reset.questions)[0],"planningReview");
  assert.deepEqual(store.row(row.id),initial);
  row.description="Change packaging for a new supplier.";
  sync();
  assert.ok((await load()).questions.every(q=>!q.value));
});
