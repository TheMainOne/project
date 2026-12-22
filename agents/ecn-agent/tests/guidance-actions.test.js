import test from "node:test";
import assert from "node:assert/strict";
import { actionEvidence,actionLabels } from "../src/guidance/actions.js";

function analyze(row) {
  const found=actionEvidence(row);
  assert.equal(new Set(found.map(e=>e.action)).size,found.length);
  for (const e of found) {
    assert.ok(actionLabels[e.action]?.every(Boolean));
    assert.ok(e.evidence.length);
  }
  return Object.fromEntries(found.map(e=>[e.action,e]));
}
function states(text) {
  const row=typeof text==="string" ? {notes:[text]} : text;
  return Object.fromEntries(Object.entries(analyze(row)).map(([key,a])=>[key,a.state]));
}

test("review assignees, review checkboxes and pre-approval are separate signals",()=>{
  const facts=analyze({fields:[
    {title:"Planning",value:"example@company.test"},
    {title:"Planning has Reviewed",value:false},
    {title:"Pricing Contact approval",value:"Approved"},
    {title:"Purchasing has reviewed",value:true},
    {title:"Purchasing/Planning",value:"Not assigned"},
  ]});
  assert.equal(facts.planning.state,"requested");
  assert.equal(facts.purchasing.state,"completed");
  assert.ok(!facts.pricing && !facts.purchasingPlanning);
  assert.doesNotMatch(JSON.stringify(facts),/company/);
  assert.deepEqual(states({decisions:[{stage:"Implementation Review",department:"Purchasing/Planning",decision:"Reviewed"}]}),
    {purchasingPlanning:"completed"});
});

test("an ambiguous review assignment stays combined and explicit separate reviews stay separate",()=>{
  for (const text of ["Sent to a reviewer for Purchasing/Planning review.","Sent for Planning or Purchasing review.",
    "Sent to a reviewer for purchasing planning review."])
    assert.deepEqual(states(text),{purchasingPlanning:"requested"});
  assert.deepEqual(states("Sent to Planning and Purchasing for review."),{planning:"requested",purchasing:"requested"});
  assert.deepEqual(states("Planning review complete, Purchasing review outstanding."),{planning:"completed",purchasing:"pending"});
  assert.deepEqual(states("Planning review needed. Purchasing review not required."),{planning:"requested",purchasing:"notRequired"});
  assert.deepEqual(states("Please review the purchasing info record. We are planning to review the pricing worksheet."),{});
});

test("archived and live signature fields do not establish release or customer delivery",()=>{
  const facts=analyze({decisions:[
    {stage:"Packaging Spec",department:"Engineering",decision:"Approved"},
    {stage:"Packaging Spec",department:"Production",decision:"Submitted"},
    {stage:"Customer Notification",department:"Marketing",decision:"Approved"},
    {stage:"Pre-Approval",department:"Quality",decision:"Approved"},
  ]});
  assert.equal(facts.packagingSpecApproval.state,"pending");
  assert.deepEqual(facts.packagingSpecApproval.departments,["Engineering","Production"]);
  assert.equal(facts.customerNotificationApproval.state,"pending");
  assert.deepEqual(Object.keys(facts).sort(),["customerNotificationApproval","packagingSpecApproval"]);
  assert.deepEqual(states({fields:[
    {title:"VP Quality - Customer Notification Approval",value:"Approved"},
    {title:"Marketing - Customer Notification Approval",value:"Approved"},
    {title:"Effective When",value:"After Customer Approval"},
  ]}),{customerNotificationApproval:"completed",customerSignoff:"requested"});
});

test("document change, internal sign-off, release and archive stay distinct",()=>{
  assert.deepEqual(states("Sent to @owner@example.test to create the drawing and packaging spec.").packagingSpec,"requested");
  assert.deepEqual(states("Update packaging specs and send for approval."),{packagingSpec:"requested",packagingSpecApproval:"requested"});
  assert.deepEqual(states("Send the updated packaging specification for approval."),{packagingSpecApproval:"requested"});
  assert.deepEqual(states("Packaging spec has been approved. Sent to @a@example.test to release the packaging spec."),
    {packagingSpecApproval:"completed",packagingSpecRelease:"requested"});
  assert.deepEqual(states("The packaging specification was updated and approved."),{packagingSpec:"completed",packagingSpecApproval:"completed"});
  assert.deepEqual(states("Packaging spec released. Archive the packaging spec."),{packagingSpecRelease:"completed",packagingSpecArchive:"requested"});
  assert.deepEqual(states("Revise the PGS."),{packagingSpec:"requested"});
  assert.deepEqual(states("Revise the specification. Specs signed."),{spec:"requested",specApproval:"completed"});
  assert.deepEqual(states("No update to the packaging spec required."),{packagingSpec:"notRequired"});
});

test("draft handoffs, internal campaigns, letters and approvals never imply external delivery",()=>{
  assert.deepEqual(states("Sent to @owner@example.test to provide the customer notification."),{customerNotificationDraft:"requested"});
  assert.deepEqual(states("The draft customer notification was sent to Alex for approval."),{customerNotificationApproval:"requested"});
  assert.deepEqual(states("The approved customer notification has been sent to Jay."),{customerNotificationApproval:"completed"});
  assert.deepEqual(states("The attached letter was emailed today via SFDC campaign to internal contacts, and will email on Friday to Fisher."),
    {customerNotification:"requested"});
  assert.deepEqual(states("The attached letter was emailed today via SFDC campaign to internal contacts."),{});
  assert.deepEqual(states("The customer notification was sent to the customers."),{customerNotification:"completed"});
  assert.deepEqual(states("The approved customer notification was sent to Jay to send to the customer to sign."),
    {customerNotification:"requested",customerSignoff:"requested"});
  assert.deepEqual(states("Please have the customer sign off on the packaging spec."),{customerSignoff:"requested"});
  assert.deepEqual(states("The packaging spec was signed by the customer."),{customerSignoff:"completed"});
  assert.deepEqual(states("Customer has not been notified."),{customerNotification:"pending"});
  assert.deepEqual(states("No customer notification required."),{customerNotification:"notRequired"});
  assert.deepEqual(states("Has the customer notification been sent?"),{customerNotification:"unclear"});
});

test("a repeated claim counts once, while a reopened request or contradictory waiver needs review",()=>{
  const records=analyze({fields:[{title:"Comments / Updates",value:"12/01/26 - Sent for planning review.\n12/02/26 - Planning review complete.\n12/03/26 - Sent for planning review."}],
    discussions:[{comments:[{text:"Provide customer notification."},{text:"Provide customer notification."}]}]});
  assert.equal(records.planning.state,"conflict");
  assert.equal(records.customerNotificationDraft.evidence.length,1);
  assert.equal(records.customerNotificationDraft.evidence[0].source,"discussion");
  assert.deepEqual(states("Please notify the customer. Customer notification is not required."),{customerNotification:"conflict"});
});

test("ignore quoted and other-ECN text, redact addresses and never derive completion from intake",()=>{
  assert.deepEqual(states({number:"20260312-01",description:"Customer notification sent. Packaging spec approved.",
    notes:["20260312-02 sent for planning review.\nFrom: John\nSent for purchasing review.\nCustomer notification sent."]}),{});
  assert.deepEqual(states("Уведомление клиента согласовано."),{customerNotificationApproval:"completed"});
  assert.deepEqual(states("Уведомление клиенту отправлено."),{customerNotification:"completed"});
  const data=analyze({notes:["Sent to @name@example.test to provide the customer notification. See https://example.test"]});
  assert.doesNotMatch(JSON.stringify(data),/example\.test/);
});
