import test from "node:test";
import assert from "node:assert/strict";
import { createCommentService, CommentRequestError } from "../src/comment-service.js";
import { createReviewRequests } from "../src/review-request.js";
import { actionEvidence } from "../src/guidance/actions.js";
import { trackImplementation } from "../src/implementation/tracking.js";
import { analyzeConversations } from "../src/communication/conversations.js";
import { SmartsheetError } from "../src/smartsheet.js";
import { withLanguage } from "../src/i18n.js";

const owner="owner@example.test", recipient="review@example.test", alternate="other@example.test";
const rowId="4242", sync="2026-12-21T13:00:00Z";
const error=status=>e=>e instanceof CommentRequestError && e.status===status;
const thread=text=>({id:"12",comments:[{id:"13",text,author:{email:owner},createdAt:sync}]});
const confirmed=(preview,overrides={})=>({rowId,action:preview.action,basis:preview.basis,
  confirmed:true,email:preview.email,text:preview.text,...overrides});

// Exercise the actual idempotency ledger and queue, only fake the Smartsheet reads and writes.
function setup(t) {
  const config={token:"fixture",sheetId:"100",followupEmail:owner};
  const row={id:rowId,ecnNumber:"20261221-01",itemNumber:"9143954003",site:"0071",status:"Approved",
    createdAt:"2026-12-21T11:00:00Z",description:"Purchasing Review required. Planning Review required.",
    fields:[],attachments:[],discussions:[],approvals:[],commentsLoaded:true,attachmentsLoaded:true};
  const meta={lastSyncAt:sync,commentsSyncAt:sync,attachmentsSyncAt:sync,workflowSnapshotComplete:true};
  const store={row:id=>id===rowId ? row : null,getMeta:key=>meta[key],addEvent(){}};
  const steps=["purchasing","planning"].map(id=>({id,status:"required"}));
  const context={row,contacts:[{email:recipient,suggested:true},{email:alternate}],restricted:true,
    plan:{version:"v1",workflow:{canRequestReview:true},stages:[{items:steps}]}};
  const posts=[],verified=[],reads=[];
  const state={};
  const reader={async readActionContext(id) {
    reads.push(id);
    const live={row:structuredClone(row),columns:structuredClone(context.contacts)};
    await state.preflight?.(live);
    return live;
  }};
  const writer={
    async postComment(input,checkpoint,preflight) {
      await preflight();
      posts.push(input);
      const receipt={discussionId:"12",commentId:"13"};
      if (state.noReceipt) throw new Error("transport closed");
      await checkpoint(receipt);
      if (state.uncertain) throw new SmartsheetError("write_uncertain","fixture");
      return receipt;
    },
    async verifyComment(operation) {
      verified.push(operation.id);
      return {discussionId:operation.discussionId,commentId:operation.commentId};
    },
  };
  const comments=createCommentService({filename:":memory:",sheetId:config.sheetId,store,writer,refresh(){}});
  t.after(()=>comments.close());
  const service=createReviewRequests({config,comments,reader,store,monitor:{status:()=>({error:state.error})},
    getContext:async(id,action,live)=>id===row.id ? {...context,contacts:live?.columns ?? context.contacts} : null});
  return {config,row,meta,context,steps,posts,verified,reads,state,service};
}

for (const action of ["purchasing","planning"]) test(action+" request is editable, trackable and sent once",async t=>{
  const {service,row,posts,reads}=setup(t);
  const preview=await service.prepare(rowId,action);
  assert.equal(preview.email,recipient);
  assert.equal(preview.stepStatus,"required");
  assert.equal(preview.needsConfirmation,false);
  assert.equal(preview.blocked,"");
  assert.match(preview.text,/material 9143954003, site 0071/);
  const text=preview.text.replace(recipient,alternate).replace("Thank you!","Thanks for your help!");
  const request=confirmed(preview,{email:alternate,text});
  await assert.rejects(service.confirm({...request,confirmed:false}),error(400));
  assert.equal(posts.length,0);
  assert.equal(reads.length,0);
  const receipt=await service.confirm(request);
  assert.equal(receipt.status,"sent",receipt.error);
  assert.equal(posts[0].text,text);
  assert.equal(posts[0].discussionId,null);
  assert.deepEqual(reads,[rowId]);
  await assert.rejects(service.confirm(request),error(409));
  assert.equal((await service.prepare(rowId,action)).status,"sent");
  assert.equal(posts.length,1);

  const now=Date.parse("2026-12-24T16:00:00Z");
  row.discussions=[thread(text)];
  const signal=actionEvidence(row).find(s=>s.action===action);
  const tracked=trackImplementation(row,{...signal,evidence:signal.evidence.map(e=>({...e,action}))},
    {now,ownEmail:owner,timeZone:"UTC"});
  assert.equal(tracked.sent,true);
  assert.equal(tracked.email,alternate);
  assert.equal(tracked.days,3);
  assert.equal(tracked.level,1);
  const conversations=()=>analyzeConversations(row,{now,ownEmail:owner});
  assert.equal(conversations()[0]?.state,"open");
  row.discussions[0].comments.push({id:"14",author:{email:alternate},createdAt:"2026-12-24T15:00:00Z",text:"Reviewed. No impact."});
  assert.equal(conversations()[0]?.state,"completed");
  assert.equal((await service.prepare(rowId,action==="planning" ? "purchasing" : "planning")).blocked,"");
});

