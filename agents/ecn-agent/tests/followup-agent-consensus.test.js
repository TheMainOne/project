import test from "node:test";
import assert from "node:assert/strict";
import { reconcile, safeAiDraft } from "../src/followup-agent/ai-consensus.js";

const me="owner@example.test", former="old@example.test", alice="alice@example.test", bob="bob@example.test";
const question="@"+alice+" Could you please share an update on the drawings?";
const original="@"+alice+" Please update the drawing.";
const role=(email,role="assignee")=>({email,role});
const quote=({id,text})=>({id,quote:text});
const record=(id,text,author=alice,extra={})=>({id,text,author,kind:"comment",discussionId:"7",
  at:"2026-12-"+id+"T17:00:00Z",...extra});
function fixture(text=original,recipients=[alice],from=former) {
  const source=record("11",text,from);
  const req={sourceId:source.id,discussionId:"7",initiator:from===former?"susan":"mine",topic:"drawings",recipients};
  const packet={coordinator:me,formerCoordinators:[former],formerThrough:"2026-12-31",records:[source],requests:[req]};
  const open={sourceId:"11",outcome:"open",recipient:alice,roles:recipients.map(r=>role(r,r===alice?"assignee":"cc")),
    primaryId:"",topic:"drawings",promiseDay:"",reason:"Check the drawing.",evidence:[quote(source)],draft:question};
  const closed=(outcome,extras={})=>({...open,outcome,recipient:"",draft:"",roles:[],...extras});
  return {packet,source,req,open,closed};
}
const result=(...decisions)=>({decisions});
const consensus=(...decisions)=>({
  investigate:result(...decisions.map(d=>({...d,draft:""}))),
  draft:result(...decisions),review:result(...decisions),
});
const check=(packet,decision)=>reconcile(packet,consensus(decision)).decisions[0].outcome;

test("a verified historical dispatch and explicit copies get one target, including a trailing former coordinator",()=>{
  for (const {packet,open} of [
    fixture("Sent to @"+alice+" to have the drawings created."),
    fixture(original+" CC: @"+bob,[alice,bob]),
    fixture(original+" @"+former,[alice,former],me),
    fixture("@"+alice+" Please update the drawing @"+former,[alice,former],me),
  ]) {
    const phases=consensus(open);
    phases.investigate.decisions[0].roles=[...open.roles].reverse();
    const frozen=structuredClone({packet,phases});
    assert.deepEqual(reconcile(packet,phases),{disputed:[],decisions:[open]});
    assert.deepEqual({packet,phases},frozen);
  }
});

test("copied, unmentioned, bare, external and coordinator addresses cannot become targets",()=>{
  for (const [target,text] of [
    [alice,"FYI @"+alice+" Please update the drawing."],
    [alice,"Please update the drawing, "+alice],
    [alice,"Please update the drawing."],
    [me,"@"+me+" Please update the drawing."],
    [former,"@"+former+" Please update the drawing."],
    ["sales@external.test","@sales@external.test Please update the drawing."],
  ]) {
    const {packet,open}=fixture(text,[target],me);
    const bad={...open,recipient:target,roles:[role(target)],draft:question.replace(alice,target)};
    const phases={...consensus(bad),arbitrate:result(bad)};
    const {decisions:[d],disputed}=reconcile(packet,phases);
    assert.equal(d.outcome,"uncertain");
    assert.equal(d.draft,"");
    assert.equal(d.recipient,"");
    assert.deepEqual(disputed,[]);
  }
});

test("an ambiguous pair cannot be labeled CC, only supported replies can narrow the audience",()=>{
  const {packet,open}=fixture("@"+alice+" and @"+bob+" please update the drawings.",[alice,bob]);
  assert.equal(check(packet,open),"uncertain");
  const pair=fixture("Please update the drawing @"+alice+" @"+bob,[alice,bob]);
  assert.equal(check(pair.packet,pair.open),"uncertain");
  open.roles[1].role="answered";
  assert.equal(check(packet,open),"uncertain");
  const answer=record("12","My drawing is done.",bob);
  packet.records.push(answer);
  open.evidence.push(quote(answer));
  assert.equal(check(packet,open),"open");
  answer.text="I will update the drawing on Friday.";
  open.evidence[1]=quote(answer);
  assert.equal(check(packet,open),"uncertain");
});

test("completion, withdrawal and clear promises cannot be ignored even by unanimous reviewers",()=>{
  const {packet,open}=fixture();
  for (const reply of [record("12","Drawing updated."),record("12","Done."),
    record("12","Please disregard the request.",me),record("12","I will update the drawing by Friday.")]) {
    packet.records[1]=reply;
    assert.equal(check(packet,open),"uncertain");
  }
  open.evidence.push(quote(packet.records[1]));
  open.promiseDay="2026-12-18";
  assert.equal(check(packet,open),"open");
  open.promiseDay="2026-12-17";
  assert.equal(check(packet,open),"uncertain");
  open.promiseDay="2026-12-21";
  assert.equal(check(packet,open),"uncertain");
});

