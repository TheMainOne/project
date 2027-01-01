import test from "node:test";
import assert from "node:assert/strict";
import { analyzeRow } from "../src/followup-agent/analysis.js";
import { withLanguage } from "../src/i18n.js";

const mine="me@example.org", susan="susan@example.org", john="john@example.org";
const ask="@john@example.org Please update the drawing.";
const monday="2026-12-28T15:00:00Z", friday="2027-01-01T15:00:00Z";
const options={email:mine,susanEmails:[susan],susanUntil:"2026-12-31",now:Date.parse("2027-01-11T15:00:00Z")};
const msg=(id,author,text,createdAt=monday)=>({id,author:{email:author},text,createdAt});
const source=msg("31",susan,ask);
const row=(...comments)=>({id:"1",ecnNumber:"20261228-01",status:"Approved - Awaiting Further Action",
  discussions:[{id:"21",parentType:"ROW",parentId:"1",comments}],attachments:[],fields:[]});
function one(data,override={}) {
  const actual=analyzeRow(data,{...options,...override});
  assert.equal(actual.length,1);
  return actual[0];
}

test("full history uses exact author email, multiple aliases and inclusive Eastern retirement date",()=>{
  const data=row(msg("31"," SUSAN@EXAMPLE.ORG ",ask,"2027-01-01T04:59:59Z"));
  const copy=structuredClone(data);
  const item=one(data);
  assert.deepEqual(data,copy);
  assert.equal(item.initiator,"susan");
  assert.equal(item.recipient,john);
  assert.equal(item.sourceId,"31");
  assert.equal(item.discussionId,"21");
  assert.equal(item.status,"ready");
  assert.equal(item.draft,"@john@example.org Could you please share an update on the drawings?");
  assert.equal(one(data,{susanEmails:["earlier@example.org",susan]}).initiator,"susan");
  assert.deepEqual(analyzeRow(data,{...options,susanEmails:[]}),[]);
  data.discussions[0].comments[0].createdAt="2027-01-01T05:00:00Z";
  assert.deepEqual(analyzeRow(data,options),[]);
  assert.equal(one(data,{susanUntil:""}).initiator,"susan");
  data.discussions[0].comments[0].author={name:"Susan",email:"another@example.org"};
  assert.deepEqual(analyzeRow(data,options),[]);
  assert.equal(one(row(msg("31",mine,ask))).initiator,"mine");
});

test("a coordinator's follow-up continues Susan's timer, including older verified reminders",()=>{
  const manual=msg("32",mine,"@john@example.org Just following up on my request above.",friday);
  for (const text of [manual.text,ask,"@john@example.org Could you please share an update on the drawings?"]) {
    const item=one(row({...manual,text},source),{now:Date.parse("2027-01-07T19:00:00Z")});
    assert.equal(item.status,"waiting");
    assert.equal(item.sourceId,source.id);
    assert.equal(item.reminders,1);
    assert.equal(item.due,"2027-01-08T15:00:00.000Z");
  }
  const prior=msg("33",mine,"@john@example.org Please check the drawing.","2027-01-04T14:00:00Z");
  const twice=one(row(source,manual,prior),{reminderIds:new Set(["33"])});
  assert.equal(twice.status,"review");
  assert.equal(twice.reminders,2);
  const resolved=one(row(source,manual,msg("34",john,"The drawing has been updated.","2027-01-05T14:00:00Z")));
  assert.equal(resolved.status,"resolved");
  assert.equal(resolved.draft,"");
});

