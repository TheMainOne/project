import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync,writeFileSync,mkdirSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { rawSheet,SHEET_ID } from "./fixtures.js";
import { APPROVALS,FIELDS,normalizeSheet } from "../src/smartsheet.js";
import { createWriteQueue } from "../src/comment-service.js";
import { approvalApi,createApprovals,destination,recommend } from "../src/approvals.js";
import { digest } from "../src/ai/knowledge.js";
import { createLearning } from "../src/learning/service.js";
import { openStore } from "../src/store.js";

function fixture(t) {
  const dir=mkdtempSync(join(tmpdir(),"approval-"));
  const kb={format:1,documents:[],sections:[]}, version=digest(kb);
  mkdirSync(join(dir,"versions"));writeFileSync(join(dir,"versions",version+".json"),JSON.stringify(kb));
  writeFileSync(join(dir,"active.json"),JSON.stringify({version}));
  const config={databasePath:join(dir,"test.sqlite"),knowledgeDirectory:dir,token:"fake",openaiKey:"fake",sheetId:SHEET_ID,openaiModel:"test"};
  const raw=rawSheet();
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id),{type:"CONTACT_LIST",validation:true,
    contactOptions:[{email:"first@example.com",name:"First"},{email:"second@example.com",name:"Second"}]});
  raw.columns.find(c=>String(c.id)===FIELDS.status).options=["Initial Review",destination];
  raw.rows[0].cells.push({columnId:Number(APPROVALS[0][1]),value:"first@example.com"});
  const local=normalizeSheet(raw);
  const store={row:()=>local.rows[0],readRows:()=>local.rows,getMeta:()=>local,addEvent(){}};
  const calls=[], analyses=[];
  const api={async read(){ const s=normalizeSheet(raw);return {row:s.rows[0],columns:s.columns,raw:{...raw.rows[0],columns:raw.columns}}; },
    async put(id,cells) { calls.push(cells);
      for (const cell of cells) {const prev=raw.rows[0].cells.find(c=>c.columnId===cell.columnId);if(prev) Object.assign(prev,cell);else raw.rows[0].cells.push(cell);}
    }};
  const ledger={assignments:()=>[{rowId:"1000",number:local.rows[0].ecnNumber,state:"assigned"}]};
  const args={config,store,ledger,api,reader:{readRowDiscussions:async()=>[]},runExclusive:createWriteQueue(),refresh:async()=>{},
    analyze:async({row})=>{analyses.push(row.id);return {choices:[{department:"Engineering",email:"first@example.com",reason:"rule"}],note:""};}};
  let service=createApprovals(args);
  t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
  return {get service(){return service;},raw,calls,analyses,api,args,async restart(){await service.close();service=createApprovals(args);},
    input(){const state=service.detail("1000");return {basis:state.basis,contacts:state.groups.map(g=>({department:g.department,email:g.department==="Engineering"?"second@example.com":""}))};}};
}
test("numbered Initial Review gets a cached suggestion, confirmation alone writes the edited contacts and status",async t=>{
  const f=fixture(t); f.service.start();
  await f.service.generate("1000",true);
  assert.equal(f.service.detail("1000").plan.choices[0].email,"first@example.com");
  assert.deepEqual(f.calls,[]);assert.deepEqual(f.analyses,["1000"]);
  await f.restart(); await f.service.generate("1000",false);assert.equal(f.analyses.length,1);
  const results=await Promise.allSettled([f.service.confirm("1000",f.input()),f.service.confirm("1000",f.input())]);
  assert.equal(results[0].value.state,"sent"); assert.equal(results[1].status,"rejected");
  assert.deepEqual(f.calls,[[{columnId:Number(FIELDS.status),value:destination,strict:true},
    {columnId:Number(APPROVALS[0][1]),value:null,strict:true},{columnId:Number(APPROVALS[1][1]),value:"second@example.com",strict:true}]]);
});
test("a deferred overnight intake does not block an explicitly confirmed approval or weaken duplicate protection",async t=>{
  const f=fixture(t);
  Object.assign(f.args.config,{automationAllowed:()=>false,jarvisNumberedAnalysis:true});
  f.args.store.intakeState=()=>({status:"QUEUED",requested:false,sourceVersion:"awaiting-day"});
  f.args.reader.readActionContext=f.api.read;
  await f.service.start();
  assert.equal(f.service.detail("1000").busy,false);
  assert.deepEqual(f.analyses,[]);
  assert.deepEqual(f.calls,[]);
  const input=f.input();
  assert.equal((await f.service.confirm("1000",input)).state,"sent");
  await assert.rejects(f.service.confirm("1000",input),{status:409});
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0].find(cell=>String(cell.columnId)===FIELDS.status).value,destination);
  assert.equal(f.calls[0].find(cell=>String(cell.columnId)===APPROVALS[1][1]).value,"second@example.com");
  assert.deepEqual(f.analyses,[]);
});
test("foreign addresses, an empty list and changed source data cannot dispatch",async t=>{
  const f=fixture(t); const input=f.input();
  input.contacts[1].email="bad@example.com";await assert.rejects(f.service.confirm("1000",input),{status:400});
  input.contacts[1].email="";await assert.rejects(f.service.confirm("1000",input),{status:400});
  f.raw.rows[0].cells.find(c=>String(c.columnId)===FIELDS.description).value="changed";
  await assert.rejects(f.service.confirm("1000",f.input()),{status:409});assert.equal(f.calls.length,0);
});
test("lost response is read back without resending, ambiguous uncommitted writes survive restart",async t=>{
  const f=fixture(t);const real=f.api.put;
  f.api.put=async()=>{throw Error("lost");};const input=f.input();
  await assert.rejects(f.service.confirm("1000",input),{status:409});
  await f.restart();assert.equal(f.service.list()[0].unconfirmed,true);
  await assert.rejects(f.service.confirm("1000",input),{status:409});
  await f.service.reopen("1000");
  f.api.put=async(...args)=>{await real(...args);throw Error("lost");};
  assert.equal((await f.service.confirm("1000",input)).state,"sent"); assert.equal(f.calls.length,1);
});
test("approval writer uses one update against the configured sheet",async()=>{
  const calls=[];const api=approvalApi({sheetId:SHEET_ID,token:"fake"},async(url,opts)=>{
    calls.push([url,opts.method,JSON.parse(opts.body)]);return Response.json({resultCode:0});});
  const cells=[{columnId:Number(FIELDS.status),value:destination,strict:true}];
  await api.put("1000",cells);assert.deepEqual(calls,[["https://api.smartsheet.com/2.0/sheets/"+SHEET_ID+"/rows","PUT",[{id:1000,cells}]]]);
});

