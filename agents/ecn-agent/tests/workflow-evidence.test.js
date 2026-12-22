import assert from "node:assert/strict";
import test from "node:test";
import { withLanguage } from "../src/i18n.js";
import { createEvidenceWorkers } from "../src/workflow/evidence.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";
import { revision } from "../src/rules/topics.js";
import { digest } from "../src/ai/knowledge.js";

const description="Using the attached print please create a CSD of this item.";
const row=(extra={})=>({...normalizedSheet().rows[0],ecnType:"Change",description,itemNumber:"1008051",
  itemDescription:"FLASK 125ML",commentsLoaded:true,attachmentsLoaded:true,discussions:[],attachments:[],...extra});
const pdf={id:"801",parentType:"ROW",parentId:"1000",attachmentType:"FILE",name:"Print.pdf",sizeInKb:20,
  url:"https://storage.invalid/dont-copy"};
const basis="b".repeat(64);
function current(ids=[]) {
  const sources=[{id:"field:description",kind:"field"},...ids.map(id=>({id:"file:"+id,kind:"file"}))];
  return {enabled:true,smartsheetConfigured:true,basis,latest:{id:"review",basis,attachmentIds:ids,sources,
    analysis:{summary:{text:"Create one drawing.",sources:sources.map(s=>s.id)},changes:[],questions:[],
      approvers:[],nextSteps:[],draftComment:"private draft"}}};
}
const config={sheetId:SHEET_ID,archiveSheetId:"20",jarvisArchiveEnabled:true,jarvisEnabled:true};
const workers=extra=>createEvidenceWorkers({config,...extra});

test("intake gates numbered Initial Review and the latest complete snapshot",async()=>{
  const {intake}=workers({store:{getMeta:k=>k==="attachmentsSyncAt" ? "old" : "new"}});
  assert.equal((await intake({row:row()})).state,"WAITING");
  const check=async extra=>(await workers().intake({row:row(extra)})).state;
  assert.equal(await check({ecnNumber:""}),"WAITING");
  assert.equal(await check({status:"Approved"}),"WAITING");
  assert.equal(await check({commentsLoaded:false}),"WAITING");
  assert.equal(await check({description:"  "}),"HUMAN_REVIEW");
  assert.equal(await check({}),"PASS");
});

test("analysis reuses only current, source-verified findings and still classifies locally",async()=>{
  const snap=current();
  const {analysis}=workers({reviews:{status:()=>snap}});
  const original=row(),copy=structuredClone(original);
  const a=await withLanguage("en",()=>analysis({row:original}));
  assert.match(a.summary,/Create a CSD/);
  assert.equal(a.data.site,"0071");
  assert.equal(a.data.reviewId,"review");
  assert.doesNotMatch(JSON.stringify(a),/private draft/);
  snap.latest.basis="older";
  assert.equal((await analysis({row:original})).data.reviewId,"");
  snap.latest.basis=basis;
  snap.latest.analysis.summary.sources=["wrong"];
  const local=await withLanguage("ru",()=>analysis({row:original}));
  assert.match(local.summary,/Создание CSD/);
  assert.equal(local.data.reviewId,"");
  assert.deepEqual(original,copy);
});

test("knowledge ranks applicable matrix rows, excludes training examples and isolates archive publications",async()=>{
  const matrix={id:"matrix:40",document:"doc",heading:"DWKID-7206 · строка 40 · Incoming Inspection",
    text:"Pre-Approval: Quality\nImplementation Review: нет отметок YES\nCompletion Notification: нет отметок YES"};
  const official={version:"official",documents:[{id:"doc",kind:"procedure",title:"DWKID-7206",revision:"1"}],
    sections:[matrix,{id:"example",document:"doc",heading:"Пример Incoming Inspection",text:"Incoming Inspection"}]};
  const edition={documents:[{kind:"precedent",id:"extra",archive:{number:"20260103-01"}}],
    sections:[{id:"published",document:"extra",text:"Incoming Inspection",heading:"Incoming Inspection"}]};
  const knowledgeSource={official:()=>official,edition:()=>({content:JSON.stringify(edition),version:digest(edition)})};
  const {knowledge}=workers({config:{...config,knowledgeSource}});
  const subject=row({description:"Please add the incoming inspection flag."});
  const hit=await knowledge({row:subject});
  assert.deepEqual(hit.data.ruleIds,["matrix:40"]);
  assert.deepEqual(hit.data.matrix,[40]);
  assert.notEqual(hit.data.version,official.version);
  assert.equal((await workers().knowledge({row:row()})).data.ruleIds[0],"local:csd");
  knowledgeSource.official=()=>{throw new Error("confidential")};
  const error=await knowledge({row:subject});
  assert.equal(error.state,"BLOCKED");
  assert.doesNotMatch(JSON.stringify(error),/confidential/);
});

