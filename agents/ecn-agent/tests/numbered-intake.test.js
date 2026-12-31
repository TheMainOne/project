import assert from "node:assert/strict";
import test from "node:test";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {fileURLToPath} from "node:url";
import {once} from "node:events";
import {createPanelServer} from "../src/http.js";
import {contactKey} from "../src/archive/analysis.js";
import {revision,profile,buildGuidanceStudy} from "../src/guidance/study.js";
import {jarvisSettings} from "../src/config.js";
import {openStore} from "../src/store.js";
import {createReviewService} from "../src/ai/reviews.js";
import {createOrchestrator} from "../src/core/orchestrator.js";
import {createProjection} from "../src/operations/projection.js";
import {createApprovals} from "../src/approvals.js";
import {analysisContextVersion} from "../src/core/agent-registry.js";
import {guidanceFor} from "../src/guidance/service.js";
import {detectImpacts} from "../src/guidance/impact.js";
import {steps} from "../src/ai/intake-decision.js";
import {projectIntake} from "../src/ai/intake-resolution.js";
import {rawSheet,SHEET_ID} from "./fixtures.js";
import {normalizeSheet,APPROVALS,FIELDS} from "../src/smartsheet.js";

function fixture(t,options={}) {
  const dir=mkdtempSync(join(tmpdir(),"intake-"));
  const official={version:"published",documents:[{id:"d",kind:"procedure",title:"DWKID-7206",revision:"5"}],
    sections:Array.from({length:25},(_,i)=>({id:"kb:"+i,document:"d",heading:"DWKID-7206 · строка "+(18+i)+" · Case "+i,
      text:"Pre-Approval: Engineering\nImplementation Review: Quality\nCompletion Notification: Materials"}))};
  const packingRule="Update the packaging specification when carton quantity changes.";
  official.documents.push({id:"h",kind:"handbook",title:"ECN Handbook",revision:"1"});
  official.sections.push({id:"handbook:pack",document:"h",heading:"Packaging changes",text:packingRule});
  let kb=official;
  const config={...jarvisSettings({JARVIS_ENABLED:"true",JARVIS_NUMBERED_ANALYSIS:"true"}),sheetId:SHEET_ID,
    knowledgeSource:{official:()=>kb,edition:()=>null,async refresh(){}},
    databasePath:join(dir,"state.sqlite"),reviewDatabasePath:join(dir,"review.sqlite"),token:"dummy",openaiKey:"mock",
    openaiModel:"mock",jarvisDailyLimit:15,jarvisMonthlyLimit:200,...options};
  const raw=rawSheet({count:2});
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id),
    {type:"CONTACT_LIST",validation:true,contactOptions:[{name:"Reviewer",email:"person@example.test"}]});
  const [old,row]=raw.rows;
  row.cells[0].value="";
  const id=String(row.id);
  const files=[],requests=[],downloads=[];
  let now=Date.UTC(2026,10,21),complete=true,edit,store,core,reviews,approvals,legacy=0;
  let fileFailures=0;
  const sheet=()=>{
    const data=normalizeSheet(raw);
    data.commentsLoaded=data.attachmentsLoaded=complete;
    const current=data.rows.find(r=>r.id===id);
    if (current) current.attachments=structuredClone(files);
    return data;
  };
  const reader={
    async getAttachment(key) {
      downloads.push(key);
      return {...files.find(f=>f.id===key),url:"https://test.smartsheet.com/"+key+"?private-token"};
    },
    async readActionContext() {
      const data=sheet();
      return {row:{...data.rows[1],commentsLoaded:true,attachmentsLoaded:true},columns:data.columns,raw:{...row,columns:raw.columns}};
    },
  };
  async function fetchImpl(url,opts) {
    if (opts.method==="GET") {
      assert.equal(opts.headers,undefined);
      if (fileFailures>0) {fileFailures--;return new Response("",{status:503});}
      if (url.pathname==="/101") return new Response("Subject: sample\r\nFrom: x@example.test\r\n\r\nChange carton quantity");
      return new Response("%PDF-1.4\nSYNTHETIC CONTENT\n");
    }
    const body=JSON.parse(opts.body),parts=body.input[0].content,format=body.text.format;
    const packet=JSON.parse(parts[0].text);
    requests.push({body,parts,format,packet});
    const seen=parts.filter(f=>f.text?.startsWith("Attachment source ID: ")).map(p=>p.text.split(" ").at(-1));
    const evidence=[...seen,...(packet.attachmentExtracts || []).map(f=>f.id)].map(id=>({id,text:"Qty 200, p. 1",readable:true}));
    const finding={text:"Change carton quantity",factId:"field:"+FIELDS.description,ruleId:"kb:24",sources:["field:"+FIELDS.description,"kb:24"]};
    const actions=Object.fromEntries(steps.map(k=>[k,{text:"",sources:[],status:"noEvidence"}]));
    actions.packagingSpec={...finding,status:"required",ruleId:"handbook:pack",ruleQuote:packingRule,
      factQuote:packet.sources?.find(s=>s.id===finding.factId)?.text || "",sources:[finding.factId,"handbook:pack"]};
    const answer=format.name==="ecn_file_evidence" ? {files:evidence} :
      {summary:finding,changes:[],questions:[],scopeCheck:{scope:"single",matrixRuleIds:["kb:24"],blockers:[]},
        preApproval:[{...finding,department:"Engineering",personKey:APPROVALS[1][1]+"-0",ruleQuote:"Pre-Approval: Engineering"}],
        actions,laterStages:[],files:evidence};
    if (edit) edit(answer);
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(answer)}]}]});
  }
  function start() {
    store=openStore(config.databasePath,SHEET_ID,{operations:config.operations,jarvisEnabled:true,jarvisContextVersion:()=>analysisContextVersion(config),
      projectIntake:(row,result)=>projectIntake(config,row,result),
      numberedAnalysisEnabled:()=>config.jarvisNumberedAnalysis,jarvisNow:()=>now});
    reviews=createReviewService({config,store,reader,fetchImpl});
    approvals=createApprovals({config,store,reader,runExclusive:f=>f(),ledger:{assignments:()=>[{rowId:id,number:row.cells[0].value,state:"assigned"}]},
      analyze:()=>{legacy++;throw new Error("Duplicate picker");}});
    core=createOrchestrator({config,store,reviews,approvals,monitor:{status:()=>({state:"watching"})}});
  }
  async function stop() {await core.close();await approvals.close();await reviews.close();store.close();config.operations?.close();}
  start();
  t.after(async()=>{await stop();rmSync(dir,{recursive:true,force:true});});
  const save=()=>store.saveSheet(sheet(),store.beginRun());
  save();
  const sync=async()=>{save();await core.wake();};
  const file=(key,ext="pdf",parentType="ROW")=>files.push({id:String(key),name:"test-"+key+"."+ext,sizeInKb:1,attachmentType:"FILE",
    parentId:parentType==="ROW"?id:"200",parentType});
  const initialNumber="20261117-02";
  return {old,row,id,config,requests,downloads,files,file,sync,save,sheet,raw,get core(){return core;},
    assign:()=>{row.cells[0].value=initialNumber;},get store(){return store;},get reviews(){return reviews;},get approvals(){return approvals;},
    state:()=>store.intakeState(id),restart:async()=>{await stop();start();},wake:()=>core.wake(),
    setComplete:v=>{complete=v;},setKb:v=>{kb=v?official:{version:"",sections:[],documents:[]};},legacy:()=>legacy,
    advance:()=>{now+=86400000;},edit:fn=>{edit=fn;},append:r=>raw.rows.push(r),failDownloads:n=>{fileFailures=n;}};
}