test("only verified approvals teach departments, without exposing the stored evidence in receipts",async t=>{
  const f=fixture(t);
  Object.assign(f.args.config,{jarvisEnabled:true,jarvisLearningEnabled:true});
  f.args.store.row().attachments=[{id:"91",name:"Print.pdf",parentId:"1000",parentType:"ROW",
    url:"https://example.test/private",createdBy:{email:"private@example.test"}}];
  const before=f.service.learningStamp();
  await f.service.generate("1000",true);
  const input=f.input(),read=f.api.read;
  f.api.read=()=>f.calls.length ? Promise.reject(Error("readback unavailable")) : read();
  await assert.rejects(f.service.confirm("1000",input),/readback unavailable/);
  assert.equal(f.service.learningStamp(),before);
  assert.deepEqual(f.service.learningExamples(),[]);
  assert.equal(f.service.getAttempt("1000").state,"unconfirmed");
  assert.equal(f.service.shadow().rows[0].reason,"unconfirmed");
  assert.ok(!("learning" in f.service.detail("1000").attempt));
  await f.restart();
  f.api.read=read;
  const receipt=await f.service.verify("1000");
  assert.equal(f.service.shadow().totals.compared,0);
  assert.equal(f.service.shadow().rows[0].reason,"existing");
  assert.notEqual(f.service.learningStamp(),before);
  assert.equal(receipt.state,"sent");
  for(const result of [receipt,await f.service.verify("1000"),f.service.getAttempt("1000"),f.service.detail("1000").attempt])
    assert.ok(!("learning" in result));
  const examples=f.service.learningExamples();
  assert.equal(examples.length,1);
  const [example]=examples;
  assert.equal(example.rowId,"1000");
  assert.equal(example.number,receipt.number);
  assert.equal(example.at,receipt.at);
  assert.equal(example.suggestionKnown,true);
  assert.deepEqual(example.suggested,["Engineering"]);
  assert.deepEqual(example.departments,["Engineering"]);
  assert.equal(example.row.attachments[0].name,"Print.pdf");
  assert.doesNotMatch(JSON.stringify(examples),/@example|private/);
  assert.equal(f.calls.length,1);
  f.args.config.jarvisLearningEnabled=false;
  assert.deepEqual(f.service.learningExamples(),[]);
  assert.deepEqual(f.service.shadow().rows,[]);
});

