import test from "node:test";
import assert from "node:assert/strict";
import { analyzeConversations,conversationActions } from "../src/communication/conversations.js";
import { withLanguage } from "../src/i18n.js";

const now="2026-12-18T17:00:00Z", buyer="tanya@example.org", coordinator="coord@example.org";
const when=i=>"2026-12-17T10:0"+i+":00-05:00";
const message=(id,text,author=buyer,fields={})=>({id:String(id),discussionId:"31",text,author:{email:author},createdAt:when(id),...fields});
const ask=(text="@Tanya@example.org Please review open purchase orders.",fields={})=>message(1,text,coordinator,fields);
const row=(comments,extras={})=>({id:"12",createdAt:"2026-12-15T08:00:00Z",ecnNumber:"20261215-02",
  discussions:[{id:"31",parentType:"ROW",parentId:"12",comments}],...extras});
const analyze=(comments,options)=>analyzeConversations(row(comments),{now,ownEmail:coordinator,...options});
const response=(text,request)=>analyze([ask(request),message(2,text)])[0];

test("purchasing reply in the same normalized thread uses recipient, chronology, stable ids and redacted evidence",()=>{
  const comments=[message(2,"@coord@example.org No open orders. We are good to proceed.","TANYA@EXAMPLE.ORG"),
    ask("@Tanya@example.org Please review open purchase orders. https://example.org/private")];
  const snapshot=structuredClone(comments);
  const [result]=withLanguage("en",()=>analyze(comments));
  assert.deepEqual(result,{action:"purchasing",state:"completed",recipient:buyer,author:buyer,sourceId:"1",replyId:"2",discussionId:"31",
    request:"Please review open purchase orders.",reply:"No open orders. We are good to proceed.",
    since:"2026-12-17T15:01:00.000Z",at:"2026-12-17T15:02:00.000Z",reason:"The recipient confirmed this step in the same thread."});
  assert.deepEqual(comments,snapshot);
  assert.match(withLanguage("ru",()=>analyze(comments))[0].reason,/Адресат/);
});

test("a short, unambiguous result belongs to the requested review, including Russian dispatches",()=>{
  for (const [request,answer,action] of [
    ["Sent to @tanya@example.org for Planning review.","Reviewed, no impact.","planning"],
    ["Отправлено @tanya@example.org на проверку в отдел закупок.","Проверила, замечаний нет.","purchasing"],
    ["@tanya@example.org Проверьте открытые заказы на закупку.","Нет открытых заказов. Можно продолжать.","purchasing"],
    ["Hi @tanya@example.org, could you please review pricing?","Pricing review complete.","pricing"],
    ["@tanya@example.org Can you review open work orders?","No open work orders.","planning"],
  ]) {
    const item=response(answer,request);
    assert.equal(item?.action,action,request);
    assert.equal(item.state,"completed",answer);
  }
  const assigned=[ask("Sent for Planning review."),message(2,"Reviewed, no issues.")];
  assert.deepEqual(analyze(assigned),[]);
  assert.equal(analyze(assigned,{assignedOwners:{planning:buyer}})[0].state,"completed");
  assert.deepEqual(analyze([ask("Sent to Kim for Planning review."),message(2,"Reviewed.")],{assignedOwners:{planning:buyer}}),[]);
  assert.equal(analyze([ask(),message(2,"Reviewed.")],{assignedOwners:{purchasing:"else@example.org"}})[0].state,"unclear");
});

test("implementation needs confirmation of the specific work, not an approval or a generic review",()=>{
  for (const [request,answer,action] of [
    ["Please update SAP.","SAP updated.","sap"],
    ["Please send the customer notification.","Customer notified.","customerNotification"],
    ["Please update the drawings.","Drawings updated.","drawings"],
    ["Please run cost roll.","Cost roll complete.","costRoll"],
    ["Please update packaging spec.","Packaging spec updated.","packagingSpec"]
  ]) {
    const full="@tanya@example.org "+request;
    const result=response(answer,full);
    assert.equal(result?.action,action,request);
    assert.equal(result.state,"completed",answer);
    for (const text of ["Approved.","Reviewed, no impact.","Done.","ECN completed."])
      assert.notEqual(response(text,full).state,"completed",text);
  }
  assert.equal(response("Drawings archived.","@tanya@example.org Please update the drawings.").state,"unclear");
  assert.equal(response("Customer notified.","@tanya@example.org Please review the customer notification draft.").state,"unclear");
  assert.equal(response("Reviewed, no impact.","@tanya@example.org Please update purchase orders.").state,"unclear");
});

test("purchase orders and work orders remain separate even in one discussion with the same reviewer",()=>{
  const requests=[ask(),message(2,"@tanya@example.org Please review open work orders.",coordinator)];
  for (const [reply,expected] of [
    ["No open purchase orders.",["completed","open"]],["No open POs.",["completed","open"]],
    ["No open work orders.",["open","completed"]],["No open production orders.",["open","completed"]],
    ["No open orders.",["unclear","unclear"]],["Reviewed, no impact.",["unclear","unclear"]]
  ]) assert.deepEqual(analyze([...requests,message(3,reply)]).map(r=>r.state),expected,reply);
});

