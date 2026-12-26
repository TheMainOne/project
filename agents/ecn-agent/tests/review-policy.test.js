import test from "node:test";
import assert from "node:assert/strict";
import {guidanceCard} from "../src/guidance/service.js";
import {requiredReviews} from "../src/guidance/review-policy.js";
import {withLanguage} from "../src/i18n.js";

const release={id:"1",ecnNumber:"20261223-05",status:"Initial Review",ecnType:"Change",
  description:"Please remove this item from Incoming Inspection, as we have already completed inspections on three lots. Thank you!"};
const kb={version:"published",sections:[]};
function card(changes={},actions=[]) {
  const store={getMeta:()=>null,intakeState:()=>({result:{id:"1",intake:{actions},sources:[],coverage:[],analysis:{questions:[]}}})};
  return guidanceCard({...release,...changes},{kb,store});
}
function check(view,id,status) {
  const {executionPlan:plan}=view;
  const tasks=plan.stages.flatMap(s=>s.items).filter(i=>i.id===id);
  assert.equal(tasks.length,1);
  assert.equal(tasks[0].status,status);
  assert.equal(plan.impactAnalysis.find(i=>i.id===id).status,status);
  assert.equal(view.actions.find(a=>a.id===id).status,status);
}
test("mandatory Purchasing survives absent and conflicting AI results, missing archive and status changes",()=>{
  for (const status of ["Initial Review","Sent for Approvals","Approved","Approved - Awaiting Further Action"]) {
    for (const ai of [[],...[ "check","notRequired" ].map(status=>[{id:"purchasing",status,text:"Old advice",sources:[]}])]) {
      const view=card({status},ai);
      check(view,"purchasing","required");
      const purchase=view.executionPlan.impactAnalysis.find(i=>i.id==="purchasing");
      assert.ok(purchase.sources[0].includes("Incoming Inspection"));
      assert.doesNotMatch(purchase.reason,/Old advice/);
      assert.equal(view.executionPlan.impactAnalysis.find(i=>i.id==="planning").status,"unknown");
    }
  }
});
test("a request is different from a dispatch, a shared review and a confirmed result",()=>{
  check(card({notes:["Sent to Tanya for purchasing review."]}),"purchasing","pending");
  check(card({fields:[{title:"Purchasing has reviewed",value:true}]}),"purchasing","completed");
  check(card({fields:[{title:"Purchasing/Planning has reviewed",value:true}]}),"purchasing","required");
  const waived=card({notes:["Purchasing review not required."]});
  assert.equal(waived.executionPlan.impactAnalysis.find(i=>i.id==="purchasing").status,"conflict");
});
test("both explicit reviews and new WV CleanPack work appear independently",()=>{
  for (const description of ["Send for both Purchasing and Planning reviews.","Create a new WV item for CleanPack."]) {
    const view=withLanguage("en",()=>card({ecnType:"New",description}));
    for (const id of ["planning","purchasing"]) check(view,id,"required");
  }
});
test("no inferred cross-department requirements for questions, negation, or unrelated work",()=>{
  for (const description of ["Do not remove the Incoming Inspection flag.","Should we remove Incoming Inspection?",
    "If needed, remove Incoming Inspection.","Three lots have been inspected.","Create a CSD for this item."]) {
    assert.deepEqual(requiredReviews({...release,description}),[],description);
  }
  assert.equal(requiredReviews({...release,description:"Снять флаг входного контроля после приёмки трёх партий."})[0].id,"purchasing");
});
