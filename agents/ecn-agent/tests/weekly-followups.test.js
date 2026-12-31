import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {createPanelServer} from "../src/http.js";
import {rawSheet,SHEET_ID} from "./fixtures.js";
import {openStore} from "../src/store.js";
import {createSmartsheetReader,normalizeDiscussions,normalizeSheet} from "../src/smartsheet.js";
import {createSmartsheetWriter} from "../src/smartsheet-write.js";
import {createCommentService,createWriteQueue} from "../src/comment-service.js";
import {createFollowupCell} from "../src/communication/followup-cell.js";
import {createFollowups} from "../src/followups.js";
import {verifyTopics} from "../src/ai/followup-analysis.js";

const recipient="test@example.test",owner="owner@example.test";
const original="@"+recipient+" Hi Test, has the customer signed off on the drawings?";
const before="08/14/26 - Requested drawings.\r\n09/02/26 & 09/23/26 & 10/28/2026 - "+original;
const first="2026-12-28T14:00:00Z",second="2027-01-04T14:00:00Z";
function fixture(t,options={}) {
  t.mock.timers.enable({apis:["Date"],now:Date.parse(options.now || first)});
  const dir=mkdtempSync(join(tmpdir(),"ecn-weekly-")),filename=join(dir,"db.sqlite");
  const raw=rawSheet(),row=raw.rows[0];
  const column={id:211,title:"Comment/Updates",type:"TEXT_NUMBER",locked:true};
  const log={columnId:211,value:options.log ?? before};
  raw.columns.push(column);
  row.cells.push(log);
  const thread={id:21,parentId:1000,parentType:"ROW",comments:[
    {id:31,createdAt:"2026-09-02T15:00:00Z",createdBy:{email:owner},text:options.source??original},
  ]};
  const cfg={token:"fixture",openaiKey:"fixture",openaiModel:"fixture",sheetId:SHEET_ID,jarvisEnabled:true,
    jarvisDailyLimit:50,jarvisMonthlyLimit:200,followupEmail:owner,followupDays:7,followupAiAuto:true,
    publicDirectory:join(import.meta.dirname,"../public"),jarvisCommunicationEnabled:false,jarvisActionsEnabled:false,weeklyFollowups:true};
  const store=openStore(filename,SHEET_ID,{jarvisEnabled:true});
  function sync() {
    const sheet=normalizeSheet(raw);
    sheet.rows[0].discussions=normalizeDiscussions([thread]);
    sheet.commentsLoaded=true;
    return {summary:store.saveSheet(sheet,store.beginRun())};
  }
  const writes=[],reviews=[];
  const reply=()=>thread.comments.push({id:888,text:"Signed yesterday.",createdAt:new Date().toISOString(),createdBy:{email:recipient}});
  async function fetchImpl(url,o) {
    const path=url.pathname.replace("/2.0/sheets/"+SHEET_ID,"");
    if (o.method==="PUT") {
      writes.push("PUT");
      if (options.rejectCell) return new Response(null,{status:403});
      const [change]=JSON.parse(o.body);
      assert.equal(change.id,1000);
      assert.equal(change.cells.length,1);
      assert.equal(change.cells[0].columnId,211);
      log.value=change.cells[0].value;
      row.modifiedAt=new Date().toISOString();
      return Response.json({});
    }
    if (o.method==="POST") {
      assert.equal(path,"/discussions/21/comments");
      const {text}=JSON.parse(o.body);
      writes.push("POST");
      options.onPost?.();
      const result={id:900+thread.comments.length,discussionId:21,text,
        createdBy:{email:owner},createdAt:new Date().toISOString()};
      thread.comments.push(result);
      row.modifiedAt=new Date().toISOString();
      if (options.interveningEdit) log.value+="\n12/28/26 - Edited by someone else";
      return Response.json({resultCode:0,message:"SUCCESS",result});
    }
    if (path==="/rows/1000") {
      const modifiedAt=options.staleGuard && url.searchParams.get("include")==="objectValue" ? first : row.modifiedAt;
      return Response.json({...row,modifiedAt,sheetId:raw.id,columns:raw.columns,accessLevel:options.access || "ADMIN"});
    }
    if (path==="/rows/1000/discussions") return Response.json({pageNumber:1,totalPages:1,totalCount:1,data:[thread]});
    if (path==="/discussions/21") {
      options.onReadDiscussion?.();
      if (options.lateReply && thread.comments.length===1) reply();
      return Response.json(thread);
    }
    if (path.startsWith("/comments/")) {
      if (options.uncertain) return new Response(null,{status:404});
      return Response.json(thread.comments.find(c=>path==="/comments/"+c.id));
    }
    assert.fail(path);
  }
  const runExclusive=createWriteQueue(),reader=createSmartsheetReader({...cfg,fetchImpl});
  const cell=createFollowupCell({config:cfg,reader,fetchImpl,runExclusive});
  const writer=createSmartsheetWriter({...cfg,fetchImpl});
  const comments=createCommentService({filename,sheetId:SHEET_ID,store,writer,runExclusive,refresh(){}});
  const classify=async({data})=>({
    topics:[{requests:["C31"],subject:"Drawings",evidence:[{id:"C31",quote:original}],reason:"Awaiting response",
      status:"open",recipients:[recipient],question:"Has the customer signed off on the drawings?"}],
    nonRequests:[],unrelated:data.comments.filter(c=>c.id!=="C31").map(c=>c.id),
  });
  const create=()=>createFollowups({config:cfg,store,comments,reader,cell,refresh:sync,canAutoSend:()=>true,
    classify:args=>{reviews.push(args.data);return (options.classify||classify)(args);}});
  let service=create();
  sync();
  t.after(async()=>{await service.close();await comments.close();store.close();rmSync(dir,{recursive:true,force:true});});
  const view=()=>service.overview(store.readRows());
  async function run(time,manual=false) {
    if (time) t.mock.timers.setTime(Date.parse(time));
    sync();
    service.start(manual);
    await service.idle();
    const state=view();
    assert.equal(state.error,"");
    return state;
  }
  return {writes,reviews,log,store,thread,run,reply,view,cfg,get service(){return service;},row,comments,
    async restart(){await service.close();service=create();}};
}