test("the local card can explicitly review an older ECN once, protecting the request and the approval form",async t=>{
  const f=fixture(t,{jarvisNumberedAnalysis:false,jarvisDailyLimit:50});
  f.assign();f.file(100);f.file(102,"pdf","COMMENT");await f.sync();
  assert.equal(f.state(),null);
  const server=createPanelServer({config:{...f.config,publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))},
    store:f.store,jarvis:f.core,approvals:f.approvals,reviews:f.reviews,monitor:{status:()=>({state:"watching"})}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>server.close());
  const origin="http://127.0.0.1:"+server.address().port;
  const get=async path=>(await fetch(origin+"/api/"+path+"/"+f.id)).json();
  const post=(body,from=origin)=>fetch(origin+"/api/jarvis/intake/"+f.id,{method:"POST",body:JSON.stringify(body),
    headers:{"Origin":from,"Content-Type":"application/json","X-ECN-UI":"1"}});
  const original=await get("rows");
  const version=original.intakeVersion;
  assert.deepEqual(original.intakeBudget,{daily:0,dailyLimit:50,monthly:0,monthlyLimit:200});
  const request={version,confirmed:true};
  assert.ok(version);
  assert.equal((await post({version})).status,400);
  assert.equal((await post({...request,confirmed:false})).status,400);
  assert.equal((await post(request,"https://elsewhere.test")).status,403);
  assert.equal((await post({...request,attachments:[]})).status,400);
  assert.equal(f.requests.length,0);
  const replies=await Promise.all([post(request),post(request)]);
  assert.deepEqual(replies.map(r=>r.status).sort(),[202,409]);
  await f.wake();
  const reviewed=await get("rows"),plan=await get("approvals");
  assert.equal(reviewed.numberedAI?.status,"COMPLETED",reviewed.numberedAI?.reason);
  assert.equal(reviewed.numberedAI.requested,true);
  assert.equal(plan.plan.choices[0].email,"person@example.test");
  assert.equal(plan.attempt,null);
  assert.deepEqual((await get("guidance")).route.departments,["Engineering"]);
  assert.notEqual(reviewed.intakeVersion,version);
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.downloads,["100","102"]);
  assert.equal(f.requests[0].packet.sources.filter(s=>s.kind==="procedure").length,25);
  assert.ok(f.requests[0].packet.sources.some(s=>s.text===f.row.cells.at(-1).value));
  assert.equal(f.store.intakeState(String(f.old.id)),null);
  assert.equal((await post({version:reviewed.intakeVersion,confirmed:true})).status,202);
  await f.wake();
  assert.notEqual((await get("approvals")).basis,plan.basis);
  assert.notEqual(f.state().result.id,reviewed.numberedAI.result.id);
  assert.equal(f.requests.length,2);
  assert.deepEqual(f.downloads,["100","102","100","102"]);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:2,monthly:2});
  await f.sync();
  assert.equal(f.requests.length,2);
  f.config.jarvisNumberedAnalysis=true;
  f.row.cells.at(-1).value="Changed after a one-time review";
  await f.sync();
  assert.equal(f.state(),null);
  assert.equal(f.requests.length,2);
});

