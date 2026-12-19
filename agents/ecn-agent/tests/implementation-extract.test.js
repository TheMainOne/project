import test from "node:test";
import assert from "node:assert/strict";
import { actions, extractActions } from "../src/implementation/extract.js";
import { createArchiveReader } from "../src/archive/reader.js";
import { archiveResponse, syntheticArchive } from "./support/archive-fixture.js";
import { ECN_ARCHIVE_NUMBER_COLUMN_ID, ECN_ARCHIVE_SHEET_ID } from "../src/config.js";

const compact=row=>extractActions(row).map(e=>e.action+"."+e.state);
const log=text=>compact({notes:[text]});
const one=(text,value)=>assert.deepEqual(log(text),[value],text);

test("archive booleans carry review evidence without turning approvals into notifications or a new Pre-Approval",async()=>{
  const raw=syntheticArchive();
  const reader=createArchiveReader({archiveSheetId:ECN_ARCHIVE_SHEET_ID,archiveNumberColumnId:ECN_ARCHIVE_NUMBER_COLUMN_ID,
    token:"test"},(url,init)=>Promise.resolve(archiveResponse(raw,new URL(url),init.method)));
  const rows=await reader.snapshot(raw.version,new AbortController().signal);
  assert.deepEqual(compact(rows.get("8101")),["customerNotification.unclear","purchasing.completed"]);
  assert.deepEqual(compact(rows.get("8102")),["packagingSpec.requested"]);
  assert.deepEqual(compact({fields:[
    {title:"Purchasing / Planning has Reviewed",value:"true"},
    {title:"Purchasing has Reviewed",value:"false"},
    {title:"Pricing has Reviewed",value:true},
    {title:"Planning has Reviewed",value:""},
    {title:"Quality Contact approval",value:"Approved"},
    {title:"Marketing - Customer Notification Approval",value:"Approved"},
    {title:"Production - Packaging Spec Approvals",value:"Pending"},
  ]}),["purchasingPlanning.completed","pricing.completed","customerNotification.unclear","packagingSpec.pending"]);
});

test("same ECN preserves conflicting statements in date order across logs and all replies, without repeating the same log",()=>{
  const updates="12/07/26 - Sent to @user@example.org for Planning review.\n2026-12-09: Planning review no longer required.";
  const row={ecnNumber:"20261207-01",notes:[updates],
    fields:[{title:"Comment/Updates",value:updates},{title:"Comments / Updates",value:"12/10/26 - Sent for Pricing Review."}],
    discussions:[{comments:[
      {text:"12/08/26 - Planning reviewed.",createdAt:"2026-12-08T14:03:00-05:00",author:{email:"private@example.org"}},
      {text:"ECN 20261207-02 Purchasing Review completed.",createdAt:"2026-12-10T10:05:00Z"},
    ]},{comments:[{text:"Waiting for updated drawings.",createdAt:"2026-12-07T14:01:00Z"}]}],
    decisions:[{stage:"Implementation Review",department:"Purchasing/Planning",decision:"Reviewed",date:""}]};
  const events=extractActions(row);
  assert.deepEqual(events.map(e=>[e.at,e.action,e.state,e.source]),[
    ["2026-12-07","planning","requested","note"],
    ["2026-12-07T14:01:00.000Z","drawings","pending","discussion"],
    ["2026-12-08T19:03:00.000Z","planning","completed","discussion"],
    ["2026-12-09","planning","notRequired","note"],
    ["2026-12-10","pricing","requested","note"],
    ["","purchasingPlanning","completed","field"],
  ]);
  assert.doesNotMatch(JSON.stringify(events),/@|private|20261207-02/);
  assert.ok(events.every(e=>e.quote && e.quote.length<=200 && actions.includes(e.action)));
  assert.equal(extractActions({notes:["12/32/26 - Purchasing Review complete."]})[0].at,"");
});

test("separate and joint review requests are not interchangeable",()=>{
  one("Sent to Pat for purchasing/planning review.","purchasingPlanning.requested");
  one("Sent for Planning / Purchasing Review.","purchasingPlanning.requested");
  one("Planning or Purchasing review needed.","purchasingPlanning.requested");
  one("Sent to @employee@example.org for purchasing review.","purchasing.requested");
  one("Sent for pricing review.","pricing.requested");
  assert.deepEqual(log("Sent to Planning and Purchasing for review."),["purchasing.requested","planning.requested"]);
  assert.deepEqual(log("Sent for Planning review and Purchasing review."),["purchasing.requested","planning.requested"]);
  assert.deepEqual(log("Planning review completed, Purchasing review pending and Pricing review not required."),
    ["planning.completed","purchasing.pending","pricing.notRequired"]);
  assert.deepEqual(log("Planning review is not necessary. Sent to Alex for Purchasing review."),
    ["planning.notRequired","purchasing.requested"]);
});