test("outside working hours follow-up analysis is manual and weekly sends wait for the next automatic run",async t=>{
  const f=fixture(t);
  let allowed=false;
  f.cfg.automationAllowed=()=>allowed;
  await f.run();
  assert.equal(f.reviews.length,0);
  const state=await f.run(null,true);
  assert.equal(f.reviews.length,1);
  assert.equal(state.weekly.entries[0].enabled,true);
  assert.deepEqual(f.writes,[]);
  allowed=true;
  await f.run();
  assert.deepEqual(f.writes,["POST","PUT"]);
});

test("weekly follow-up rechecks the clock after reading Smartsheet and before posting",async t=>{
  let allowed=true;
  const f=fixture(t,{onReadDiscussion(){allowed=false;}});
  f.cfg.automationAllowed=()=>allowed;
  await f.run();
  assert.equal(allowed,false);
  assert.deepEqual(f.writes,[]);
});

test("closing time after an accepted weekly reply keeps its receipt and prevents a date write or duplicate",async t=>{
  let allowed=true;
  const f=fixture(t,{onPost(){allowed=false;}});
  f.cfg.automationAllowed=()=>allowed;
  await f.run();
  assert.deepEqual(f.writes,["POST"]);
  allowed=true;
  const state=await f.run(second);
  assert.deepEqual(f.writes,["POST"]);
  assert.equal(state.weekly.entries[0].eligible,false);
  assert.ok(state.weekly.entries[0].warning);
});

test("weekly replies use the original thread and change just the dates, across restarts and year boundaries",async t=>{
  const f=fixture(t,{now:"2026-12-28T13:59:59Z"});
  const state=await f.run();
  assert.equal(state.items.length,0);
  const [item]=state.weekly.entries;
  assert.equal(item.eligible,true,item.warning);
  assert.equal(Date.parse(item.due),Date.parse(first));
  assert.deepEqual(f.writes,[]);
  await f.run(first);
  assert.deepEqual(f.writes,["POST","PUT"]);
  assert.equal(f.log.value,before.replace("10/28/2026","10/28/2026 & 12/28/26"));
  assert.equal(f.thread.comments[1].text,"@"+recipient+" Has the customer signed off on the drawings?");
  await f.restart();
  const again=await f.run();
  assert.equal(again.weekly.entries[0].count,1);
  assert.equal(Date.parse(again.weekly.entries[0].due),Date.parse(second));
  assert.deepEqual(f.writes,["POST","PUT"]);
  await f.run(second);
  assert.deepEqual(f.writes,["POST","PUT","POST","PUT"]);
  assert.equal(f.log.value,before.replace("10/28/2026","10/28/2026 & 12/28/26 & 01/04/27"));
  assert.equal(f.reviews.length,1);
  f.reply();
  await f.run("2027-01-11T14:01:00Z");
  assert.equal(f.writes.length,4);
  assert.equal(f.reviews.length,2);
});

