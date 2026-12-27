import assert from "node:assert/strict";
import test from "node:test";
import {checkAction} from "../src/ai/action-proof.js";
import {guidanceFor} from "../src/guidance/service.js";
import {openStore} from "../src/store.js";
import {normalizedSheet,SHEET_ID} from "./fixtures.js";

const fact="Change the supplier after existing stock is depleted.";
const clause="For supplier changes, request Purchasing Review.";
function assess(overrides={},options={}) {
  const kind=options.kind || "field";
  const factId=kind+":11",ruleId="kb:44";
  const refs=new Map([[factId,{id:factId,kind,label:"ECN",text:fact}],
    [ruleId,{id:ruleId,kind:options.policy || "handbook",label:"KB",text:options.rule ?? clause}]]);
  const action={id:"purchasing",text:"suggestion",status:"required",factId,ruleId,sources:[factId,ruleId],
    factQuote:fact,ruleQuote:options.rule ?? clause,...overrides};
  return checkAction(action,refs,options.observed,options.unread);
}

test("a supported review needs its own rule and a verbatim ECN fact, including when replaying older responses",()=>{
  assert.equal(assess().aiEvidence.rule,clause);
  assert.equal(assess({},{kind:"comment"}).status,"required");
  for (const result of [
    assess({id:"planning"}),assess({ruleQuote:"Invented instruction"}),assess({factQuote:"Made up"}),
    assess({factQuote:undefined,ruleQuote:undefined}),assess({status:"notRequired"}),
    assess({},{policy:"precedent"}),assess({},{kind:"attachment_metadata"}),
    assess({},{rule:"For CleanPack changes, request Purchasing Review."}),
    assess({},{rule:"Purchasing / Planning Review required."}),
    assess({ruleQuote:"Purchasing Review"},{rule:"Pre-Approval: Purchasing Review"}),
    assess({ruleQuote:"Purchasing Review"},{rule:"Purchasing Review is not required."}),
    assess({},{rule:"Send for Purchasing Review if applicable."}),
  ]) {
    assert.equal(result.status,"check");
    assert.ok(result.aiEvidence.warning);
    assert.doesNotMatch(result.text,/suggestion/);
  }
  assert.equal(assess({status:"notRequired"},{rule:"Purchasing Review is not required."}).status,"notRequired");
});

test("file references require the same readable observation, never a filename or an incomplete attachment",()=>{
  const observed=[{id:"file:11",readable:true,text:fact}];
  const options={kind:"file",observed};
  assert.equal(assess({},options).aiEvidence.file,true);
  assert.equal(assess({},{...options,unread:[{id:"file:11"}]}).status,"check");
  assert.equal(assess({},{...options,observed:[]}).status,"check");
  assert.equal(assess({},{...options,observed:[{...observed[0],readable:false}]}).status,"check");
  assert.equal(assess({},{...options,observed:[{...observed[0],id:"file:12"}]}).status,"check");
});

test("a drafting instruction does not grant sign-off or establish delivery",()=>{
  const letter={rule:"Prepare a customer notification letter."};
  assert.equal(assess({id:"customerNotificationDraft"},letter).status,"required");
  assert.equal(assess({id:"customerNotificationApproval"},letter).status,"check");
  assert.equal(assess({id:"customerNotification"},letter).status,"check");
  const pgs={rule:"Update the packaging specification."};
  assert.equal(assess({id:"packagingSpec"},pgs).status,"required");
  assert.equal(assess({id:"spec"},pgs).status,"check");
  assert.equal(assess({id:"packagingSpecApproval"},pgs).status,"check");
  const drawing={rule:"Approve the updated drawing."};
  assert.equal(assess({id:"drawingApproval"},drawing).status,"required");
});

test("an explicit mandatory Purchasing rule rejects a waiver even through the decision endpoint",async t=>{
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  t.after(()=>store.close());
  const sheet=normalizedSheet(),row=sheet.rows[0];
  Object.assign(sheet,{commentsLoaded:true,attachmentsLoaded:true});
  Object.assign(row,{status:"Approved",ecnType:"Change",description:"Remove Incoming Inspection after three accepted lots."});
  store.saveSheet(sheet,store.beginRun());
  const get=input=>guidanceFor(row.id,{store,config:{sheetId:SHEET_ID,jarvisEnabled:true}},input);
  const {executionPlan:plan}=await get();
  assert.equal(plan.stages.flatMap(s=>s.items).find(i=>i.id==="purchasing").waiverBlocked,true);
  assert.ok(!plan.questions.some(q=>q.id==="purchasingReview"));
  await assert.rejects(get({action:"purchasing",version:plan.version,decision:"waive",reason:"skip"}),{status:400});
  assert.equal((await get()).executionPlan.version,plan.version);
});
