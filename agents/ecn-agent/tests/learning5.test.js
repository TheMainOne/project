import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { buildGuidanceStudy } from "../src/guidance/study.js";
import { guidanceCard } from "../src/guidance/service.js";
import { learnedSteps } from "../src/guidance/learning.js";

const kb={version:"v",sections:[]};
const request={id:"900",ecnNumber:"20261222-01",status:"Initial Review",ecnType:"Change",
  description:"Replace the supplier for this purchased component.",site:"0071",
  itemNumber:"123456",itemDescription:"Bottle",customer:"Sample customer"};
const purchased={title:"Purchasing has reviewed",value:"true"};
const planned={title:"Planning has reviewed",value:"true"};
const waiver="Purchasing review not required.";
function study(size,adjust=()=>({})) {
  const rows=new Map();
  for (let i=0;i<size;i++) {
    const id=String(i+1);
    rows.set(id,{...request,ecnNumber:undefined,number:"20260501-"+id.padStart(2,"0"),id,
      closed:true,status:"Completed",fields:[purchased],...adjust(i)});
  }
  return buildGuidanceStudy({rows,counts:{}},{version:5,official:kb.version,sections:kb.sections});
}
const card=(archive,extra={})=>guidanceCard({...request,...extra},{kb,study:archive});
const action=(data,id="purchasing")=>data.actions.find(action=>action.id===id);
const step=(data,id="purchasing")=>data.executionPlan.stages.flatMap(stage=>stage.items).find(step=>step.id===id);

test("Learning 5 compares before counting, excludes the live ECN, and never completes its review",()=>{
  const archive=study(11,i=>[
    {number:request.ecnNumber},{site:"1501"},{ecnType:"New"},{itemNumber:"987654"},
    {description:"Please update the BOM."},
  ][i]);
  const data=withLanguage("en",()=>card(archive));
  const suggestion=action(data);
  assert.equal(suggestion.total,6);
  assert.equal(suggestion.count,6);
  assert.equal(suggestion.status,"likely");
  assert.equal(step(data).status,"likely");
  assert.deepEqual(step(data).learning,suggestion.learning);
  assert.equal(suggestion.learning.version,5);
  assert.deepEqual(suggestion.learning.matches,["type","topic","site","scope","item","customer","family"]);
  assert.match(suggestion.reason,/site 0071/);
  assert.ok(!JSON.stringify(suggestion).includes("Sample customer"));
  assert.ok(suggestion.examples.every(e=>e.archived && e.number!==request.ecnNumber));
  const ru=withLanguage("ru",()=>card(archive));
  assert.match(action(ru).reason,/площадка 0071/);
  assert.equal(ru.executionPlan.version,data.executionPlan.version);
  assert.equal(action(ru).status,suggestion.status);
});

test("Purchasing and Planning use different factors and do not borrow a depleted-stock result",()=>{
  const archive=study(8,()=>({description:request.description+" Implement after depletion of current inventory.",
    fields:[purchased,planned]}));
  const immediate=card(archive);
  assert.equal(step(immediate).status,"likely");
  assert.deepEqual(step(immediate).learning.factors,["vendor","purchased"]);
  assert.equal(step(immediate,"planning"),undefined);
  const depleted=card(archive,{implementation:"After Depletion of Stock"});
  assert.equal(step(depleted,"planning").status,"likely");
  assert.ok(step(depleted,"planning").learning.factors.includes("depletion"));
  assert.equal(step(depleted,"planning").total,8);
});

test("the intake request alone is unknown, while a later checked field is independent evidence",()=>{
  const archive=study(8,i=>({description:request.description+" Purchasing review required.",
    fields:i>0 ? [purchased] : []}));
  const suggestion=action(card(archive));
  assert.equal(suggestion.total,8);
  assert.equal(suggestion.count,7);
  assert.equal(suggestion.learning.unknown,1);
  assert.equal(suggestion.learning.coverage,7/8);
  assert.equal(suggestion.learning.completed,7);
  assert.ok(suggestion.examples.every(e=>e.source==="Smartsheet"));
  const noProof=study(8,()=>({description:request.description+" Purchasing review required.",fields:[]}));
  assert.equal(step(card(noProof)).status,"check");
});

test("exceptions and conflicting evidence stay visible even with overwhelming support",()=>{
  const archive=study(20,i=>i===0 ? {notes:[waiver],fields:[]} : i===1 ? {notes:[waiver]} : {});
  const data=withLanguage("en",()=>card(archive));
  const suggestion=action(data);
  assert.equal(suggestion.status,"check");
  assert.equal(step(data).status,"check");
  assert.equal(suggestion.count,18);
  assert.equal(suggestion.learning.waived,1);
  assert.equal(suggestion.learning.conflicts,1);
  assert.deepEqual(suggestion.examples.filter(e=>e.counterexample).map(e=>e.number),["20260501-01","20260501-02"]);
  assert.ok(suggestion.examples.some(e=>e.source.startsWith("Exception")));
  assert.ok(suggestion.examples.some(e=>e.source.startsWith("Conflict")));
});

test("insufficient or incompatible cases never become likely through a broad single-factor fallback",()=>{
  const mixed=study(12,i=>i<5 ? {} : {description:request.description+" Update the CSD."});
  assert.equal(step(card(mixed)).total,5);
  assert.equal(step(card(mixed)).status,"check");
  const otherSite=study(8,()=>({site:"1501"}));
  assert.equal(step(card(otherSite)).learning,undefined);
  const missingSite=card(otherSite,{site:""});
  assert.equal(step(missingSite).learning.strong,false);
  assert.equal(step(missingSite).status,"check");
  const archive=study(8);
  assert.equal(step(card(archive,{notes:[waiver]})).status,"notRequired");
  assert.equal(step(card(archive,{fields:[purchased]})).status,"completed");
});

test("an explicit BOM task remains required when the archive provides completion examples",()=>{
  const description="Please update the BOM.";
  const archive=study(7,()=>({description,notes:["BOM updated."],fields:[]}));
  const data=card(archive,{description});
  const bom=step(data,"bom");
  assert.equal(bom.learning.version,5);
  assert.equal(bom.learning.completed,7);
  assert.equal(bom.total,7);
  assert.equal(bom.status,"required");
  assert.equal(bom.examples.length,2);
  assert.ok(bom.examples.every(e=>e.archived));
});

test("exact matrix rows, conditional changes and manual categories constrain historical predictions",()=>{
  const {cases}=study(8);
  const info=cases[0];
  const matrix={matches:[{line:22,confidence:"exact"}]};
  const select=overrides=>learnedSteps({row:request,info,cases,matrix,...overrides}).purchasing;
  assert.equal(select({}).likely,false);
  for (const c of cases) c.exact=[22];
  assert.equal(select({}).likely,true);
  assert.ok(select({}).learning.matches.includes("matrix"));
  assert.equal(select({info:{...info,manual:true}}).likely,false);
  assert.equal(select({impacts:[{id:"drawing",conditional:true}]}).likely,false);
  for (const c of cases) c.exact=[23];
  assert.equal(select({}),undefined);
});