async function learnedFixture(t,analyze) {
  const f=fixture(t),{raw,args}=f;
  raw.rows[0].cells=raw.rows[0].cells.filter(c=>String(c.columnId)!==APPROVALS[0][1]);
  raw.rows.push(...rawSheet({count:2,offset:1}).rows);
  raw.columns.push({id:200,index:raw.columns.length,title:"ECN Type",type:"TEXT_NUMBER"});
  const actions=["Generate CSD for the existing flask.","Create a CSD using the attached print.","Please prepare a customer specification drawing."];
  raw.rows.forEach(({cells},index)=>{
    cells.push({columnId:200,value:"Change"});
    cells.find(c=>String(c.columnId)===FIELDS.itemNumber).value="ITEM-"+index;
    cells.find(c=>String(c.columnId)===FIELDS.description).value=actions[index];
  });
  const store=openStore(":memory:",SHEET_ID);
  t.after(()=>store.close());
  store.saveSheet(normalizeSheet(raw),store.beginRun());
  args.store=store;
  if (analyze) args.analyze=analyze;
  Object.assign(args.config,{jarvisEnabled:true,jarvisLearningEnabled:true,jarvisApprovalMemoryEnabled:true});
  let learning;
  args.guidance=row=>learning.guidance(row);
  args.reader.readActionContext=async()=>{
    const data=await f.api.read();
    data.row.discussions=[];
    return data;
  };
  await f.restart();
  learning=createLearning({store,config:args.config,approvals:f.service});
  for (const rowId of ["1001","1002"]) {
    const {selected,revision}=learning.overview(rowId);
    learning.correct({rowId,revision,basis:selected.basis,kind:"approval",departments:["Engineering"],
      text:"Engineering only",reason:"Customer drawing only"});
  }
  function decision() {
    const {revision,rules}=learning.overview();
    const {id,basis}=rules.find(r=>r.semantic);
    return {revision,id,basis};
  }
  const publish=()=>learning.publish({...decision(),departments:["Engineering"],text:"Review the drawing."});
  return {f,learning,publish,revoke:()=>learning.revoke(decision())};
}

test("a reviewed cross-item route changes only the department hint and revocation invalidates the open confirmation",async t=>{
  const {f,learning,publish,revoke}=await learnedFixture(t);
  const detail=()=>f.service.detail("1000"), before=detail();
  assert.equal(before.learnedRoute,undefined);
  publish();
  const learned=detail(),input=f.input();
  assert.notEqual(input.basis,before.basis);
  assert.equal(learned.learnedRoute.conflicts,false);
  assert.deepEqual(learned.learnedRoute.departments,["Engineering"]);
  assert.deepEqual(learned.groups,before.groups);
  assert.deepEqual(learned.plan,before.plan);
  assert.deepEqual(f.calls,[]);
  const empty=input.contacts.map(c=>({...c,email:""}));
  await assert.rejects(f.service.confirm("1000",{...input,contacts:empty}),{status:400});
  revoke();
  assert.equal(detail().basis,before.basis);
  await assert.rejects(f.service.confirm("1000",input),{status:409});
  assert.deepEqual(f.calls,[]);
  publish();
  const edited=f.input();
  for (const c of edited.contacts) c.email=c.department==="Quality" ? "first@example.com" : "";
  assert.equal((await f.service.confirm("1000",edited)).state,"sent");
  assert.deepEqual(f.calls,[[{columnId:Number(FIELDS.status),value:destination,strict:true},
    {columnId:Number(APPROVALS[2][1]),value:"first@example.com",strict:true}]]);
  const [example]=f.service.learningExamples();
  assert.deepEqual(example.suggested,["Engineering"]);
  assert.deepEqual(example.departments,["Quality"]);
  const view=learning.overview();
  assert.deepEqual(view.stats.approvals,{compared:1,matched:0,corrected:1,unknown:0});
  assert.equal(view.rules.find(r=>r.semantic).status,"conflict");
});