for (const [name,options] of Object.entries({
  missing:{log:""},ambiguous:{log:before+"\n"+before},manualDate:{log:before.replace("10/28/2026","10/28/2026 & 12/24/26")},
  replyAtPost:{lateReply:true},locked:{access:"EDITOR"},notMonday:{now:"2026-12-29T14:00:00Z"},
})) test("weekly preflight holds without posting: "+name,async t=>{
  const f=fixture(t,options);
  const state=await f.run();
  assert.deepEqual(f.writes,[]);
  if (["missing","ambiguous","locked"].includes(name)) assert.match(state.weekly.entries[0].warning,/Comment\/Updates/);
});

for (const name of ["uncertain","rejectCell","interveningEdit"]) test("no duplicate after "+name,async t=>{
  const f=fixture(t,{[name]:true});
  await f.run();
  await f.restart();
  const state=await f.run(second);
  assert.deepEqual(f.writes,name==="rejectCell" ? ["POST","PUT"] : ["POST"]);
  assert.equal(f.log.value,before+(name==="interveningEdit" ? "\n12/28/26 - Edited by someone else" : ""));
  assert.equal(state.weekly.entries[0].eligible,false);
  assert.ok(state.weekly.entries[0].warning);
});

test("manual review never sends, per-source opt-out survives restart, stale toggles cannot enable it",async t=>{
  const f=fixture(t);
  const state=await f.run(null,true);
  assert.deepEqual(f.writes,[]);
  const [entry]=state.weekly.entries;
  assert.equal(f.service.act("weekly",{...entry,enabled:false}).status,"updated");
  assert.throws(()=>f.service.act("weekly",{...entry,enabled:true}),{status:409});
  await f.restart();
  assert.equal((await f.run()).weekly.entries[0].enabled,false);
  assert.deepEqual(f.writes,[]);
});

test("generated reminders cannot be the evidence of an answer in weekly mode",()=>{
  const data={fields:[],comments:[
    {id:"C1",own:true,thread:"1",createdAt:first,text:original},
    {id:"C2",own:true,thread:"1",reminder:true,createdAt:second,text:"Checking in."},
  ]};
  const raw={nonRequests:[],unrelated:[],topics:[{requests:["C1"],status:"resolved",question:"",recipients:[],
    subject:"Customer approval",reason:"Reminder sent",evidence:[{id:"C2",quote:"Checking in."}]}]};
  assert.equal(verifyTopics(raw,data,false,true)[0].status,"uncertain");
  assert.equal(verifyTopics(raw,data,false,false)[0].status,"resolved");
});

test("an older log entry requires explicit binding, survives new dates, and pauses on an edit",async t=>{
  const older=before.replace("Hi Test, has the customer signed off on the drawings?","Do we have customer signatures?");
  const f=fixture(t,{log:older+"\n10/28/26 - @else@example.test Same customer, other person."});
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,false);
  assert.equal(entry.choices.length,1);
  assert.match(entry.choices[0].label,/customer signatures/);
  const server=createPanelServer({config:f.cfg,store:f.store,followups:f.service,monitor:{status:()=>({})}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const base="http://127.0.0.1:"+server.address().port;
  const {rowId,sourceId,version}=entry;
  const bind=(choiceId,origin=base)=>fetch(base+"/api/followups/weekly-link",{method:"POST",
    headers:{Origin:origin,"X-ECN-UI":"1","Content-Type":"application/json"},body:JSON.stringify({rowId,sourceId,version,choiceId})});
  const choiceId=entry.choices[0].id;
  assert.equal((await bind(choiceId,"https://untrusted.test")).status,403);
  assert.equal((await bind("made-up")).status,409);
  assert.equal((await bind(choiceId)).status,200);
  assert.equal((await bind(null)).status,409);
  assert.deepEqual(f.writes,[]);
  await f.restart();
  const [sent]=(await f.run()).weekly.entries;
  assert.deepEqual(f.writes,["POST","PUT"]);
  assert.equal(sent.linked,choiceId);
  assert.equal(sent.eligible,true);
  assert.match(f.log.value,/10\/28\/2026 & 12\/28\/26 - @test@example.test Do we have/);
  f.log.value=f.log.value.replace("signatures","documents");
  const [changed]=(await f.run(second)).weekly.entries;
  assert.equal(changed.eligible,false);
  assert.equal(f.writes.length,2);
});

test("a pre-POST guard rejection can be rechecked after fresh sync without losing the source",async t=>{
  const options={staleGuard:true};
  const f=fixture(t,options);
  await f.run();
  assert.equal(f.writes.length,0);
  options.staleGuard=false;
  await f.run(second);
  assert.deepEqual(f.writes,["POST","PUT"]);
});

test("the global schedule toggle and monitoring pause independently prevent delivery",async t=>{
  const f=fixture(t);
  f.cfg.weeklyFollowups=false;
  assert.equal((await f.run()).weekly.mode,"off");
  f.cfg.weeklyFollowups=true;
  f.store.setPaused(true);
  assert.equal((await f.run()).weekly.paused,true);
  assert.deepEqual(f.writes,[]);
  f.store.setPaused(false);
  await f.run();
  assert.deepEqual(f.writes,["POST","PUT"]);
});

test("a new request enters the weekly preview before the 7 day threshold",async t=>{
  const f=fixture(t,{now:"2026-09-03T15:00:00Z",log:"09/02/26 - "+original});
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,true);
  assert.equal(entry.due,"2026-09-14T13:00:00.000Z");
  assert.deepEqual(f.writes,[]);
});

