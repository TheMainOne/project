import test from "node:test";
import assert from "node:assert/strict";
import { detectImpacts, impactRules, stageOf, suppressedActions } from "../src/guidance/impact.js";
import { withLanguage } from "../src/i18n.js";

const rules=(row,...sections)=>impactRules(detectImpacts(row),row,sections.map(n=>({id:"kb:handbook:"+n})));
const ids=row=>new Set(detectImpacts(row).map(i=>i.id));

test("a compound change keeps component, source, packaging and stock causes distinct",()=>{
  const row={description:"Replace existing packaging component with a new supplier alternative. Implement after depletion of current inventory."};
  assert.deepEqual(ids(row),new Set(["component","vendor","packaging","depletion"]));
  const steps=rules(row,30,32);
  const step=id=>steps.find(s=>s.id===id);
  assert.equal(step("whereUsed").source,"kb:handbook:32");
  assert.equal(step("whereUsed").status,"required");
  assert.equal(step("pir").status,"required");
  assert.equal(step("sourceList").status,"required");
  assert.equal(step("purchasing").impactId,"vendor");
  assert.equal(step("planning").impactId,"depletion");
  assert.equal(step("packagingSpecApproval").impactId,"packaging");
  assert.equal(step("customerImpact").status,"check");
  assert.equal(step("customerNotification"),undefined);
  assert.ok(rules(row).every(s=>s.status==="check"));
});

test("negation is clause-scoped and an explicit operation can override an inferred exclusion",()=>{
  const row={description:"Do not change drawings, only update the packaging specification. No Purchasing Review, planning review required."};
  assert.deepEqual(ids(row),new Set(["packagingSpec","planning"]));
  assert.deepEqual(suppressedActions(row),new Set(["drawings","drawingApproval","purchasing"]));
  assert.equal(rules(row).find(s=>s.id==="packagingSpec").status,"required");
  const explicit={description:"Do not change the packaging. Update the packaging specification."};
  assert.equal(suppressedActions(explicit).has("packagingSpec"),false);
  const waived={description:"Change packaging material. Packaging specification not required."};
  assert.ok(!rules(waived).some(s=>s.id.startsWith("packagingSpec")));
  assert.ok(!rules({description:"Purchased item. Purchasing review not required."}).some(s=>s.id==="purchasing"));
});

test("contradictions, tentative changes and uncertain exceptions stay open for verification",()=>{
  const dispute={description:"No BOM change. Update the BOM."};
  assert.equal(detectImpacts(dispute)[0].conditional,true);
  assert.equal(suppressedActions(dispute).has("bom"),false);
  assert.equal(rules(dispute,32).find(s=>s.id==="bom").status,"check");
  const maybe={description:"If switching to an alternate supplier, update the BOM and create a new drawing."};
  assert.deepEqual(ids(maybe),new Set(["vendor","component","drawing"]));
  assert.ok(detectImpacts(maybe).every(i=>i.conditional));
  assert.ok(rules(maybe,30,32,36).every(s=>s.status==="check"));
  assert.equal(suppressedActions({description:"Is purchasing review not required?"}).has("purchasing"),false);
});

test("in-house work suppresses purchasing inferences unless another factor explicitly involves sourcing",()=>{
  const description="Reactivate the in-house item.";
  assert.deepEqual(suppressedActions({description}),new Set(["pir","sourceList","purchasing"]));
  assert.ok(!rules({description}).some(s=>s.id==="purchasing"));
  for (const extra of ["This is purchased.","Switch to a new supplier.","Send for Purchasing Review."]) {
    const row={description:description+" "+extra};
    assert.equal(suppressedActions(row).size,0);
    assert.ok(rules(row).some(s=>s.id==="purchasing"));
  }
  assert.equal(suppressedActions({description:"Consider in-house production."}).size,0);
});

test("intake factors ignore forwarded text, historical notes and vendor identifiers",()=>{
  const row={description:"Update the vendor part number in the PO Text.\n11/22/26 - Revise the BOM.\nFrom: help@example.com\nChange supplier.",
    fields:[{title:"Comment/Updates",value:"Update drawing."},{title:"Effective When",value:"After Customer Approval"}],
    discussions:[{comments:[{text:"Please update the packaging spec."}]}]};
  assert.deepEqual(ids(row),new Set(["poText","customerApproval"]));
  assert.equal(rules(row).find(s=>s.id==="customerSignoff").source,"Effective When");
  assert.deepEqual(ids({description:"Use the existing drawing for reference only."}),new Set());
});

test("drawing, quality and sign-off steps use separate stages and localized labels",()=>{
  const row={description:"Using the attached print please create a CSD of this item."};
  assert.deepEqual(ids(row),new Set(["drawing"]));
  assert.equal(rules(row).find(s=>s.id==="drawings").status,"required");
  assert.equal(withLanguage("en",()=>detectImpacts({description:"Обновить чертёж по запросу @user."})[0].label),"Engineering drawing");
  assert.doesNotMatch(detectImpacts({description:"Please update drawing for @user."})[0].quote,/@user/);
  const qa={description:"Received first three lots without defects, remove incoming inspection flag."};
  assert.equal(rules(qa).find(s=>s.id==="inspection").status,"required");
  assert.equal(stageOf("drawings"),"implementation");
  for (const id of ["purchasingPlanning","drawingApproval","packagingSpecRelease"]) assert.equal(stageOf(id),"review");
  assert.equal(stageOf("customerSignoff"),"notification");
  assert.equal(stageOf("verifySap"),"closure");
});
