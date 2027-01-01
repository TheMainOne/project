import test from "node:test";
import assert from "node:assert/strict";
import { analyzeRow } from "../src/followup-agent/analysis.js";
import { reviewCandidate } from "../src/followup-agent/reviewer.js";
import { replayHistory } from "../src/followup-agent/replay.js";
import { withLanguage } from "../src/i18n.js";

const mine = "coordinator@example.test", susan = "former@example.test", assignee = "designer@example.test";
const start = "2026-12-14T16:00:00Z"; // Monday at 11:00 ET
const due = Date.parse("2026-12-21T16:00:00Z");
const opts = {email:mine, susanEmails:[susan], susanUntil:"2026-12-31", now:due, days:7};
const request = "@" + assignee + " Please update the drawing.";
const message = (id, email, text, createdAt) => ({id, author:{email}, text, createdAt, modifiedAt:createdAt});
const row = (text=request, from=susan, at=start) => ({
  id:"21", ecnNumber:"TEST-1", status:"Approved", fields:[], approvals:[], attachments:[], modifiedAt:at,
  discussions:[{id:"23", parentId:"21", parentType:"ROW", comments:[message("25",from,text,at)]}],
});
function candidate(r, options=opts) {
  const c = analyzeRow(r, options)[0];
  assert.ok(c);
  return c;
}
const review = (r,c,opts) => reviewCandidate(r,c,opts).decision;
const initial = candidate(row());

test("reviewer verifies source, account, thread, cutoff and live status independently", () => {
  const r = row();
  assert.equal(review(r,initial,opts),"approve");
  assert.match(withLanguage("en",()=>reviewCandidate(r,initial,opts)).reason,/recipient/);
  for (const change of [{initiator:"mine"},{original:"please send"},{discussionId:"44"},{sourceId:"43"},
    {sourceAt:"2026-12-10T16:00:00Z"},{recipient:mine},{recipient:"unrelated@example.test"}]) {
    assert.notEqual(review(r,{...initial,...change},{...opts,manual:true}),"approve");
  }
  for (const change of [{commentsLoaded:false},{attachmentsLoaded:false},{status:"ON HOLD"},
    {status:"Complete and Closed"},{status:"Declined"},{status:"unknown"},{status:"Deleted/Canceled"}]) {
    assert.equal(review({...r,...change},initial,{...opts,manual:true}),"skip");
  }
  for (const change of [{susanEmails:[]},{susanUntil:"2026-12-13"},{reminderIds:new Set(["25"])}])
    assert.equal(review(r,initial,{...opts,...change}),"skip");
  assert.equal(review(r,initial,{...opts,susanUntil:"2026-12-14"}),"approve");
  assert.equal(review(row(request,mine),candidate(row(request,mine)),opts),"approve");
  r.discussions.push({...r.discussions[0],id:"extra"});
  assert.equal(review(r,initial,{...opts,manual:true}),"skip");
});

test("reviewer replaces unsafe auto prose and checks operator edits and audience independently", () => {
  const r = row();
  const wrong = {...initial,draft:"@unrelated@example.test I will contact the manager ASAP."};
  const fix = reviewCandidate(r,wrong,opts);
  assert.equal(fix.decision,"revise");
  assert.equal(fix.draft,initial.draft);
  assert.equal(review(r,{...wrong,draft:fix.draft},opts),"approve");
  const manual = {...opts,manual:true};
  for (const body of ["Can you contact @other@example.test?","Check https://example.test?",
    "Could you escalate this now?","Did you update drawing 123?","Can you help?\n@other",
    "Can you check? Can you help?","Please call the manager?","Can you check email example.test?"]) {
    assert.notEqual(review(r,{...initial,draft:"@"+assignee+" "+body},manual),"approve");
  }
  assert.equal(review(r,{...initial,draft:"@"+assignee+" Could you share the latest drawing status?"},manual),"approve");
  for (const text of ["Please check the drawing.", "@" + assignee + " @other@example.test Please check the drawing."]) {
    const changed = row(text);
    assert.notEqual(review(changed,{...initial,original:text},manual),"approve");
  }
});

