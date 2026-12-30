import test from "node:test";
import assert from "node:assert/strict";
import { promiseFromReply } from "../src/communication/promise.js";
import { nextMondayDue } from "../src/communication/weekly-clock.js";

const monday="2026-12-28T16:00:00Z";
const reply=(text,createdAt=monday,modifiedAt=createdAt)=>promiseFromReply({text,createdAt,modifiedAt});
const due=(promiseDay,fields={})=>nextMondayDue({now:Date.parse(monday),since:Date.parse("2026-11-01T14:00:00Z"),promiseDay,...fields});

test("an assignee's direct commitment has one New York calendar day",()=>{
  for (const [text,day] of [
    ["I will complete this by Friday.","2027-01-01"],
    ["Hi @owner@example.org, I’ll update the drawing tomorrow. Thanks!","2026-12-29"],
    ["We will send the packaging specs by EOD Friday.","2027-01-01"],
    ["I'm going to review this on Wednesday.","2026-12-30"],
    ["I'll get back to you next Monday.","2027-01-04"],
    ["This will be ready on Jan. 4, 2027.","2027-01-04"],
    ["I’ll have it done by January 4th.","2027-01-04"],
    ["I will confirm by 1/4/27.","2027-01-04"],
    ["I will send by May 8, 2027.","2027-05-08"],
    ["We’ll reply by 2027-01-04","2027-01-04"],
    ["Я сделаю это к пятнице.","2027-01-01"],
    ["Проверим завтра.","2026-12-29"],
    ["Я обновлю чертежи в эту среду.","2026-12-30"],
    ["Пришлю к следующему понедельнику.","2027-01-04"],
    ["Отправлю до 4 января 2027.","2027-01-04"],
    ["Мы проверим 04.01.2027.","2027-01-04"],
  ]) assert.deepEqual(reply(text),{day},text);
});

test("relative dates use the reply timestamp in New York, across local midnight and DST",()=>{
  assert.equal(reply("I will finish tomorrow.","2026-03-08T04:59:59Z").day,"2026-03-08");
  assert.equal(reply("I will finish tomorrow.","2026-03-08T05:00:00Z").day,"2026-03-09");
  assert.equal(reply("Сделаю завтра.","2026-11-01T01:30:00-05:00").day,"2026-11-02");
  assert.equal(reply("I will finish by this Friday.","2026-12-26T13:00:00Z").day,null);
  assert.equal(reply("I will finish by next Friday.").day,"2027-01-08");
});

test("unclear, quoted, contradictory, stale and edited promises require review",()=>{
  for (const text of [
    "I will complete it.", "I will try to finish on Friday.", "I'll send Friday or Monday.",
    "I will send by tomorrow if possible.", "I will not complete it by Monday.",
    "I will confirm by Friday?", "I will send it by Friday. Review by Monday.",
    "I will review this on 2027-02-29", "I will finish by 12/27", "I'll update it on 2/30/27.",
    "I will have a meeting tomorrow.", "He said I will send this tomorrow.", "> I'll finish by Friday.",
    "I will review the order dated January 8.", "Отправлю отчёт за 04.01.2027.",
    "Проверю, если успею, завтра.", "Я не пришлю это к понедельнику.", "Отправлю в пятницу или субботу.",
  ]) assert.deepEqual(reply(text),{day:null},text);
  assert.deepEqual(reply("I'll do it tomorrow.","invalid"),{day:null});
  assert.deepEqual(reply("I'll do it tomorrow.",monday,"2026-12-30T00:00:00Z"),{day:null});
  for (const text of ["", "Done.", "I sent this on Friday.", "Please complete this by Friday.", "The supplier will reply tomorrow."])
    assert.equal(reply(text),null,text);
});

test("a promised date delays but never accelerates a Monday reminder",()=>{
  const opening="2027-01-04T14:00:00.000Z";
  assert.equal(due("2026-12-27"),"2026-12-28T14:00:00.000Z");
  assert.equal(due("2026-12-28"),opening);
  assert.equal(due("2027-01-03"),opening);
  assert.equal(due("2027-01-04"),"2027-01-11T14:00:00.000Z");
  assert.equal(due("2026-12-29",{lastSent:monday}),"2027-01-04T16:00:00.000Z");
  assert.equal(due("2026-12-29",{latestDate:"2026-12-30"}),"2027-01-11T14:00:00.000Z");
  assert.equal(due("2027-03-14"),"2027-03-15T13:00:00.000Z");
  assert.equal(due("2027-11-07"),"2027-11-08T14:00:00.000Z");
  for (const invalid of [false,0,"","2026-12-32","2026-12-27T17:00:00Z"]) assert.equal(due(invalid),null);
});