test("blockers, plans, unclear and unrelated replies are not completion",()=>{
  for (const [answer,state] of [
    ["On hold, awaiting supplier confirmation.","blocked"],["Reviewed, but we cannot proceed.","blocked"],
    ["There are 2 open POs.","blocked"],["I have an open purchase order.","blocked"],
    ["Пока не можем продолжить, ждем ответа.","blocked"],["I will review tomorrow.","pending"],
    ["Проверю завтра.","pending"],["Not reviewed yet.","pending"],["Reviewed, but SAP is pending.","open"],
    ["Reviewed, no impact?","unclear"],["No open orders if this is approved.","unclear"],
    ["Reviewed, no impact. However, we have a problem.","unclear"],["Thanks!","unclear"],["Approved","unclear"],
    ["Pricing review completed.","open"],["Reviewed 20261214-99.","open"],["No open orders. ECN 20261214-99","open"],
    ["From: old@example.org\nReviewed, no impact.","open"]
  ]) assert.equal(response(answer)?.state,state,answer);
  assert.equal(response("No open orders.","@tanya@example.org Please review pricing.").state,"unclear");
  assert.equal(response("@someone@example.org Reviewed, no impact.").state,"unclear");
});

test("comments outside the request's row, thread, identity or time window cannot settle it",()=>{
  const reply=message(2,"Reviewed.");
  const base=row([ask()]);
  for (const c of [
    {...reply,discussionId:"32"}, {...reply,createdAt:when(0)}, {...reply,createdAt:null}, {...reply,createdAt:"2026-02-30T11:00:00Z"},
    {...reply,modifiedAt:"2026-12-19T00:00:00Z"}, {...reply,author:{name:"Tanya"}}, {...reply,author:{email:"other@example.org"}},
    {...reply,id:""}
  ]) assert.equal(analyze([ask(),c])[0].state,"open");
  assert.equal(analyzeConversations({...base,discussions:[...base.discussions,{id:"32",comments:[{...reply,discussionId:"32"}]}]},{now})[0].state,"open");
  for (const thread of [{parentId:"99"},{parentType:"SHEET"},{id:""}])
    assert.deepEqual(analyzeConversations({...base,discussions:[{...base.discussions[0],...thread}]},{now}),[]);
  assert.deepEqual(analyze([ask(),{...reply,id:"1"}]),[]);
  assert.deepEqual(analyze([ask("Please review purchasing."),reply]),[]);
  assert.deepEqual(analyze([ask("@tanya@example.org Please approve ECN 20261215-02."),reply]),[]);
  assert.deepEqual(analyze([ask("@tanya@example.org Please review purchasing for 20261214-99."),reply]),[]);
  assert.deepEqual(analyze([ask(),reply],{ownEmail:buyer}),[]);
});

test("revisions and explicit reopenings supersede old confirmations",()=>{
  assert.equal(analyze([ask(undefined,{modifiedAt:when(3)}),message(2,"Reviewed.")])[0].state,"unclear");
  assert.equal(analyze([ask(),message(2,"Reviewed.",buyer,{createdAt:when(1)})])[0].state,"unclear");
  assert.equal(analyze([ask(),message(2,"Reviewed.",buyer,{modifiedAt:when(4)}),message(3,"No open orders.")])[0].state,"unclear");
  assert.equal(analyze([ask(),message(2,"Reviewed.",buyer,{modifiedAt:when(3)})])[0].at,"2026-12-17T15:03:00.000Z");
  assert.equal(analyze([ask(),message(2,"Waiting for input."),message(3,"No open orders.")])[0].state,"completed");
  assert.equal(analyze([ask(),message(2,"Reviewed."),message(3,"Correction, please disregard my previous reply.")])[0].state,"unclear");
  assert.equal(analyze([ask(),message(2,"Reviewed."),message(3,"Please reopen purchasing review.",coordinator)])[0].state,"unclear");
  const reopened=analyze([ask(),message(2,"Reviewed."),message(3,"@tanya@example.org Please repeat purchasing review.",coordinator)]);
  assert.equal(reopened.length,1);
  assert.equal(reopened[0].sourceId,"3");
  assert.equal(reopened[0].state,"open");
});

test("combined requests, ambiguous recipients and concurrent tasks cannot share a generic confirmation",()=>{
  assert.deepEqual(conversationActions("@planning@example.org Please review pricing."),["pricing"]);
  for (const request of ["@tanya@example.org @kim@example.org Please review pricing.",
    "@tanya@example.org Please review planning and purchasing.","@tanya@example.org Please provide a Purchasing/Planning review."]) {
    const items=analyze([ask(request),message(2,"Reviewed.")]);
    assert.ok(items.length && items.every(r=>r.state==="unclear" && !r.recipient));
  }
  const requests=[ask(),message(2,"@tanya@example.org Please review pricing.",coordinator)];
  assert.deepEqual(analyze([...requests,message(3,"Reviewed.")]).map(r=>r.state),["unclear","unclear"]);
  assert.deepEqual(analyze([...requests,message(3,"Pricing review completed.")]).map(r=>r.state),["open","completed"]);
});
