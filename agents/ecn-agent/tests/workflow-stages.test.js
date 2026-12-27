import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { guidanceCard } from "../src/guidance/service.js";
import { workflowFor } from "../src/guidance/workflow.js";

const base={id:"101",ecnNumber:"20261223-05",ecnType:"Change",status:"Approved",
  description:"Please complete Planning and Purchasing Review.",
  approvals:[{department:"Quality",status:"Approved"}]};
const kb={version:"one",sections:[39,48,49].map(id=>({id:"kb:handbook:"+id}))};
const plan=(row={},language="en")=>withLanguage(language,()=>guidanceCard({...base,...row},{kb}).executionPlan);
const all=p=>p.stages.flatMap(s=>s.items);
const get=(p,id)=>all(p).find(i=>i.id===id);
const rounds=[
  ["Sent for Packaging Spec Approvals","packagingApproval","packagingSpecApproval","review"],
  ["Sent for Customer Notification Approval","notificationApproval","customerNotificationApproval","notification"],
  ["Customer Notification - To be sent","notificationDispatch","customerNotification","notification"],
  ["Customer Notification - Awaiting Response","notificationResponse","customerResponse","notification"],
  ["Customer Service - Awaiting Further Action","customerService","customerService","notification"],
];

test("specialist rounds show the active review or delivery check without certifying its outcome",()=>{
  for (const [status,stage,id,section] of rounds) {
    const p=plan({status});
    assert.equal(p.workflow.stage,stage,status);
    assert.equal(p.next.id,id,status);
    assert.equal(p.next.stage,section);
    assert.equal(p.workflow.canRequestReview,true);
    assert.equal(get(p,"preApproval").status,"completed");
    assert.equal(get(p,id).status,id==="customerNotification" ? "required" : "pending");
    assert.equal(p.impactAnalysis.find(i=>i.id===id).status,get(p,id).status);
    assert.equal(get(p,"verify").status,"blocked");
    assert.deepEqual(get(p,"planning").waitingFor,[]);
    assert.deepEqual(get(p,"purchasing").waitingFor,[]);
    assert.equal(all(p).length,new Set(all(p).map(i=>i.id)).size);
    assert.equal(plan({status},"ru").version,p.version);
  }
});

test("missing, declined or pending decisions never unlock dispatch in later rounds",()=>{
  for (const [status,,,section] of rounds) {
    for (const approvals of [[],[{status:"Declined"}],[{status:"Submitted"}],[{available:false}],
      [...base.approvals,{department:"Engineering",contacts:[{email:"owner@example.test"}]}]]) {
      const p=plan({status,approvals});
      assert.equal(p.workflow.canRequestReview,false,status);
      assert.notEqual(get(p,"preApproval").status,"completed");
      assert.equal(p.next.id,"statusReview");
      assert.equal(p.next.stage,section);
      assert.ok(get(p,"planning").waitingFor.includes("preApproval"));
      assert.equal(get(p,"statusReview").editable,false);
    }
  }
});

test("status-specific advice distinguishes intake, outstanding decisions, declines and unknown states",()=>{
  for (const [status,stage,advice] of [
    ["In Preparation","preparation",/preparing/],["Initial Review","initial",/route/],
    ["Sent for Approvals","approvals",/replies/],["Send for Pre-Approval","approvals",/replies/],
    ["Declined - Awaiting Further Action","declined",/declined/],["Other approval","unknown",/status/],
  ]) {
    const p=plan({status,approvals:[]});
    assert.equal(p.workflow.stage,stage);
    assert.equal(p.workflow.canRequestReview,false);
    assert.equal(p.next.id,"preApproval");
    assert.match(p.next.label,advice);
  }
  const stale=plan({status:"Sent for Approvals"});
  assert.match(stale.next.label,/transition/);
  assert.equal(stale.workflow.canRequestReview,false);
  for (const status of ["Approved","Approved – Awaiting Further Action"]) {
    const denied=plan({status,approvals:[{department:"Materials",status:"Rejected"}]});
    assert.equal(denied.workflow.canRequestReview,false);
    assert.match(denied.next.label,/declined/);
    assert.match(get(denied,"preApproval").reason,/Materials/);
    assert.equal(plan({status,approvals:[]}).workflow.canRequestReview,true);
  }
});

test("holds, incomplete snapshots, cancelled and closed cases never recommend a dispatch",()=>{
  const held=plan({status:"  ON   HOLD "},"ru");
  assert.equal(held.next.id,"hold");
  assert.equal(held.workflow.canRequestReview,false);
  assert.match(held.next.label,/пауз/);
  assert.ok(get(held,"purchasing").waitingFor.includes("hold"));
  for (const status of ["Deleted/Canceled","Deleted / Cancelled","Complete and Closed","Closed","Declined"]) {
    const p=plan({status});
    assert.equal(p.next,null);
    assert.equal(p.workflow.canRequestReview,false);
    assert.equal(p.editable,false);
  }
  for (const row of [{commentsLoaded:false},{attachmentsLoaded:false}]) {
    const p=plan(row);
    assert.equal(p.next.id,"refresh");
    assert.equal(p.workflow.canRequestReview,false);
    assert.ok(get(p,"planning").waitingFor.includes("refresh"));
  }
  assert.equal(workflowFor({...base,ecnNumber:" "}).canRequestReview,false);
  assert.equal(workflowFor(base,{commentsAvailable:false}).canRequestReview,false);
});

