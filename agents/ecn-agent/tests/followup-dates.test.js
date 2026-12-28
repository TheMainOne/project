import test from "node:test";
import assert from "node:assert/strict";
import {planFollowupDate} from "../src/communication/followup-dates.js";

const original="@alex@example.test Hi Alex, has the customer signed off on the drawings?";
const request={original,recipients:["alex@example.test"],sourceAt:"2026-09-02T17:30:00Z",date:"2026-11-04"};
const plan=(value,extras={})=>planFollowupDate({...request,value,...extras});
const header="09/02/26 & 09/23/26 & 10/28/2026";
const cell=header+" - "+original;

test("one insertion extends the existing mixed-year date list without changing unrelated lines or whitespace",()=>{
  const before="06/18/26 - Sent for approvals.\r\n  Wrap this \n\r\n\t";
  const after="  -  @Alex@Example.Test HI Alex,\r\n   has the customer signed off on the drawings?   \n"+
    "11/03/26 - @alex@example.test Something else.\n";
  const next=before+header+" & 11/04/26"+after;
  assert.deepEqual(plan(before+header+after),{status:"append",value:next,latestDate:"2026-10-28"});
  assert.deepEqual(plan(next),{status:"already",value:next,latestDate:"2026-11-04"});
  assert.deepEqual(plan(next,{date:"2026-10-28"}),{status:"already",value:next,latestDate:"2026-11-04"});
  assert.equal(plan(cell,{sourceAt:"2026-09-23"}).status,"append");
});

test("matches the exact addressed question and source day, including bare email within the cell",()=>{
  const first="9/2/26 - @alex@example.test Did you check PO 230?\n";
  const second="2026-09-02 — "+original.slice(1);
  assert.equal(plan(first+second).value,first+"2026-09-02 & 11/04/26 — "+original.slice(1));
  const older="8/31/26 - "+original+"\n";
  assert.equal(plan(older+cell).value,older+header+" & 11/04/26 - "+original);
  for (const value of [first,older,cell+"\n"+cell,cell.replace("drawings","packaging"),
    "Unstructured note: "+original,cell+"\nDo not send another reminder."]) {
    assert.deepEqual(plan(value),{status:"ambiguous",value});
  }
});

test("similar questions for the same person on the same day have independent reminder dates",()=>{
  const other="09/02/26 & 11/03/26 - "+original.replace("drawings","drawings for item 21");
  const value=other+"\n"+cell;
  assert.deepEqual(plan(value),{status:"append",latestDate:"2026-10-28",value:other+"\n"+header+" & 11/04/26 - "+original});
  assert.deepEqual(plan(other),{status:"ambiguous",value:other});
  const recent=header+" & 11/03/26 - "+original;
  assert.equal(plan(recent).latestDate,"2026-11-03");
  assert.equal(plan("9/2/26 - "+original).latestDate,"2026-09-02");
});

test("requires the complete intended recipient set and rejects different recipients in the cell",()=>{
  const both="@bob@example.test "+original;
  const value=header+" - "+both;
  const recipients=["Alex@example.test","bob@example.test"];
  assert.equal(plan(value,{original:both,recipients}).status,"append");
  for (const list of [["alex@example.test"],["bob@example.test"],["bob@example.test","chris@example.test"]]) {
    assert.deepEqual(plan(value,{original:both,recipients:list}),{status:"unsafe",value});
  }
  for (const other of [value,cell.replace("@alex@","@bob@")]) {
    assert.equal(plan(other).value,other);
  }
  const reference=original+" Please copy bob@example.test.";
  const addressed=header+" - "+reference.replace("copy bob@","copy @bob@");
  assert.deepEqual(plan(addressed,{original:reference}),{status:"ambiguous",value:addressed});
});

test("interpret UTC instants in the configured business zone including the fall DST change",()=>{
  const stamp="2026-11-01T03:30:00Z";
  const value="10/31/26 - "+original;
  assert.equal(plan(value,{sourceAt:Date.parse(stamp)}).status,"append");
  assert.equal(plan(value,{sourceAt:stamp,timeZone:"UTC"}).status,"ambiguous");
  assert.equal(plan(value,{sourceAt:stamp,timeZone:"not/a-zone"}).status,"unsafe");
});

test("invalid dates, out-of-order entries and missing or wrong mentions are never rewritten",()=>{
  for (const extras of [{date:"2026-11-31"},{date:"2026-9-8"},{date:"2026-09-01"},
    {sourceAt:"2026-02-29T12:00:00Z"},{sourceAt:null},{date:"2026-10-27"},
    {original:"@alex@example.test"},{original:original.slice(1)},{recipients:[]},
    {recipients:["alex@example.test","bob@example.test"]},{original:original+"\n9/3/26 - Other"}]) {
    assert.deepEqual(plan(cell,extras),{status:"unsafe",value:cell});
  }
  for (const prefix of ["02/29/26","09/02/26 & 10/45/2026","10/28/2026 & 9/2/26","9/2/26 & ??"]) {
    const value=prefix+" - "+original;
    assert.deepEqual(plan(value),{status:"unsafe",value});
  }
});

test("a missing entry is never created",()=>{
  for (const value of ["","8/20/26 - Checked in SAP.\r\n8/21/26 - Other task."]) {
    assert.deepEqual(plan(value),{status:"missing",value});
  }
});

test("the cell limit is enforced without truncating source text",()=>{
  const exact=cell.padEnd(4000-" & 11/04/26".length);
  assert.equal(plan(exact).value.length,4000);
  assert.deepEqual(plan(exact+" "),{status:"unsafe",value:exact+" "});
});