test("a dated field supports a single answered role while other assignees stay open",()=>{
  const {packet,open,source,closed}=fixture("@"+alice+" and @"+bob+" please update the drawings.",[alice,bob]);
  const log=record("12",bob+" updated the drawing.","",{kind:"field",at:"2026-12-12"});
  packet.records.push(log);
  open.roles[1].role="answered";
  open.evidence.push(quote(log));
  assert.equal(check(packet,open),"open");
  assert.equal(check(packet,closed("resolved",{evidence:[quote(source),quote(log)]})),"uncertain");
  log.text="Sent to @"+bob+" for review.";
  open.evidence[1]=quote(log);
  assert.equal(check(packet,open),"uncertain");
  log.text=bob+" updated the drawing.";
  open.evidence[1]=quote(log);
  log.at="2026-12-11";
  assert.equal(check(packet,open),"uncertain");
});

test("an omitted reassignment or concrete completion in another discussion vetoes a send",()=>{
  const {packet,open}=fixture();
  for (const response of [record("12","@"+bob+" Please update the drawing.",me),
    record("12","Drawing updated.",alice,{discussionId:"8"}),
    record("12","Assigned to @"+bob+" for drawing review.",me,{discussionId:"8"})]) {
    packet.records[1]=response;
    assert.equal(check(packet,open),"uncertain");
  }
  packet.records[1]=record("12","@"+bob+" Please review pricing.",me,{discussionId:"8"});
  assert.equal(check(packet,open),"open");
});

test("resolve across threads with cited completion, never with metadata, old, invented or future-tense evidence",()=>{
  const {packet,closed,source}=fixture();
  const answer=record("12","Drawing updated.",alice,{discussionId:"8"});
  packet.records.push(answer);
  const decision=closed("resolved",{evidence:[quote(source),quote(answer)]});
  assert.equal(check(packet,decision),"resolved");
  for (const change of [{kind:"attachment"},{reminder:true},{text:"Different content"},{at:source.at},{author:alice,text:"I will check next week."}]) {
    packet.records[1]={...answer,...change};
    decision.evidence[1]=quote(change.text?.includes("next week")?packet.records[1]:answer);
    assert.equal(check(packet,decision),"uncertain");
  }
});

test("factual announcements and explicit withdrawals need no human action",()=>{
  const note=fixture("FYI @"+alice+" Drawing updated.");
  assert.equal(check(note.packet,note.closed("informational")),"informational");
  const {packet,closed,source}=fixture();
  assert.equal(check(packet,closed("informational")),"uncertain");
  const release=record("12","The drawing update is no longer needed.",me);
  packet.records.push(release);
  const withdrawn=closed("withdrawn",{evidence:[quote(source),quote(release)]});
  assert.equal(check(packet,withdrawn),"withdrawn");
  release.author=bob;
  assert.equal(check(packet,withdrawn),"uncertain");
});

test("a cited answer with exact production parameters is distinct from orders, options and promises",()=>{
  const {packet,source,closed}=fixture("@"+alice+" Please provide the work center and rates.");
  const facts="The production rate is 120 and the work center will be Line 2.";
  const match=text=>{
    const reply=record("12",text);
    packet.records[1]=reply;
    return check(packet,closed("resolved",{evidence:[quote(source),quote(reply)]}));
  };
  assert.equal(match(facts),"resolved");
  for (const text of [facts+" If approved.",facts.replace("Line 2","Line 2 or Line 4"),
    "I will provide the rate and work center.",facts+" We will confirm later."]) assert.equal(match(text),"uncertain");
  source.text="@"+alice+" Please confirm pricing and provide the work center and rates.";
  assert.equal(match(facts),"uncertain");
});

test("an old version cleanup issue does not undo an explicit upload, but partial or failed work stays open",()=>{
  const {packet,source,closed}=fixture("@"+alice+" Please revise the notice.");
  const upload="New revised notice uploaded";
  function checkReply(statement) {
    const reply=record("12",statement+" (I was not able to delete the old version)");
    packet.records[1]=reply;
    return check(packet,closed("resolved",{evidence:[quote(source),{id:reply.id,quote:statement}]}));
  }
  assert.equal(checkReply(upload),"resolved");
  assert.equal(checkReply("The revised notice cannot be uploaded"),"uncertain");
  assert.equal(checkReply("If the revised notice is uploaded"),"uncertain");
  source.text+=" Also send a copy to the customer.";
  assert.equal(checkReply(upload),"uncertain");
});

