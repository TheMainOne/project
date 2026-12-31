import test from "node:test";
import assert from "node:assert/strict";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {rawSheet,SHEET_ID} from "./fixtures.js";
import {openStore} from "../src/store.js";
import {createProjection} from "../src/operations/projection.js";
import {APPROVALS,FIELDS,normalizeSheet} from "../src/smartsheet.js";
import {createWorkflow} from "../src/workflow/service.js";
import {createOrchestrator} from "../src/core/orchestrator.js";
import {createApprovals} from "../src/approvals.js";
import {createRouteWorker} from "../src/workflow/route.js";
import {createEvidenceWorkers} from "../src/workflow/evidence.js";
import {createPanelServer} from "../src/http.js";
import {createControl} from "../src/control/service.js";
import {jarvisSettings} from "../src/config.js";
import {withLanguage} from "../src/i18n.js";

const department="Engineering",email="engineer@example.test",choices=[{department,email}];
const answer=(data={},state="PASS")=>({state,data,summary:"Synthetic finding",evidence:["Synthetic evidence"]});
const rowId="1000";
function fixture(t,{operations,manual=false,real=false}={}) {
  const raw=rawSheet();
  raw.columns.push({id:500,title:"ECN Type"});
  raw.rows[0].cells.push({columnId:500,value:"Change"});
  raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS.description).value="Please create a CSD for this item.";
  for (const [dept,id] of APPROVALS) {
    Object.assign(raw.columns.find(c=>String(c.id)===id),{type:"CONTACT_LIST",validation:true,contactOptions:[{email}]});
    if(dept===department) raw.rows[0].cells.push({columnId:Number(id),value:email});
  }
  const sheet={...normalizeSheet(raw),commentsLoaded:true,attachmentsLoaded:true};
  const row=Object.assign(sheet.rows[0],{attachments:[],discussions:[]});
  const kb={version:"test-1",documents:[],sections:[]};
  const config={...jarvisSettings({JARVIS_ENABLED:"true",JARVIS_WORKFLOW_MODE:manual?"manual":"shadow"}),
    sheetId:SHEET_ID,databasePath:":memory:",operations,publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),
    knowledgeSource:{official:()=>kb,edition:()=>null,refresh:async()=>{}},jarvisChatEnabled:false};
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true,operations});
  const save=()=>store.saveSheet(sheet,store.beginRun());
  save();
  const monitor={status:()=>({state:"watching"})},calls=[];
  const reviews={status:()=>({latest:null}),analyze:()=>assert.fail("Unexpected upload")};
  const approvals=real && createApprovals({config,store,runExclusive:fn=>fn(),api:{put:()=>assert.fail("External write")}});
  const workers=real ? {...createEvidenceWorkers({config,store,reviews}),...createRouteWorker({config,store,approvals,
    request:()=>assert.fail("Unexpected model call")})} : Object.fromEntries(["intake","analysis","knowledge","archive","attachments","route","review"].map(id=>
    [id,async({prior})=>{
      calls.push(id);
      if (id==="route") assert.deepEqual(Object.keys(prior),["intake","analysis","knowledge","archive","attachments"]);
      if (id==="review") assert.deepEqual(prior.route.data.choices,choices);
      return answer(["route","review"].includes(id) ? {basis:"route1",choices:structuredClone(choices)} : {id});
    }]));
  const workflow=createWorkflow({store,config,monitor,reviews,workers});
  const jarvis=createOrchestrator({store,config,monitor,reviews,workflow});
  t.after(async()=>{await jarvis.close();if(approvals)await approvals.close();store.close();});
  return {config,store,monitor,workflow,jarvis,workers,approvals,reviews,kb,row,sheet,save,calls,
    get:()=>workflow.overview().items[0],wake:()=>workflow.wake(true)};
}