const colleague="colleague@example.test";
const drawing="@"+recipient+" please update the drawing.";
const packaging="@"+colleague+" please update the packaging specification.";
const both=drawing+" "+packaging;
function assigned(t,requests,options={}) {
  const source=requests.map(r=>r[1]).join(" ");
  return fixture(t,{source,log:"09/02/26 - "+source,...options,classify:({data})=>{
    const topics=requests.filter(([address])=>address).map(([address,requestQuote])=>({
      requests:["C31"],requestQuote,subject:requestQuote,evidence:[{id:"C31",quote:requestQuote}],reason:"Task outstanding",
      status:"open",recipients:[address],question:"Could you share an update?"}));
    return {topics,nonRequests:[],unrelated:data.comments.filter(c=>c.id!=="C31").map(c=>c.id)};
  }});
}
function replyTo(f,email,text,createdAt="2026-12-24T18:00:00Z") {
  f.thread.comments.push({id:42+f.thread.comments.length,createdAt,createdBy:{email},text});
}

test("one verified delivery covers two distinct assignees, without posting AI-written text",async t=>{
  const f=assigned(t,[[recipient,drawing],[colleague,packaging]]);
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,true,entry.warning);
  assert.equal(entry.assignments.length,2);
  assert.deepEqual(f.writes,["POST","PUT"]);
  const body=f.thread.comments.at(-1).text;
  assert.ok(body.includes("@"+recipient+" Could you please share an update on the drawings?"));
  assert.ok(body.includes("@"+colleague+" Could you please share an update on the packaging specification?"));
  assert.equal(f.log.value,"09/02/26 & 12/28/26 - "+both);
  assert.equal(f.comments.notificationHistory()[0].text,body);
  await f.restart();await f.run();
  assert.equal(f.writes.length,2);
});

test("a completed task stays out of the reminder, while the full shared log gets a single new date",async t=>{
  const f=assigned(t,[[recipient,drawing],[colleague,packaging]]);
  replyTo(f,recipient,"I have updated the drawing.");
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,true,entry.warning);
  assert.deepEqual(entry.recipients,[colleague]);
  assert.equal(entry.assignments.find(a=>a.recipient===recipient).status,"completed");
  assert.deepEqual(f.writes,["POST","PUT"]);
  assert.equal(f.thread.comments.at(-1).text,"@"+colleague+" Could you please share an update on the packaging specification?");
  assert.equal(f.log.value,"09/02/26 & 12/28/26 - "+both);
  replyTo(f,colleague,"Packaging specification updated.","2026-12-31T18:00:00Z");
  const updated=await f.run(second);
  assert.equal(updated.weekly.entries.length,0);
  assert.equal(updated.items.length,0);
  assert.equal(f.writes.length,2);
});

