import test from "node:test";
import assert from "node:assert/strict";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";
import { createApprovals } from "../src/approvals.js";
import { createRouteWorker } from "../src/workflow/route.js";
import { withLanguage } from "../src/i18n.js";
import { digest } from "../src/ai/knowledge.js";
import { contactKey } from "../src/archive/analysis.js";

const engineer="engineer@example.test", qa="qa@example.test";
const csd="Using the attached print please create a CSD of this item.";
const scoped="Replace the hinge on the blue case.";
const matrix=["Engineering","Quality"].map((dept,i)=>({
  id:"kb:m:"+i,document:"m",heading:"DWKID-7206 · строка "+(i+8)+" · Change the "+(i ? "hinge" : "latch"),
  text:"Pre-Approval: "+dept+"\nImplementation Review: Materials\nCompletion Notification: Pricing",
}));
const analyst=(index,quote=scoped)=>({questions:[],assignments:[],matrix:[
  {rule:"kb:m:"+index,fact:"field:"+FIELDS.description,factQuote:quote,location:"",reason:"Synthetic routing reason"},
]});

function fixture(t,{description=csd,current={},request=()=>assert.fail("Unexpected AI request"),archive=false}={}) {
  const raw=rawSheet();
  raw.columns.push({id:500,title:"ECN Type"});
  raw.rows[0].cells.push({columnId:500,value:"Change"});
  raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS.description).value=description;
  for (const [department,id] of APPROVALS) {
    const col=raw.columns.find(c=>String(c.id)===id);
    Object.assign(col,{type:"CONTACT_LIST",validation:true,contactOptions:[
      {email:department==="Engineering" ? engineer : qa}]});
    if (current[department]) raw.rows[0].cells.push({columnId:Number(id),value:current[department]});
  }
  const sheet=normalizeSheet(raw);
  const row=Object.assign(sheet.rows[0],{commentsLoaded:true,attachmentsLoaded:true,attachments:[],discussions:[]});
  const kb={version:"version1",documents:[{id:"m",title:"Synthetic",revision:"T",kind:"procedure"}],sections:matrix};
  const edition={documents:[1,2].map(i=>({
    id:"a"+i,revision:"test",archive:{id:"archive"+i,number:"20260101-0"+i,site:row.site,ecnType:"Change",
      itemNumber:row.itemNumber,description,referenceId:"local:csd",completed:"2026-01-10"},
    preApproval:{decisions:[{department:"Engineering",decision:"approved",contactKey:contactKey(engineer)}]},
  })),sections:[]};
  const config={jarvisEnabled:true,jarvisApprovalReviewEnabled:true,sheetId:SHEET_ID,databasePath:":memory:",
    openaiKey:"never-disclose",openaiModel:"test-only",knowledgeSource:{
      official:()=>kb,edition:()=>archive ? {version:digest(edition),content:JSON.stringify(edition)} : undefined}};
  const store={getMeta:key=>key==="sheet" ? sheet : true,row:()=>row,readRows:()=>[row]};
  const approvals=createApprovals({config,store,runExclusive:f=>f(),api:{put:()=>assert.fail("Unexpected write")}});
  t.after(()=>approvals.close());
  const grants=[];
  const ctx={row,allowAi:false,beforeRequest:step=>{grants.push(step);return true;},
    prior:{analysis:{data:{}},knowledge:{data:{}},archive:{data:{}},attachments:{data:{}}}};
  const worker=createRouteWorker({config,store,approvals,request});
  async function run() {
    ctx.prior.route=await worker.route(ctx);
    return ctx.prior.route.state==="PASS" ? worker.review(ctx) : ctx.prior.route;
  }
  return {ctx,worker,grants,approvals,row,kb,config,store,run};
}

test("CSD uses only Engineering, keeps official contacts, requires missing evidence and never mutates the live proposal",async t=>{
  const {ctx,row,worker,approvals,run}=fixture(t,{current:{Engineering:engineer}});
  const initial=approvals.detail(row.id);
  const stamp=worker.stamp(row.id);
  assert.notEqual(stamp,"unavailable");
  assert.equal(stamp,withLanguage("en",()=>worker.stamp(row.id)));
  const result=await run();
  assert.equal(result.state,"PASS");
  assert.deepEqual(result.data.choices,[{department:"Engineering",email:engineer}]);
  assert.equal(result.data.method,"csd");
  assert.ok(result.evidence.some(s=>s.includes("local:csd")));
  ctx.prior.attachments.data={required:true,total:0,needsReview:true};
  assert.equal((await run()).state,"HUMAN_REVIEW");
  ctx.prior.attachments.data={required:true,total:1,unread:[],reviewed:["71"]};
  ctx.prior.analysis.data.mixed=true;
  assert.equal((await run()).state,"HUMAN_REVIEW");
  assert.deepEqual(approvals.detail(row.id),initial);
  assert.equal(approvals.getAttempt(row.id),null);
});

test("unassigned contacts require a person, a verified archive can supply contacts but never departments",async t=>{
  const noHistory=await fixture(t).run();
  assert.equal(noHistory.state,"HUMAN_REVIEW");
  assert.deepEqual(noHistory.data.choices,[{department:"Engineering",email:""}]);
  const archive=await fixture(t,{archive:true}).run();
  assert.equal(archive.state,"PASS");
  assert.deepEqual(archive.data.choices,[{department:"Engineering",email:engineer}]);
  assert.ok(archive.evidence.some(s=>s.includes("20260101-02")));
});