test("the assignee's explicit promise reschedules to the next workday, partial answers never repeat completed questions",()=>{
  for (const [question,answer,open] of [
    ["Please update the drawing and provide the revised packaging specification.",
      "The drawing has been updated. I will provide the packaging specification by Friday.","packagingSpec"],
    ["Please check the remaining inventory and open purchase orders.",
      "There are no open purchase orders. I will check the inventory by Friday.","stock"],
  ]) {
    const data=row({...source,text:"@john@example.org "+question},msg("32",john,answer,"2026-12-29T13:00:00Z"));
    const item=one(data,{now:Date.parse("2027-01-04T13:00:00Z")});
    assert.equal(item.status,"ready");
    assert.equal(item.promiseDay,"2027-01-01");
    assert.equal(item.due,"2027-01-04T13:00:00.000Z");
    assert.equal(item.topic,open);
    assert.deepEqual(item.openTopics,[open]);
    assert.doesNotMatch(item.draft,/purchasing|orders|drawings/i);
    assert.equal(one(data,{now:Date.parse(friday)}).status,"waiting");
    assert.equal(one(data,{now:Date.parse("2027-01-04T13:00:00Z"),holidays:["2027-01-04"]}).status,"waiting");
  }
});

test("an early promise can bring a reminder forward, a later message starts a fresh cooldown",()=>{
  const reply=msg("32",john,"I will update the drawing by Wednesday.","2026-12-29T14:00:00Z");
  const then={now:Date.parse("2026-12-31T13:00:00Z")};
  assert.equal(one(row(source,reply),then).status,"ready");
  const later=msg("33",mine,"@john@example.org Any news?","2026-12-31T14:00:00Z");
  const item=one(row(source,reply,later),{now:Date.parse(friday)});
  assert.equal(item.status,"waiting");
  assert.equal(item.due,"2027-01-07T14:00:00.000Z");
});

test("a promise about one topic never becomes a deadline for another",()=>{
  const data=row({...source,text:"@john@example.org Please check open POs and inventory."},
    msg("32",john,"I will check POs by Friday.","2026-12-29T13:00:00Z"),
    msg("33",john,"No open POs.","2026-12-30T13:00:00Z"));
  const result=one(data);
  assert.deepEqual(result.openTopics,["stock"]);
  assert.equal(result.promiseDay,null);
  assert.equal(result.status,"review");
});

test("an explicit requested date is a floor, missing or ambiguous deadlines require verification",()=>{
  const dated=day=>row({...source,text:"@john@example.org Please update the drawing by "+day+"."});
  const item=one(dated("January 15th, 2027"));
  assert.equal(item.status,"waiting");
  assert.equal(item.due,"2027-01-18T13:00:00.000Z");
  assert.equal(item.promiseDay,null);
  assert.equal(one(dated("this or next Friday")).status,"review");
  assert.equal(one(dated("Tuesday")).due,"2027-01-04T15:00:00.000Z");
});

test("a new assignment following a withdrawn request has its own source and timing",()=>{
  const items=analyzeRow(row(source,msg("32",mine,"Please disregard the drawing request.",friday),
    msg("33",mine,ask,"2027-01-07T16:00:00Z")),options);
  assert.deepEqual(items.map(i=>[i.sourceId,i.status]),[["31","skipped"],["33","waiting"]]);
});

test("partial information, other senders and later attachments block automated sends",()=>{
  for (const reply of ["Done.","I will try to finish by Friday.","The drawing was revised, but we found an error.",
    "Can you provide the revision?","I will check by Friday or next Wednesday."]) {
    assert.equal(one(row(source,msg("32",john,reply,friday))).status,"review",reply);
  }
  const attached={...row(source),attachments:[{id:"5",name:"drawing.pdf",createdAt:friday}]};
  assert.equal(one(attached).status,"review");
  assert.equal(one(row(source,msg("32","someone@example.org","The drawing was updated.",friday))).status,"review");
  const changed={...source,modifiedAt:"2026-12-29T14:00:00Z"};
  assert.equal(one(row(changed)).status,"review");
  assert.deepEqual(analyzeRow(row({...changed,modifiedAt:friday}),options),[]);
  assert.equal(one(row(source,msg("32",mine,"Please disregard the drawing request.",friday))).status,"skipped");
  const additional=row(source);
  additional.discussions.push({id:"22",comments:[msg("32",john,"The drawing was updated.",friday)]});
  assert.equal(one(additional).status,"review");
  additional.discussions[1].comments=[msg("32",mine,ask,friday)];
  assert.equal(one(additional).status,"review");
});

