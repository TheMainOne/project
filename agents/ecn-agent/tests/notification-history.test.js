import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { join } from "node:path";
import test from "node:test";
import { createCommentService } from "../src/comment-service.js";
import { notificationEntries, operationKey, weeklyMessage } from "../src/communication/notification-history.js";
import { createPanelServer } from "../src/http.js";
import { createProjection } from "../src/operations/projection.js";
import { commentVerification } from "../src/smartsheet-write.js";

const sheetId = "101", rowId = "22", discussionId = "33", sourceId = "44";
const original = "@qa@example.test Please sign the drawing.";
const recipients = ["qa@example.test"];
const draft = weeklyMessage(recipients);
const at = day => "2026-12-" + day + "T15:00:00.000Z";

function snapshot() {
  const source = {id:sourceId, createdAt:at("07"), text:original, author:{email:"Owner@example.test"}};
  return {id:rowId, ecnNumber:"20261207-01", discussions:[{id:discussionId, comments:[source]}],
    fields:[{title:"Comment/Updates",value:"12/07/26 & 12/14/26 - " + original}]};
}

test("historical requests trace retries and weekly replies by ID, never by proximity", () => {
  const row = snapshot();
  const thread = row.discussions[0];
  const store = {row:()=>row};
  const first = operationKey(sheetId,rowId,discussionId,sourceId,"owner@example.test");
  assert.equal(first,"065032d3-9b74-460b-887d-949578a03436"); // Pre-upgrade operation ID
  const retry = operationKey(first,"retry");
  const common = {rowId,discussionId,followup:{threadId:discussionId,automatic:true},expected:commentVerification({text:draft})};
  const operations = [
    {...common,id:first,status:"rejected",createdAt:at("10"),error:"Preflight failed"},
    {...common,id:retry,status:"sent",commentId:"45",createdAt:at("14"),weeklyDay:"2026-12-14"},
    {...common,id:operationKey(retry,"weekly"),status:"sent",commentId:"46",createdAt:at("21"),weeklyDay:"2026-12-21"},
  ];
  thread.comments.push({id:"45",createdAt:at("14"),text:draft},{id:"46",createdAt:at("21"),text:draft});
  const entries = notificationEntries(sheetId,operations,store);
  assert.deepEqual(entries.map(e=>[e.kind,e.status,e.at,e.dateLogged]),[
    ["weekly","sent",at("21"),false],["weekly","sent",at("14"),true],["followup","rejected",at("10"),null],
  ]);
  assert.ok(entries.every(e=>e.original===original && e.sourceId===sourceId));
  assert.deepEqual(entries[0].recipients,recipients);
  assert.equal(entries[0].text,draft);
  assert.equal(entries[2].error,"Preflight failed");

  thread.comments[2].text = "@other@example.test Replaced comment";
  const [recovered] = notificationEntries(sheetId,operations,store);
  assert.equal(recovered.text,draft);
  assert.deepEqual(recovered.recipients,recipients);
  operations[2].expected = commentVerification({text:"A different reminder"});
  assert.equal(notificationEntries(sheetId,operations,store)[0].text,"");
  thread.comments[0].modifiedAt = at("22");
  const [edited] = notificationEntries(sheetId,operations,store);
  assert.equal(edited.text,"");
  assert.equal(edited.original,"");
  assert.deepEqual(edited.recipients,[]);
  assert.equal(edited.dateLogged,null);
});

function setup(t) {
  const pending = new Map();
  const projection = createProjection("main",changes=>{
    for (const change of changes) pending.set(change.key,change);
  });
  const row = snapshot(), posts = [];
  const store = {row:id=>id===rowId ? row : null, readRows:()=>[row], getMeta:()=>null, addEvent() {}};
  const operations = {database:()=>projection.database, async refresh() {}};
  const writer = {
    async postComment(input,onReceipt,beforePost) {
      await beforePost?.(row,row.discussions[0]);
      posts.push(input);
      const receipt = {discussionId:input.discussionId || "999",commentId:String(100+posts.length)};
      await onReceipt(receipt);
      return receipt;
    },
    async verifyComment({commentId,discussionId}) { return {commentId,discussionId}; },
  };
  const comments = createCommentService({operations,sheetId,store,writer,refresh() {}});
  t.after(async()=>{ await comments.close(); projection.dispose(); });
  return {row,store,comments,projection,pending,posts,operations};
}

