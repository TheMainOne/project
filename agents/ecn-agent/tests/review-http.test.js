import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { createCommentService } from "../src/comment-service.js";

const email="purchasing@example.test";
async function fixture(t) {
  const config={sheetId:"5000",token:"test",jarvisEnabled:true,language:"en",
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
  const row={id:"45",ecnNumber:"20261223-05",ecnType:"Change",site:"0071",itemNumber:"9143954003",
    status:"Approved",fields:[],approvals:[],discussions:[],attachments:[],commentsLoaded:true,attachmentsLoaded:true,
    description:"Please remove this item from Incoming Inspection, as we have already completed inspections on three lots. Thank you!"};
  const columns=[{title:"Purchasing",type:"MULTI_CONTACT_LIST",contactOptions:[{email,name:"Buyer"}],restricted:true}];
  const at="2026-12-26T12:00:00.000Z";
  const meta={lastSyncAt:at,commentsSyncAt:at,attachmentsSyncAt:at,workflowSnapshotComplete:true,sheet:{columns},
    "jarvisChecklist/v1/45":{number:row.ecnNumber,assignments:{purchasing:{owner:email}},manual:{},facts:{},added:[]}};
  const store={getMeta:k=>meta[k],row:id=>id===row.id ? structuredClone(row) : null,readRows:()=>[row],addEvent(){}};
  const posts=[];
  const reader={readActionContext:async()=>({row:structuredClone(row),columns})};
  const writer={async postComment(value,save,preflight){
    await preflight();
    posts.push(value);
    return {discussionId:"31",commentId:"32"};
  }};
  const comments=createCommentService({filename:":memory:",sheetId:config.sheetId,store,writer,refresh(){}});
  const server=createPanelServer({config,store,comments,reader,monitor:{status:()=>({})}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{server.close();await comments.close();});
  const origin="http://127.0.0.1:"+server.address().port;
  const post=(method,body={},overrides={})=>fetch(origin+"/api/rows/45/review-requests/purchasing/"+method,
    {method:"POST",headers:{origin,"X-ECN-UI":"1","Content-Type":"application/json",...overrides},body:JSON.stringify(body)});
  return {row,posts,origin,post};
}

test("only a trusted, explicitly confirmed, current ECN review can reach the Smartsheet writer",async t=>{
  const {row,posts,origin,post}=await fixture(t);
  assert.equal((await fetch(origin+"/work-review.js")).status,200);
  assert.equal((await post("prepare",{},{origin:"https://other.test"})).status,403);
  assert.equal((await post("prepare",{},{"X-ECN-UI":"0"})).status,403);
  assert.equal((await post("prepare",{},{"Content-Type":"text/plain"})).status,415);
  assert.equal((await post("prepare",{action:"planning"})).status,400);
  assert.equal((await post("confirm",{text:"x".repeat(50000)})).status,413);
  const preview=await (await post("prepare")).json();
  assert.equal(preview.blocked,"",JSON.stringify(preview));
  assert.equal(preview.email,email);
  assert.equal(preview.stepStatus,"required");
  const input={email,text:preview.text,basis:preview.basis};
  assert.equal((await post("confirm",input)).status,400);
  input.confirmed=true;
  row.status="ON HOLD";
  assert.equal((await post("confirm",input)).status,409);
  row.status="Approved";
  assert.equal(posts.length,0);
  const receipt=await (await post("confirm",input)).json();
  assert.equal(receipt.status,"sent",JSON.stringify(receipt));
  assert.equal(posts[0].rowId,"45");
  assert.equal(posts[0].text,input.text);
  assert.equal((await post("confirm",input)).status,409);
  assert.equal((await (await post("prepare")).json()).status,"sent");
  const card=await (await fetch(origin+"/api/rows/45")).json();
  assert.deepEqual(card.reviewStatuses,{purchasing:"sent"});
  assert.equal(posts.length,1);
});
