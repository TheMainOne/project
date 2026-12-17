import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";
import { digest } from "../src/ai/knowledge.js";
import { createKnowledgeRuntime } from "../src/knowledge/runtime.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { createApprovals } from "../src/approvals.js";
import { createLearning } from "../src/learning/service.js";
import { withLanguage } from "../src/i18n.js";
import { buildStudy, compareMatrix, describe, topicSummary } from "../src/rules/analysis.js";
import { classify } from "../src/rules/topics.js";
import { activeReviews, reviewedDecision, validateReview } from "../src/rules/decisions.js";
import { createRuleCenter } from "../src/rules/service.js";

const archiveSheetId="90001";
const official=digest("procedures");
const pre=(department,contact="known@example.com")=>({stage:"Pre-Approval",decision:"Approved",department,contact});
const matrix={heading:"DWKID-7206 · строка 28 · Discontinuation/Reactiviation Of Product",
  text:"Pre-Approval: Materials - Supply Chain, Production/Operations, Pricing Admin.\nImplementation Review: нет отметок YES\nCompletion Notification: нет отметок YES"};
const item=(i,extra={})=>({id:String(i),number:"20261201-"+String(i).padStart(2,"0"),closed:true,site:"0071",
  description:"New MRO part for stockroom.",ecnType:"New",itemNumber:"W"+i,itemDescription:"VIAL 5ML",customer:"Acme",
  link:"https://app.smartsheet.com/sheets/abc?rowId="+i,decisions:[pre("Production")],...extra});
const study=rows=>buildStudy(rows,{sheetId:SHEET_ID,archiveSheetId,official,sections:[matrix],version:4});
const intake=(extra={})=>({...item(10),status:"Initial Review",ecnNumber:"20261209-01",...extra});

test("scan retains exclusions and mixed requests, counts only complete unique Pre-Approvals",()=>{
  const cases=[item(1),item(2,{closed:false}),item(3,{number:item(2).number}),item(4,{description:"   "}),
    item(5,{decisions:[{...pre("Production"),decision:"Submitted"}]}),
    item(6,{decisions:[{...pre("Quality"),stage:"Implementation Review"}]}),
    item(7,{decisions:[pre("Production"),pre("Production")]}),
    item(8,{decisions:[pre("Production"),{...pre("Quality"),decision:""}]}),
    item(9,{description:"New MRO item. Also update BOM.",link:"javascript:alert(1)"})];
  const data=study(cases);
  assert.deepEqual(data.totals,{raw:9,closed:7,duplicates:1,unresolved:4,valid:2,unclassified:0,mixed:1});
  assert.equal(JSON.stringify(data).includes("known@example.com"),false);
  assert.equal(JSON.stringify(data).includes("javascript:"),false);
  const mro=data.topics[0];
  assert.equal(topicSummary(mro).top.count,2);
  assert.equal(describe(mro,{},new Map(),{filter:"excluded"}).total,5);
  assert.equal(describe(mro,{},new Map(),{filter:"single"}).total,1);
});

test("topic scope, exceptions, live directory and years use independent denominators",()=>{
  const data=study([item(1),item(2,{number:"20251201-01",decisions:[pre("Engineering")],customer:"North",site:""}),
    item(3,{decisions:[{...pre("Production"),contactEmail:""}]}),item(4,{decisions:[pre("Production","former@example.org")]})]);
  const topic=data.topics[0],directory=new Map([["Production",[{name:"Available",email:"known@example.com"}]]]);
  const result=describe(topic,{},directory,{filter:"exceptions",query:"North"});
  assert.equal(result.valid,4);assert.equal(result.total,1);assert.equal(result.examples[0].id,"2");
  assert.equal(result.facets.site.missing,1);assert.deepEqual(result.periods.map(p=>p.count),[3,1]);
  const production=result.breakdown.find(b=>b.name==="Production");
  assert.equal(production.people[0].count,1);assert.equal(production.unresolved,2);
  assert.deepEqual(result.breakdown.find(b=>b.name==="Engineering").people,[]);
  assert(!JSON.stringify(result).includes("former@example.org"));assert(!JSON.stringify(result).includes("contacts"));
  const filtered=describe(topic,{customer:"acme",site:"0071",family:"Vial"},directory);
  assert.equal(filtered.valid,3);assert.equal(filtered.variants.length,1);
  assert.equal(describe(topic,{item:"w2"},directory).valid,1);
});

