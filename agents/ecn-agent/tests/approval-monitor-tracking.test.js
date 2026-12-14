import test from "node:test";
import assert from "node:assert/strict";
import { decisionDay, observeApprovals, startOf } from "../src/approval-monitor/tracking.js";

const zone = "America/New_York";
const at = day => "2026-12-"+String(day).padStart(2,"0")+"T17:00:00Z";
const engineer = "engineer@example.test";
const replacement = "backup@example.test";
const number = "20261201-01";
const dispatch = {state:"sent", number, emails:["",engineer], at:at(3)};

function request({email=engineer,decision="Submitted",log="",status="Sent for Approvals"}={}) {
  return {
    id:"1000",ecnNumber:number,status,createdAt:at(1),
    fields:[{title:"Comment/Updates",value:log}],
    approvals:[
      {department:"Marketing",contacts:[],status:""},
      {department:"Engineering",contacts:[{email}],status:decision},
      {department:"Quality",contacts:[{email:"quality@example.test"}],status:"Pending"},
    ],
  };
}

function observe(row,day,previous,before) {
  return observeApprovals([row],previous,at(day),at(day-1),id=>id===before?.id ? before : null);
}

function start(row,tracking,record) {
  return startOf(row,row.approvals[1],tracking[row.id],record,zone,at(14));
}

test("a repeated snapshot preserves the first observation and ignores empty departments",()=>{
  const row=request();
  const first=observe(row,4);
  const entry=first[row.id];
  assert.equal(entry.cycle,at(4));
  assert.equal(entry.cutoff,null);
  assert.deepEqual(Object.keys(entry.departments),["Engineering","Quality"]);
  assert.deepEqual(start(row,first),{since:at(4),sinceSource:"observed"});
  assert.deepEqual(start(row,{}),{since:null,sinceSource:"unknown"});
  assert.deepEqual(observe(request({email:" ENGINEER@EXAMPLE.TEST ",decision:"Pending"}),5,first,row),first);
});

test("first run reuses the previous snapshot only for assignments that have not changed",()=>{
  const before=request();
  const row=request({email:replacement,log:"12/03/26 - Sent for approvals."});
  const first=observe(row,7,null,before);
  const entry=first[row.id];
  assert.equal(entry.cycle,at(6));
  assert.equal(entry.cutoff,null);
  assert.equal(entry.departments.Quality.seen,at(6));
  assert.equal(entry.departments.Engineering.seen,at(7));
  assert.deepEqual(start(row,first,{...dispatch,emails:["",replacement]}),{since:at(7),sinceSource:"observed"});
  assert.deepEqual(observe(row,8,first,row),first);
});

test("reassignment after startup resets only that department, even when the old contact returns",()=>{
  const row=request({log:"12/02/26 - Sent for approvals."});
  const first=observe(row,4);
  const changed=request({email:replacement});
  const next=observe(changed,6,first,row);
  assert.equal(next[row.id].departments.Engineering.seen,at(6));
  assert.deepEqual(next[row.id].departments.Quality,first[row.id].departments.Quality);
  const restored=observe(row,9,next,changed);
  assert.equal(restored[row.id].cycle,at(4));
  assert.deepEqual(start(row,restored,dispatch),{since:at(9),sinceSource:"observed"});
});

test("returning to pending after a decision starts a new wait for the same contact",()=>{
  for (const decision of ["Approved","Declined"]) {
    const row=request();
    const decided=request({decision});
    const done=observe(decided,6,observe(row,4),row);
    assert.equal(done[row.id].departments.Engineering.seen,at(4));
    const reopened=observe(row,8,done,decided);
    assert.deepEqual(start(row,reopened,dispatch),{since:at(8),sinceSource:"observed"});
    assert.equal(reopened[row.id].departments.Quality.seen,at(4));
  }
});

