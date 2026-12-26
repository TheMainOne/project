import test from "node:test";
import assert from "node:assert/strict";
import {intakeHistory,inspectionMatch} from "../src/ai/intake-history.js";
import {intakeContext} from "../src/ai/intake-context.js";
import {profile,revision} from "../src/guidance/study.js";

const official={version:"official",documents:[],sections:[]};
const row={id:"12",ecnNumber:"20261223-02",status:"Initial Review",ecnType:"Change",
  site:"0071",description:"Please revise the production rate.",commentsLoaded:true,attachmentsLoaded:true};
function archived(i,request=row,more={}) {
  return {...profile(request),description:request.description,number:"20261210-"+String(i).padStart(2,"0"),
    actions:{},contacts:[],route:["Production"],lines:[],exact:[],...more};
}
const study=cases=>({official:official.version,format:1,sheetId:"sheet",archiveSheetId:"archive",
  cases,revision,totals:{eligible:cases.length}});

test("the intake counts all confirmed routes before limiting examples and reserves contrary evidence",()=>{
  const cases=Array.from({length:10},(_,i)=>archived(i+1,{...row,description:"Production rate change "+i}));
  cases.push(archived(11),archived(12,row,{route:["Materials","Production"]}),
    archived(13,row,{route:[],actions:{planning:{departments:["Materials"]}}}),
    archived(14,row,{site:"1501"}),archived(15,row,{number:" "+row.ecnNumber+" "}));
  const report=intakeHistory(row,official,study(cases));
  assert.equal(report.eligible,13);
  assert.equal(report.confirmed,12);
  assert.equal(report.strong,true);
  assert.deepEqual(report.routes.map(r=>[r.count,r.departments]),[[11,["Production"]],[1,["Materials","Production"]]]);
  assert.equal(report.rows.length,8);
  assert.equal(report.rows[0].number,"20261210-11");
  assert.ok(report.rows.some(c=>c.number==="20261210-12"));
  assert.deepEqual(report,intakeHistory(row,official,study(cases.toReversed())));
  for (const route of report.routes) for (const n of route.examples)
    assert.ok(report.rows.some(c=>c.number===n && c.route.join()===route.departments.join()));
});

test("incomplete, split and mixed cohorts cannot become strong or learn from the target",()=>{
  const cases=Array.from({length:6},(_,i)=>archived(i));
  assert.equal(intakeHistory(row,official,study(cases),{manual:true}).strong,false);
  const more=Array.from({length:2},(_,i)=>archived(20+i,row,{route:[]}));
  assert.equal(intakeHistory(row,official,study([...cases,...more])).strong,false);
  for (const c of more) c.route=["Engineering"];
  assert.equal(intakeHistory(row,official,study([...cases,...more])).strong,false);
  const target={...row,status:"Approved",approvals:[{department:"Quality"}],notes:["Sent for approval"]};
  assert.deepEqual(intakeHistory(row,official,study(cases)),intakeHistory(target,official,study(cases)));
  assert.equal(intakeHistory(row,{...official,version:"other"},study(cases)),null);
  assert.equal(intakeHistory(row,official,null),null);
});

test("conditional inspection examples stay separate from verified releases and flag requests",()=>{
  const request={...row,description:"Remove this item from Incoming Inspection. We have completed inspections on three lots."};
  const accepted={...row,description:"Remove this item from Incoming Inspection. Three lots have been accepted."};
  const pending={manual:true,rule:{id:"inspection-release"}};
  const history=study([archived(1,request),archived(2,{...row,description:"Flag this item for incoming inspection."}),
    archived(3,{...request,description:request.description+" Also replace PO text."}),
    ...Array.from({length:6},(_,i)=>archived(4+i,accepted,{route:["Quality"]}))]);
  const first=intakeHistory(request,official,history,pending);
  assert.equal(inspectionMatch(request,pending)(accepted),false);
  assert.equal(inspectionMatch(request,pending)(request),true);
  assert.equal(first.strong,false);
  assert.deepEqual(first.rows.map(c=>c.number),["20261210-01"]);
  const verified=intakeHistory(request,official,history,{manual:false,acceptance:{status:"verified"}});
  assert.equal(verified.strong,true);
  assert.equal(verified.eligible,6);
  assert.deepEqual(verified.routes[0].departments,["Quality"]);
});

test("model context includes compact vote counts and excludes target and cross-site archive snippets",async()=>{
  const docs=[{number:row.ecnNumber},{id:row.id},{site:"1501"},{}].map((more,i)=>({
    id:"doc"+i,archive:{number:"20261110-0"+i,id:"99",site:row.site,ecnType:row.ecnType,...more}}));
  const kb={...official,documents:docs,sections:docs.map(doc=>({id:"kb:"+doc.id,document:doc.id,
    heading:row.description,text:"Production rate adjustment."}))};
  const config={sheetId:"sheet",archiveSheetId:"archive",jarvisArchiveEnabled:true,jarvisLearningEnabled:true,
    knowledgeSource:{guidanceStudy:async()=>study([archived(1),archived(2),archived(3)])}};
  const snap={files:[],comments:[],fields:[]};
  const context=await intakeContext({row,snap,kb,official},config,[]);
  assert.deepEqual(context.sources.filter(s=>s.id.startsWith("kb:")).map(s=>s.id),["kb:doc3"]);
  assert.equal(context.history.confirmed,3);
  assert.equal(context.examples,3);
  assert.equal(context.history.rows,undefined);
  for (const n of context.history.routes[0].examples) assert.ok(context.sources.some(s=>s.id==="history:"+n));
});