test("existing narrow cases stay outside editable topic rules, including extra work",()=>{
  const match=(description,ecnType="Change")=>classify(item(1,{description,ecnType})).id;
  assert.equal(match("Using the attached print please create a CSD of this item."),"csd");
  assert.equal(match("Please set up new part number for attached CGS order.","New"),"cgs-new");
  assert.equal(match("3 lots accepted. Remove the incoming inspection flag."),"inspection-release");
  assert.equal(match("Flag item for incoming inspection."),"inspection-flag");
  assert.equal(match("Flag item for incoming inspection due to defects."),"inspection-check");
  assert.equal(match("Update the BOM."),"bom");
  assert.equal(match("Update the production rate."),"rate");
  assert.equal(match("No details yet."),"other-change");
});

test("comparisons omit placeholders and require five known records on both sides",()=>{
  const data=study(Array.from({length:15},(_,i)=>item(i+1,{site:i<5?"1501":i<10?"0071":"",
    itemNumber:i<5?"see attached":"various",decisions:[pre(i<5?"Materials":"Production")]})));
  const topic=data.topics[0],view=describe(topic,{},new Map());
  assert.equal(view.facets.item.missing,15);
  assert.equal(describe(topic,{item:"see attached"},new Map()).valid,0);
  const materials=view.variations.find(v=>v.department==="Materials");
  assert.equal(materials.axis,"site");assert.equal(materials.rest,5);assert.equal(materials.n,5);
  assert.equal(Math.abs(materials.difference),1);
  assert.deepEqual(describe(topic,{site:"1501"},new Map()).variations,[]);
  assert.deepEqual(describe({...topic,cases:topic.cases.slice(0,-1)},{},new Map()).variations,[]);
});

async function fixture(t,review=false) {
  const head={official,archive:digest("previous archive"),memory:digest("memory")},files=new Map(),commits=[];
  const runtime=createKnowledgeRuntime({
    requiredHead:async()=>({...head}),official:async version=>({version,documents:[],sections:[matrix]}),
    readRows:async()=>({approval_memory:[],approval_memory_uses:[]}),
    putJson:async data=>{files.set(digest(data),structuredClone(data));return digest(data);},
    json:async key=>structuredClone(files.get(key)),
    commit:async(expected,changes)=>{
      for (const [k,v] of Object.entries(expected)) {
        if (v?.$exists===false ? Object.hasOwn(head,k) : head[k]!==v) throw new Error("CAS conflict");
      }
      commits.push(changes);Object.assign(head,changes);
    },
  });
  const config={jarvisEnabled:true,jarvisLearningEnabled:true,jarvisArchiveEnabled:true,jarvisApprovalReviewEnabled:review,
    knowledgeSource:runtime,sheetId:SHEET_ID,archiveSheetId,databasePath:":memory:",token:"unused"};
  const raw=rawSheet();
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(col=>String(col.id)===id),{
    type:"CONTACT_LIST",contactOptions:[{name:"User",email:"known@example.com"}]});
  const sheet=normalizeSheet(raw),row=sheet.rows[0];
  Object.assign(row,{ecnType:"New",description:item(1).description,itemDescription:"VIAL",site:"0071"});
  row.fields.find(f=>f.columnId===FIELDS.description).value=row.description;
  const store={row:()=>row,readRows:()=>[row],getMeta:k=>k==="sheet" ? sheet : true,addEvent(){},
    shared:{get:()=>null,revision:()=>0}};
  const archive={version:10,rows:[item(1),item(2),item(3,{site:"1501",customer:"Other",decisions:[pre("Quality")]}),
    item(4,{ecnType:"Delete",description:"Discontinue product."}),
    item(5,{ecnType:"Change",description:"Create a CSD."})]};
  const reader={version:async()=>archive.version,snapshot:async()=>new Map(archive.rows.map(r=>[r.id,r]))};
  const center=createRuleCenter({config,store,reader});
  const first=await center.list();
  assert.equal(first.ready,false);
  const initial=await center.scan({token:first.token});
  const learning=createLearning({store,config});
  const calls=[];
  const unexpected=async()=>{calls.push("attempt");throw new Error("No external calls");};
  const approvals=createApprovals({config,store,reader:{readActionContext:unexpected},api:{put:unexpected},
    runExclusive:fn=>fn(),analyze:unexpected,requestRouting:unexpected,guidance:r=>learning.guidance(r)});
  t.after(async()=>{await approvals.close();await runtime.close();assert.deepEqual(calls,[]);});
  const proposal={token:initial.token,id:"mro",scope:{},action:"approve",departments:["Production"],reason:"Confirmed MRO procedure",confirmed:true};
  return {config,head,runtime,archive,reader,commits,center,initial,learning,approvals,row,proposal,store};
}