test("only a direct single @address can become an automatic recipient, ordinary chatter is ignored",()=>{
  for (const text of ["John, please check the drawings.","john@example.org Please update the drawing.",
    "@john@example.org @pat@example.org Please review the drawing.",
    "Please ask @john@example.org to check the drawing.","@me@example.org Please check the drawing."]) {
    const item=one(row({...source,text}));
    assert.equal(item.status,"review",text);
    assert.equal(item.recipient,"");
    assert.equal(item.draft,"");
  }
  for (const text of ["Thanks John!","FYI I sent the drawing.","Please note the drawing was updated.",
    "> @john@example.org Please update the drawing.","@john@example.org Please do not update the drawing."])
    assert.deepEqual(analyzeRow(row({...source,text}),options),[]);
  assert.equal(one(row({...source,text:"@john@example.org Please update the drawing if the change is approved."})).status,"review");
  assert.equal(one(row({...source,text:"@john@example.org and Chris please review pricing."})).status,"review");
  assert.match(withLanguage("en",()=>one(row(source))).reason,/follow-up/i);
});

test("a dated manual update delays a reminder, existing field evidence goes to review",()=>{
  const later={...row(source),fields:[{title:"Comment/Updates",value:"12/28/26 & 01/08/27 - "+ask}]};
  assert.equal(one(later).status,"waiting");
  const purchasing={...row({...source,text:"@john@example.org Please check open purchase orders."}),
    fields:[{title:"Purchasing has Reviewed",value:"true"}]};
  assert.equal(one(purchasing).status,"review");
});

test("New York schedule respects local hour, DST, weekend, and the end of the work window",()=>{
  for (const [start,due] of [
    ["2026-03-02T15:00:00Z","2026-03-09T14:00:00.000Z"],
    ["2026-10-26T14:00:00Z","2026-11-02T15:00:00.000Z"],
    ["2026-12-19T16:30:00Z","2026-12-28T13:00:00.000Z"],
    ["2026-12-18T23:00:00Z","2026-12-28T13:00:00.000Z"],
  ]) {
    const data=row({...source,createdAt:start});
    assert.equal(one(data).due,due);
    assert.equal(one(data,{now:Date.parse(due)-1}).status,"waiting");
    assert.equal(one(data,{now:Date.parse(due)}).status,"ready");
  }
  for (const date of ["2027-01-09T15:00:00Z","2027-01-11T23:00:00Z","2027-01-11T12:59:59Z"])
    assert.equal(one(row(source),{now:Date.parse(date)}).status,"waiting");
});

test("closed, paused, incomplete, duplicated and malformed records cannot produce sends",()=>{
  const data=row(source);
  for (const status of ["Complete and Closed","Declined","Deleted/Canceled","ON HOLD","Unknown"])
    assert.deepEqual(analyzeRow({...data,status},options),[]);
  for (const extra of [{active:false},{commentsLoaded:false},{attachmentsLoaded:false},{ecnNumber:""}])
    assert.deepEqual(analyzeRow({...data,...extra},options),[]);
  for (const createdAt of ["2026-02-30T00:00:00Z","2026-10-01","2029-05-30T19:00:00Z",null])
    assert.deepEqual(analyzeRow(row({...source,createdAt}),options),[]);
  assert.deepEqual(analyzeRow(row(source,source),options),[]);
  assert.deepEqual(analyzeRow(row({...source,discussionId:"22"}),options),[]);
});

test("the old address is never automatically reminded after a reassignment in another thread",()=>{
  const data=row(source);
  data.discussions.push({id:"22",parentType:"ROW",parentId:"1",comments:[
    msg("57",mine,"@other@example.org Please update the drawing.",friday)]});
  const items=analyzeRow(data,options);
  assert.equal(items.find(item=>item.sourceId==="31").status,"review");
  assert.equal(items.find(item=>item.sourceId==="57").recipient,"other@example.org");
});
