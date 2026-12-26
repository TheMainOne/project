import assert from "node:assert/strict";
import test from "node:test";
import {snapshot} from "../src/ai/context.js";
import {projectIntake} from "../src/ai/intake-resolution.js";
import {modelIdentity,validateReview} from "../src/ai/openai.js";
import {FIELDS} from "../src/smartsheet.js";

const section=(line,title,pre)=>({document:"matrix",id:"kb:matrix:"+(line-17),
  heading:"DWKID-7206 · строка "+line+" · "+title,
  text:"Pre-Approval: "+pre+"\nImplementation Review: Finance\nCompletion Notification: Customer Service"});
const quality=section(41,"PO text updates for quality","Quality, Materials - Supply Chain");
const vendor=section(42,"PO text updates for vendor information","Materials - Supply Chain");
const minor=section(34,"Engineering minor document changes","Engineering");
const official={version:"published",documents:[{id:"matrix",kind:"procedure",title:"DWKID-7206",revision:"5"}],
  sections:[quality,vendor,minor]};
const config={sheetId:"123",jarvisEnabled:true,jarvisLearningEnabled:true,jarvisArchiveEnabled:true,
  knowledgeSource:{official:()=>official,edition:()=>null,routeReview:()=>null,coordinatorRules:()=>null},
  openaiModel:"mock"};
const factId="field:"+FIELDS.description;
const departments=result=>result.intake.choices.map(c=>c.department).sort();

function check({description="Update PO text to require tailgate samples",matrix=[quality],scope="single",blockers=[],history=null,comment="",
    choices=[{department:"Finance",ruleQuote:"Implementation Review: Finance",email:"finance@example.test"}]}={}) {
  const field={columnId:FIELDS.description,title:"Description of Change",value:description};
  const row={id:"811",ecnNumber:"20261201-04",status:"Initial Review",ecnType:"Change",description,fields:[field],
    site:"0071",itemNumber:"12345",attachmentsLoaded:true,commentsLoaded:true,attachments:[],discussions:[],approvals:[]};
  if (comment) row.discussions=[{id:"12",comments:[{id:"13",text:comment}]}];
  const snap=snapshot(row,official,modelIdentity(config));
  const citations=[factId,quality.id];
  const proposed=choices.map(c=>({factId,ruleId:quality.id,ruleQuote:quality.text.split("\n")[0],email:"",
    reason:"Proposed by the model",source:quality.heading,...c}));
  const approvers=proposed.map(c=>({text:"Pre-Approval · "+c.department+" — "+c.reason,sources:[factId,c.ruleId]}));
  approvers.push({text:"Implementation Review · Finance",sources:citations});
  const raw={id:"test",basis:snap.basis,knowledgeVersion:official.version,model:"mock",coverage:[],attachmentIds:[],
    sources:[...snap.fields,...official.sections.map(s=>({id:s.id,kind:"procedure",text:s.text,label:s.heading}))],
    analysis:{summary:{text:"Pre-Approval · "+choices.map(c=>c.department).join(", "),sources:citations},
      approvers,changes:[],questions:[],nextSteps:[],draftComment:""},
    intake:{choices:proposed,manual:false,actions:[],unread:[],observations:[],total:0,history,
      scopeCheck:{scope,matrixRuleIds:matrix.map(m=>m.id),blockers}}};
  const before=structuredClone(raw);
  const checked=projectIntake(config,row,raw);
  assert.deepEqual(raw,before,"the model response is immutable audit evidence");
  validateReview(checked.analysis,checked.sources);
  return checked;
}

test("a single exact matrix line recovers the entire Pre-Approval set and keeps later roles separate",()=>{
  const result=check();
  assert.deepEqual(departments(result),["Materials","Quality"]);
  assert.equal(result.intake.routeCheck.status,"review","the discrepancy must be visible to the coordinator");
  assert.ok(result.intake.choices.every(c=>!c.email));
  assert.ok(result.analysis.approvers.some(a=>a.text==="Implementation Review · Finance"));
  assert.ok(!result.analysis.approvers.some(a=>a.text.startsWith("Pre-Approval · Finance")));
});

test("agreement on every required department and the exact matrix line confirms a simple route",()=>{
  const result=check({choices:[{department:"Quality"},{department:"Materials"}]});
  assert.deepEqual(departments(result),["Materials","Quality"]);
  assert.equal(result.intake.routeCheck.status,"confirmed");
});

test("a courtesy reply does not change the scope, and a matching department alone cannot select a person",()=>{
  const choices=[{department:"Quality",email:"unsupported@example.test"},{department:"Materials"}];
  const result=check({choices,comment:"Thank you!"});
  assert.equal(result.intake.routeCheck.status,"confirmed");
  assert.ok(result.intake.choices.every(c=>!c.email));
  assert.equal(check({choices,comment:"Also update packaging."}).intake.routeCheck.status,"unverified");
});

test("a real matrix row with no independent scope match can only be a draft",()=>{
  const result=check({description:"Please review the attached request.",choices:[{department:"Quality"}]});
  assert.equal(result.intake.routeCheck.status,"review");
  assert.equal(result.intake.manual,true);
});

test("an archive disagreement triggers review without replacing an applicable published route",()=>{
  const result=check({choices:[{department:"Quality"},{department:"Materials"}],
    history:{strong:true,eligible:10,confirmed:10,basis:"same scope",
      routes:[{departments:["Finance"],count:10,examples:["20260101-01"]}]}});
  assert.deepEqual(departments(result),["Materials","Quality"]);
  assert.equal(result.intake.routeCheck.status,"review");
  assert.equal(result.intake.manual,true);
});

test("a real matrix citation for the wrong change is insufficient to confirm the route",()=>{
  const result=check({matrix:[minor],choices:[{department:"Engineering",ruleId:minor.id,
    ruleQuote:minor.text.split("\n")[0],email:"unrelated@example.test"}]});
  assert.equal(result.intake.routeCheck.status,"review");
  assert.deepEqual(departments(result),["Materials","Quality"]);
  assert.ok(result.intake.choices.every(c=>!c.email));
});

test("a pure request for a CSD on an existing item overrides a conflicting model suggestion",()=>{
  const result=check({description:"Using the attached print please create a CSD of this item.",matrix:[]});
  assert.deepEqual(departments(result),["Engineering"]);
  assert.equal(result.intake.routeCheck.status,"confirmed");
  assert.ok(!result.intake.choices[0].email);
});

test("ambiguous or mixed requests stay under review even if the model supplies a matrix reference",()=>{
  for (const options of [
    {description:"Correct the PO text",matrix:[quality,vendor],scope:"unclear"},
    {description:"Update PO text for vendor and quality",matrix:[quality,vendor],scope:"mixed"},
    {scope:"mixed",blockers:["An attachment also requests a change in packaging."]},
  ]) {
    const result=check(options);
    assert.ok(["review","unverified"].includes(result.intake.routeCheck.status));
    assert.equal(result.intake.manual,true);
    assert.ok(!departments(result).includes("Finance"));
  }
});

test("a citation for a later stage alone never authorizes a Pre-Approval recipient",()=>{
  for (const [department,ruleQuote] of [["Finance","Implementation Review: Finance"],
    ["Customer Service","Completion Notification: Customer Service"]]) {
    const result=check({description:"Please review the attached request.",scope:"single",
      choices:[{department,ruleQuote,email:"unrelated@example.test"}]});
    assert.ok(!departments(result).includes(department));
    assert.ok(["review","unverified"].includes(result.intake.routeCheck.status));
    assert.equal(result.intake.manual,true);
  }
});