test("orchestrator schedules the seven actual workers for an eligible CSD with no provider calls or dispatch",async t=>{
  const f=fixture(t,{real:true});
  const before=f.store.row(rowId),proposal=f.approvals.detail(rowId);
  await f.jarvis.wake();
  const item=f.get();
  assert.equal(item.state,"READY",JSON.stringify(item.steps));
  assert.equal(item.progress,100);
  assert.deepEqual(item.choices,choices);
  assert.ok(item.steps.every(s=>["PASS","SKIPPED"].includes(s.state)));
  assert.equal(item.steps.length,7);
  assert.deepEqual(f.store.row(rowId),before);
  assert.deepEqual(f.approvals.detail(rowId),proposal);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:0,monthly:0});
  await f.wake();
  assert.equal(f.get().version,item.version);
  assert.equal(withLanguage("en",()=>f.get()).steps[0].label,"Intake and number check");
  f.row.description="Using the attached print please create a CSD of this item.";
  f.row.fields.find(field=>field.columnId===FIELDS.description).value=f.row.description;
  f.save();
  await f.wake();
  assert.equal(f.get().state,"HUMAN_REVIEW");
  assert.ok(f.get().steps.find(s=>s.id==="attachments").needsReview);
  assert.deepEqual(f.get().choices,choices);
});

test("evidence workers run concurrently but routing waits for all results and never consumes a failed step",async t=>{
  const f=fixture(t);
  let entered,release;
  const started=new Promise(r=>{entered=r;});
  f.workers.archive=async()=>{entered();await new Promise(r=>{release=r;});return answer({},"BLOCKED");};
  const pending=f.wake();
  await started;
  assert.deepEqual(f.calls,["intake","analysis","knowledge","attachments"]);
  assert.equal(f.get().state,"RUNNING");
  release();await pending;
  assert.equal(f.get().state,"BLOCKED");
  assert.ok(!f.calls.includes("route"));
  const stale=f.get();
  f.kb.version="test-2";
  assert.equal(f.get().state,"QUEUED");
  assert.throws(()=>f.workflow.run({rowId,version:stale.version}),{status:409});
  f.workers.archive=async()=>answer();
  await f.wake();
  assert.equal(f.get().state,"READY");
  assert.equal(f.get().history.some(h=>h.state==="STALE"),true);
});

test("a stale result is discarded, a changed approval is compared only after actual dispatch",async t=>{
  const f=fixture(t);
  f.workers.analysis=async()=>{f.row.description="Updated request";f.save();return answer();};
  await f.wake();
  assert.equal(f.store.workflows.get(rowId).state,"STALE");
  assert.ok(!f.calls.includes("route"));
  f.workers.analysis=async()=>answer();
  await f.wake();
  assert.equal(f.get().state,"READY");
  assert.ok(!f.get().comparison);
  f.row.status="Sent for Approvals";
  f.row.approvals.find(a=>a.department===department).contacts=[{email:"other@example.test"}];
  f.save();await f.wake();
  const verified=f.get();
  assert.equal(verified.state,"VERIFIED");
  assert.deepEqual(verified.comparison,{matched:false,added:["Engineering · other@example.test"],removed:["Engineering · "+email]});
  f.row.status="Approved";f.save();await f.wake();
  assert.deepEqual(f.get().comparison,verified.comparison);
});

test("unknown agents, forged results, a mismatched route and missing files cannot pass the coordinator",async t=>{
  for(const [id,output,expected] of [
    ["archive",undefined,"BLOCKED"],["analysis",{state:"PASS"},"BLOCKED"],
    ["route",answer({basis:"x",choices:[{department:"Unknown",email}]}),"BLOCKED"],
    ["review",answer({basis:"other",choices}),"HUMAN_REVIEW"],
    ["review",answer({basis:"route1",choices:[{department,email:"unknown@example.test"}],rounds:1}),"HUMAN_REVIEW"],
    ["attachments",answer({needsReview:true}),"HUMAN_REVIEW"],
    ["analysis",answer({questions:["Missing customer information"]}),"HUMAN_REVIEW"],
    ["knowledge",answer({needsReview:true}),"HUMAN_REVIEW"]
  ]) {
    const f=fixture(t);
    f.workers[id]=output ? async()=>output : undefined;
    await f.wake();
    assert.equal(f.get().state,expected,id);
    assert.equal(f.get().progress<100,true);
  }
});

