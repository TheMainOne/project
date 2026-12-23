import assert from "node:assert/strict";
import test from "node:test";
import { buildFeed, loadFeed } from "../public/work-feed.js";

const row = (id, status, extra = {}) => ({
  id:String(id), ecnNumber:"20261223-0" + id, status, active:true, priority:"Standard", ...extra,
});
const entry = (row, extra = {}) => ({id:row.id, number:row.ecnNumber, status:row.status, unconfirmed:false, ...extra});
const item = (row, extra = {}) => ({rowId:row.id, number:row.ecnNumber, ...extra});
const ids = list => list.map(item => item.id);

test("only the dispatch queue authorizes a new approval, and verification is separate", () => {
  const rows = [row(1,"Initial Review"), row(2,"Initial Review"), row(3,"Initial Review"),
    row(4,"Sent for Approvals"), row(5,"Initial Review",{ecnNumber:""}), row(6,"Initial Review",{priority:"Urgent"})];
  const queue = [entry(rows[0]), entry(rows[2],{number:"20261222-01"}), entry(rows[3],{unconfirmed:true}),
    entry(rows[4]), entry(rows[5]), entry(rows[0])];
  const result = buildFeed({rows}, {queue});
  assert.deepEqual(ids(result.new), ["4","6","1"]);
  assert.deepEqual(ids(result.attention), ["4","6","1"]);
  assert.equal(result.new[0].unconfirmed, true);
  assert.equal(result.new[0].eligible, false);
  assert.equal(result.new[0].tab, "approvals");
  assert.equal(result.byId.get("1").eligible, true);
  assert.equal(result.byId.get("2").eligible, false);
  assert.equal(result.byId.get("3").eligible, false);
  assert.deepEqual(result.waiting, []);
  assert.equal(buildFeed({rows}).new.length, 0);
});

test("approval monitoring groups departments and never offers to remind on blocked or declined rows", () => {
  const rows = [1,2,3,4,5,6].map(i => row(i, "Sent for Approvals"));
  const pending = {status:"pending", level:1, days:3, draft:"Draft", basis:"basis", department:"R & D"};
  const approvals = {remindersEnabled:true, items:[
    item(rows[0],{...pending, level:2, days:8, department:"Quality", blocked:"Already sent"}), item(rows[0],pending),
    item(rows[1],{...pending, blocked:"Already sent"}),
    item(rows[2],pending), item(rows[2],{status:"declined"}),
    item(rows[3],{status:"approved"}), item(rows[3],{status:"stuck"}),
    item(rows[4],{...pending, operationId:"op"}), item(rows[5],{...pending,level:0,days:2}),
  ]};
  const result = buildFeed({rows}, {approvals});
  assert.deepEqual(ids(result.waiting), ["5","1","2","6"]);
  assert.deepEqual(ids(result.late), ["5","1","2"]);
  assert.equal(result.byId.get("1").href,"/jarvis/approval-monitor?row=1&department=R%20%26%20D");
  assert.equal(result.byId.get("1").label, "Напомнить");
  for (const id of ["2","3","4","5","6"]) assert.notEqual(result.byId.get(id).label, "Напомнить");
  assert.equal(result.byId.get("3").kind, "review");
  assert.equal(result.byId.get("4").kind, "review");
  assert.equal(result.byId.get("6").href, null);
  assert.equal(ids(result.attention).includes("6"), false);
  assert.equal(buildFeed({rows}, {approvals:{...approvals,paused:true}}).byId.get("1").label, "Проверить");
});

test("an intake warning can show missing files without inventing an approval", () => {
  const rows = [row(1,"Initial Review"),row(2,"Initial Review",{ecnNumber:""}),row(3,"Initial Review")];
  const proactive = {items:rows.map(r => item(r,{kind:"intake",state:"active",title:"Check files",
    url:r.id === "3" ? "/approvals?row=3" : "/?row="+r.id}))};
  const result = buildFeed({rows}, {queue:[entry(rows[0])],proactive});
  assert.deepEqual(ids(result.new),["1"]);
  assert.deepEqual(ids(result.attention),["1","2"]);
  assert.equal(result.new[0].reason,"Check files");
  assert.equal(result.new[0].tab,"approvals");
  assert.equal(result.byId.get("2").tab,"files");
  assert.equal(result.byId.get("2").eligible,false);
});

