import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openStore } from "../src/store.js";
import { CHECKLIST_PREFIX } from "../src/implementation/checklist.js";
import { createProjection } from "../src/operations/projection.js";
import { withLanguage } from "../src/i18n.js";
import { normalizedSheet,SHEET_ID } from "./fixtures.js";

const approved=()=>{
  const sheet=normalizedSheet();
  sheet.commentsLoaded=true;
  sheet.attachmentsLoaded=true;
  sheet.permalink="https://app.smartsheet.com/sheets/SyntheticSheet?view=grid";
  Object.assign(sheet.rows[0],{status:"Approved",ecnType:"New",description:"New MRO part for stockroom.",
    discussions:[{id:"700",comments:[]}]});
  return sheet;
};
const save=(store,sheet)=>store.saveSheet(sheet,store.beginRun());
const step=(task,action)=>task.checklist.items.find(i=>i.action===action);
function fixture(t) {
  const sheet=approved(),row=sheet.rows[0];
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  t.after(()=>store.close());
  const tasks=store.checklists;
  const sync=()=>save(store,sheet);
  const read=guide=>tasks.get(tasks.list(guide)[0].id,guide);
  const act=(action,decision,guide)=>{
    const task=read(guide);
    tasks.act(task.id,{version:task.sourceVersion,action,decision},guide);
    return read(guide);
  };
  const reply=(text,date)=>{
    const {comments}=row.discussions[0];
    comments.push({id:String(80+comments.length),discussionId:"700",text,createdAt:date+"T18:00:00Z"});
  };
  return {tasks,row,sheet,sync,read,act,reply,store};
}

test("approval starts one cycle, keeps it downstream and retires it on closure, removal or reassignment",t=>{
  const {row,sheet,tasks,sync,read,act}=fixture(t);
  for (const status of ["Initial Review","Sent for Approvals","In Preparation","Customer Notification - To be sent"]) {
    row.status=status;sync();
    assert.equal(tasks.list().length,0);
  }
  row.status="Approved";const number=row.ecnNumber;
  row.ecnNumber=" ";sync();
  assert.equal(tasks.list().length,0);
  row.ecnNumber=number;sync();
  const first=read();
  assert.equal(first.checklist.link,"https://app.smartsheet.com/sheets/SyntheticSheet?rowId=1000");
  sync();assert.deepEqual(read(),first);
  act("sap","waive");
  for (const status of ["Approved - Awaiting Further Action","Customer Notification - To be sent"]) {
    row.status=status;sync();
    assert.equal(read().id,first.id);
    assert.equal(step(read(),"sap").state,"notRequired");
  }
  for (const status of ["Complete and Closed","Deleted/Canceled","Declined","Initial Review","Sent for Approvals"]) {
    const id=read().id;
    row.status=status;sync();
    assert.equal(tasks.list().length,0);
    assert.throws(()=>tasks.get(id),{status:404});
    row.status="Approved - Awaiting Further Action";sync();
    assert.notEqual(read().id,id);
    assert.equal(step(read(),"sap").state,"open");
  }
  const old=act("sap","complete");
  row.ecnNumber="20261207-02";sync();
  assert.notEqual(read().id,old.id);
  assert.equal(read().checklist.history.length,0);
  sheet.rows=[];sync();
  assert.equal(tasks.list().length,0);
});

test("new requests, replies, waivers and review flags reconcile independently, including missing evidence",t=>{
  const {sync,read,act,reply,row}=fixture(t);
  reply("Sent to Planning and Purchasing for review.","2026-12-01");
  sync();
  assert.equal(step(read(),"planning").state,"requested");
  assert.equal(step(read(),"purchasing").state,"requested");
  const old=act("purchasing","waive");
  reply("Planning review completed.","2026-12-02");
  sync();
  assert.equal(step(read(),"planning").state,"completed");
  assert.equal(step(read(),"purchasing").manual.decision,"waive");
  assert.equal(read().id,old.id);
  reply("Please send for planning review again.","2026-12-03");
  sync();
  assert.equal(step(read(),"planning").state,"conflict");
  act("planning","complete");
  reply("Awaiting purchasing review.","2026-12-04");
  sync();
  assert.equal(step(read(),"purchasing").manual,null);
  assert.equal(step(read(),"purchasing").state,"pending");
  assert.equal(step(read(),"planning").manual.decision,"complete");
  row.fields.push({columnId:"999",title:"Purchasing has Reviewed",value:true});
  sync();
  assert.equal(step(read(),"purchasing").state,"completed");
  reply("Please send for purchasing review again.","2026-12-05");
  sync();
  assert.equal(step(read(),"purchasing").state,"conflict");
  row.discussions[0].comments=[];
  sync();
  assert.equal(step(read(),"planning").state,"unclear");
  assert.equal(step(read(),"planning").manual,null);
});