test("leaving review and resubmitting excludes previous dispatches and logs through the cutoff day",()=>{
  const sent=request({log:"12/06/26 - Sent for approvals."});
  const review=request({status:"Initial Review"});
  const inactive=observe(review,6,observe(sent,4),sent);
  assert.deepEqual(inactive,{});
  const next=observe(sent,7,inactive,review);
  assert.equal(next[sent.id].cycle,at(7));
  assert.equal(next[sent.id].cutoff,at(6));
  assert.deepEqual(start(sent,next,{...dispatch,at:at(6)}),{since:at(7),sinceSource:"observed"});
  const later="2026-12-06T18:00:00Z";
  assert.deepEqual(start(sent,next,{...dispatch,at:later}),{since:later,sinceSource:"dispatch"});
  const logged=request({log:"12/07/26 - Sent for approvals."});
  assert.deepEqual(start(logged,next),{since:"2026-12-07",sinceSource:"log"});
});

test("a decline, resubmission or changed ECN number on the same row starts a distinct cycle",()=>{
  const row=request();
  const declined=request({status:"Declined - Awaiting Further Action"});
  const rejected=observe(declined,6,observe(row,4),row);
  assert.equal(rejected[row.id].declined,true);
  assert.equal(rejected[row.id].cycle,at(6));
  const resumed=observe(row,7,rejected,declined);
  assert.equal(resumed[row.id].cycle,at(7));
  assert.deepEqual(start(row,resumed,dispatch),{since:at(7),sinceSource:"observed"});
  const replaced=observe({...row,ecnNumber:"20261208-01"},8,resumed,row);
  assert.equal(replaced[row.id].cycle,at(8));
  assert.equal(replaced[row.id].cutoff,at(7));
});

test("dispatch must match the ECN, indexed department, contact, state and date",()=>{
  const row=request({log:"12/02/26 - Sent for approvals."});
  const tracking=observe(row,7);
  assert.deepEqual(start(row,tracking,{...dispatch,emails:["",engineer.toUpperCase()]}),
    {since:at(3),sinceSource:"dispatch"});
  for (const change of [
    {number:"20261201-02"},{emails:[engineer,""]},{emails:["",replacement]},
    {state:"unconfirmed"},{at:"invalid"},{at:"2026-11-30T21:00:00Z"},{at:at(15)},
  ]) {
    assert.deepEqual(start(row,tracking,{...dispatch,...change}),{since:"2026-12-02",sinceSource:"log"});
  }
});

test("the latest explicit submission in either updates column takes precedence over an older dispatch",()=>{
  const row=request({log:"12/4/26 – Sent for approval\r\n12/10/26 - Not sent for approvals."});
  row.fields.push({title:"Comments / Updates",value:"2026-12-06: Sent for approvals.\n12/05/2026 - Sent for approvals."});
  row.fields.push({title:"Description",value:"12/09/26 - Sent for approvals."});
  assert.deepEqual(start(row,observe(row,8),dispatch),{since:"2026-12-06",sinceSource:"log"});
});

test("impossible, pre-creation and future dates or unrelated notes fall back to observation",()=>{
  for (const log of [
    "11/30/26 - Sent for approvals.","12/15/26 - Sent for approvals.",
    "2026-12-32 - Sent for approvals.","12/02/26 - Sent for approvals? Please confirm.",
  ]) {
    const row=request({log});
    assert.deepEqual(start(row,observe(row,7)),{since:at(7),sinceSource:"observed"});
  }
});

test("a future entry cannot hide a valid earlier log or a confirmed dispatch",()=>{
  const row=request({log:"12/02/26 - Sent for approvals.\n12/02/27 - Sent for approvals."});
  const tracking=observe(row,7);
  assert.deepEqual(start(row,tracking),{since:"2026-12-02",sinceSource:"log"});
  assert.deepEqual(start(row,tracking,dispatch),{since:at(3),sinceSource:"dispatch"});
});

test("decision date belongs to its department and respects local calendar boundaries",()=>{
  const row=request();
  row.fields.push(
    {title:"Quality Approval Date",value:"12/9/2026"},
    {title:"  Engineering   APPROVAL DATE ",value:" 12/8/26 "},
    {title:"Materials Approval Date",value:"2026-12-08T02:30:00Z"},
    {title:"Pricing Approval Date",value:"02/29/26"},
  );
  assert.equal(decisionDay(row,"Engineering",zone),"2026-12-08");
  assert.equal(decisionDay(row,"Quality",zone),"2026-12-09");
  assert.equal(decisionDay(row,"Materials",zone),"2026-12-07");
  assert.equal(decisionDay(row,"Pricing",zone),null);
  assert.equal(decisionDay(row,"Finance",zone),null);
});