test("after hours only the requested revision uses OpenAI and the next edit waits until opening",async t=>{
  let open=false;
  const f=fixture(t,{automationAllowed:()=>open});
  f.assign();f.file(100);await f.sync();
  assert.equal(f.state().status,"QUEUED");
  assert.equal(f.approvals.detail(f.id).busy,false);
  assert.deepEqual(f.requests,[]);
  assert.deepEqual(f.downloads,[]);
  const original=f.core.intakeVersion(f.id);
  const run=async()=>{
    await f.core.requestIntake(f.id,f.core.intakeVersion(f.id));
    await f.wake();
    assert.equal(f.state().status,"COMPLETED",f.state().reason);
    assert.equal(f.state().requested,true);
    return f.state().result.id;
  };
  const first=await run();
  await assert.rejects(f.core.requestIntake(f.id,original),{status:409});
  assert.notEqual(await run(),first);
  assert.equal(f.core.listTasks().some(r=>r.rowId===String(f.old.id)),false);
  assert.deepEqual(f.downloads,["100","100"]);
  f.row.cells.at(-1).value="Updated request after a manual review";
  await f.sync();
  await f.restart();await f.wake();
  assert.equal(f.state().requested,false);
  assert.equal(f.state().status,"QUEUED");
  assert.equal(f.requests.length,2);
  open=true;await f.wake();
  assert.equal(f.state().status,"COMPLETED");
  assert.equal(f.requests.length,3);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:3,monthly:3});
});

test("a restart after hours resumes only a pending explicit OpenAI run, including its retry deadline",async t=>{
  const f=fixture(t,{automationAllowed:()=>false});
  f.assign();await f.sync();
  f.edit(answer=>{answer.summary.ruleId="invalid";});
  await f.core.requestIntake(f.id,f.core.intakeVersion(f.id));await f.wake();
  assert.equal(f.state().status,"QUEUED");
  assert.equal(f.requests.length,1);
  f.edit(null);
  await f.restart();await f.wake();
  assert.equal(f.requests.length,1);
  f.advance();await f.wake();
  assert.equal(f.requests.length,2);
  assert.equal(f.state().status,"COMPLETED");
  await f.restart();await f.wake();
  assert.equal(f.requests.length,2);
  assert.equal(f.core.listTasks().some(task=>task.rowId!==f.id),false);
});

test("manual reanalysis fences outdated rows and preserves results when prerequisites or quota are missing",async t=>{
  const f=fixture(t,{jarvisDailyLimit:1});
  const force=(version=f.core.intakeVersion(f.id))=>f.core.requestIntake(f.id,version);
  assert.equal(f.core.intakeVersion(f.id),null);
  await assert.rejects(force(),{status:409});
  f.assign();await f.sync();
  const version=f.core.intakeVersion(f.id),result=f.state().result.id;
  await assert.rejects(force(),{status:429});
  assert.equal(f.state().result.id,result);
  f.config.jarvisDailyLimit=50;f.config.jarvisMonthlyLimit=1;
  await assert.rejects(force(),{status:429});
  f.config.jarvisMonthlyLimit=200;
  f.store.setPaused(true);await assert.rejects(force(),{status:409});f.store.setPaused(false);
  f.setComplete(false);f.save();await assert.rejects(force(),{status:409});
  f.setComplete(true);f.save();f.setKb(false);await assert.rejects(force(),{status:503});
  f.setKb(true);f.row.cells[1].value="Sent for Approvals";f.save();
  await assert.rejects(force(version),{status:409});
  assert.equal(f.requests.length,1);
});

function inspectionRelease(f,row) {
  f.raw.columns.push({id:9999,title:"ECN Type",index:f.raw.columns.length,type:"TEXT_NUMBER"});
  row.cells.push({columnId:9999,value:"Change"});
  row.cells[5].value="Please remove this item from Incoming Inspection, as we have already completed inspections on three lots. Thank you!";
  const title={ru:"Контроль",en:"Inspection"};
  f.config.knowledgeSource.coordinatorRules=()=>({official:"published",sheetId:SHEET_ID,version:1,hash:"rules",
    rules:[{id:"inspection-release",title,reason:title,departments:["Quality"],examples:[]}]});
}