test("inspection release keeps Purchasing as a required step through approval, dispatch and completion",t=>{
  const {row,sync,read,act,reply}=fixture(t);
  row.ecnType="Change";
  row.description="Please remove this item from Incoming Inspection, as we have already completed inspections on three lots. Thank you!";
  sync();
  const task=withLanguage("en",()=>read());
  const purchase=step(task,"purchasing");
  assert.equal(purchase.state,"required");
  assert.equal(purchase.label,"Send for Purchasing review");
  assert.deepEqual(purchase.evidence,[],"a rule does not fabricate dispatch evidence");
  assert.equal(step(task,"planning"),undefined);
  assert.equal(task.sourceVersion,withLanguage("ru",()=>read().sourceVersion));
  assert.equal(step(act("sap","waive"),"verify").state,"blocked");
  assert.equal(step(act("purchasing","waive"),"verify").state,"open");
  assert.equal(step(act("purchasing","reset"),"purchasing").state,"required");
  row.fields.push({columnId:"999",title:"Purchasing/Planning has Reviewed",value:true});
  sync();
  assert.equal(step(read(),"purchasingPlanning").state,"unclear");
  assert.equal(step(read(),"purchasing").state,"required");
  assert.equal(step(read(),"planning"),undefined);
  reply("Sent to Purchasing for review.","2026-12-02");
  sync();
  assert.equal(step(read(),"purchasing").state,"requested");
  reply("Purchasing review completed.","2026-12-03");
  sync();
  assert.equal(step(read(),"purchasing").state,"completed");
  assert.equal(step(read(),"verify").state,"blocked","a joint flag still needs clarification");
});

test("a waiver in the sheet conflicting with required Purchasing calls for review until explicitly resolved",t=>{
  const {row,sync,read,act,reply}=fixture(t);
  row.ecnType="Change";
  row.description="Remove this item from Incoming Inspection. Three lots have been accepted.";
  reply("Purchasing review not required.","2026-12-01");
  sync();
  assert.equal(step(read(),"purchasing").state,"conflict");
  assert.equal(step(act("purchasing","waive"),"purchasing").state,"notRequired");
  assert.equal(step(act("purchasing","reset"),"purchasing").state,"conflict");
});

test("a shared checkbox cannot complete either department or permit an unverified closure",t=>{
  const {row,sync,read,act}=fixture(t);
  row.fields.push({columnId:"999",title:"Purchasing/Planning has Reviewed",value:"true"});
  sync();
  const task=read();
  assert.equal(step(task,"planning"),undefined);
  assert.equal(step(task,"purchasing"),undefined);
  assert.equal(step(task,"purchasingPlanning").state,"unclear");
  act("sap","waive");
  assert.throws(()=>act("verify","complete"),{status:400});
  act("purchasingPlanning","complete");
  assert.equal(step(read(),"verify").state,"open");
  assert.throws(()=>act("verify","waive"),{status:400});
  assert.equal(step(act("verify","complete"),"close").state,"open");
  assert.throws(()=>act("close","complete"),{status:400});
  assert.equal(step(act("verify","reopen"),"close").state,"blocked");
});

test("partial sync blocks verification, unrelated replies retain decisions and new scope resets them",t=>{
  const {row,sheet,sync,read,reply,act}=fixture(t);
  reply("Planning review needed.","2026-12-01");
  sync();
  act("planning","complete");act("sap","waive");
  act("verify","complete");
  const old=row.discussions;
  sheet.commentsLoaded=false;row.discussions=[];sync();
  assert.ok(read().checklist.warning);
  assert.equal(step(read(),"verify").state,"blocked");
  assert.throws(()=>act("verify","complete"),{status:400});
  sheet.commentsLoaded=true;row.discussions=old;sync();
  assert.equal(step(read(),"planning").manual.decision,"complete");
  act("verify","complete");
  reply("Thanks, attached the documentation.","2026-12-02");
  sync();
  assert.equal(step(read(),"verify").state,"open");
  assert.equal(step(read(),"planning").manual.decision,"complete");
  row.description="New MRO part, revised request.";sync();
  assert.equal(step(read(),"planning").state,"requested");
  assert.equal(step(read(),"sap").manual,null);
});

