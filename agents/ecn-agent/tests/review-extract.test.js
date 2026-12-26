import test from "node:test";
import assert from "node:assert/strict";
import {extractActions} from "../src/implementation/extract.js";
import {actionEvidence} from "../src/guidance/actions.js";

// The post-approval checklist and the ECN card read different evidence APIs.
function check(row,expected) {
  for (const read of [extractActions,actionEvidence]) {
    const states=Object.fromEntries(read(row).map(({action,state})=>[action,state]));
    assert.deepEqual(states,expected,read.name+" "+JSON.stringify(row));
  }
}

test("Purchase Review and Planning Review are recognized independently in ECN instructions",()=>{
  check({description:"Purchase Review required."},{purchasing:"requested"});
  check({description:"Send for Planning Review."},{planning:"requested"});
  check({notes:["Sent to Tanya for Purchase Review."]},{purchasing:"requested"});
  check({notes:["We are planning to send for a Purchase Review."]},{purchasing:"requested"});
  check({notes:["Purchase Review completed, Planning Review pending."]},{purchasing:"completed",planning:"pending"});
  check({notes:["Purchase review is not required."]},{purchasing:"notRequired"});
  check({notes:["No Purchasing Review, Planning Review required."]},{purchasing:"notRequired",planning:"requested"});
});

test("explicit requests for both teams keep two reviews",()=>{
  for (const description of ["Both Purchasing and Planning Reviews are required.",
    "Purchase and Planning Reviews required.", "Send for Planning and Purchase review.",
    "Send for Purchase Review and Planning Review.", "Planning Review and Purchase Review are required.",
    "Please send to Planning & Purchasing for review.", "Please send for both Purchasing and Planning."]) {
    check({description},{planning:"requested",purchasing:"requested"});
  }
});

test("an ambiguous shared request or checkbox cannot establish two reviews",()=>{
  for (const text of ["Send for Purchase/Planning Review.","Purchase Review/Planning Review needed.",
    "Planning/Purchase Review required.","Sent for Planning and/or Purchasing review.",
    "Sent for Planning / Purchasing review.","Sent for purchasing planning review."]) {
    check({notes:[text]},{purchasingPlanning:"requested"});
  }
  check({fields:[{title:"Planning / Purchasing has reviewed",value:true}]},{purchasingPlanning:"completed"});
});

test("hypothetical, historical and unrelated text does not mandate reviews",()=>{
  check({notes:["Do we need Purchase Review?"]},{purchasing:"unclear"});
  check({notes:["If required, send for Planning Review."]},{planning:"unclear"});
  check({notes:["Please review the purchase order.","Please review the purchasing info record.",
    "The previous ECN required a Purchase Review.", "From: Example\nSent for Planning Review."]},{});
});