test("coordinator exceptions and exact matrix stages take precedence over guesses",async t=>{
  const f=fixture(t,{description:"Please set the incoming inspection flag.",current:{Quality:qa}});
  f.config.knowledgeSource.coordinatorRules=()=>({official:f.kb.version,sheetId:SHEET_ID,hash:"p",version:1,
    rules:[{id:"inspection-flag",title:{ru:"Флаг",en:"Flag"},reason:{ru:"Проверено",en:"Verified"},departments:["Quality"]}]});
  const direct=await f.run();
  assert.equal(direct.state,"PASS");
  assert.equal(direct.data.method,"coordinator");
  assert.deepEqual(direct.data.choices,[{department:"Quality",email:qa}]);
  f.row.description+=" Replace the carton as well.";
  assert.equal((await f.run()).state,"HUMAN_REVIEW");
  const exact=fixture(t,{description:"Change the latch"});
  const result=await exact.run();
  assert.equal(result.data.method,"matrix");
  assert.deepEqual(result.data.choices,[{department:"Engineering",email:""}]);
});

test("manual corrections require current contacts, and an unknown data source cannot reach PASS",async t=>{
  const {store,config,ctx,approvals}=fixture(t,{description:scoped});
  const details=approvals.detail(ctx.row.id);
  const contacts=details.groups.map(g=>({department:g.department,email:g.department==="Quality" ? qa : ""}));
  details.memory={status:"case",revision:"v2",record:{contacts,version:2,active:true,reason:"Coordinator correction"}};
  const worker=createRouteWorker({config,store,approvals:{detail:()=>details}});
  ctx.prior.route=await worker.route(ctx);
  assert.equal((await worker.review(ctx)).state,"PASS");
  ctx.prior.route.data.choices[0].email="unlisted@example.test";
  assert.equal((await worker.review(ctx)).state,"BLOCKED");
  details.memory.status="review";
  assert.equal((await worker.route(ctx)).state,"HUMAN_REVIEW");
  ctx.prior.knowledge.data.version="outdated";
  assert.equal((await worker.route(ctx)).state,"WAITING");
});

test("an independent reviewer receives original inputs and can return a corrected, verified route after one revision",async t=>{
  const calls=[];
  const {run,grants,ctx,approvals}=fixture(t,{description:scoped,current:{Quality:qa},request:async ({name,content})=>{
    calls.push(name);
    const input=JSON.parse(content[0].text);
    if (name==="ecn_approval_independent") {
      assert.equal(input.revision,undefined);
      assert.equal(input.recheck,undefined);
      assert.doesNotMatch(content[0].text,/Synthetic routing reason/);
    }
    return analyst(name==="ecn_approval_analyst" ? 0 : 1);
  }});
  assert.equal((await run()).state,"HUMAN_REVIEW");
  assert.deepEqual(calls,[]);
  ctx.allowAi=true;
  const decision=await run();
  assert.equal(decision.state,"PASS");
  assert.equal(decision.data.rounds,1);
  assert.deepEqual(decision.data.choices,[{department:"Quality",email:qa}]);
  assert.deepEqual(decision.history.map(h=>h.state),["REVISE","PASS"]);
  assert.deepEqual(grants,["analyst","independent","revision-1","recheck-1"]);
  assert.equal(grants.length,calls.length);
  assert.doesNotMatch(JSON.stringify([decision,ctx.prior.route]),/never-disclose/);
  assert.equal(approvals.detail(ctx.row.id).plan,null);
});

test("two unsuccessful revisions stop for human review and invented quotes cannot be promoted",async t=>{
  const f=fixture(t,{description:scoped,request:async ({name})=>analyst(/analyst|revision/.test(name) ? 0 : 1)});
  f.ctx.allowAi=true;
  const checked=await f.run();
  assert.equal(checked.state,"HUMAN_REVIEW");
  assert.equal(checked.data.rounds,2);
  assert.equal(f.grants.length,6);
  const bad=fixture(t,{description:scoped,request:async ()=>analyst(0,"Made up quote")});
  bad.ctx.allowAi=true;
  assert.equal((await bad.run()).state,"BLOCKED");
  assert.deepEqual(bad.grants,["analyst"]);
});

test("review rejects changed inputs, invalid citations, a missing budget grant and an aborted operation",async t=>{
  const {worker,ctx,row}=fixture(t,{description:scoped,request:async ()=>analyst(1)});
  ctx.allowAi=true;
  assert.equal((await worker.route({...ctx,beforeRequest:()=>false})).state,"WAITING");
  ctx.prior.route=await worker.route(ctx);
  assert.equal((await worker.review({...ctx,beforeRequest:()=>false})).state,"WAITING");
  ctx.prior.route.data.draft.matrix[0].factQuote="Unverified";
  assert.equal((await worker.review(ctx)).state,"BLOCKED");
  row.ecnNumber="20261117-04";
  assert.equal((await worker.review(ctx)).state,"WAITING");
  await assert.rejects(worker.route({...ctx,signal:AbortSignal.abort()}),{name:"AbortError"});
});