test("only approved, eligible, current, applicable rules add suggestions, with bilingual detail and revision guards",t=>{
  const {sync,read,act,tasks,row}=fixture(t);
  sync();
  const rule={key:"sample",action:"planning",topic:"mro",mixed:false,site:"",eligible:true,status:"approved",reason:"Review procedure"};
  const guide={proposals:[rule]};
  for (const change of [{status:"pending"},{status:"stale"},{status:"revoked"},{eligible:false},{site:"1501"}])
    assert.equal(step(read({proposals:[{...rule,...change}]}),"planning"),undefined);
  const prior=act("sap","waive");
  assert.throws(()=>tasks.act(prior.id,{version:prior.sourceVersion,action:"verify",decision:"complete"},guide),{status:409});
  const task=withLanguage("en",()=>read(guide));
  const plan=step(task,"planning");
  assert.equal(plan.state,"recommended");
  assert.equal(plan.label,"Send for Planning review");
  assert.equal(plan.ruleKey,rule.key);
  assert.match(plan.reason,/Review procedure/);
  assert.equal(step(task,"verify").state,"blocked");
  const ru=withLanguage("ru",()=>read(guide));
  assert.notEqual(step(ru,"planning").label,plan.label);
  assert.equal(task.sourceVersion,ru.sourceVersion);
  assert.ok(read({unavailable:true}).checklist.warning);
  assert.equal(step(read({unavailable:true}),"verify").state,"blocked");
  row.fields.push({columnId:"999",title:"Comment/Updates",value:"12/15/26 - Planning review not required."});
  sync();
  assert.equal(step(read(guide),"planning").state,"notRequired");
  assert.equal(step(read(guide),"planning").ruleKey,undefined);
});

test("upgrading from a saved snapshot backfills once, including after a process restart",t=>{
  const dir=mkdtempSync(join(tmpdir(),"ecn-checklist-"));
  const file=join(dir,"test.db");
  let store=openStore(file,SHEET_ID);
  t.after(()=>{store.close();rmSync(dir,{recursive:true,force:true});});
  save(store,approved());
  assert.equal(store.checklists,null);
  store.close();
  store=openStore(file,SHEET_ID,{jarvisEnabled:true});
  const [first]=store.checklists.list();
  store.checklists.act(first.id,{version:first.sourceVersion,action:"sap",decision:"complete"});
  const updated=store.checklists.get(first.id);
  store.close();
  store=openStore(file,SHEET_ID,{jarvisEnabled:true});
  assert.deepEqual(store.checklists.get(first.id),updated);
  assert.equal(store.checklists.list().length,1);
});

test("Mongo operations projection persists decisions without extra comment copies and rolls back failed commits",t=>{
  const commits=[];
  let offline=false;
  const projection=createProjection("main",changes=>{
    if (offline) throw new Error("offline");
    commits.push(changes);
  });
  const store=openStore(null,SHEET_ID,{jarvisEnabled:true,operations:{database:()=>projection.database}});
  t.after(()=>{store.close();projection.dispose();});
  const sheet=approved();
  sheet.rows[0].fields.push({columnId:"999",title:"Comment/Updates",value:"Planning review needed for document XYZ."});
  save(store,sheet);
  const [before]=store.checklists.list();
  const decision={version:before.sourceVersion,action:"planning",decision:"complete"};
  offline=true;
  assert.throws(()=>store.checklists.act(before.id,decision),/offline/);
  assert.deepEqual(store.checklists.list(),[before]);
  offline=false;
  store.checklists.act(before.id,decision);
  const [change]=commits.at(-1);
  assert.equal(change.table,"meta");
  assert.equal(change.row.key,CHECKLIST_PREFIX+"1000");
  assert.doesNotMatch(change.row.value,/document XYZ/);
  const other=createProjection("main",()=>{});
  t.after(()=>other.dispose());
  for (const changes of commits) other.apply(changes,false);
  const mirror=openStore(null,SHEET_ID,{jarvisEnabled:true,operations:{database:()=>other.database}});
  assert.deepEqual(mirror.checklists.get(before.id),store.checklists.get(before.id));
  mirror.close();
});