test("a shadow workflow stays idle after hours except for an explicit run of the selected revision",async t=>{
  const f=fixture(t);
  let open=false;
  f.config.automationAllowed=()=>open;
  const refreshes=[];
  f.config.knowledgeSource.refresh=async()=>{refreshes.push("refresh");};
  await f.jarvis.wake();
  assert.deepEqual(refreshes,[]);
  assert.equal(f.workflow.overview().manualOnly,true);
  assert.deepEqual(f.calls,[]);
  f.workflow.run({rowId,version:f.get().version});
  await f.jarvis.wake();
  assert.equal(f.get().state,"READY");
  assert.equal(f.calls.length,7);
  f.row.description="Updated ECN";f.save();await f.wake();
  assert.equal(f.get().state,"QUEUED");
  assert.equal(f.calls.length,7);
  assert.equal(refreshes.length,1);
  open=true;await f.jarvis.wake();
  assert.equal(f.get().state,"READY");
  assert.equal(f.calls.length,14);
});

test("a restart ignores terminal, invalidated and not-yet-due manual checkpoints overnight",async t=>{
  const f=fixture(t);
  await f.wake();
  f.config.automationAllowed=()=>false;
  const leases=[];
  const config={...f.config,operations:{withLease:async(role,work)=>{leases.push(role);return work();},refresh:async()=>{}}};
  const reset=(state,retryAt)=>f.store.workflows.save({...f.store.workflows.get(rowId),manual:true,state,retryAt});
  for (const [state,retryAt] of [["READY"],["VERIFIED"],["STALE"],["BLOCKED"],["HUMAN_REVIEW"],
    ["WAITING"],["WAITING",Date.now()+60000]]) {
    reset(state,retryAt);
    const workflow=createWorkflow({...f,config});
    await workflow.wake(true);await workflow.close();
  }
  assert.deepEqual(leases,[]);
  reset("RUNNING");
  const workflow=createWorkflow({...f,config});
  f.row.status="Approved";f.save();
  await workflow.wake(true);await workflow.close();
  assert.deepEqual(leases,[]);
});

test("a background workflow stops at closing time and resumes on the next shift",async t=>{
  const f=fixture(t);
  let open=true;
  f.config.automationAllowed=()=>open;
  const analyze=f.workers.analysis;
  f.workers.analysis=async ctx=>{
    open=false;
    return analyze(ctx);
  };
  await f.wake();
  assert.equal(f.get().state,"WAITING");
  await f.wake();
  assert.deepEqual(f.calls,["intake","analysis"]);
  f.workers.analysis=analyze;open=true;
  await f.wake();
  assert.equal(f.get().state,"READY");
  assert.equal(f.calls.filter(c=>c==="intake").length,1);
});

test("switching to manual during a worker run leaves a resumable checkpoint",async t=>{
  const f=fixture(t);
  const work=f.workers.analysis;
  f.workers.analysis=async ctx=>{
    f.config.jarvisWorkflowMode="manual";
    return work(ctx);
  };
  await f.wake();
  const paused=f.get();
  assert.equal(paused.state,"WAITING");
  assert.ok(!f.calls.includes("route"));
  f.workflow.run({rowId,version:paused.version});
  await f.wake();
  assert.equal(f.get().state,"READY");
  assert.equal(f.calls.filter(c=>c==="intake").length,1);
});

test("an attachment analysis refreshes the manual run, but cannot mask an unrelated input change",async t=>{
  for(const change of [false,true]) {
    const f=fixture(t,{manual:true});
    let current=null;
    f.reviews.status=()=>({latest:current});
    f.workers.attachments=async()=>{
      current={id:"cited-file"};
      if (change) f.kb.version="changed";
      return answer({reviewId:current.id});
    };
    f.workflow.run({rowId,version:f.get().version});
    await f.wake();
    assert.equal(f.store.workflows.get(rowId).state,change ? "STALE":"READY");
    assert.equal(f.calls.filter(c=>c==="analysis").length,change ? 1:2);
    assert.equal(f.calls.includes("route"),!change);
  }
});

test("a paused, incomplete, missing-number or out-of-stage ECN never starts, and budgets fence optional model calls",async t=>{
  const f=fixture(t);
  f.store.setPaused(true);await f.wake();
  f.store.setPaused(false);
  f.sheet.commentsLoaded=false;f.save();await f.wake();
  assert.ok(f.workflow.overview().warning);
  f.sheet.commentsLoaded=true;const number=f.row.ecnNumber;
  f.row.ecnNumber="";f.save();await f.wake();
  f.row.ecnNumber=number;f.row.status="Approved";f.save();await f.wake();
  assert.deepEqual(f.calls,[]);
  f.row.status="Initial Review";f.save();
  Object.assign(f.config,{openaiKey:"secret-placeholder",jarvisWorkflowAiEnabled:true,jarvisDailyLimit:0});
  f.workers.route=async ctx=>{ctx.beforeRequest("analyst");assert.fail("Budget ignored");};
  await f.wake();
  assert.equal(f.get().state,"WAITING");
  assert.equal(f.store.tasks.budgetUsage().daily,0);
  assert.doesNotMatch(JSON.stringify(f.workflow.overview()),/secret-placeholder/);
});

