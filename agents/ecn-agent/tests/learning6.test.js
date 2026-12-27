import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { buildGuidanceStudy } from "../src/guidance/study.js";
import { actionHistory, learnedSteps, stepComparison } from "../src/guidance/learning.js";
import { guidanceCard } from "../src/guidance/service.js";

const kb={version:"official",sections:[]};
const intake={id:"300",ecnNumber:"20261217-02",status:"Initial Review",ecnType:"New",
  description:"Please set up new part number for attached CGS order.",site:"0071"};
const purchasing={title:"Purchasing has reviewed",value:"true"};
const planning={title:"Planning has reviewed",value:"true"};
const waiver="Purchasing review not required.";
function archive(size,changes=()=>({})) {
  const rows=new Map();
  for (let i=0;i<size;i++) {
    const id=String(i+1);
    rows.set(id,{id,ecnType:intake.ecnType,description:intake.description,closed:true,status:"Completed",
      number:"20261201-"+id.padStart(2,"0"),site:i===0 ? intake.site : "",fields:[purchasing],...changes(i)});
  }
  return buildGuidanceStudy({rows,counts:{}},{version:1,official:kb.version,sections:kb.sections});
}
const step=(study,overrides={})=>guidanceCard({...intake,...overrides},{kb,study}).executionPlan.stages
  .flatMap(stage=>stage.items).find(item=>item.id==="purchasing");

test("CGS history with one local example and missing sites supports Purchasing, not Planning or completion",()=>{
  const study=archive(76,i=>i===0 ? {fields:[],notes:["Sent for Purchasing review."]} :
    i<3 ? {fields:[purchasing,planning]} : {});
  // Historical new item requests sometimes also supplied PO text or drawings.
  for (const c of study.cases.slice(0,2)) c.impacts.push("poText");
  for (const c of study.cases.slice(2,8)) c.impacts.push("drawing");
  const {byStep}=stepComparison({row:intake,study});
  const history=actionHistory(byStep.purchasing);
  assert.equal(history.tier,"company");
  assert.equal(history.likely,true);
  assert.deepEqual(history.tiers.company,{count:76,total:76,completed:75,waived:0,conflicts:0,unknown:0});
  assert.equal(history.tiers.local.total,1);
  assert.equal(history.tiers.unknownSite.total,75);
  assert.equal(history.tiers.otherSites.total,0);
  assert.equal(history.examples[0].source,"note");
  assert.equal(history.examples[0].state,"requested");
  assert.equal(history.examples.length,2);
  assert.ok(!JSON.stringify(history).includes(intake.description));
  assert.equal(actionHistory(byStep.planning).likely,false);
  assert.equal(byStep.planning.count,2);
  const en=withLanguage("en",()=>step(study));
  assert.equal(en.status,"likely");
  assert.equal(en.learning.algorithmVersion,6);
  assert.deepEqual(en.learning.tiers,history.tiers);
  assert.match(en.reason,/this site 1\/1/);
  assert.match(en.reason,/site unknown 75\/75/);
  assert.match(en.reason,/company-wide 76\/76/);
  assert.match(withLanguage("ru",()=>step(study)).reason,/вся компания 76\/76/);
  assert.equal(step(study,{notes:[waiver]}).status,"notRequired");
  assert.equal(step(study,{fields:[purchasing]}).status,"completed");
});

test("waivers, conflict or incomplete local evidence prevent promotion despite strong company evidence",()=>{
  const study=archive(40,i=>i===0 ? {fields:[],notes:[waiver]} : i===1 ? {notes:[waiver]} : {});
  const history=actionHistory(stepComparison({row:intake,study}).byStep.purchasing);
  assert.equal(history.tiers.company.count,38);
  assert.equal(history.tiers.local.waived,1);
  assert.equal(history.tiers.unknownSite.conflicts,1);
  assert.equal(history.likely,false);
  const exceptions=history.examples.filter(e=>e.counterexample);
  assert.deepEqual(exceptions.map(e=>e.state),["notRequired","conflict"]);
  assert.ok(exceptions.every(e=>e.quote.includes("not required")));
  const review=step(study);
  assert.equal(review.status,"check");
  assert.deepEqual(review.examples.filter(e=>e.counterexample).map(e=>e.number),exceptions.map(e=>e.number));
  const missing=archive(40,i=>i===0 ? {fields:[]} : {});
  assert.equal(step(missing).status,"check");
  assert.equal(step(missing).learning.tiers.local.unknown,1);
});

test("a substantial local cohort takes precedence and distant cases cannot erase local exceptions",()=>{
  const study=archive(45,i=>i<6 ? {site:intake.site,...(i===0 ? {notes:[waiver],fields:[]} : {})} :
    i<31 ? {site:"1501"} : {});
  const {byStep}=stepComparison({row:intake,study});
  const history=actionHistory(byStep.purchasing);
  assert.equal(history.tier,"exact");
  assert.equal(history.tiers.exact.total,6);
  assert.equal(history.tiers.local.total,6);
  assert.equal(history.tiers.otherSites.total,25);
  assert.equal(history.tiers.unknownSite.total,14);
  assert.equal(history.tiers.company.total,45);
  assert.equal(byStep.purchasing.total,6);
  assert.equal(history.likely,false);
  const other=archive(15,i=>({site:i%2 ? "1501" : "2140"}));
  const cross=actionHistory(stepComparison({row:intake,study:other}).byStep.purchasing);
  assert.equal(cross.tier,"otherSites");
  assert.equal(cross.tiers.local.total,0);
  assert.equal(cross.likely,true);
});

test("broad evidence respects intake, matrix, conditions, unknown site and mixed work safeguards",()=>{
  const study=archive(24,i=>i===1 ? {number:intake.ecnNumber} : {});
  const {info,matrix,byStep}=stepComparison({row:intake,study});
  assert.equal(byStep.purchasing.total,23);
  assert.equal(actionHistory(undefined),null);
  const select=overrides=>learnedSteps({row:intake,info,matrix,cases:study.cases,...overrides}).purchasing;
  assert.equal(select({matrix:{matches:[{line:26,confidence:"exact"}]}}).likely,false);
  assert.equal(select({impacts:[{id:"vendor",conditional:true}]}).likely,false);
  assert.equal(select({info:{...info,manual:true}}).likely,false);
  assert.equal(select({info:{...info,id:"other-new"}}),undefined);
  assert.equal(select({info:{...info,site:""}}).likely,false);
  const mixed=study.cases.map(c=>({...c,mixed:true}));
  assert.equal(select({info:{...info,mixed:true},cases:mixed}).likely,false);
  assert.equal(select({cases:study.cases.map(c=>({...c,site:""}))}).likely,false);
});
