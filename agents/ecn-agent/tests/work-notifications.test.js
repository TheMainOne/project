import test from "node:test";
import assert from "node:assert/strict";
import {notificationGroups,filterNotifications,notificationCsv,details,receiptList,recipientChange} from "../public/work-notifications.js";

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

const ui={state:{rows:[]}};
const now="2026-12-28";
const team={...planned,original:"Review this request",promiseDay:"2027-01-01",assignments:[
  {recipient:"drawing@example.test",task:"Revise DWG",status:"completed",evidence:"Signed <script>"},
  {recipient:"qa@example.test",task:"Check packaging",status:"promised",promiseDay:"2027-01-01",evidence:"By Friday."},
  {recipient:"sales@example.test",status:"cc"}
]};

test("one original stays one request, including completed tasks and CC without moving them into the target list",()=>{
  const groups=notificationGroups({weekly:{entries:[team]}});
  assert.equal(groups.planned.length,1);
  const [card]=groups.planned;
  assert.deepEqual(card.recipients,["qa@example.test"]);
  assert.deepEqual(filterNotifications([card],{query:"drawing@example.test dwg 2027-01-01"}),[card]);
  const html=details(card,ui,now);
  assert.match(html,/Кому напомним 4 янв[^<]*<\/p><strong>qa@example\.test<\/strong>/);
  assert.match(html,/Выполнено/);
  assert.match(html,/Для сведения/);
  assert.match(html,/Обещано до 1 янв/);
  assert.doesNotMatch(html,/<script>/);
  const list=receiptList([card],card.key,now);
  assert.match(list,/Готово 1\/2/);
  assert.match(list,/Обещано до 1 янв/);
  assert.match(list,/qa · Обещано до 1 янв/);
  assert.match(receiptList([card],card.key,"2027-01-02"),/Срок прошёл/);
  const csv=notificationCsv([card]);
  assert.match(csv,/2027-01-01/);
  assert.match(csv,/Revise DWG/);
  assert.doesNotMatch(csv,/Signed/);
});

test("missing or impossible promised days ask for review without inventing a date",()=>{
  for (const promiseDay of [null,"2027-02-29","soon"]) {
    const entry={...planned,eligible:false,promiseDay,assignments:[{status:"promised",promiseDay,recipient:"qa@example.test"}]};
    const [card]=notificationGroups({weekly:{entries:[entry]}}).review;
    assert.match(details(card,ui,now),/Уточнить срок/);
    assert.match(receiptList([card],card.key,now),/Уточнить срок/);
  }
});

test("matching suggestions remain unselected, escaped, and require a separate link confirmation",()=>{
  const entry={...planned,eligible:false,choices:[{id:"a",label:"Another entry"},
    {id:"b",label:"Invoice <img>",recommended:true,reason:"Same part <b>"}]};
  const [card]=notificationGroups({weekly:{entries:[entry]}}).review;
  const html=details(card,ui,now);
  assert.match(html,/Похожая запись/);
  assert.match(html,/Same part/);
  assert.match(html,/<option value="">Выбери/);
  assert.match(html,/<option value="1">Подсказка/);
  assert.doesNotMatch(html,/ selected|<img>|<b>/);
  assert.match(html,/data-nc="link"[^>]* disabled/);
  assert.match(receiptList([card],card.key,now),/Есть подсказка/);
});

test("recipient confirmation accepts only explicitly listed addresses and requires reset to change them",()=>{
  const recipientOptions=["qa@example.test","ops@example.test"],suggestedRecipients=recipientOptions.slice(0,1);
  const [item]=notificationGroups({weekly:{entries:[{...planned,eligible:false,recipientOptions,suggestedRecipients}]}}).review;
  const html=details(item,ui,now);
  assert.match(html,/От кого ещё нужен ответ/);
  assert.match(html,/value="qa@example.test" checked/);
  assert.doesNotMatch(html,/value="ops@example.test" checked/);
  assert.equal(recipientChange(item,[]),null);
  assert.equal(recipientChange(item,["not-original@example.test"]),null);
  assert.equal(recipientChange(item,null),null);
  const request=recipientChange(item,["ops@example.test"]);
  assert.equal(request.addresses,"ops@example.test");
  assert.deepEqual(request.recipients,["ops@example.test"]);
  const confirmed={...item,confirmedRecipients:request.recipients};
  const checked=details(confirmed,ui,now);
  assert.match(checked,/data-nc="reset-recipients"/);
  assert.doesNotMatch(checked,/data-nc="confirm-recipients"/);
  assert.equal(recipientChange(confirmed,suggestedRecipients),null);
  assert.equal(recipientChange(confirmed,null).recipients,null);
});

test("a shared question and potential CC show one task with a choice, not two assigned tasks",()=>{
  const recipientOptions=["qa@example.test","copy@example.test"];
  const assignments=recipientOptions.map((recipient,i)=>({recipient,task:"Shared task",status:i?"review":"open"}));
  const [card]=notificationGroups({weekly:{entries:[{...planned,eligible:false,assignments,recipientOptions}]}}).review;
  const html=details(card,ui,now);
  assert.equal(html.match(/Shared task/g).length,1);
  assert.equal(html.match(/type="checkbox"/g).length,2);
  assert.doesNotMatch(receiptList([card],card.key,now),/Готово 0\/2/);
});