test("a saved log from an earlier model is reconciled after restart without changing the response or making another request",async t=>{
  const f=fixture(t,{jarvisLearningEnabled:true});
  inspectionRelease(f,f.row);
  const number="009714";
  f.row.cells[3].value=number;
  f.file(100);f.file(102);f.file(103);
  f.edit(answer=>{
    // The older schema recorded readable text only. Two reports plus a log
    // listing three accepted lots (one repeated) are sufficient evidence.
    answer.files[0].text="Материал 009714, партия 10/45, Accept, визуальных несоответствий и повреждений не обнаружено.";
    answer.files[1].text="Report. Material 009714, lot 11/45, Accept. Drawing note: customer exclusive.";
    answer.files[2].text="Снимок журнала входного контроля содержит четыре строки материала 009714 со статусом Accept: партии 10/45, 11/45, повторно 11/45 и 03/46. Отдельного отчёта по 03/46 нет.";
    answer.summary={...answer.summary,text:"Materials + Production/Operations.",sources:["file:100","file:102","file:103"]};
    answer.preApproval=[{...answer.summary,department:"Materials",personKey:"",ruleQuote:"Pre-Approval: Materials"}];
    answer.questions=[{text:"Предоставьте отчёт по третьей партии.",sources:["file:103"]},
      {text:"Verify the customer classification.",sources:["file:102"]}];
    answer.laterStages=[{...answer.summary,text:"Implementation Review · Materials"}];
    answer.actions.packagingSpec={text:"",sources:[],status:"noEvidence"};
  });
  f.assign();await f.sync();
  assert.equal(f.state().status,"COMPLETED",f.state().reason);
  const raw=f.store.tasks.get(f.state().id).result;
  assert.equal(raw.intake.choices[0].department,"Materials");
  assert.equal(raw.intake.inspectionEvidence,undefined);
  await f.restart();await f.wake();
  const state=f.state();
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.store.tasks.get(state.id).result,raw);
  for (const result of [state.result,f.core.getTask(state.id).result,f.reviews.status(f.id).latest]) {
    assert.deepEqual(result.intake.choices.map(c=>c.department),["Quality"]);
    assert.deepEqual(result.intake.resolution.acceptance.lots,["10/45","11/45","03/46"]);
    assert.deepEqual(result.analysis.questions.map(q=>q.text),["Verify the customer classification."]);
    assert.match(result.analysis.approvers[1].text,/Implementation Review · Materials/);
  }
  assert.deepEqual(f.approvals.detail(f.id).plan.choices.map(c=>c.department),["Quality"]);
  const current=f.store.row(f.id);
  const official=f.config.knowledgeSource.official;
  f.config.knowledgeSource.official=()=>{throw Object.assign(new Error("Knowledge unavailable"),{status:503});};
  assert.equal(f.state().status,"BLOCKED");
  assert.equal(f.state().result,undefined);
  f.config.knowledgeSource.official=official;
  assert.equal(f.state().result.intake.choices[0].department,"Quality");
  assert.equal(projectIntake(f.config,{...current,itemNumber:"other",description:"changed",attachments:[]},raw),null);
  f.config.knowledgeSource.official=()=>({...official(),version:"next-edition"});
  assert.equal(f.state().status,"BLOCKED");
  assert.equal(f.state().result,undefined);
  assert.ok(!f.approvals.detail(f.id).plan?.choices?.some(c=>c.department==="Materials"));
  assert.equal(f.reviews.status(f.id).latest,null);
  assert.equal(f.reviews.status(f.id).stale,true);
  f.config.knowledgeSource.official=official;
  f.config.jarvisLearningEnabled=false;
  assert.equal(projectIntake(f.config,current,raw).intake.routeCheck.status,"unverified");
});

test("a tentative inspection release shows AI choices under a manual hold and sends only current, matching archive contacts",async t=>{
  const f=fixture(t,{jarvisArchiveEnabled:true,jarvisLearningEnabled:true,archiveSheetId:"9001"});
  inspectionRelease(f,f.old);
  f.raw.columns.find(c=>String(c.id)===APPROVALS[2][1]).contactOptions.push({name:"Other",email:"other@example.test"});
  const id=String(f.old.id);
  await f.sync();
  const row=f.store.row(id);
  const cases=[1,2,3].map(i=>({...profile(row),description:row.description,number:"20261215-0"+i,
    lines:[],exact:[],route:["Quality"],contacts:[contactKey(i===3?"departed@example.test":"person@example.test")]}));
  f.config.knowledgeSource.cachedGuidanceStudy=()=>({format:1,revision,official:"published",sheetId:SHEET_ID,archiveSheetId:"9001",
    cases,totals:{eligible:3}});
  f.config.knowledgeSource.guidanceStudy=async()=>f.config.knowledgeSource.cachedGuidanceStudy();
  f.edit(answer=>Object.assign(answer.preApproval[0],{department:"Quality",personKey:APPROVALS[2][1]+"-0",ruleId:"coordinator:inspection-release",
    sources:["history:20261215-01","history:20261215-02"]}));
  await f.core.requestIntake(id,f.core.intakeVersion(id));await f.wake();
  const state=f.store.intakeState(id);
  assert.equal(state.status,"COMPLETED",state.reason);
  const sources=f.requests[0].packet.sources;
  assert.deepEqual(f.requests[0].packet.reviewRequirements,[{action:"purchasing",ruleId:"review:inspection-release:purchasing"}]);
  assert.ok(sources.some(s=>s.id==="review:inspection-release:purchasing" && s.text.includes("Purchasing Review")));
  assert.deepEqual(JSON.parse(sources.find(s=>s.id==="coordinator:inspection-release").text).ifVerified,["Quality"]);
  const matches=sources.filter(s=>s.id.startsWith("history:")).map(s=>JSON.parse(s.text).approvedContacts);
  assert.equal(matches.length,3);
  assert.deepEqual(matches[0],[{department:"Quality",personKey:APPROVALS[2][1]+"-0"}]);
  assert.deepEqual(matches[2],[]);
  assert.equal(f.approvals.detail(id).plan.choices[0].department,"Quality");
  assert.equal(f.approvals.detail(id).plan.review.status,"NEEDS_HUMAN_REVIEW");
  delete f.config.knowledgeSource.guidanceStudy;
  const guide=await guidanceFor(id,{store:f.store,approvals:f.approvals,config:f.config});
  assert.deepEqual(guide.route.departments,["Quality"]);
  assert.equal(guide.route.contacts[0].email,"person@example.test");
  assert.equal(guide.route.manual,true);
  assert.match(state.result.intake.choices[0].personSource,/20261215-01.*20261215-02/);
  const version=f.approvals.detail(id).basis;
  cases[1].contacts[0]=contactKey("other@example.test");
  assert.equal(f.store.intakeState(id).result.intake.choices[0].email,"");
  assert.equal(f.approvals.detail(id).plan.choices[0].email,"");
  assert.notEqual(f.approvals.detail(id).basis,version);
});