test("uncertainty, negation, waivers and work in progress never establish a completed review",()=>{
  for (const text of ["No need for planning review.","Planning review isn't required.","Do not send for planning review.",
    "Planning review waived.","No planning review needed.","We don't need a planning review."])
    one(text,"planning.notRequired");
  for (const text of ["Planning has not reviewed.","Planning review is still pending.","Not sent for Planning review yet.",
    "No planning review has been completed.","Waiting for planning review."]) one(text,"planning.pending");
  for (const text of ["Is a Planning review needed?","Please confirm whether Planning reviewed.",
    "If Planning review is needed, let me know."]) one(text,"planning.unclear");
  one("Planning has reviewed this request.","planning.completed");
  one("Planning reviewed with no issues.","planning.completed");
  one("Planning review N/A.","planning.notRequired");
  one("Review completed by Planning.","planning.completed");
});

test("customer notifications, drawing updates, cost rolls, SAP and packaging requests have specific completion evidence",()=>{
  for (const [text,value] of [
    ["Alex to send the customer notification.","customerNotification.requested"],
    ["Sent for customer notification.","customerNotification.requested"],
    ["Customer notification was sent.","customerNotification.completed"],
    ["Customer has been notified.","customerNotification.completed"],
    ["Customer notification was not sent.","customerNotification.pending"],
    ["Customer notification approved.","customerNotification.unclear"],
    ["Sent for customer notification approval.","customerNotification.unclear"],
    ["No customer notification required.","customerNotification.notRequired"],
    ["Alex to have the drawing updated.","drawings.requested"],
    ["The drawing A-74 has been updated.","drawings.completed"],
    ["Drawings have been reviewed and approved.","drawings.completed"],
    ["Drawing is approved.","drawings.completed"],
    ["Received revised drawing.","drawings.completed"],
    ["Waiting for updated drawings.","drawings.pending"],
    ["Sent for cost roll.","costRoll.requested"],
    ["Cost roll complete.","costRoll.completed"],
    ["Packaging specification approval required.","packagingSpec.requested"],
    ["Packaging spec approvals completed.","packagingSpec.completed"],
    ["Please update this in SAP.","sap.requested"],
    ["Purchasing info record updated in SAP.","sap.completed"],
    ["SAP not yet updated.","sap.pending"],
  ]) one(text,value);
});

test("routine descriptions, contact names, missing values and unrelated references yield no implementation tasks",()=>{
  assert.deepEqual(extractActions({}),[]);
  assert.deepEqual(compact({description:"Please update the material in SAP."}),["sap.requested"]);
  assert.deepEqual(compact({description:"Planning reviewed."}),[]);
  for(const text of ["Sent for approvals. Approved. Completed and closed.","Updated pricing for a vial.",
    "Pricing Contact approval submitted.","I am planning to review this tomorrow.","Please review the purchasing info record in SAP.",
    "Using the attached print please create a CSD.","Please see attached drawing.","Review @planning@example.test",
    "https://example.com/planning-review/created", "Planning parameters have changed."]) assert.deepEqual(log(text),[],text);
});

test("Russian and mixed-language actions distinguish duties and results",()=>{
  one("Отправил на проверку в отдел закупок.","purchasing.requested");
  one("Отправлено на Planning Review.","planning.requested");
  one("Проверка отдела планирования завершена.","planning.completed");
  one("Проверка закупок не требуется.","purchasing.notRequired");
  one("Ожидаю обновленные чертежи.","drawings.pending");
  one("Уведомление заказчику отправлено.","customerNotification.completed");
  one("Клиент не уведомлен.","customerNotification.pending");
  one("Изменения в SAP не внесены.","sap.pending");
  one("Прошу обновить спецификацию в SAP.","sap.requested");
  assert.deepEqual(log("Проверка закупок и планирования выполнена."),["purchasing.completed","planning.completed"]);
});
