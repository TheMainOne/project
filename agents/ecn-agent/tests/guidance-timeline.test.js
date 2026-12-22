import test from "node:test";
import assert from "node:assert/strict";
import { actionEvidence } from "../src/guidance/actions.js";
import { reconstructCase, timelineLabels, timelineStates, timelineSources } from "../src/guidance/timeline.js";

const timeline=row=>reconstructCase(row,actionEvidence(row));
const discussion=(text,createdAt)=>({text,createdAt,author:{name:"Kim Jones",email:"km@example.org"}});
const eventsFor=(events,action)=>events.filter(e=>e.action===action);

test("case history uses the ECN start, individual decisions, question and actual completion dates",()=>{
  const row={number:"20260405-01",description:"Replace supplier of the component. Contact Peter Jones for details.",
    status:"Complete and Closed",completed:"2026-04-18",closed:true,
    fields:[{title:"ECN START DATE",value:"04/06/26"}],
    decisions:[
      {stage:"Pre-Approval",department:"Quality",decision:"Approved",date:"2026-04-07",contact:"Peter Jones"},
      {stage:"Pre-Approval",department:"Production",decision:"Declined",date:"2026-04-08",contact:"km@example.org"},
      {stage:"Pre-Approval",department:"Finance",decision:"",contact:"Peter Jones"},
      {stage:"Implementation Review",department:"Planning",decision:"Reviewed"}],
    discussions:[{comments:[
      discussion("The SAP record was updated.","2026-04-12T14:35:00-04:00"),
      discussion("Peter Jones, can you clarify the supplier change? @km@example.org","2026-04-09T14:00:00Z")
    ]}]};
  const before=structuredClone(row);
  const {events,omitted}=timeline(row);
  assert.deepEqual(row,before);
  assert.equal(omitted,0);
  assert.deepEqual(events.map(e=>[e.at,e.action,e.state]),[
    ["2026-04-06","request","requested"],["2026-04-07","preApproval","completed"],
    ["2026-04-08","preApproval","declined"],["2026-04-09T14:00:00.000Z","clarification","requested"],
    ["2026-04-12T18:35:00.000Z","sap","completed"],["2026-04-18","closure","completed"],
    ["","planning","completed"]]);
  assert.deepEqual(eventsFor(events,"preApproval").map(e=>e.department),["Quality","Production"]);
  for (const e of events) {
    assert.equal(timelineLabels[e.action].length,2);
    assert.equal(timelineStates[e.state].length,2);
    assert.equal(timelineSources[e.source].length,2);
    assert.ok(["preApproval","implementation","review","notification","closure"].includes(e.stage));
  }
  assert.doesNotMatch(JSON.stringify(events),/Jones|Peter|example|@|Kim|details|Finance/i);
});

test("notes, fields and replies preserve waivers, renewed requests, separate signatures and joint review",()=>{
  const row={notes:["12/01/26 - Sent for planning review.\n12/02/26 - Planning review completed.\n12/04/26 - Sent for planning review."],
    discussions:[{comments:[
      discussion("Planning review completed.","2026-12-02T10:15:00Z"),
      discussion("Purchasing review not required.","2026-12-04T18:09:45Z")
    ]}],decisions:[
      {stage:"Customer Notification",department:"VP Quality",decision:"Approved"},
      {stage:"Packaging Spec",department:"Engineering",decision:"Approved"},
      {stage:"Implementation Review",department:"Purchasing/Planning",decision:"Reviewed"}]};
  const {events}=timeline(row);
  assert.deepEqual(eventsFor(events,"planning").map(e=>e.state),["requested","completed","requested"]);
  assert.equal(eventsFor(events,"planning")[1].source,"discussion");
  assert.deepEqual(eventsFor(events,"purchasing").map(e=>e.state),["notRequired"]);
  assert.equal(eventsFor(events,"purchasingPlanning").length,1);
  assert.equal(eventsFor(events,"customerNotificationApproval")[0].department,"VP Quality");
  assert.equal(eventsFor(events,"packagingSpecApproval")[0].department,"Engineering");
  assert.equal(eventsFor(events,"customerNotification").length,0);
  assert.equal(eventsFor(events,"packagingSpecRelease").length,0);
});

test("no dates guessed from ECN number, questions, forwarded bodies or other requests",()=>{
  const row={number:"20261009-03",description:"Please send for approval.",createdAt:"2026-02-31",
    status:"Initial Review",notes:["Can this ECN be closed?\n20261009-04 completed and closed.\nFrom: John\nECN closed."],
    approvals:[{department:"Engineering",status:"Submitted",contacts:[{name:"John Doe"}]}],
    fields:[{title:"Engineering Approval Date",value:"02/29/25"}],
    discussions:[{comments:[discussion("Please do not close this ECN.\n> Was this approved?","bad")]}]};
  const {events}=timeline(row);
  assert.ok(events.every(e=>e.at==="" && e.state!=="completed"));
  assert.equal(eventsFor(events,"clarification").length,1);
  assert.equal(eventsFor(events,"preApproval")[0].state,"requested");
  assert.doesNotMatch(JSON.stringify(events),/John|Doe/);
});

test("documented approval submission, reopening and cancellation are separate history events",()=>{
  const row={number:"20261101-01",notes:[
    "11/01/26 - Sent for approvals.\n11/02/26 - Completed and closed.\n11/03/26 - Reopened.",
    "11/01/26 - Sent for approvals.\n11/04/26 - Прошу уточнить номер материала."
  ],status:"Deleted/Canceled"};
  const {events}=timeline(row);
  assert.equal(eventsFor(events,"preApproval").length,1);
  assert.deepEqual(eventsFor(events,"closure").map(e=>e.state),["completed","pending","cancelled"]);
  assert.equal(eventsFor(events,"clarification")[0].at,"2026-11-04");
});

test("oversized conversations are bounded without dropping the final disposition",()=>{
  const discussions=[{comments:Array.from({length:100},(_,i)=>
    discussion("Can you confirm the change to this packaging specification?",new Date(Date.UTC(2025,0,i+1)).toISOString()))}];
  const result=timeline({description:"Review packaging",discussions,status:"Closed",completed:"2026-01-01"});
  assert.ok(result.omitted>0);
  assert.ok(result.events.length<=32);
  assert.ok(result.events.some(e=>e.action==="request"));
  assert.ok(result.events.some(e=>e.action==="closure"));
  assert.ok(result.events.every(e=>e.quote.length<=90));
});

test("separate same-day requests survive compaction and archived extra evidence keeps the source date",()=>{
  const row={status:"Canceled",discussions:[{comments:[
    discussion("Sent for planning review.","2026-05-10T10:00:00Z"),
    discussion("Planning review completed.","2026-05-10T11:00:00Z"),
    discussion("Sent for planning review.","2026-05-10T12:00:00Z")
  ]}]};
  const signals=actionEvidence(row);
  signals.push({action:"bom",evidence:[
    {source:"note",at:"",state:"completed",quote:"05/10/26 - Updated BOM per Peter Jones."}
  ]});
  const {events}=reconstructCase(row,signals);
  assert.deepEqual(eventsFor(events,"planning").map(e=>e.state),["requested","completed","requested"]);
  assert.equal(eventsFor(events,"bom")[0].at,"2026-05-10");
  assert.equal(eventsFor(events,"closure")[0].state,"cancelled");
  assert.doesNotMatch(JSON.stringify(events),/Peter|Jones/);
});