test("shadow preserves a forecast made before a case correction, scores only verified sends and survives restarts",async t=>{
  const {f}=await learnedFixture(t);
  const get=()=>f.service.shadow().rows.find(r=>r.rowId==="1000");
  await f.service.start();
  assert.deepEqual(f.analyses,["1000"]);
  const before=get();
  assert.equal(before.status,"pending");
  assert.deepEqual(before.suggested,["Engineering"]);
  assert.equal(before.source,"ai");
  const memory=f.service.openDetail("1000").memory;
  const edited=f.input().contacts.map(c=>({...c,email:c.department==="Quality" ? "first@example.com":""}));
  const corrected=await f.service.editMemory("1000",{action:"save",contacts:edited,reason:"Inspection",revision:memory.revision});
  assert.equal(corrected.memory.status,"case");
  await f.restart();
  await f.service.start();
  assert.deepEqual(get(),before);
  assert.deepEqual(f.calls,[]);
  const read=f.api.read;
  f.api.read=()=>f.calls.length ? Promise.reject(Error("Temporary outage")) : read();
  await assert.rejects(f.service.confirm("1000",{basis:f.input().basis,contacts:edited}),/Temporary outage/);
  assert.equal(get().reason,"unconfirmed");
  assert.equal(f.service.shadow().totals.compared,0);
  await f.restart();f.api.read=read;
  const receipt=await f.service.verify("1000");
  assert.equal("learning" in receipt,false);
  await f.service.verify("1000");
  assert.equal(f.calls.length,1);
  assert.equal(get().status,"changed");
  assert.deepEqual(get().extra,["Engineering"]);assert.deepEqual(get().missed,["Quality"]);
  assert.equal(get().at,before.at);
  assert.equal(f.service.shadow().totals.compared,1);
  assert.equal(f.service.shadow().months[0].changed,1);
  assert.doesNotMatch(JSON.stringify(f.service.shadow()),/@example|Inspection|fingerprint|verifiedAt/);
});

test("shadow learns from the original route on first presentation, not from a later proposal",async t=>{
  const {f,publish,revoke}=await learnedFixture(t,async()=>({choices:[{department:"Quality",reason:"Check"}]}));
  publish();
  const get=()=>f.service.shadow().rows.find(r=>r.rowId==="1000");
  assert.equal(get().reason,"noPrediction");
  assert.equal(f.service.openDetail("1000").learnedRoute.conflicts,false);
  assert.equal(get().source,"learned");
  revoke();
  await f.service.generate("1000",true);
  assert.deepEqual(get().suggested,["Engineering"]);
  assert.equal(f.service.detail("1000").plan.choices[0].department,"Quality");
  await f.service.confirm("1000",f.input());
  assert.equal(get().status,"matched");
  assert.deepEqual(f.service.shadow().departments,[]);
  assert.deepEqual(f.service.learningExamples()[0].suggested,["Quality"]);
});

test("learned hints defer to a conflicting independent review and an explicit case correction",async t=>{
  const plan={choices:[{department:"Quality",email:"first@example.com",reason:"Check inspection details."}]};
  const {f,publish}=await learnedFixture(t,async()=>plan);
  publish();
  const input=f.input();
  await f.service.generate("1000",true,{input:{basis:input.basis}});
  const reviewed=f.service.detail("1000");
  assert.deepEqual(reviewed.plan,plan);
  assert.equal(reviewed.learnedRoute.conflicts,true);
  await assert.rejects(f.service.confirm("1000",input),{status:409});
  const corrected=await f.service.editMemory("1000",{action:"save",contacts:input.contacts,
    reason:"Drawing only.",revision:reviewed.memory.revision});
  assert.equal(corrected.memory.status,"case");
  assert.equal(corrected.learnedRoute,undefined);
  assert.deepEqual(corrected.plan,plan);
  assert.deepEqual(f.service.learningExamples(),[]);
  assert.deepEqual(f.calls,[]);
});

test("recommendations must cite a real rule and ECN field and choose an actual department contact",async t=>{
  const f=fixture(t), row=f.args.store.row("1000"), groups=f.service.detail("1000").groups;
  const kb={version:"v",documents:[{id:"procedure",kind:"procedure",title:"Procedure",revision:"A"}],
    sections:[{id:"kb:procedure:1",document:"procedure",heading:"Synthetic sample",text:"Synthetic sample requires Engineering pre-approval."}]};
  const choice={department:"Engineering",email:"first@example.com",rule:"kb:procedure:1",field:"field:"+FIELDS.itemDescription,reason:"Проверка изменения."};
  const run=()=>recommend({row,groups,kb,config:f.args.config,history:[],signal:new AbortController().signal,
    fetchImpl:async(_url,opts)=>{
      const props=JSON.parse(opts.body).text.format.schema.properties.choices.items.properties;
      assert.ok(props.field.enum.includes("field:"+FIELDS.itemDescription));
      assert.deepEqual(props.rule.enum,["kb:procedure:1"]);
      const engineering=props.recipient.anyOf.find(r=>r.properties.department.enum.includes("Engineering"));
      assert.ok(engineering.properties.email.enum.includes("first@example.com"));
      assert.ok(!engineering.properties.email.enum.includes("invented@example.com"));
      const {department,email,...finding}=choice;
      const item={...finding,recipient:{department,email}};
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify({choices:[item,item],note:""})}]}]});
    }});
  assert.equal((await run()).choices[0].email,choice.email);
  choice.email="invented@example.com";await assert.rejects(run(),{status:502});
  choice.email="";choice.rule="kb:missing";await assert.rejects(run(),{status:502});
});