test("review branches are parallel, document chains and final verification keep their own prerequisites",()=>{
  const row={description:base.description+" Update the packaging specification and notify the customer."};
  const p=plan(row);
  assert.ok(["planning","purchasing"].includes(p.next.id));
  for (const action of ["planning","purchasing"]) {
    assert.deepEqual(get(p,action).waitingFor,[]);
    assert.deepEqual(get(p,action).dependsOn,["preApproval"]);
    assert.deepEqual(p.workflow.dependencies[action],get(p,action).dependsOn);
    assert.ok(get(p,"verify").waitingFor.includes(action));
  }
  assert.deepEqual(get(p,"packagingSpecApproval").waitingFor,["packagingSpec"]);
  assert.deepEqual(get(p,"packagingSpecRelease").waitingFor,["packagingSpec","packagingSpecApproval"]);
  assert.deepEqual(get(p,"customerNotification").waitingFor,["customerNotificationDraft","customerNotificationApproval"]);
  assert.deepEqual(get(p,"close").waitingFor,["verify"]);
  const pending=plan({...row,status:rounds[0][0]});
  assert.equal(pending.next.id,"packagingSpecApproval");
  assert.equal(get(pending,"packagingSpec").status,"required");
  assert.ok(get(pending,"packagingSpecRelease").waitingFor.includes("packagingSpecApproval"));
  const signatures=plan({...row,status:rounds[1][0]});
  assert.equal(signatures.next.id,"customerNotificationApproval");
  assert.ok(get(signatures,"customerNotification").waitingFor.includes("customerNotificationApproval"));
});

test("explicit customer consent blocks implementation while allowing parallel reviews",()=>{
  for (const row of [{description:"Update SAP after customer approval."},
    {description:"Update SAP.",implementation:"After Customer Approval"}]) {
    const p=plan({...row,description:row.description+" "+base.description});
    assert.equal(p.next.id,"customerSignoff");
    assert.ok(get(p,"sap").waitingFor.includes("customerSignoff"));
    assert.deepEqual(get(p,"planning").waitingFor,[]);
  }
  const conditional=plan({description:"If customer approval is needed, update SAP."});
  assert.ok(!get(conditional,"sap").waitingFor.includes("customerSignoff"));
});

test("a stale status never reopens a completed customer notification or document signature",()=>{
  const evidence={notes:["Packaging spec approvals completed. Customer notification sent."],
    fields:[{title:"Marketing - Customer Notification Approval",value:"Approved"},
      {title:"VP Quality - Customer Notification Approval",value:"Approved"}]};
  for (const [status,,id] of rounds.slice(0,3)) {
    const p=plan({status,...evidence});
    assert.equal(p.next.id,"statusReview");
    assert.equal(get(p,id).status,"completed");
    assert.equal(get(p,"verify").status,"blocked");
  }
});

test("a declined document signature blocks dispatch without undoing Pre-Approval",()=>{
  for (const [status,title] of [["Approved","Engineering - Packaging Spec Approvals"],
    [rounds[1][0],"VP Quality - Customer Notification Approval"]]) {
    const p=plan({status,fields:[{title,value:"Declined"}]});
    assert.equal(p.next.id,"statusReview");
    assert.match(p.next.label,/declined signature/);
    assert.equal(p.workflow.preApproval,"completed");
    assert.equal(p.workflow.canRequestReview,false);
    assert.ok(get(p,"planning").waitingFor.includes("statusReview"));
    assert.ok(get(p,"purchasing").waitingFor.includes("statusReview"));
  }
});

test("posted requests, promises, blocked replies and completed reviews share the same plan and card state",()=>{
  const ownEmail="owner@example.test",recipient="reviewer@example.test";
  function read(department,reply,author=recipient,conversationEnabled=true) {
    const comments=[{id:"2",author:{email:ownEmail},createdAt:"2026-01-01T12:00:00Z",
      text:"Hi @"+recipient+", please complete the "+department+" Review for ECN "+base.ecnNumber+". Thank you!"}];
    if (reply) comments.push({id:"3",author:{email:author},createdAt:"2026-01-02T12:00:00Z",text:reply});
    const row={...base,discussions:[{id:"1",comments}]};
    const conversationOptions={conversationEnabled,ownEmail,now:Date.parse("2026-01-03T12:00:00Z")};
    const card=withLanguage("en",()=>guidanceCard(row,{kb,conversationOptions}));
    const action=department.toLowerCase(),step=get(card.executionPlan,action);
    assert.equal(card.actions.find(i=>i.id===action).status,step.status);
    assert.equal(get(card.executionPlan,action==="planning" ? "purchasing" : "planning").status,"required");
    return step;
  }
  for (const department of ["Purchasing","Planning"]) {
    assert.equal(read(department).status,"pending");
    assert.equal(read(department,null,recipient,false).status,"pending");
    assert.equal(read(department,"I will review tomorrow.").status,"pending");
    const blocked=read(department,"We cannot proceed.");
    assert.equal(blocked.status,"check");
    assert.equal(blocked.conflict,true);
    assert.equal(read(department,"OK").status,"check");
    const clear=department==="Purchasing" ? "No open POs." : "No open orders.";
    assert.equal(read(department,clear).status,"completed");
    assert.equal(read(department,clear,"other@example.test").status,"pending");
    assert.equal(read(department,clear,recipient,false).status,"pending");
  }
});
