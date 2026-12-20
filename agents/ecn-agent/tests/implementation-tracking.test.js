import test from "node:test";
import assert from "node:assert/strict";
import { businessDue,trackImplementation } from "../src/implementation/tracking.js";
import { implementationCard } from "../src/implementation/analysis.js";

const now="2026-12-18T17:20:00Z";
const when="2026-12-11T10:00:00-05:00";
const msg=(text,createdAt=when,id="40")=>({id,text,createdAt,author:{email:"coordinator@example.org"}});
const row=(comments=[],notes="")=>({
  ecnNumber:"20261207-01",createdAt:"2026-12-07T12:00:00Z",status:"Approved",
  discussions:[{id:"30",comments}],
  fields:[{title:"Comment/Updates",value:notes}],
  approvals:[{department:"Planning",contacts:[{email:"approver@example.org"}],status:"Approved"}],
});
function track(data,action="planning",options={}) {
  const step=implementationCard(data,[]).actions.find(i=>i.action===action);
  return trackImplementation(data,step,{now,...options});
}

test("implementation clock uses the local day, weekends, holidays, daylight saving and bounded deadlines",()=>{
  const zone="America/New_York",start="2026-03-07T00:30:00Z"; // Friday evening in NY
  assert.equal(businessDue(start,0,zone),"2026-03-06");
  assert.equal(businessDue(start,1,zone),"2026-03-09");
  assert.equal(businessDue(start,2,zone,["2026-03-09","2026-03-09","2026-03-07"]),"2026-03-11");
  assert.equal(businessDue("2026-12-19",5,zone,["2026-12-25"]),"2026-12-28");
  for (const value of [NaN,Infinity,-1,1.5,3661,Number.MAX_SAFE_INTEGER])
    assert.equal(businessDue(start,value,zone),null);
  assert.equal(businessDue("2026-02-30",1,zone),null);
  assert.equal(businessDue(start,1,"not/a/timezone"),null);
  assert.equal(businessDue(start,1,zone,["bad"]),null);
});

test("an explicit dispatch or a directly addressed request identifies a reviewer from that same discussion",()=>{
  const result=track(row([msg("Sent to @Planner@example.org for Planning review.")]));
  assert.deepEqual(result,{
    sent:true,since:"2026-12-11T15:00:00.000Z",sinceSource:"discussion",days:5,level:2,
    email:"planner@example.org",emailSource:"discussion",ambiguous:false,
    discussionId:"30",commentId:"40",quote:"Sent to for Planning review.",
  });
  const direct=track(row([msg("Hello @buyer@example.org, could you please provide a Purchasing review?")]),
    "purchasing",{holidays:["2026-12-15"]});
  assert.equal(direct.email,"buyer@example.org");
  assert.equal(direct.days,4);
  assert.equal(direct.level,1);
  const ru=track(row([msg("Отправлено @name@example.org на проверку в отдел закупок.")]),"purchasing");
  assert.equal(ru.sent,true);
  assert.equal(ru.email,"name@example.org");
  assert.equal(track(row([msg("Sent for Planning review to @planner@example.org")])).email,"planner@example.org");
});

test("updates use dated lines and cannot borrow owner/date from another day, recipient or action",()=>{
  const data=row([],"12/11/26 - Sent to @buyer@example.org for Purchasing review.\n"+
    "2026-12-15 - Sent to @planner@example.org for Planning review.\n"+
    "2026-12-16 - Sent for Pricing review.");
  const planning=track(data);
  assert.equal(planning.since,"2026-12-15");
  assert.equal(planning.sinceSource,"note");
  assert.equal(planning.email,"planner@example.org");
  assert.equal(planning.emailSource,"note");
  assert.equal(planning.days,3);
  assert.equal(track(data,"purchasing").email,"buyer@example.org");
  assert.equal(track(data,"pricing").email,"");
  const missing=track(row([],"Sent for Planning review."));
  assert.equal(missing.sent,true);
  assert.equal(missing.since,null);
  assert.equal(missing.days,null);
  assert.equal(missing.sinceSource,"unknown");
});

test("requested work, pending flags, future actions, negations and reminders are not proof of dispatch",()=>{
  for (const text of [
    "Please send to @user@example.org for Planning review.",
    "Planning review is needed.", "Planning review pending.", "Not sent for Planning review yet.",
    "Planning review should be sent to @alice@example.org.", "Planning review will be sent tomorrow.",
    "Please have this sent to @alice@example.org for Planning review.",
    "@planner@example.org please provide an update on the Planning review.",
    "Reminder sent for Planning review.", "Awaiting Planning review.",
    "Do we need a Planning review?", "Planning review not required.",
    "Does the ECN need to be sent for Planning review?",
    "ECN 20261207-02 sent to @other@example.org for Planning review.",
    "Planning review completed.", "Отправить на Planning Review.", "Не отправлено на Planning Review.",
  ]) {
    const result=track(row([msg(text)]));
    assert.equal(result.sent,false,text);
    assert.equal(result.email,"",text);
    assert.equal(result.since,null,text);
  }
  const data=row();
  data.description="Sent to @other@example.org for Planning review.";
  assert.equal(track(data).sent,false);
  data.fields.push({title:"Planning has Reviewed",value:true});
  assert.equal(track(data).sent,false);
});