test("weekly date is durably recorded separately from delivery without storing or replaying the message", async t => {
  const {row,comments,projection,pending,posts,operations} = setup(t);
  const input = {operationId:randomUUID(),rowId,discussionId,text:draft};
  const options = {followup:true,automatic:true,sourceId,weeklyDay:"2026-12-21"};
  const receipt = await comments.submit(input,()=>{},options);
  assert.equal(receipt.status,"sent");
  assert.ok(!("notification" in receipt));
  assert.ok(!("expected" in receipt));
  assert.equal(comments.notificationHistory()[0].original,original);
  let refreshed = false;
  operations.refresh = async()=>{ refreshed = true; };
  await comments.recordWeeklyDate(rowId,receipt.id,true);
  assert.equal(refreshed,true);
  await comments.recordWeeklyDate(rowId,receipt.id,false);
  const changes = [...pending.values()];
  assert.equal(changes.length,1);
  assert.equal(changes[0].table,"comment_operations");
  assert.ok(!changes[0].row.result.includes(original));
  assert.ok(!changes[0].row.result.includes(draft));

  projection.apply(changes,true);
  row.discussions = [];
  const [entry] = comments.notificationHistory({rowId});
  assert.deepEqual([entry.status,entry.kind,entry.automatic,entry.dateLogged],["sent","weekly",true,true]);
  assert.equal(entry.ecn,row.ecnNumber);
  assert.equal(entry.text,draft);
  assert.equal(entry.original,"");
  assert.equal(entry.sourceId,sourceId);
  assert.deepEqual(entry.recipients,recipients);
  assert.equal((await comments.submit(input,()=>{},options)).status,"sent");
  assert.equal(posts.length,1);
  assert.deepEqual(comments.notificationHistory({rowId:"88"}),[]);
});

test("history isolates the sheet, skips ordinary comments and treats interrupted or invalid receipts as uncertain", async t => {
  const {comments,projection} = setup(t);
  await comments.submit({operationId:randomUUID(),rowId,text:"Ordinary discussion"});
  function insert(sheet,status,commentId,threadId=discussionId) {
    const id = randomUUID();
    const op = {id,rowId,discussionId,commentId,status,createdAt:at("14"),followup:{threadId}};
    projection.database.prepare("INSERT INTO comment_operations VALUES (?,?,?,?,?)")
      .run(sheet,id,rowId,"private",JSON.stringify(op));
  }
  insert("777","sent","50");
  insert(sheetId,"pending","51");
  insert(sheetId,"sent","52","999");
  insert(sheetId,"sent","invalid");
  const entries = comments.notificationHistory();
  assert.equal(entries.length,3);
  assert.ok(entries.every(e=>e.status==="uncertain" && !e.text && e.dateLogged===null));
});

test("GET /api/notifications combines delivery history and active queues without triggering any sends", async t => {
  const {comments,row,store,posts} = setup(t);
  const text = "@qa@example.test Please review the ECN.";
  const receipt = await comments.submit({operationId:randomUUID(),rowId,text},()=>{},
    {approvalReminder:{department:"Quality",key:"private",level:1}});
  row.discussions.push({id:receipt.discussionId,comments:[{id:receipt.commentId,text,createdAt:at("14")}]});
  const item = {rowId,ecn:row.ecnNumber,operationId:randomUUID(),sourceId,discussionId,original,draft,due:at("21")};
  const weekly = {mode:"all",entries:[{sourceId,enabled:true}]};
  const waiting = [{rowId:"123",reason:"New request"}];
  const followups = {overview(rows) {
    assert.deepEqual(rows,[row]);
    return {weekly,waiting,running:false,lastSyncAt:at("21"),error:"",
      items:[{...item,topics:[{recipients},{recipients}],basis:"private"}]};
  }};
  const config = {publicDirectory:join(import.meta.dirname,"../public")};
  const server = createPanelServer({config,comments,store,followups,monitor:{}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.closeAllConnections();return new Promise(resolve=>server.close(resolve));});
  const url = "http://127.0.0.1:"+server.address().port+"/api/notifications";
  const response = await fetch(url);
  assert.equal(response.status,200);
  assert.equal(response.headers.get("cache-control"),"no-store");
  const report = await response.json();
  assert.deepEqual(report.weekly,weekly);
  assert.deepEqual(report.waiting,waiting);
  assert.deepEqual(report.manual,[{...item,recipients}]);
  assert.equal(report.history.length,1);
  const [entry] = report.history;
  assert.deepEqual([entry.kind,entry.department,entry.at,entry.text],["approval","Quality",at("14"),text]);
  assert.deepEqual(entry.recipients,recipients);
  assert.doesNotMatch(JSON.stringify(report),/private|fingerprint|expected|textHash|sourceHash|approvalReminder/);
  assert.equal((await fetch(url,{headers:{Origin:"https://other.example.test"}})).status,403);
  assert.equal(posts.length,1);
});