async function reviewRelease(t,modifyLots=()=>{},edit=()=>{}) {
  const f=fixture(t,{jarvisLearningEnabled:true,jarvisArchiveEnabled:true,archiveSheetId:"9001"});
  inspectionRelease(f,f.row);
  const matrixRow=f.config.knowledgeSource.official().sections[22];
  matrixRow.heading="DWKID-7206 · строка 40 · Incoming Inspection";
  matrixRow.text="Pre-Approval: Materials - Supply Chain, Production/Operations\nImplementation Review: Quality\nCompletion Notification: Materials";
  const material="9143954003";
  f.row.cells[3].value=material;
  f.file(100);f.file(102);f.file(103);
  const sample=f.sheet().rows[1];
  const cases=[false,true].map((release,i)=>({
    ...profile(sample,undefined,{compareReleaseOnly:release}),description:sample.description,number:"20260101-0"+(i+1),
    route:[],contacts:[],exact:[],lines:[],impacts:detectImpacts(sample,release).map(i=>i.id),
    actions:{purchasing:{state:release?"completed":"requested",source:"note",quote:"Purchasing review",departments:[]}}
  }));
  const archive={format:1,revision,official:"published",signature:"conditional",sheetId:SHEET_ID,archiveSheetId:"9001",
    cases,totals:{eligible:2}};
  f.config.knowledgeSource.cachedGuidanceStudy=()=>archive;
  f.config.knowledgeSource.guidanceStudy=async()=>archive;
  f.files[2].name="Inspection-log.pdf";
  f.edit(answer=>{
    const lots=[["file:100","10/45"],["file:102","11/45"],["file:103","10/45"],["file:103","03/46"]]
      .map(([fileId,lot])=>({fileId,material,lot,status:"accepted"}));
    modifyLots(lots);
    answer.inspectionEvidence={scope:"release_only",lots,concerns:[]};
    for (const file of answer.files) {
      const rows=lots.filter(l=>l.fileId===file.id).map(l=>l.material+" · "+l.lot+" · "+(l.status==="accepted"?"Accept":"Reject"));
      file.text=(file.id==="file:103"?"Inspection log":"Report")+" p. 1: "+rows.join("; ");
    }
    // The model disregards the log and suggests row 40 despite its own evidence.
    answer.summary={...answer.summary,ruleId:matrixRow.id,sources:["file:103"],text:"Materials. A separate third PDF is required."};
    answer.preApproval=[{...answer.summary,department:"Materials",personKey:APPROVALS[3][1]+"-0",
      ruleQuote:matrixRow.text.split("\n")[0]}];
    answer.questions=[{text:"Provide a separate third PDF.",sources:["file:103"]}];
    answer.actions.packagingSpec={text:"",sources:[],status:"noEvidence"};
    edit(answer);
  });
  f.assign();await f.sync();
  const state=f.state();
  assert.equal(state.status,"COMPLETED",state.reason);
  const {plan}=f.approvals.detail(f.id);
  const {route,executionPlan}=await guidanceFor(f.id,{store:f.store,approvals:f.approvals,config:f.config});
  const history=state.result.intake.actionHistory.find(a=>a.id==="purchasing");
  const step=executionPlan.stages.flatMap(s=>s.items).find(i=>i.id==="purchasing");
  assert.deepEqual(history.tiers,step.learning.tiers);
  assert.equal(history.tiers.company.completed,Number(state.result.intake.resolution.acceptance?.status==="verified"));
  assert.equal(f.requests.length,1);
  assert.equal(f.requests[0].packet.ifReleaseVerified.find(a=>a.id==="purchasing").tiers.company.completed,1);
  return {result:state.result,plan,route};
}

test("an Accept in the inspection log counts as a third distinct lot, overriding the conflicting AI route everywhere",async t=>{
  const {result,plan,route}=await reviewRelease(t);
  assert.deepEqual(result.intake.choices.map(c=>c.department),["Quality"]);
  assert.match(result.analysis.summary.text,/Quality/i);
  assert.doesNotMatch(result.analysis.summary.text,/Materials/);
  assert.ok(result.analysis.summary.sources.includes("file:103"));
  assert.equal(result.intake.actions.find(a=>a.id==="purchasing")?.status,"required");
  assert.ok(result.analysis.nextSteps.some(a=>a.text.includes("Purchasing Review")));
  assert.ok(!result.intake.actions.some(a=>a.id==="planning"));
  assert.ok(!result.analysis.questions.some(q=>/third PDF/i.test(q.text)));
  assert.deepEqual(plan.choices.map(c=>c.department),["Quality"]);
  assert.equal(plan.choices[0].email,"");
  assert.equal(plan.review.status,"RULE_APPLIED");
  assert.deepEqual(route.departments,["Quality"]);
});

test("duplicates, a different material or a conflicting rejection cannot verify a three-lot release",async t=>{
  for (const [name,modify] of [
    ["only two distinct lots",lots=>lots.pop()],
    ["acceptance for another material",lots=>{lots[3].material="9143954004";}],
    ["conflicting inspection log",lots=>{lots[2].status="rejected";}],
  ]) await t.test(name,async t=>{
    const {result,plan,route}=await reviewRelease(t,modify);
    assert.equal(plan.review.status,"NEEDS_HUMAN_REVIEW");
    assert.equal(route.manual,true);
    for (const choices of [result.intake.choices,plan.choices]) assert.ok(!choices.some(c=>c.department==="Materials"));
    assert.ok(!route.departments.includes("Materials"));
  });
});