test("a copied person is not the author of the requested answer, and another request is not evidence",()=>{
  const {packet,source,closed}=fixture(original+" @"+bob+" @"+former,[alice,bob,former]);
  const reply=record("12","Drawings updated.",alice);
  packet.records.push(reply);
  const decision=closed("resolved",{roles:[role(alice,"answered"),role(bob,"cc"),role(former,"cc")],
    evidence:[quote(source),quote(reply)]});
  assert.equal(check(packet,decision),"resolved");
  reply.author=bob;
  assert.equal(check(packet,decision),"uncertain");
  reply.author=alice;
  packet.originalRequestIds=[source.id,reply.id];
  assert.equal(check(packet,decision),"uncertain");
});

test("a true repeat cites a newer request for the same recipient and cannot form a chain or cycle",()=>{
  const {packet,req,closed,source,open}=fixture();
  const next=record("12",original,me);
  packet.records.push(next);
  packet.requests.push({...req,sourceId:next.id,initiator:"mine"});
  const duplicate=closed("duplicate",{primaryId:next.id,evidence:[quote(source),quote(next)]});
  const primary={...open,sourceId:next.id,evidence:[quote(next)]};
  const outcomes=()=>reconcile(packet,consensus(duplicate,primary)).decisions.map(d=>d.outcome);
  assert.deepEqual(outcomes(),["duplicate","open"]);
  packet.requests[1].recipients=[bob];
  assert.deepEqual(outcomes(),["uncertain","uncertain"]);
  packet.requests[1].recipients=[alice];
  Object.assign(primary,{...duplicate,sourceId:next.id,primaryId:source.id});
  assert.deepEqual(outcomes(),["uncertain","uncertain"]);
});

function disputedRepeat({older=original,newer=original,people=[alice],roles=[]}={}) {
  const {packet,source,req,closed}=fixture(older,people);
  const next=record("12",newer,me,{discussionId:"8"});
  packet.records.push(next);
  packet.requests.push({...req,sourceId:next.id,initiator:"mine",discussionId:"8"});
  const duplicate=closed("duplicate",{primaryId:next.id,evidence:[quote(source),quote(next)],roles});
  const uncertain=closed("uncertain",{sourceId:next.id,evidence:[quote(next)],roles:structuredClone(roles)});
  const phases=Object.fromEntries(["investigate","draft","review","arbitrate"]
    .map(stage=>[stage,structuredClone(result(duplicate,uncertain))]));
  return {packet,phases,duplicate,uncertain};
}

test("a verified repeat keeps one unresolved primary after arbitration without authorizing a send",()=>{
  const {packet,phases,duplicate,uncertain}=disputedRepeat();
  const {arbitrate,...initial}=phases;
  assert.deepEqual(reconcile(packet,initial).disputed,["11","12"]);
  const final=reconcile(packet,phases);
  assert.deepEqual(final,{decisions:[duplicate,uncertain],disputed:[]});
  assert.ok(final.decisions.every(d=>!d.recipient && !d.draft));
  assert.deepEqual(reconcile({...packet,requests:[...packet.requests].reverse()},phases).decisions,
    [uncertain,duplicate]);
});

test("a historical handover can repeat a single person's request with verified copies",()=>{
  const {packet,phases}=disputedRepeat({older:original+" CC @"+bob,newer:original+" CC @"+bob+" @"+former,
    people:[alice,bob],roles:[role(alice),role(bob,"cc")]});
  packet.requests[1].recipients=[alice,bob,former];
  for (const stage of Object.values(phases)) stage.decisions[1].roles.push(role(former,"cc"));
  const outcome=()=>reconcile(packet,phases).decisions[0].outcome;
  assert.equal(outcome(),"duplicate");
  phases.review.decisions[1].roles=[role(alice,"cc"),role(bob),role(former,"cc")];
  assert.equal(outcome(),"uncertain");
  phases.review.decisions[1].roles=[role(alice,"uncertain"),role(bob,"cc"),role(former,"cc")];
  assert.equal(outcome(),"uncertain");
});

test("a disputed primary needs real evidence, matching scope and a direct, consistent link",()=>{
  for (const change of [
    ({phases})=>phases.review.decisions.pop(),
    ({phases})=>phases.review.decisions[1].evidence[0].quote="Invented",
    ({phases})=>phases.arbitrate.decisions[1].evidence[0].id="missing",
    ({phases})=>phases.arbitrate.decisions[1].draft=question,
    ({phases})=>phases.arbitrate.decisions[1].topic="pricing",
    ({phases})=>phases.arbitrate.decisions[1].roles=[role(alice,"cc")],
    ({phases})=>phases.arbitrate.decisions[0].primaryId="13",
    ({phases})=>Object.assign(phases.review.decisions[1],{outcome:"duplicate",primaryId:"11"}),
    ({packet})=>packet.records[1].author=bob,
    ({packet})=>packet.records[1].reminder=true,
  ]) {
    const pair=disputedRepeat();
    change(pair);
    assert.equal(reconcile(pair.packet,pair.phases).decisions[0].outcome,"uncertain",String(change));
  }
  for (const newer of [original+" Item ABC-34.","@"+alice+" Please check pricing."]) {
    const {packet,phases}=disputedRepeat({newer});
    assert.equal(reconcile(packet,phases).decisions[0].outcome,"uncertain");
  }
});

