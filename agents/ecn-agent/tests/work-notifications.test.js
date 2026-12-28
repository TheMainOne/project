import test from "node:test";
import assert from "node:assert/strict";
import {notificationGroups,filterNotifications,notificationCsv} from "../public/work-notifications.js";

const source={rowId:"41",ecn:"20261210-01",discussionId:"42",sourceId:"43",recipients:["qa@example.test"]};
const planned={...source,enabled:true,eligible:true,due:"2027-01-04T14:02:01Z",draft:"@qa@example.test Any updates?"};
const receipt={...source,id:"a",kind:"weekly",status:"sent",at:"2026-12-28T14:02:01Z",
  original:"Please check the packaging.",text:planned.draft,dateLogged:true};

test("confirmed messages remain visible after closure and are separate from future reminders",()=>{
  const closed={...receipt,id:"b",rowId:"99",sourceId:null,at:"2026-12-21T14:00:20Z"};
  const approval={...receipt,id:"c",kind:"approval",department:"Quality",sourceId:null};
  const groups=notificationGroups({weekly:{entries:[planned]},history:[closed,receipt,approval]});
  assert.deepEqual(groups.sent.map(i=>i.id),["a","c","b"]);
  assert.equal(groups.sent[0].request,groups.planned[0]);
  assert.equal(groups.sent[1].request,null);
  assert.equal(groups.sent[2].request,null);
  assert.equal(groups.planned[0].at,planned.due);
  assert.equal(groups.review.length,0);
});

test("a later confirmed retry clears an older rejection for the exact source only",()=>{
  const failed={...receipt,id:"fail",status:"rejected",at:"2026-12-21T14:02:01Z"};
  const history=[failed,receipt,{...failed,id:"other",sourceId:"44"},
    {...failed,id:"new",at:"2027-01-04T15:00:00Z"},{...failed,id:"check",status:"uncertain"}];
  const groups=notificationGroups({history});
  assert.deepEqual(groups.sent.map(i=>i.id),["a"]);
  assert.deepEqual(groups.review.map(i=>i.id).sort(),["check","new","other"]);
});

test("a held request stays actionable once, paused requests keep their manual review path",()=>{
  const held={...planned,warning:"Verify the date",due:null,eligible:false};
  const paused={...planned,sourceId:"44",enabled:false};
  const received={...receipt,id:"fail",status:"pending"};
  const manual=[{...paused,operationId:"m"},{...planned,operationId:"n",sourceId:"45"}];
  const groups=notificationGroups({weekly:{entries:[held,paused]},history:[received],manual});
  assert.equal(groups.review.length,2);
  assert.equal(groups.review[0].attempt,received);
  assert.equal(groups.review[0].queue,true);
  assert.equal(groups.review[1].manual,true);
  assert.equal(groups.paused[0].hasManual,true);
  assert.equal(groups.sent.length+groups.planned.length,0);
  const globalPause=notificationGroups({weekly:{paused:true,entries:[planned]}});
  assert.equal(globalPause.paused.length,1);
  assert.equal(globalPause.planned.length,0);
});

test("search matches ECNs, addresses, original and sent text, calendar filters use New York days across DST",()=>{
  const today=new Date("2026-03-09T02:05:00Z"); // 22:05 on the day clocks moved forward
  const first={...receipt,at:"2026-03-08T05:00:00Z"};
  const before={...receipt,at:"2026-03-08T04:59:59Z",kind:"approval",department:"QA"};
  const items=[before,first];
  assert.deepEqual(filterNotifications(items,{period:"1"},today),[first]);
  assert.deepEqual(filterNotifications(items,{query:"20261210-01 QA@ Packaging UPDATES",kind:"weekly"}),[first]);
  assert.deepEqual(filterNotifications(items,{query:"not-in-the-list"}),[]);
  assert.deepEqual(filterNotifications(items,{kind:"approval",period:"7"},today),[before]);
  assert.deepEqual(filterNotifications([{...first,at:null}],{period:"30"},today),[]);
});

test("export includes exact NY timestamp, escapes formulas and preserves quotes and multiline text",()=>{
  const groups=notificationGroups({history:[{...receipt,ecn:"=1+2",text:'@qa@example.test "A,B"\nUpdate'}]});
  const csv=notificationCsv(groups.sent);
  assert.equal(csv[0],"\uFEFF");
  assert.ok(csv.includes('"2026-12-28 09:02:01"'));
  assert.ok(csv.includes("\"'=1+2\""));
  assert.ok(csv.includes("\"'@qa@example.test \"\"A,B\"\"\nUpdate\""));
  assert.ok(csv.includes("Дата записана"));
  assert.doesNotMatch(csv,/Please check the packaging/);
});
