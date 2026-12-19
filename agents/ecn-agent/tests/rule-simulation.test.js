import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { buildStudy } from "../src/rules/analysis.js";
import { ruleKey } from "../src/rules/decisions.js";
import { createRuleCenter } from "../src/rules/service.js";
import { createPanelServer } from "../src/http.js";

function row(id,departments=["Production"],patch={}) {
  return {id:String(id),number:"20261201-"+String(id).padStart(2,"0"),closed:true,
    ecnType:"New",description:"New MRO part for stockroom.",itemNumber:"P"+id,itemDescription:"Vial",
    site:"0071",customer:"DWK",link:"https://app.smartsheet.com/sheets/abc?rowId="+id,
    decisions:departments.map(department=>({department,decision:"Approved",stage:"Pre-Approval",contact:"private@example.com"})),...patch};
}
async function fixture(rows,scopes=[]) {
  const settings={sheetId:"1",archiveSheetId:"2",official:"guide",version:123,sections:[]};
  const study=buildStudy(rows,settings);
  const state={head:{official:settings.official,ruleStudy:"one"},study,review:{events:scopes.map(scope=>({
    status:"approved",scope,id:"mro",key:ruleKey("mro",scope),departments:["Quality"],
  }))}};
  const config={...settings,jarvisEnabled:true,jarvisLearningEnabled:true,jarvisArchiveEnabled:true,
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),
    knowledgeSource:{ruleSnapshot:async()=>state,commitRules:()=>assert.fail("Unexpected write")}};
  const center=createRuleCenter({config,store:{}});
  const input={token:(await center.list()).token,id:"mro",scope:{},departments:["Production"]};
  return {input,state,config,simulate:patch=>center.simulate({...input,...patch})};
}

test("a route with both omissions and extras counts once in differences and in each applicable outcome",async()=>{
  const {state,simulate}=await fixture([row(1),row(2,["Quality"]),row(3,["Production","Quality"]),
    row(4,[]),row(5),row(6,[],{number:row(5).number}),row(7,["Pricing"],{site:"1501"})]);
  const before=structuredClone(state);
  const result=await simulate({scope:{site:"0071",family:"Vial",customer:"dwk"}});
  assert.equal(result.valid,3);assert.equal(result.excluded,3);
  assert.equal(result.total,2);assert.equal(result.eligible,3);
  assert.deepEqual(result.summary,{count:3,matched:1,missed:2,extra:1,departments:[
    {name:"Quality",missed:2,extra:0},{name:"Production",missed:0,extra:1},
  ]});
  assert.equal(result.examples[1].link,row(2).link);
  assert.deepEqual(result.examples[1].missed,["Quality"]);assert.deepEqual(result.examples[1].extra,["Production"]);
  assert(!JSON.stringify(result).includes("contact"));
  assert.deepEqual(state,before);
  const revised=await simulate({departments:["Production","Quality"],filter:"matched"});
  assert.deepEqual(revised.proposal,["Quality","Production"]);assert.equal(revised.examples[0].number,row(3).number);
});

test("proposed scope respects overrides, conflicts and additional tasks without activating a rule",async()=>{
  const {simulate}=await fixture([row(1),row(2,undefined,{site:"1501"}),row(3,undefined,{customer:"Acme"}),
    row(4,undefined,{description:"New MRO item. Also update the BOM."}),
    row(5,undefined,{description:"New MRO item and update the BOM."})],
    [{},{site:"1501"},{customer:"acme"}]);
  const broad=await simulate();
  assert.equal(broad.valid,5);assert.equal(broad.single,4);assert.equal(broad.eligible,1);
  assert.equal(broad.summary.count,1);assert.equal(broad.exceptions.narrower,2);
  assert.equal(broad.exceptions.additional,1);assert.equal(broad.exceptions.mixed,1);
  const all=await simulate({sample:"all",filter:"all"});
  assert.equal(all.summary.count,5);assert.equal(all.examples.length,5);
  const single=await simulate({sample:"single",filter:"all"});
  assert.equal(single.summary.count,4);assert(!single.examples.some(e=>e.exception==="mixed"));
  const overlap=await simulate({scope:{site:"0071"}});
  assert.equal(overlap.exceptions.conflict,1);assert.equal(overlap.eligible,1);
  const exact=await simulate({scope:{site:"1501"}});
  assert.equal(exact.eligible,1);assert.equal(exact.summary.matched,1);
});