test("three accepted IDs cannot override a defect, extra work or an unsupported finding",async t=>{
  for (const [name,edit] of [
    ["mixed scope",a=>{a.inspectionEvidence.scope="other";}],
    ["additional work identified by scope check",a=>{a.scopeCheck.scope="mixed";}],
    ["scope conflict despite acceptance",a=>{a.scopeCheck.blockers=["Supplier change also requested."];}],
    ["extra work",a=>{a.inspectionEvidence.concerns=["Also revise PO text."];}],
    ["contrary file",a=>{a.files[0].text+=" Defect in the sample.";}],
    ["lot missing from cited log",a=>{a.inspectionEvidence.lots[3].lot="43/99";}],
    ["unreadable extra file",a=>{a.files[0].readable=false;a.inspectionEvidence.lots.shift();}],
  ]) await t.test(name,async t=>{
    const {result,plan,route}=await reviewRelease(t,undefined,edit);
    assert.equal(plan.review.status,"NEEDS_HUMAN_REVIEW");
    assert.equal(route.manual,true);
    assert.deepEqual(result.intake.choices,[]);
  });
});

test("a confirmed multi-department route also takes precedence over the model, with a visible conflict warning",async t=>{
  const f=fixture(t,{jarvisLearningEnabled:true});
  f.raw.columns.push({id:9999,title:"ECN Type",index:f.raw.columns.length,type:"TEXT_NUMBER"});
  f.row.cells.push({columnId:9999,value:"New"});
  f.row.cells[5].value="Please set up new part number for attached CGS order.";
  const title={ru:"Заказ CGS",en:"CGS order"};
  const departments=["Marketing & Project Management","Engineering","Quality","Materials","Pricing"];
  f.config.knowledgeSource.coordinatorRules=()=>({official:"published",sheetId:SHEET_ID,version:1,hash:"rules",
    rules:[{id:"cgs-new",title,reason:title,departments,examples:[]}]});
  f.assign();await f.sync();
  const result=f.state().result;
  assert.deepEqual(result.intake.choices.map(c=>c.department),departments);
  assert.deepEqual(f.approvals.detail(f.id).plan.choices.map(c=>c.department),departments);
  assert.equal(result.intake.manual,true);
  assert.ok(result.analysis.questions.some(q=>q.sources.includes("coordinator:cgs-new")));
  assert.deepEqual(result.intake.choices.filter(c=>c.email).map(c=>c.department),["Engineering"]);
});

test("manual AI analysis uses the same action-specific history and coordinator answers as the live plan",async t=>{
  const f=fixture(t,{jarvisArchiveEnabled:true,jarvisLearningEnabled:true,archiveSheetId:"9001"});
  const id=String(f.old.id);
  const description="Please set up new part number for attached CGS order.";
  f.raw.columns.push({id:9999,title:"ECN Type",index:f.raw.columns.length,type:"TEXT_NUMBER"});
  f.old.cells.push({columnId:9999,value:"New"});
  f.old.cells[5].value=description;
  f.old.cells[2].value="0071";
  const rows=new Map(Array.from({length:16},(_,i)=>[String(i+1),{id:String(i+1),ecnType:"New",description,closed:true,
    number:"20261101-"+String(i+1).padStart(2,"0"),status:"Completed",site:i ? "" : "0071",
    fields:[{title:"Purchasing has reviewed",value:"true"}]}]));
  const study=buildGuidanceStudy({rows,counts:{}},{version:4,official:"published",sections:[],
    sheetId:SHEET_ID,archiveSheetId:"9001"});
  f.config.knowledgeSource.cachedGuidanceStudy=()=>study;
  f.config.knowledgeSource.guidanceStudy=async()=>study;
  await f.sync();
  const plan=async input=>(await guidanceFor(id,{store:f.store,config:f.config},input,input ? "answers" : "decision")).executionPlan;
  const review=p=>p.stages.flatMap(s=>s.items).find(a=>a.id==="purchasing");
  const before=await plan();
  assert.equal(review(before).status,"likely");
  const agreed=await plan({version:before.version,answers:{purchasingReview:"yes"}});
  assert.equal(review(agreed).status,"required");
  assert.equal(f.requests.length,0);
  f.edit(answer=>{
    answer.actions.purchasing={...answer.summary,text:"Ignore Purchasing",status:"notRequired",
      factQuote:description,ruleQuote:"Pre-Approval: Engineering"};
  });
  await f.core.requestIntake(id,f.core.intakeVersion(id));await f.wake();
  assert.equal(f.requests.length,1);
  const {packet}=f.requests[0];
  const historical=packet.actionHistory.find(a=>a.id==="purchasing");
  assert.deepEqual(historical.tiers,review(before).learning.tiers);
  assert.equal(historical.tiers.company.count,16);
  assert.equal(historical.examples.length,2);
  assert.deepEqual(packet.coordinatorAnswers.map(q=>[q.id,q.value]),[["purchasingReview","yes"]]);
  assert.ok(packet.actionScope.some(e=>e.id==="purchasing" && e.status==="required"));
  const saved=f.store.intakeState(id).result.intake;
  assert.equal(saved.actions.find(a=>a.id==="purchasing").status,"check");
  assert.equal(saved.studyVersion,study.signature);
  const refreshed=await plan();
  assert.equal(review(refreshed).status,"required");
  assert.doesNotMatch(review(refreshed).reason,/Ignore Purchasing/);
  const revised=await plan({version:refreshed.version,answers:{purchasingReview:"no"}});
  assert.equal(review(revised).status,"notRequired");
  await f.wake();
  assert.equal(f.requests.length,1);
});