test("a disputed repeat cannot remove the overlap guard from a third request for the same person",()=>{
  const {packet,phases}=disputedRepeat();
  const third=record("13",original,me);
  packet.records.push(third);
  packet.requests.push({...packet.requests[0],sourceId:third.id,initiator:"mine"});
  for (const [stage,phase] of Object.entries(phases)) phase.decisions.push({...fixture().open,
    sourceId:third.id,evidence:[quote(third)],draft:stage==="investigate" ? "" : question});
  assert.deepEqual(reconcile(packet,phases).decisions.map(d=>d.outcome),["uncertain","uncertain","open"]);
});

test("arbitration can settle a wording dispute but cannot override evidence of completion",()=>{
  const {packet,open,closed}=fixture();
  const revised={...open,draft:"@"+alice+" Could you confirm the current drawing status?"};
  const split={...consensus(open),review:result(revised)};
  const interim=reconcile(packet,split);
  assert.deepEqual(interim.disputed,["11"]);
  assert.equal(interim.decisions[0].draft,"");
  const approved=reconcile(packet,{...split,arbitrate:result(revised)});
  assert.deepEqual(approved,{disputed:[],decisions:[revised]});
  const conflict=reconcile(packet,{...split,investigate:result(closed("resolved")),arbitrate:result(revised)});
  assert.equal(conflict.decisions[0].outcome,"uncertain");
  assert.equal(conflict.decisions[0].recipient,"");
  assert.deepEqual(conflict.disputed,[]);
  const veto=reconcile(packet,{...consensus(open),arbitrate:result(closed("resolved"))});
  assert.equal(veto.decisions[0].outcome,"uncertain");
});

test("unresolved disputes keep a verified explanation without an actionable draft",()=>{
  const {packet,closed}=fixture();
  const unknown=closed("uncertain",{reason:"Assignment overlaps another open request."});
  const pending=consensus(unknown);
  assert.deepEqual(reconcile(packet,pending).disputed,["11"]);
  const final=reconcile(packet,{...pending,arbitrate:result(unknown)});
  assert.deepEqual(final,{decisions:[unknown],disputed:[]});
  const management=closed("management");
  assert.deepEqual(reconcile(packet,consensus(management)),{decisions:[management],disputed:[]});
});

test("changes to historical authority, thread, or the assignee citation invalidate a proposed send",()=>{
  const {packet,open,source}=fixture();
  assert.equal(check({...packet,formerThrough:"2026-12-10"},open),"uncertain");
  assert.equal(check(packet,{...open,evidence:[{id:"11",quote:"update the drawing"}]}),"uncertain");
  const moved={...source,discussionId:"8"};
  assert.equal(check({...packet,records:[moved]},open),"uncertain");
  assert.equal(check({...packet,records:[source,source]},open),"uncertain");
});

test("missing, duplicate or fabricated decisions cannot yield automatic approval",()=>{
  const {packet,open}=fixture();
  for (const review of [result(),result(open,open),result({...open,evidence:[{id:"11",quote:"Missing quote"}]}),
    result({...open,evidence:[]}),result({...open,roles:[role(alice,"cc")]}),result({...open,draft:"No"})]) {
    const check=reconcile(packet,{...consensus(open),review});
    assert.deepEqual(check.disputed,["11"]);
    assert.equal(check.decisions[0].draft,"");
  }
});

test("only a short, sourced, non-escalating English status question is allowed",()=>{
  const request=original+" Item ABC-34.";
  for (const body of ["Could you please share an update on the drawings?","Has the drawing been updated?",
    "Could you please provide the current status of item ABC-34?","Could you please share an update on the request above?"])
    assert.equal(safeAiDraft("@"+alice+" "+body,alice,request),true,body);
  for (const body of ["Could you share the status of item ABC-35?","Could you please provide the billing status?",
    "Could you confirm your password update?","Could you please share an update with @"+bob+"?",
    "Could you provide an update now?","Update the drawing?","Could you confirm the pricing review is done?",
    "Could you confirm the update by tomorrow?","Please call the manager?","Could you share the status?\n","How is it? Is it done?",
    "Could you share the status on https://test.example?","Could you share the status on test.example?",
    "Could you provide the status "+"of ".repeat(150)+"the drawing?"])
    assert.equal(safeAiDraft("@"+alice+" "+body,alice,request),false,body);
  assert.equal(safeAiDraft(question.replace(alice,bob),bob,request),false);
});