test("the rule center uses the local UI origin, checks the confirmation and respects both feature switches",async t=>{
  const {config,learning,store,proposal,center}=await fixture(t);
  config.publicDirectory=fileURLToPath(new URL("../public/",import.meta.url));
  const server=createPanelServer({config,store,learning,jarvis:{}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const url="http://127.0.0.1:"+server.address().port;
  const api=url+"/api/jarvis/rules";
  const post=(patch,headers={})=>fetch(api+"/decide",{method:"POST",body:JSON.stringify({...proposal,...patch}),
    headers:{"Content-Type":"application/json",Origin:url,"X-ECN-UI":"1",...headers}});
  assert.equal((await fetch(url+"/jarvis/rules")).status,200);
  assert.equal((await fetch(api)).status,200);
  assert.equal((await post({},{"X-ECN-UI":"0"})).status,403);
  assert.equal((await post({},{Origin:"https://example.com"})).status,403);
  assert.equal((await post({confirmed:false})).status,400);
  assert.equal((await center.list()).approved,0);
  assert.equal((await post({})).status,200);
  assert.equal((await post({})).status,409);
  assert.equal((await center.list()).approved,1);
  for (const name of ["jarvisLearningEnabled","jarvisArchiveEnabled"]) {
    config[name]=false;
    assert.equal((await fetch(api)).status,403);
    assert.equal(activeReviews(config,official).length,0);
    config[name]=true;
  }
});

for (const reviewed of [false,true]) test("only explicit decisions affect approval suggestions, routing review "+reviewed,async t=>{
  const {config,head,runtime,commits,center,initial,learning,approvals,row,proposal}=await fixture(t,reviewed);
  assert.equal(initial.approved,0);assert.equal(learning.summary().active,0);
  assert.equal(approvals.detail(row.id).plan,null);
  assert.deepEqual(Object.keys(commits[0]),["ruleStudy"]);
  assert.equal((await center.scan({token:initial.token})).token,initial.token);
  assert.equal(commits.length,1);
  const saved=await center.decide(proposal);
  assert.equal(saved.overview.approved,1);
  assert.deepEqual(Object.keys(commits[1]),["routeReview"]);
  const plan=approvals.detail(row.id);
  assert.deepEqual(plan.plan.choices.map(c=>[c.department,c.email]),[["Production",""]]);
  assert.equal(plan.plan.stages[1].assessed,false);
  assert.equal(learning.summary().active,1);
  assert.match(withLanguage("en",()=>learning.guidance(row)[0].text),/Rules Center/);
  await assert.rejects(center.decide(proposal),{status:409});
  row.discussions=[{comments:[{text:"More work"}]}];
  assert.equal(approvals.detail(row.id).plan.review.status,"NEEDS_HUMAN_REVIEW");
  row.discussions=[];
  const edit=await center.decide({...proposal,token:saved.overview.token,departments:["Engineering","Quality"]});
  assert.equal(edit.event.support,0);
  assert.notEqual(approvals.detail(row.id).basis,plan.basis);
  await assert.rejects(approvals.confirm(row.id,{basis:plan.basis,contacts:[]}),{status:409});
  config.jarvisLearningEnabled=false;
  assert.equal(approvals.detail(row.id).plan,null);config.jarvisLearningEnabled=true;
  const revoke=await center.decide({...proposal,token:edit.overview.token,action:"revoke"});
  assert.equal(revoke.overview.approved,0);
  assert.equal(approvals.detail(row.id).plan,null);
  assert.equal((await center.inspect({...proposal,token:revoke.overview.token})).history.length,3);
  assert.equal(head.memory,digest("memory"));assert.equal(head.archive,digest("previous archive"));
  assert.throws(()=>validateReview(runtime.routeReview(),"wrong-study"));
});

test("scoped rules take precedence, overlapping scopes require manual review",async t=>{
  const {center,proposal,config}=await fixture(t);
  let token=proposal.token;
  for (const [scope,department] of [[{},"Production"],[{site:"0071"},"Materials"],[{customer:"acme"},"Quality"]]) {
    const updated=await center.decide({...proposal,scope,departments:[department],token});
    token=updated.overview.token;
  }
  const apply=extra=>reviewedDecision(intake(extra),activeReviews(config,official));
  assert.equal(apply({}).manual,true);
  assert.deepEqual(apply({customer:"Other"}).rule.departments,["Materials"]);
  assert.deepEqual(apply({site:"1501",customer:"Other"}).rule.departments,["Production"]);
  assert.equal(apply({status:"Approved"}),null);
  assert.equal(apply({description:"New MRO item. Also update BOM."}).manual,true);
  assert.equal(activeReviews({...config,sheetId:"999"},official).length,0);
  assert.equal(activeReviews(config,digest("revised")).length,0);
});

test("matrix mismatch requires review, recurring scans never auto-activate stale decisions",async t=>{
  const {center,head,config,archive,proposal,reader,commits}=await fixture(t);
  for (const bad of [{confirmed:false},{reason:""},{scope:{site:"9999"}},{scope:{unknown:"x"}},
    {id:"csd"},{departments:["Anything"]},{departments:[]},{departments:["Pricing","Pricing"]}])
    await assert.rejects(center.decide({...proposal,...bad}),{status:400});
  const command={...proposal,id:"discontinue"};
  await assert.rejects(center.decide(command),{status:422});
  const detail=await center.inspect(command);
  assert.deepEqual(compareMatrix(detail.matrix,["Operations","Materials","Pricing"])[0].missing,[]);
  const saved=await center.decide({...command,matrixAcknowledged:true});
  assert.equal(saved.event.override,true);
  archive.version++;archive.rows.push(item(6));
  const same=await center.scan({token:saved.overview.token});
  assert.equal(same.approved,1);
  archive.version++;archive.rows[3].decisions=[pre("Materials")];
  const changed=await center.scan({token:same.token});
  assert.equal(changed.approved,0);
  assert.equal(changed.topics.find(t=>t.id==="discontinue").status,"stale");
  assert.equal(activeReviews(config,official).length,0);
  const rejected=await center.decide({...command,token:changed.token,action:"reject"});
  assert.equal(rejected.overview.approved,0);
  const previous=head.ruleStudy, count=commits.length;
  archive.version++;reader.snapshot=async()=>new Map();
  await assert.rejects(center.scan({token:rejected.overview.token}),{status:422});
  reader.snapshot=async()=>{archive.version++;return new Map([["1",item(1)]]);};
  await assert.rejects(center.scan({token:rejected.overview.token}),{status:409});
  assert.equal(head.ruleStudy,previous);assert.equal(commits.length,count);
});