test("the reviewer blocks recent prior reminders, completed requests and invalid time windows", () => {
  const early = {...opts,now:due-1000,manual:true};
  assert.equal(review(row(),{...initial,due:null},early),"skip");
  assert.equal(review(row(),initial,{...opts,holidays:["2026-12-21"]}),"skip");
  assert.equal(review(row(),initial,{...opts,now:Date.parse("2026-12-26T16:00:00Z")}),"skip");
  const r = row();
  r.discussions[0].comments.push(message("26",mine,"@"+assignee+" Just following up.","2026-12-18T16:00:00Z"));
  assert.equal(review(r,initial,{...opts,manual:true}),"skip");
  r.discussions[0].comments[1]=message("26",assignee,"Drawing updated.","2026-12-18T16:00:00Z");
  assert.equal(review(r,initial,{...opts,manual:true}),"skip");
  r.discussions[0].comments[1]=message("26",assignee,"I will update the drawing by Tuesday.","2026-12-21T15:00:00Z");
  assert.equal(review(r,initial,{...opts,manual:true}),"skip");
  const logged = {...row(),fields:[{title:"Comment/Updates",value:"12/14/26 & 12/18/26 - "+request}]};
  assert.equal(review(logged,initial,opts),"skip");
});

test("new files, cross-thread answers and uncertain replies require a decision, never auto-send", () => {
  const r=row();
  r.attachments.push({id:"44",createdAt:"2026-12-18T14:00:00Z"});
  assert.equal(review(r,initial,opts),"escalate");
  assert.equal(review(r,{...initial,status:"review"},{...opts,manual:true}),"approve");
  r.attachments=[];
  r.discussions.push({id:"55",comments:[message("56",assignee,"Drawing updated.","2026-12-18T14:00:00Z")]});
  assert.equal(review(r,initial,opts),"escalate");
  r.discussions.pop();
  r.discussions[0].comments.push(message("56",assignee,"I might update it.","2026-12-18T14:00:00Z"));
  assert.equal(review(r,initial,opts),"escalate");
  assert.equal(review(row(),{...initial,reminders:2},opts),"escalate");
});

test("the reviewer honors a stated delivery deadline and separates unrelated discussions", () => {
  const r=row(request.slice(0,-1)+" by December 23.");
  const c={...candidate(r),status:"ready",due:null};
  assert.equal(review(r,c,opts),"skip");
  assert.equal(review(r,c,{...opts,manual:true,now:Date.parse("2026-12-23T21:00:00Z")}),"skip");
  const afterDeadline={...opts,now:Date.parse("2026-12-24T15:00:00Z")};
  assert.equal(review(r,candidate(r,afterDeadline),afterDeadline),"approve");
  const other=row();
  other.discussions.push({id:"52",comments:[message("53",mine,"@other@example.test Please update the drawing.","2026-12-18T14:00:00Z")]});
  assert.equal(review(other,initial,opts),"escalate");
  other.discussions[1].comments[0].text="@other@example.test Please check inventory.";
  assert.equal(review(other,initial,opts),"approve");
  const outside=row("@contact@outside.test Please update the drawing.");
  assert.notEqual(review(outside,candidate(outside),{...opts,manual:true}),"approve");
});

test("a promise about purchase orders cannot bring forward the inventory reminder", () => {
  const r=row("@"+assignee+" Please check open purchase orders and remaining inventory.");
  r.discussions[0].comments.push(
    message("26",assignee,"I will check purchase orders by Tuesday.","2026-12-14T17:00:00Z"),
    message("27",assignee,"No open purchase orders.","2026-12-15T17:00:00Z"));
  const c={...candidate(r),status:"ready",due:null,topic:"stock",draft:"@"+assignee+" Could you please share an update on the remaining inventory?"};
  assert.equal(review(r,c,{...opts,now:Date.parse("2026-12-16T16:00:00Z")}),"skip");
  assert.notEqual(review(r,{...c,draft:"@"+assignee+" Could you check purchase orders?"},{...opts,manual:true}),"approve");
});