test("manual batches bypass the automatic cache and resume only within the same requested run",async t=>{
  const f=fixture(t,{jarvisDailyLimit:4});
  for(let i=200;i<209;i++) f.file(i);
  f.assign();await f.sync();
  assert.equal(f.requests.length,3);
  const old=f.state().result.id;
  await f.core.requestIntake(f.id,f.core.intakeVersion(f.id));await f.wake();
  assert.equal(f.state().status,"WAITING_FOR_USER");
  assert.equal(f.requests.length,4);
  await f.restart();f.advance();await f.wake();
  assert.equal(f.requests.length,6);
  assert.equal(f.state().status,"COMPLETED");
  assert.notEqual(f.state().result.id,old);
  assert.equal(f.state().result.attachmentIds.length,9);
});

test("only newly numbered Initial Review uses OpenAI, including row, comment and Outlook attachments, all matrix rows and validated contacts",async t=>{
  const f=fixture(t);
  f.row.cells.find(c=>String(c.columnId)===FIELDS.description).value="Change carton quantity from 100 to 200";
  await f.wake();
  assert.equal(f.requests.length,0);
  f.old.cells.at(-1).value="Old numbered ECN modified";
  f.file(100); f.file(101,"eml","COMMENT"); f.assign();
  await f.sync();
  const state=f.state();
  assert.equal(state.status,"COMPLETED",state.reason);
  assert.equal(f.requests.length,1);
  const {body,packet,parts}=f.requests[0];
  assert.equal(body.store,false);
  assert.equal(packet.sources.filter(s=>s.kind==="procedure").length,25);
  assert.ok(packet.sources.some(s=>s.text===f.row.cells.at(-1).value));
  assert.ok(parts.find(p=>p.type==="input_file").file_data.startsWith("data:application/pdf;base64,"));
  assert.ok(parts.some(p=>p.text?.includes("Change carton quantity")));
  assert.ok(!JSON.stringify(body).includes("private-token"));
  assert.ok(!JSON.stringify(state).includes("base64,"));
  assert.deepEqual(state.result.attachmentIds,["100","101"]);
  assert.equal(f.reviews.status(f.id).latest.id,state.result.id);
  assert.equal(f.store.intakeState(String(f.old.id)),null);
  await f.approvals.start();
  assert.equal(f.legacy(),0);
  const detail=f.approvals.detail(f.id);
  assert.equal(detail.plan.choices[0].email,"person@example.test");
  assert.equal(detail.plan.numberedAI,true);
  const guide=await guidanceFor(f.id,{store:f.store,approvals:f.approvals,config:f.config});
  assert.deepEqual(guide.route.departments,["Engineering"]);
  assert.equal(guide.executionPlan.impactAnalysis.find(a=>a.id==="packagingSpec").status,"required");
  const packaging=guide.executionPlan.stages.flatMap(s=>s.items).find(a=>a.id==="packagingSpec");
  assert.match(packaging.aiEvidence.fact,/100 to 200/);
  assert.match(packaging.aiEvidence.rule,/packaging specification/);
  const legacy=structuredClone(state.result);
  const oldStep=legacy.intake.actions.find(a=>a.id==="packagingSpec");
  delete oldStep.factQuote;
  delete oldStep.ruleQuote;
  delete oldStep.aiEvidence;
  const replayed=projectIntake(f.config,f.store.row(f.id),legacy);
  assert.equal(replayed.intake.actions.find(a=>a.id==="packagingSpec").status,"check");
  assert.equal(oldStep.status,"required");
  assert.deepEqual(replayed.intake.choices.map(c=>c.department),["Engineering"]);
  await f.restart();await f.sync();
  assert.equal(f.requests.length,1);
  f.file(102);
  const contacts=detail.groups.map(g=>({department:g.department,email:g.department==="Engineering"?"person@example.test":""}));
  await assert.rejects(f.approvals.confirm(f.id,{basis:detail.basis,contacts}),/изменил/);
  await f.sync();
  assert.equal(f.requests.length,2);
  assert.notEqual(f.approvals.detail(f.id).basis,detail.basis);
  f.row.cells[1].value="Approved";await f.sync();
  assert.equal(f.requests.length,2);
});

test("rows first seen with an external number are covered, but the baseline and non-intake rows are not",async t=>{
  const f=fixture(t);
  const another=structuredClone(f.old);another.id=1010;another.rowNumber=3;another.cells[0].value="20261223-19";
  f.append(another);
  f.row.cells[1].value="Sent for Approvals";f.assign();
  await f.sync();
  assert.equal(f.requests.length,1);
  assert.equal(f.store.intakeState("1010").status,"COMPLETED");
  assert.equal(f.state(),null);
});