test("open steps, due dates and directed replies keep separate filters and one main action per ECN", () => {
  const rows = [row(1,"Approved"),row(2,"Approved"),row(3,"Complete and Closed",{active:false}),
    row(4,"Approved"),row(5,"Initial Review")];
  const execution = {today:"2026-12-23", items:[
    item(rows[0],{label:"Packaging",phase:"todo"}),
    item(rows[0],{label:"Planning",phase:"waiting",overdue:true,dueDate:"2026-12-23"}),
    item(rows[1],{label:"Drawing",phase:"review"}),
    item(rows[2],{label:"Inactive",phase:"review"}),
  ]};
  const reply = {kind:"reply", state:"active", priority:"high", title:"New reply", url:"https://untrusted.invalid/"};
  const proactive = {items:[item(rows[0],reply),item(rows[0],reply), item(rows[1],{...reply,state:"snoozed"}),
    item(rows[2],reply), item(rows[3],{...reply,state:"dismissed"}), item(rows[4],reply)]};
  const result = buildFeed({rows}, {execution,proactive,queue:[entry(rows[4])]});
  assert.deepEqual(ids(result.tasks),["1","2"]);
  assert.deepEqual(ids(result.late),["1"]);
  assert.equal(result.late[0].reason, "Срок сегодня · Planning");
  assert.deepEqual(ids(result.replies),["1","5"]);
  assert.deepEqual(ids(result.attention),["5","1","2"]);
  assert.equal(result.byId.get("1").tab,"comments");
  assert.equal(result.byId.get("1").href,null);
  assert.equal(result.byId.get("2").tab,"plan");
  assert.equal(result.byId.get("5").eligible,true);
  assert.equal(result.byId.size,5);
});

test("GET projections are fetched at most once each, with isolated failures and snapshot checks", async () => {
  const rows = [row(1,"Initial Review"),row(2,"Sent for Approvals"),row(3,"Approved")];
  const requests = [];
  const fetchImpl = async (url, options) => {
    requests.push([url, options.method, options.cache]);
    if (url === "/api/approvals") return Response.json([entry(rows[0])]);
    if (url.endsWith("/approval-monitor")) return Response.json({lastSyncAt:"old",
      items:[item(rows[1],{status:"pending",level:3})]});
    if (url.endsWith("/implementation-monitor")) return new Response(null,{status:503});
    throw new Error("unavailable");
  };
  const state = {rows, lastSyncAt:"new", approvalsEnabled:true, jarvisEnabled:true,
    approvalMonitorEnabled:true, implementationMonitorEnabled:true, proactive:{active:25}};
  const result = await loadFeed(state, {fetchImpl});
  assert.deepEqual(requests, ["/api/approvals", "/api/jarvis/approval-monitor",
    "/api/jarvis/implementation-monitor","/api/jarvis/proactive"].map(url => [url,"GET","no-store"]));
  assert.deepEqual(result.unavailable, ["approvals","execution","proactive"]);
  assert.deepEqual(ids(result.new), ["1"]);
  assert.deepEqual(ids(result.tasks), ["3"]);
  assert.deepEqual(ids(result.waiting), ["2"]);
  assert.deepEqual(result.late, []);
  requests.length = 0;
  assert.deepEqual((await loadFeed({rows}, {fetchImpl})).unavailable, []);
  assert.deepEqual(requests, []);
  await assert.rejects(loadFeed(state, {fetchImpl,signal:AbortSignal.abort()}), {name:"AbortError"});
  assert.deepEqual(requests, []);
});