test("Mongo projection reload resumes a waiting step and keeps completed evidence without rerunning it",async t=>{
  const changes=[],leases=[];
  function simulate(projection) {
    return {database:()=>projection.database,refresh:async()=>{},withLease:(role,fn)=>{leases.push(role);return fn();}};
  }
  const db=createProjection("main",batch=>changes.push(batch));
  t.after(()=>db.dispose());
  const f=fixture(t,{operations:simulate(db)});
  f.workers.review=async()=>answer({},"WAITING");
  await f.wake();
  assert.equal(f.get().state,"WAITING");
  assert.deepEqual(leases,["workflow"]);
  const replica=createProjection("main",()=>{});
  t.after(()=>replica.dispose());
  for(const batch of changes) replica.apply(batch,false);
  const operations=simulate(replica);
  const store=openStore(null,SHEET_ID,{jarvisEnabled:true,operations});
  const calls=[];
  const workers={review:async({prior})=>{calls.push("review");return answer(prior.route.data);}};
  const workflow=createWorkflow({store,config:{...f.config,operations},monitor:f.monitor,workers});
  t.after(async()=>{await workflow.close();store.close();});
  const [before]=workflow.overview().items;
  assert.equal(before.state,"WAITING");
  workflow.run({rowId,version:before.version});await workflow.wake();
  assert.deepEqual(calls,["review"]);
  assert.equal(workflow.overview().items[0].state,"READY");
});

test("the AI switch is separate from shadow mode, honors explicit denial and never enables file submission",async t=>{
  for (const denied of [true,false]) {
    const f=fixture(t);
    Object.assign(f.config,{openaiKey:"synthetic",jarvisWorkflowAiAllowed:!denied});
    const control=createControl(f);
    assert.equal(f.workflow.overview().aiEnabled,false);
    const enable=()=>control.configure({version:0,confirmed:true,changes:{workflowAi:"auto"}});
    if (denied) assert.throws(enable,{status:403});
    else enable();
    assert.equal(f.workflow.overview().aiEnabled,!denied);
    assert.equal(f.workflow.overview().filesEnabled,false);
    assert.equal(f.config.jarvisActionsEnabled,false);
  }
});

test("manual workflow HTTP requires an exact version and trusted UI request, with no approval write endpoint",async t=>{
  const f=fixture(t,{manual:true});
  const control=createControl(f);
  const server=createPanelServer({...f,control});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
  const origin="http://127.0.0.1:"+server.address().port;
  const url=origin+"/api/jarvis/orchestrator";
  const post=(body,headers={},endpoint="/run")=>fetch(url+endpoint,{method:"POST",
    headers:{Origin:origin,"Content-Type":"application/json","X-ECN-UI":"1",...headers},body:JSON.stringify(body)});
  await f.wake();
  assert.equal(f.calls.length,0);
  for (const path of ["/jarvis/orchestrator","/orchestrator.js","/orchestrator.css"])
    assert.equal((await fetch(origin+path)).status,200);
  const initial=await (await fetch(url)).json();
  assert.equal(initial.mode,"manual");
  const input={rowId,version:initial.items[0].version};
  assert.equal((await post(input,{Origin:"https://other.invalid"})).status,403);
  assert.equal((await post({...input,send:true})).status,400);
  assert.equal((await post(input,{},"/dispatch")).status,404);
  assert.equal((await post(input)).status,200);
  await f.wake();
  assert.equal(f.get().state,"READY");
  assert.equal((await post(input)).status,409);
  const {version}=f.get();
  control.configure({version:0,confirmed:true,changes:{workflow:"disabled"}});
  assert.equal((await post({rowId,version})).status,403);
  assert.deepEqual((await (await fetch(url)).json()).items,[]);
});