test("a reply from the addressed owner in the same thread pauses reminders without claiming completion",()=>{
  const data=row([msg("Sent to @planner@example.org for Planning review.")]);
  const reply={...msg("Reviewed, no impact.","2026-12-15T12:00:00Z","41"),author:{email:"planner@example.org"}};
  data.discussions.push({id:"31",comments:[reply]});
  assert.equal(track(data).ambiguous,false);
  data.discussions[0].comments.push(reply);
  assert.equal(track(data).ambiguous,true);
  assert.equal(track(data).sent,true);
  data.discussions[0].comments[0].text="Sent for Planning review.";
  assert.equal(track(data,"planning",{assignedEmail:"planner@example.org"}).ambiguous,true);
  assert.equal(track(data,"planning",{assignedEmail:"another@example.org"}).ambiguous,false);
});

test("an explicit later correction suppresses a stale dispatch until a new request is proven",()=>{
  const data=row([msg("Sent to @planner@example.org for Planning review."),
    msg("Planning review hasn't been sent.","2026-12-14T10:00:00Z","41")]);
  assert.equal(track(data).sent,false);
  assert.equal(track(data).ambiguous,true);
  data.discussions[0].comments.push(msg("Sent to @again@example.org for Planning review.","2026-12-15T17:00:00Z","42"));
  const result=track(data);
  assert.equal(result.email,"again@example.org");
  assert.equal(result.days,3);
});

test("assignment cannot leak from unrelated mentions, authors, joint requests or pre-approvers",()=>{
  for (const text of [
    "Sent for Planning review.",
    "Sent to @coordinator@example.org for Planning review.",
    "Sent to @me@example.org for Planning review.",
    "Sent to @first@example.org and @second@example.org for Planning review.",
    "Sent to @first@example.org for Planning review, cc @second@example.org.",
    "Sent to @buyer@example.org for Purchasing review. Sent for Planning review.",
    "Sent to @first@example.org for the specs, sent to Pat for Planning review.",
    "Sent to @first@example.org for Planning and Purchasing review.",
    "FYI @planner@example.org, sent to Pat for Planning review.",
    "Sent for Planning review. Contact @other@example.org for the cost roll.",
    "@other@example.org please review the report, Planning review needed.",
  ]) {
    const result=track(row([msg(text)]),"planning",{ownEmail:"Me@example.org"});
    assert.equal(result.email,"",text);
    assert.equal(result.emailSource,"unknown",text);
  }
  const joint=track(row([msg("Sent to @buyer@example.org for Purchasing/Planning review.")]),"purchasingPlanning");
  assert.equal(joint.ambiguous,true);
  assert.equal(joint.email,"");
});

test("a manual reopen, conflicting evidence or an explicit cycle cutoff prevents stale reminders",()=>{
  const data=row([msg("Sent to @plan@example.org for Planning review.")]);
  const step=implementationCard(data,[]).actions.find(i=>i.action==="planning");
  assert.equal(trackImplementation(data,{...step,manual:{decision:"reopen"}},{now}).sent,false);
  assert.equal(trackImplementation(data,{...step,state:"conflict"},{now}).ambiguous,true);
  assert.equal(track(data,"planning",{since:"2026-12-11T16:00:00Z"}).sent,false);
  assert.equal(track(data,"planning",{since:"2026-12-11T14:59:59Z"}).sent,true);
  for (const at of ["2026-12-05","2026-12-07T11:00:00Z","2026-12-18T22:00:00Z","2026-12-22"]) {
    const result=track(row([msg("Sent to @planner@example.org for Planning review.",at)]));
    assert.equal(result.sent,false,at);
    assert.equal(result.email,"",at);
  }
});

test("repeated requests preserve the original wait, and conflicting recipients require human selection",()=>{
  const data=row([msg("Sent to @planner@example.org for Planning review."),
    msg("Sent to @planner@example.org for Planning review.","2026-12-15T14:00:00Z","41")]);
  assert.equal(track(data).days,5);
  data.discussions[0].comments.push(msg("Sent to @other@example.org for Planning review.","2026-12-16T13:00:00Z","42"));
  const mixed=track(data);
  assert.equal(mixed.ambiguous,true);
  assert.equal(mixed.email,"");
  assert.equal(mixed.days,5);
  const newer=track(data,"planning",{since:"2026-12-15T18:00:00Z"});
  assert.equal(newer.email,"other@example.org");
  assert.equal(newer.days,2);
});
