import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage, language } from "../src/i18n.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { createReviewService } from "../src/ai/reviews.js";
import { reviewContext, snapshot, specialistFacts } from "../src/ai/context.js";
import { classifyHistory, buildHistory } from "../src/ai/followup-analysis.js";
import { createApprovals, recommend } from "../src/approvals.js";
import { createSapService } from "../src/sap/service.js";
import { assessRoute } from "../src/routing/reviewer.js";
import { archiveDocument, createArchiveAnalysis } from "../src/archive/analysis.js";
import { SHEET_ID } from "./fixtures.js";
import { knowledge, rawSapSheet, bomPlan, bomRule } from "./support/sap-fixture.js";

const en=fn=>withLanguage("en",fn);
const ru=fn=>withLanguage("ru",fn);
const response=data=>Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(data)}]}]});

function fixture() {
  const raw=rawSapSheet();
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id),{type:"CONTACT_LIST",contactOptions:[{email:"alex@example.test"}]});
  const sheet=normalizeSheet(raw);
  const row=sheet.rows[0];
  const kb={...knowledge(),version:"test"};
  const config={openaiKey:"synthetic",openaiModel:"model",sheetId:SHEET_ID,databasePath:":memory:",reviewDatabasePath:":memory:",
    knowledgeSource:{official:()=>kb,edition(){},async refresh(){}},jarvisEnabled:true,jarvisAutoSapPlans:true,
    jarvisSapPlanEnabled:true,followupEmail:"test@example.test",followupDays:1};
  const store={row:()=>row,readRows:()=>[row],getMeta:key=>key==="sheet" ? sheet : null,
    tasks:{currentVersion:()=>"source-version",reserveSap:()=>true}};
  return {row,config,store,kb};
}

test("manual ECN reviews use separate English and Russian caches but the same source version",async t=>{
  const {row,config,store}=fixture();
  const prompts=[];
  const reviews=createReviewService({config,store,fetchImpl:async(_,options)=>{
    const {instructions}=JSON.parse(options.body);
    prompts.push(instructions);
    return response({summary:{text:language(),sources:["field:"+FIELDS.description]},changes:[],approvers:[],questions:[],
      nextSteps:[],draftComment:"Please review."});
  }});
  t.after(()=>reviews.close());
  const status=()=>reviews.status(row.id);
  const basis=ru(status).basis;
  const run=()=>reviews.analyze(row.id,{basis,attachmentIds:[]});
  const original=await ru(run);
  assert.equal(en(status).basis,basis);
  assert.equal(en(status).latest.analysis.summary.text,"ru");
  assert.equal(prompts.length,1);
  const translated=await en(run);
  assert.match(prompts[0],/по-русски/);
  assert.match(prompts[1],/in English/);
  assert.doesNotMatch(prompts[1],/[а-яё]/i);
  assert.equal(translated.latest.analysis.summary.text,"en");
  assert.equal(ru(status).latest.id,original.latest.id);
  assert.equal(en(status).latest.id,translated.latest.id);
  assert.notEqual(original.latest.id,translated.latest.id);
  assert.equal((await ru(run)).reused,true);
  assert.equal((await en(run)).reused,true);
  assert.equal(prompts.length,2);
});

test("changing language never queues another background SAP review and does not translate procedure citations",async t=>{
  const {row,config,store}=fixture();
  const prompts=[];
  const sap=createSapService({config,store,request:async({instructions})=>{prompts.push(instructions);return bomPlan();}});
  t.after(()=>sap.close());
  const status=()=>sap.status(row.id);
  const run=()=>sap.analyze(row.id,{basis:status().basis,attachmentIds:[]});
  const first=await ru(run);
  assert.equal(first.latest.status,"PASS");
  assert.equal(prompts.length,2);
  await en(()=>sap.start());
  assert.equal(prompts.length,2);
  const second=await en(run);
  assert.equal(first.basis,second.basis);
  assert.equal(second.latest.plan.steps[0].instruction,bomRule);
  assert.ok(prompts.slice(2).every(p=>p.includes("in English") && !/[а-яё]/i.test(p)));
  await ru(run);
  await en(run);
  assert.equal(prompts.length,4);
  assert.equal(ru(status).latest.language,"ru");
  assert.equal(en(status).latest.language,"en");
});

test("local CSD explanations can switch without changing approval or correction fingerprints",async t=>{
  const {row,config,store}=fixture();
  row.ecnType="Change";
  row.description="Using the attached print please create a CSD of this item.";
  config.jarvisApprovalReviewEnabled=true;
  config.jarvisApprovalMemoryEnabled=true;
  const approvals=createApprovals({config,store,runExclusive:fn=>fn(),requestRouting(){assert.fail("CSD runs locally");}});
  t.after(()=>approvals.close());
  const detail=()=>approvals.detail(row.id);
  const original=ru(detail),translated=en(detail);
  assert.equal(original.basis,translated.basis);
  assert.equal(original.memory.revision,translated.memory.revision);
  assert.match(original.plan.note,/Рекомендуемый/);
  assert.match(translated.plan.note,/Engineering/);
  assert.doesNotMatch(JSON.stringify(translated.plan),/[а-яё]/i);
  await en(()=>approvals.generate(row.id,true,{input:{basis:original.basis,attachmentIds:[]}}));
  assert.equal(en(detail).basis,original.basis);
});

test("English prompts preserve Follow-up identity, quote text and routing inputs",async()=>{
  const {row,config,kb}=fixture();
  row.discussions=[{id:"100",comments:[{id:"300",text:"Проверь чертёж",createdAt:"2025-12-01T13:00:00Z",author:{email:config.followupEmail}}]}];
  const history=()=>buildHistory(row,config,Date.parse("2026-12-01T15:00:00Z"));
  assert.equal(ru(history).basis,en(history).basis);
  const prompts=[];
  const fetchImpl=async(_,opts)=>{
    prompts.push(JSON.parse(opts.body).instructions);
    return response({choices:[],note:"",topics:[],nonRequests:[],unrelated:[]});
  };
  const signal=new AbortController().signal;
  await en(async()=>{
    const snap=snapshot(row,kb,"model");
    const facts=specialistFacts(row,snap,[]);
    assert.ok(facts.facts.some(s=>s.text==="Проверь чертёж"));
    assert.doesNotMatch(JSON.stringify(reviewContext(row,snap,kb,[]).coverage),/[а-яё]/i);
    await classifyHistory({data:history().data,config,signal,fetchImpl});
    await recommend({row,config,history:[],groups:[],kb,signal,fetchImpl});
    for (const role of ["analyst","independent","revision","recheck"]) {
      await assessRoute({config,role,groups:[],files:[],catalog:{...facts,rules:[],questions:[]},
        request:({instructions})=>{prompts.push(instructions);return {matrix:[],assignments:[],questions:[]};}});
    }
  });
  assert.equal(prompts.length,6);
  assert.ok(prompts.every(p=>p.includes("English") && !/[а-яё]/i.test(p)));
});

test("new archive drafts use the active language, published documents keep their exact content",()=>{
  const {kb}=fixture();
  const analyze=createArchiveAnalysis(kb);
  const row={id:"1",number:"20261201-01",description:"Replace a sample component",notes:[],
    decisions:[{stage:"Pre-Approval",department:"Engineering",decision:"Approved"}]};
  assert.match(ru(()=>analyze(row)).statement,/согласовали/);
  const draft=en(()=>analyze(row));
  assert.match(draft.statement,/approved — Engineering/);
  assert.deepEqual(ru(()=>archiveDocument(draft,1)),en(()=>archiveDocument(draft,1)));
});