test("probable and unconfirmed steps require separate confirmation of need",async t=>{
  const {service,steps,posts}=setup(t);
  for (const [index,status] of ["check","likely"].entries()) {
    steps[index].status=status;
    const preview=await service.prepare(rowId,steps[index].id);
    assert.equal(preview.needsConfirmation,true);
    assert.equal(preview.stepStatus,status);
    await assert.rejects(service.confirm(confirmed(preview)),error(400));
    await assert.rejects(service.confirm(confirmed(preview,{needConfirmed:"true"})),error(400));
    assert.equal(posts.length,index);
    assert.equal((await service.confirm(confirmed(preview,{needConfirmed:true}))).status,"sent");
  }
});

test("a single unsuggested contact is not assigned automatically, freeform email only if unrestricted",async t=>{
  const {service,context}=setup(t);
  context.contacts=[{email:alternate},{email:owner,suggested:true}];
  const preview=await service.prepare(rowId,"purchasing");
  assert.equal(preview.email,"");
  assert.match(preview.text,/@recipient,/);
  assert.deepEqual(preview.contacts.map(c=>c.email),[alternate]);
  const request=p=>confirmed(p,{email:recipient,text:p.text.replace("@recipient","@"+recipient)});
  await assert.rejects(service.confirm(request(preview)),error(400));
  context.contacts=[];
  assert.ok((await service.prepare(rowId,"purchasing")).blocked);
  context.restricted=false;
  assert.equal((await service.confirm(request(await service.prepare(rowId,"purchasing")))).status,"sent");
});

test("invalid targets, multiple recipients, wrong ECN and ambiguous requests cannot reach the writer",async t=>{
  const {service,reads,posts,context}=setup(t);
  context.restricted=false;
  await assert.rejects(service.prepare(rowId,"constructor"),error(400));
  await assert.rejects(service.prepare(rowId,"pricing"),error(400));
  await assert.rejects(service.prepare("0","purchasing"),error(400));
  await assert.rejects(service.prepare("123","purchasing"),error(404));
  const p=await service.prepare(rowId,"purchasing");
  for (const bad of [{email:alternate},{email:"not-an-address"},{email:owner,text:p.text.replace(recipient,owner)},
    {text:p.text.replace(p.number,"20261111-01")},{text:p.text+" See ECN 20261111-01."},
    {text:p.text.replace("Purchasing","Planning")},{text:p.text.replace("Purchasing","Planning and Purchasing")},
    {text:p.text+" @"+alternate},{text:p.text.replace("@","")},{text:"Please review."}]) {
    await assert.rejects(service.confirm(confirmed(p,bad)),error(400));
  }
  assert.deepEqual([reads.length,posts.length],[0,0]);
});

test("approval, workflow, sync and evidence gates apply before reserving a dispatch",async t=>{
  const {service,meta,steps,context,state,config,row,reads}=setup(t);
  const p=await service.prepare(rowId,"purchasing");
  for (const [object,key,value] of [[config,"token",""],[context.plan.workflow,"canRequestReview",false],
    [meta,"paused",true],[state,"error","offline"],[meta,"workflowSnapshotComplete",false],
    [meta,"commentsSyncAt","old"],[meta,"attachmentsSyncAt","old"],[row,"commentsLoaded",false],
    [row,"attachmentsLoaded",false],[steps[0],"waitingFor",["preApproval"]],[steps[0],"missing",true],
    [steps[0],"recheck",true],[steps[0],"conflict",true],
    ...["pending","completed","blocked","notRequired","conflict","unknown"].map(s=>[steps[0],"status",s])]) {
    const saved=object[key];
    object[key]=value;
    assert.ok((await service.prepare(rowId,"purchasing")).blocked,key+" "+value);
    await assert.rejects(service.confirm(confirmed(p)),error(409));
    object[key]=saved;
  }
  context.plan.version="v2";
  await assert.rejects(service.confirm(confirmed(p)),error(409));
  assert.equal(reads.length,0);
});