test("a complete snapshot, published matrix, permission and available budget are mandatory",async t=>{
  const f=fixture(t);
  f.setKb(false);f.setComplete(false);f.assign();await f.sync();
  assert.equal(f.state().status,"WAITING_FOR_USER");
  f.setComplete(true);await f.sync();
  assert.match(f.state().reason,/база знаний/);
  f.store.setPaused(true);f.setKb(true);await f.sync();
  assert.equal(f.requests.length,0);
  f.store.setPaused(false);f.config.jarvisDailyLimit=0;await f.wake();
  assert.match(f.state().reason,/лимит/);
  f.config.jarvisDailyLimit=1;await f.wake();
  assert.equal(f.state().status,"COMPLETED");
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.store.tasks.budgetUsage(),{daily:1,monthly:1});
});

test("batches resume at the next unsent part across quota resets and restarts, without exposing partial decisions",async t=>{
  const f=fixture(t,{jarvisDailyLimit:1});
  for(let i=200;i<209;i++) f.file(i);
  f.assign();await f.sync();
  assert.equal(f.state().status,"WAITING_FOR_USER",f.state().reason);
  assert.equal(f.reviews.status(f.id).latest,null);
  await f.restart();f.advance();await f.wake();
  assert.equal(f.state().status,"WAITING_FOR_USER");
  f.advance();await f.wake();
  assert.equal(f.state().status,"COMPLETED",f.state().reason);
  assert.equal(f.requests.length,3);
  assert.equal(f.requests.at(-1).packet.attachmentExtracts.length,9);
  assert.equal(f.state().result.attachmentIds.length,9);
  assert.equal(f.store.tasks.budgetUsage().monthly,3);
});

test("unreadable and unsupported files require a manual check, never silent file coverage",async t=>{
  const f=fixture(t);
  f.file(11,"exe");f.file(12,"msg");f.file(13);
  f.assign();await f.sync();
  const state=f.state();
  assert.equal(state.status,"COMPLETED",state.reason);
  assert.equal(state.result.intake.manual,true);
  assert.deepEqual(state.result.intake.unread.map(f=>f.id),["file:11","file:12"]);
  assert.deepEqual(state.result.attachmentIds,["13"]);
});

test("temporary file failures refresh the signed URL before spending an AI reservation",async t=>{
  const f=fixture(t);
  f.file(100);f.failDownloads(1);f.assign();await f.sync();
  assert.deepEqual(f.downloads,["100","100"]);
  assert.equal(f.requests.length,1);
  assert.deepEqual(f.state().result.attachmentIds,["100"]);
  assert.equal(f.state().result.intake.unread.length,0);
});

test("a new number during paused monitoring queues safely and does not send after leaving Initial Review",async t=>{
  const f=fixture(t);
  f.store.setPaused(true);f.assign();await f.sync();
  assert.equal(f.state().status,"QUEUED");
  f.row.cells[1].value="Approved";f.store.setPaused(false);await f.sync();
  assert.equal(f.requests.length,0);
  assert.equal(f.state(),null);
});

test("the AI cannot invent an authority, skip a file or select an unlisted recipient",async t=>{
  for (const change of [r=>{r.summary.ruleId="missing";},r=>{r.files=[];},r=>{r.preApproval[0].personKey="fake";}]) {
    const f=fixture(t);
    f.file(100);f.assign();f.edit(change);await f.sync();
    assert.equal(f.state().status,"QUEUED");
    f.advance();await f.wake();f.advance();await f.wake();
    assert.equal(f.state().status,"BLOCKED");
    assert.equal(f.requests.length,3);
    assert.equal(f.reviews.status(f.id).latest,null);
  }
});

test("an answer for a superseded snapshot is discarded while the new revision still runs",async t=>{
  const f=fixture(t);
  f.assign();
  f.edit(()=>{f.row.cells.at(-1).value="Different scope";f.save();f.edit(null);});
  await f.sync();await f.wake();
  assert.equal(f.state().status,"COMPLETED",f.state().reason);
  assert.equal(f.requests.length,2);
  assert.equal(f.store.tasks.budgetUsage().monthly,2);
});

test("the MongoDB projection restores intake enrolment, decisions and budget without replay",async t=>{
  const views=new Map(),data={main:new Map(),reviews:new Map()};
  const operations={
    async refresh(){},withLease:async(role,fn)=>fn(),
    database(family){
      if (!views.has(family)) {
        const view=createProjection(family,changes=>{
          for(const change of changes) {
            const id=change.table+change.key;
            if (change.row) data[family].set(id,structuredClone(change));
            else data[family].delete(id);
          }
        });
        view.apply([...data[family].values()],true);
        views.set(family,view);
      }
      return views.get(family).database;
    },
    close(){for(const v of views.values())v.dispose();views.clear();}
  };
  const f=fixture(t,{operations});
  f.file(100);f.assign();await f.sync();
  assert.equal(f.state().status,"COMPLETED",f.state().reason);
  const id=f.state().result.id;
  await f.restart();await f.sync();
  assert.equal(f.state().result.id,id);
  assert.equal(f.reviews.status(f.id).latest.id,id);
  assert.equal(f.store.tasks.budgetUsage().daily,1);
  assert.equal(f.requests.length,1);
  assert.equal(f.store.state().rows.find(r=>r.id===f.id).numberedAI.status,"COMPLETED");
  await f.core.requestIntake(f.id,f.core.intakeVersion(f.id));await f.wake();
  assert.equal(f.state().requested,true);
  const forced=f.state().result.id;
  assert.notEqual(id,forced);
  await f.restart();await f.sync();
  assert.equal(f.state().result.id,forced);
  assert.equal(f.store.tasks.budgetUsage().daily,2);
  assert.equal(f.requests.length,2);
});