test("archive matches current published cases and approved routes from the right study only",async()=>{
  const live=row();
  const doc={id:"d1",archive:{id:"d1",number:"20260801-01",site:"1501",description,referenceId:"local:csd",
    completed:"2026-09-01",itemNumber:"1008051",ecnType:"Change"},
    preApproval:{decisions:[{department:"Engineering",decision:"approved"}]}};
  const official={version:"official",documents:[doc],sections:[]};
  const caseRow=(number,changes={})=>({number,site:"0071",item:"1008051",route:["Engineering"],...changes});
  const study={sheetId:SHEET_ID,archiveSheetId:"20",official:official.version,revision,topics:[{id:"csd",cases:[
    caseRow(live.ecnNumber),caseRow("20260801-02",{mixed:true}),caseRow("20260801-03",{reason:"unresolved"}),
    caseRow("20260801-04"),caseRow(doc.archive.number)]}]};
  const knowledgeSource={official:()=>official,edition:()=>null,ruleSnapshot:async()=>({
    head:{official:official.version,ruleStudy:"study"},study})};
  const {archive}=workers({config:{...config,knowledgeSource}});
  const examples=async()=>(await archive({row:live})).data.examples;
  assert.deepEqual((await examples()).map(c=>c.number),["20260801-01","20260801-04"]);
  study.revision++;
  assert.equal((await examples()).length,1);
  study.revision=revision;study.archiveSheetId="wrong";
  assert.equal((await examples()).length,1);
  doc.archive.number=live.ecnNumber;
  assert.equal((await archive({row:live})).state,"SKIPPED");
});

test("required attachments demand review without cited evidence and never leak URLs or trigger a default upload",async()=>{
  let calls=0;
  const snap=current([pdf.id]);
  const {attachments}=workers({reviews:{status:()=>snap,analyze:()=>calls++}});
  const check=async files=>attachments({row:row({attachments:files}),allowAi:true,beforeRequest:()=>calls++});
  assert.equal((await check([])).data.needsReview,true);
  const verified=await check([pdf]);
  assert.equal(verified.data.needsReview,false);
  assert.deepEqual(verified.data.reviewed,[pdf.id]);
  assert.doesNotMatch(JSON.stringify(verified),/storage.invalid/);
  snap.latest.analysis.summary.sources=["field:description"];
  assert.equal((await check([pdf])).data.needsReview,true);
  snap.stale=true;
  assert.equal((await check([pdf])).data.needsReview,true);
  assert.equal((await attachments({row:row({description:"Update cost."})})).state,"SKIPPED");
  assert.equal(calls,0);
});

test("opt-in attachments require both runtime authorization and eligible row or comment files within limits",async()=>{
  const steps=[];
  const enabled={...config,jarvisWorkflowFilesEnabled:true};
  const reviews={status:()=>current(),async analyze(id,input,options) {
    assert.equal(input.basis,basis);assert.equal(id,"1000");
    options.beforeRequest();
    steps.push("model");
    return current(input.attachmentIds);
  }};
  const {attachments}=workers({config:enabled,reviews});
  const invoke=(file,extra)=>attachments({row:row({attachments:[file],discussions:[{id:"11",comments:[{id:"3",text:"attached"}]}]}),
    allowAi:true,beforeRequest:kind=>steps.push(kind),...extra});
  for (const override of [{parentId:"9999"},{sizeInKb:0},{sizeInKb:14*1024},{name:"a.exe"},
    {parentType:"COMMENT",parentId:"55"},{attachmentType:"LINK"}])
    assert.equal((await invoke({...pdf,...override})).data.needsReview,true);
  await invoke(pdf,{allowAi:false});
  await invoke(pdf,{beforeRequest:undefined});
  await assert.rejects(invoke(pdf,{signal:AbortSignal.abort()}),{name:"AbortError"});
  await assert.rejects(invoke(pdf,{beforeRequest:()=>{throw new Error("no budget")}}),/no budget/);
  assert.deepEqual(steps,[]);
  for (const file of [pdf,{...pdf,parentType:"COMMENT",parentId:"3"}]) {
    const checked=await invoke(file);
    assert.equal(checked.data.reviewId,"review");
    assert.equal(checked.data.needsReview,false);
  }
  assert.deepEqual(steps,["attachment-review","model","attachment-review","model"]);
});