test("unusual deadlines, withdrawals elsewhere and rejected approvals stop automatic follow-up", () => {
  for (const suffix of ["on December 23.", "in two weeks.", "within 14 business days."]) {
    const r=row(request.slice(0,-1)+" "+suffix);
    assert.notEqual(review(r,{...candidate(r),status:"ready",due:null},opts),"approve");
  }
  const r=row();
  r.discussions.push({id:"45",comments:[message("46",mine,"Please disregard the drawing request.","2026-12-15T14:00:00Z")]});
  assert.equal(review(r,initial,opts),"escalate");
  r.discussions.pop();
  r.approvals.push({status:"Declined",department:"Engineering"});
  assert.equal(review(r,initial,opts),"escalate");
});

test("only the unresolved deliverable can pass after an explicit promise", () => {
  const afterFriday = {...opts,now:Date.parse("2026-12-21T13:00:00Z")};
  for (const [task,reply,topic] of [
    ["check the remaining inventory and open purchase orders.","There are no open purchase orders. I will check the inventory by Friday.","stock"],
    ["update the drawing and provide the revised packaging specification.","The drawing has been updated. I will provide the packaging specification by Friday.","packagingSpec"],
  ]) {
    const r=row("@"+assignee+" Please "+task);
    r.discussions[0].comments.push(message("26",assignee,reply,"2026-12-16T15:00:00Z"));
    const c=candidate(r,afterFriday);
    assert.equal(c.topic,topic);
    assert.equal(review(r,c,afterFriday),"approve");
    assert.equal(review(r,{...c,topic:"purchasing"},afterFriday),"escalate");
    assert.equal(review(r,{...c,promiseDay:null,due:null},{...opts,now:Date.parse("2026-12-18T22:00:00Z"),manual:true}),"skip");
  }
});

test("historical replay uses only prefix evidence, scores later replies separately and never sends", () => {
  const r=row(), later={...opts,now:Date.parse("2026-12-24T17:00:00Z"),manual:true};
  const before=replayHistory([r],later);
  assert.equal(before.sampled,1);
  assert.equal(before.approved,1);
  assert.equal(before.answeredLater,0);
  r.status="Complete and Closed";
  r.fields.push({title:"Comment/Updates",value:"Drawing updated."});
  r.discussions[0].comments.push(message("26",assignee,"Drawing updated.","2026-12-22T16:00:00Z"));
  r.attachments.push({id:"27",createdAt:"2026-12-23T16:00:00Z"});
  const copy=structuredClone(r);
  assert.deepEqual(replayHistory([r],later),{...before,answeredLater:1});
  assert.deepEqual(r,copy);
  assert.equal(replayHistory([r],opts).answeredLater,0);
  r.discussions[0].comments[1]=message("26",assignee,"Drawing updated.","2026-12-20T16:00:00Z");
  assert.equal(replayHistory([r],later).held,1);
  r.discussions[0].comments[1].modifiedAt="2026-12-23T18:00:00Z";
  assert.equal(replayHistory([r],later).omitted,1);
  const bounded=replayHistory(Array.from({length:110},()=>row()),opts);
  assert.equal(bounded.sampled,100);
  assert.equal(bounded.limited,true);
});

test("DST changes preserve local hour in replay and live review", () => {
  const r=row(request,mine,"2026-03-02T16:00:00Z");
  const context={...opts,now:Date.parse("2026-03-09T15:00:00Z")};
  assert.equal(replayHistory([r],context).approved,1);
  assert.equal(review(r,candidate(r,context),context),"approve");
  assert.equal(replayHistory([r],{...context,now:context.now-1}).sampled,0);
});