for (const [request,answer] of [
  ["Please update and release the drawings.","Drawings updated."],
  ["Please confirm customer sign-off on drawings and send the drawings.","Drawings sent."],
  ["Обнови и отправь чертёж.","Чертёж обновлён."]
]) {
  test("a partial answer holds the shared follow-up for review: "+request,async t=>{
    const f=assigned(t,[[recipient,"@"+recipient+" "+request],[colleague,packaging]]);
    replyTo(f,recipient,answer);
    const [entry]=(await f.run()).weekly.entries;
    assert.equal(entry.assignments.find(a=>a.recipient===recipient).status,"review",request);
    assert.equal(entry.eligible,false,request);
    assert.deepEqual(f.writes,[]);
  });
}

test("a resolved AI topic still maps to its own @clause after its recipient list is cleared",async t=>{
  const f=fixture(t,{source:both,log:"09/02/26 - "+both,classify:async({data})=>({
    topics:[
      {requests:["C31"],requestQuote:drawing,subject:"Drawing",status:"resolved",recipients:[],question:"",
        reason:"Updated",evidence:[{id:"C43",quote:"Drawing updated."}]},
      {requests:["C31"],requestQuote:packaging,subject:"Pack spec",status:"open",recipients:[colleague],
        question:"Is the spec ready?",reason:"Pending",evidence:[{id:"C31",quote:packaging}]},
    ],nonRequests:[],unrelated:data.comments.filter(c=>c.reminder).map(c=>c.id)})});
  replyTo(f,recipient,"Drawing updated.");
  const [entry]=(await f.run()).weekly.entries;
  assert.deepEqual(entry.recipients,[colleague]);
  assert.deepEqual(f.writes,["POST","PUT"]);
});

test("an FYI, negated instruction or copy never permits an automatic multi-recipient split",async t=>{
  const f=assigned(t,[[recipient,drawing],[colleague,"@"+colleague+" no update needed on packaging specs."]]);
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,false);
  assert.deepEqual(entry.suggestedRecipients,[]);
  assert.deepEqual(f.writes,[]);
});

test("a commitment from the suggested recipient still requires explicit choice when colleagues are copied",async t=>{
  const f=assigned(t,[[recipient,drawing],[null,"@"+colleague]]);
  replyTo(f,recipient,"I'll finish by Friday.","2026-12-27T16:00:00Z");
  const [held]=(await f.run()).weekly.entries;
  assert.equal(held.eligible,false);
  assert.equal(held.promiseDay,"2027-01-01");
  f.service.act("weekly-recipients",{...held,recipients:[recipient]});
  const [later]=(await f.run()).weekly.entries;
  assert.equal(later.eligible,true,later.warning);
  assert.equal(Date.parse(later.due),Date.parse(second));
  assert.deepEqual(f.writes,[]);
});

test("an assigned plan owner mismatch cannot be bypassed by a two-person AI recommendation",async t=>{
  const f=assigned(t,[[recipient,drawing],[colleague,packaging]]);
  f.store.checklists.assignmentsFor=()=>({drawings:{owner:"different@example.test"}});
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,false);
  assert.match(entry.warning,/плане ECN|ECN plan/);
  assert.deepEqual(f.writes,[]);
});

test("the last promise is superseded by a verified completion before its deadline",async t=>{
  const f=assigned(t,[[recipient,drawing]]);
  replyTo(f,recipient,"I will complete this by Friday.","2026-12-27T18:00:00Z");
  await f.run();
  replyTo(f,recipient,"Drawing updated.","2026-12-31T18:00:00Z");
  const state=await f.run(second);
  assert.deepEqual(state.weekly.entries,[]);
  assert.deepEqual(f.writes,[]);
});

test("editing the original request invalidates a verified list of recipients",async t=>{
  const f=assigned(t,[[recipient,drawing],[null,"@"+colleague]]);
  const [entry]=(await f.run()).weekly.entries;
  f.service.act("weekly-recipients",{...entry,recipients:[recipient]});
  f.thread.comments[0].modifiedAt="2026-12-10T14:00:00Z";
  const [edited]=(await f.run()).weekly.entries;
  assert.equal(edited.confirmedRecipients,null);
  assert.equal(edited.eligible,false);
  assert.deepEqual(f.writes,[]);
});