test("prior-year route never uses test or undated rows, and year filters affect examples only",async()=>{
  const {simulate}=await fixture([
    row(1,["Quality"],{number:"20241101-02"}),row(2,["Quality"],{number:"20251001-02"}),
    row(3,["Production"],{number:"20251201-03"}),row(4),row(5),row(6),row(7,["Quality"]),row(8,undefined,{number:"not dated"}),
  ]);
  const result=await simulate({filter:"matched",year:"2026"});
  assert.equal(result.total,3);assert.equal(result.summary.matched,5);
  assert.deepEqual(result.years.map(y=>[y.year,y.count,y.matched]),[["2026",4,3],["2025",2,1],["2024",1,0],["unknown",1,1]]);
  assert.deepEqual(result.benchmark,{year:"2026",older:3,latest:4,departments:["Quality"],frequency:2,matched:1});
  const filtered=await simulate({filter:"missed",year:"2025"});
  assert.deepEqual(filtered.summary,result.summary);assert.equal(filtered.total,1);
  assert.deepEqual(filtered.benchmark,result.benchmark);
});

test("no fabricated benchmark for ties or topics missing from the archive's latest year",async()=>{
  const {simulate}=await fixture([row(1,["Quality"],{number:"20250301-01"}),row(2,undefined,{number:"20250301-02"}),
    row(3,undefined,{description:"Update BOM.",ecnType:"Change"})]);
  const result=await simulate();
  assert.equal(result.benchmark.year,"2026");assert.equal(result.benchmark.latest,0);
  assert.equal(result.benchmark.departments,null);assert.equal(result.benchmark.matched,null);
  const empty=await simulate({scope:{item:"no1"}});
  assert.equal(empty.summary.count,0);assert.equal(empty.examples.length,0);
});

test("pagination and validation cannot alter the evidence or bypass a changed revision",async()=>{
  const {simulate,state}=await fixture(Array.from({length:9},(_,i)=>row(i+1,["Materials"])));
  const first=await simulate(),second=await simulate({page:1,filter:"extra"});
  assert.deepEqual(second.summary,first.summary);assert.equal(second.total,9);
  assert.equal(first.examples.length,first.size);assert.equal(second.examples.length,9-first.size);
  assert.equal(new Set([...first.examples,...second.examples].map(c=>c.number)).size,9);
  for (const patch of [{departments:[]},{departments:["Quality","Quality"]},{departments:["x"]},
    {sample:"any"},{filter:"any"},{page:0.5},{page:-1},{year:"x"},{scope:{foo:"bar"}},{id:"missing"}])
    await assert.rejects(simulate(patch),{status:400});
  state.head.routeReview="updated";
  await assert.rejects(simulate(),{status:409});
});

test("simulation API requires local UI headers, Learning and Archive",async t=>{
  const {config,input}=await fixture([row(1)]);
  const server=createPanelServer({config,store:{getMeta:()=>null},learning:{},jarvis:{}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const post=(ui="1")=>fetch(origin+"/api/jarvis/rules/simulate",{method:"POST",body:JSON.stringify(input),
    headers:{Origin:origin,"X-ECN-UI":ui,"Content-Type":"application/json"}});
  assert.equal((await post("0")).status,403);
  const response=await post();
  assert.equal(response.status,200);assert.equal((await response.json()).summary.matched,1);
  for (const option of ["jarvisLearningEnabled","jarvisArchiveEnabled"]) {
    config[option]=false;assert.equal((await post()).status,403);config[option]=true;
  }
});