test("already requested, assigned, waived, completed and combined checks do not generate another request",async t=>{
  const {row,service}=setup(t);
  const p=await service.prepare(rowId,"purchasing");
  for (const patch of [
    {discussions:[thread(p.text)]},
    {notes:["12/21/26 - Sent to the team for Purchasing review."]},
    {description:"Purchasing Review not required."},
    {fields:[{title:"Purchasing",value:recipient}]},
    {fields:[{title:"Purchasing has reviewed",value:"true"}]},
    {fields:[{title:"Purchasing/Planning has Reviewed",value:"true"}]},
  ]) {
    const saved=structuredClone(row);
    Object.assign(row,patch);
    const result=await withLanguage("en",()=>service.prepare(rowId,"purchasing"));
    assert.match(result.blocked,/existing|combined/i,JSON.stringify(patch));
    Object.assign(row,saved);
    delete row.notes;
  }
});

test("preflight rejects changed live evidence, plan or recipients, allowing a fresh attempt only after definite rejection",async t=>{
  const {service,state,context,posts}=setup(t);
  const original=await service.prepare(rowId,"purchasing");
  const ids=new Set();
  for (const mutation of [
    live=>live.row.status="On Hold",
    live=>live.row.discussions=[thread(original.text)],
    live=>live.row.attachments=[{id:"1",name:"new.pdf"}],
    live=>live.row.fields=[{title:"Purchasing has reviewed",value:"true"}],
    live=>live.columns.shift(),
    ()=>context.plan.version="new-version",
    ()=>{throw new Error("network unavailable");},
  ]) {
    state.preflight=mutation;
    const p=await service.prepare(rowId,"purchasing");
    assert.equal(ids.has(p.operationId),false);
    ids.add(p.operationId);
    const receipt=await service.confirm(confirmed(p));
    assert.equal(receipt.status,"rejected");
    await assert.rejects(service.confirm(confirmed(p)),error(409));
  }
  assert.equal(posts.length,0);
  delete state.preflight;
  assert.equal((await service.confirm(confirmed(await service.prepare(rowId,"purchasing")))).status,"sent");
});

test("concurrent confirmation with another recipient cannot create two discussions",async t=>{
  const {service,state,posts}=setup(t);
  const p=await service.prepare(rowId,"planning");
  const started=Promise.withResolvers(),resume=Promise.withResolvers();
  state.preflight=async()=>{started.resolve();await resume.promise;};
  const first=service.confirm(confirmed(p));
  await started.promise;
  try {
    assert.equal((await service.prepare(rowId,"planning")).status,"pending");
    await assert.rejects(service.confirm(confirmed(p,{email:alternate,text:p.text.replace(recipient,alternate)})),error(409));
  } finally {resume.resolve();}
  assert.equal((await first).status,"sent");
  assert.equal(posts.length,1);
});

test("uncertain receipt is resolved by verification only, scoped to the same row and department",async t=>{
  const {service,state,posts,verified}=setup(t);
  state.uncertain=true;
  const p=await service.prepare(rowId,"planning");
  const receipt=await service.confirm(confirmed(p));
  assert.equal(receipt.status,"uncertain");
  const pending=await service.prepare(rowId,"planning");
  assert.ok(pending.canVerify);
  await assert.rejects(service.confirm(confirmed(pending)),error(409));
  await assert.rejects(service.verify({...p,action:"purchasing"}),error(404));
  await assert.rejects(service.verify({...p,rowId:"123"}),error(404));
  assert.equal((await service.verify(p)).status,"sent");
  assert.deepEqual(verified,[receipt.id]);
  state.noReceipt=true;
  const other=await service.prepare(rowId,"purchasing");
  assert.equal((await service.confirm(confirmed(other))).status,"uncertain");
  const unknown=await service.prepare(rowId,"purchasing");
  assert.equal(unknown.canVerify,false);
  assert.ok(unknown.blocked);
  await assert.rejects(service.confirm(confirmed(unknown)),error(409));
  assert.equal(posts.length,2);
});