test("the weekly recipient set is recomputed for each promised deadline",async t=>{
  const f=assigned(t,[[recipient,drawing],[colleague,packaging]]);
  replyTo(f,recipient,"I will complete this by Monday.");
  const [after]=(await f.run()).weekly.entries;
  assert.deepEqual(f.writes,["POST","PUT"]);
  assert.ok(!f.thread.comments.at(-1).text.includes(recipient));
  assert.ok(f.thread.comments.at(-1).text.includes(colleague));
  assert.equal(after.assignments.find(a=>a.recipient===recipient).promiseDay,"2026-12-28");
  await f.restart();
  await f.run(second);
  assert.deepEqual(f.writes,["POST","PUT","POST","PUT"]);
  assert.ok(f.thread.comments.at(-1).text.includes(recipient));
  assert.equal(f.log.value,"09/02/26 & 12/28/26 & 01/04/27 - "+both);
});

test("promised work resumes the Monday after the deadline, unless completed in the meantime",async t=>{
  const f=assigned(t,[[recipient,drawing]]);
  replyTo(f,recipient,"I will complete this by Friday.","2026-12-27T18:00:00Z");
  const [entry]=(await f.run()).weekly.entries;
  assert.equal(entry.eligible,true,entry.warning);
  assert.equal(entry.promiseDay,"2027-01-01");
  assert.equal(Date.parse(entry.due),Date.parse(second));
  assert.deepEqual(f.writes,[]);
  await f.restart();
  await f.run(second);
  assert.deepEqual(f.writes,["POST","PUT"]);
  replyTo(f,recipient,"Drawing updated.","2027-01-05T14:00:00Z");
  const state=await f.run("2027-01-11T14:00:00Z");
  assert.equal(state.weekly.entries.length,0);
  assert.equal(f.writes.length,2);
});

for (const [name,email,text] of [
  ["conditional",recipient,"If approved I will complete this by Friday."],
  ["third party",colleague,"I will complete this by Friday."],
  ["different task",recipient,"I will update SAP by Friday."],
  ["blocked",recipient,"I can't proceed."],
]) test("hold a conflicting or unverifiable promise without any automatic send: "+name,async t=>{
  const f=assigned(t,[[recipient,drawing]]);
  replyTo(f,email,text);
  const view=await f.run();
  assert.ok(!view.weekly.entries.some(a=>a.eligible));
  await f.run(second);
  assert.deepEqual(f.writes,[]);
});

test("a possible CC needs a confirmed subset and a separate confirmed log match, with stale and forged writes rejected",async t=>{
  const f=assigned(t,[[recipient,drawing],[null,"@"+colleague]],{log:"09/02/26 - "+drawing});
  const server=createPanelServer({config:f.cfg,store:f.store,followups:f.service,comments:f.comments,monitor:{status:()=>({})}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.closeAllConnections();server.close();});
  const base="http://127.0.0.1:"+server.address().port;
  const choose=(entry,recipients,origin=base)=>fetch(base+"/api/followups/weekly-recipients",{method:"POST",
    headers:{Origin:origin,"X-ECN-UI":"1","Content-Type":"application/json"},
    body:JSON.stringify({rowId:entry.rowId,sourceId:entry.sourceId,version:entry.version,recipients})});
  const [entry]=(await f.run()).weekly.entries;
  assert.deepEqual(entry.suggestedRecipients,[recipient]);
  assert.equal(entry.eligible,false);
  assert.deepEqual(f.writes,[]);
  assert.equal((await choose(entry,[recipient],"https://untrusted.test")).status,403);
  for (const bad of [null,[],[owner],["other@example.test"],[recipient,recipient]])
    assert.equal((await choose(entry,bad)).status,409);
  assert.equal((await choose(entry,[recipient])).status,200);
  assert.equal((await choose(entry,[colleague])).status,409);
  const [picked]=f.view().weekly.entries;
  assert.equal(picked.eligible,false);
  assert.equal(picked.choices.length,1);
  assert.deepEqual(picked.confirmedRecipients,[recipient]);
  f.service.act("weekly-link",{...picked,choiceId:picked.choices[0].id});
  assert.deepEqual(f.writes,[]);
  await f.restart();
  const [saved]=(await f.run()).weekly.entries;
  assert.equal(saved.eligible,true,saved.warning);
  assert.deepEqual(f.writes,["POST","PUT"]);
  assert.ok(!f.thread.comments.at(-1).text.includes(colleague));
  assert.deepEqual(f.comments.notificationHistory()[0].recipients,[recipient]);
  assert.equal(f.log.value,"09/02/26 & 12/28/26 - "+drawing);
  assert.equal(f.service.act("weekly-recipients",{...saved,recipients:null}).status,"updated");
  assert.equal(f.view().weekly.entries[0].eligible,false);
  await f.run(second);
  assert.equal(f.writes.length,2);
});
