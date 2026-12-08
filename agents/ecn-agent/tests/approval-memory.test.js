import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createApprovals } from "../src/approvals.js";
import { createWriteQueue } from "../src/comment-service.js";
import { jarvisSettings } from "../src/config.js";
import { digest } from "../src/ai/knowledge.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { openStore } from "../src/store.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

const first = "first@example.test", second = "second@example.test";
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "ecn-private-memory-"));
  const config = { databasePath:join(dir, "memory.sqlite"), knowledgeDirectory:dir, sheetId:SHEET_ID,
    token:"synthetic", jarvisApprovalMemoryEnabled:true, openaiKey:"test", openaiModel:"test" };
  mkdirSync(join(dir, "versions"));
  function publish(kb) {
    const version=digest(kb);
    writeFileSync(join(dir,"versions",version+".json"),JSON.stringify(kb));
    writeFileSync(join(dir,"active.json"),JSON.stringify({version}));
  }
  publish({format:1,documents:[],sections:[]});
  const raw=rawSheet({count:4}), addedFiles=new Map();
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id), {
    type:"CONTACT_LIST",validation:true,contactOptions:[{email:first},{email:second}],
  });
  raw.columns.find(c=>String(c.id)===FIELDS.status).options=["Initial Review","Sent for Approvals"];
  const store=openStore(config.databasePath,SHEET_ID);
  const sheet=()=>{
    const output=normalizeSheet(raw);
    for(const row of output.rows) {row.attachments=addedFiles.get(row.id) || [];row.discussions=[];}
    return {...output,commentsLoaded:true,attachmentsLoaded:true};
  };
  const sync=()=>store.saveSheet(sheet(),store.beginRun());
  sync();
  const writes=[];
  const read=async id=>{
    const s=sheet(),row=s.rows.find(r=>r.id===id);
    return {row:{...row,commentsLoaded:true,attachmentsLoaded:true},columns:s.columns,
      raw:{...raw.rows.find(r=>String(r.id)===id),columns:raw.columns}};
  };
  const options={config, store, runExclusive:createWriteQueue(),reader:{readActionContext:read,readRowDiscussions:async()=>[]},
    api:{read,async put(id,cells){writes.push({id,cells});}},refresh:async()=>{},
    analyze:async()=>({choices:[{department:"Marketing & Project Management",email:first},{department:"Quality",email:first}],note:"Synthetic"})};
  let app=createApprovals(options);
  const contacts=(id,department="Engineering",email=second)=>app.detail(id).groups.map(g=>({department:g.department,email:g.department===department ? email : ""}));
  const save=(id,department="Engineering",reason="Drawing format only.")=>app.editMemory(id,{action:"save",revision:app.detail(id).memory.revision,contacts:contacts(id,department),reason});
  const activate=state=>app.editMemory(state.id,{action:"publish",revision:state.memory.revision,token:state.memory.suggestion.token});
  function field(id, name, value) {
    const cells=raw.rows.find(r=>String(r.id)===id).cells;
    const cell=cells.find(c=>String(c.columnId)===name);
    if (cell) cell.value=value;
    else cells.push({columnId:Number(name),value});
  }
  t.after(async()=>{await app.close();store.close();rmSync(dir,{recursive:true,force:true});});
  return {get app(){return app;},config,raw,addedFiles,contacts,save,activate,field,sync,publish,writes,
    secondService:()=>createApprovals({...options,runExclusive:createWriteQueue()}),
    async restart(){await app.close();app=createApprovals(options);}};
}

test("private selection retains removals, named replacements and reason across analysis and restart",async t=>{
  const f=fixture(t), id="1000";
  f.field(id,APPROVALS[0][1],first);f.sync();
  await f.app.generate(id,true);
  const before=f.app.detail(id), corrected=await f.save(id);
  assert.equal(corrected.memory.status,"case");
  assert.deepEqual(corrected.memory.record.contacts.filter(c=>c.email),[{department:"Engineering",email:second}]);
  assert.equal(corrected.memory.record.proposal.length,2);
  assert.notEqual(corrected.basis,before.basis);
  assert.equal(f.app.detail("1001").memory.status,"empty");
  await f.restart();await f.app.generate(id,true);
  assert.deepEqual(f.app.openDetail(id),corrected);
  // Reading or rerunning a plan is never a sheet write.
  assert.deepEqual(f.writes,[]);
  const edit=await f.save(id,"Quality","Review material instead.");
  assert.equal(edit.memory.history.length,2);
  assert.equal(edit.memory.record.contacts.find(c=>c.email).department,"Quality");
  await assert.rejects(f.app.editMemory(id,{revision:corrected.memory.revision,action:"forget"}),{status:409});
  const withdrawn=await f.app.editMemory(id,{revision:edit.memory.revision,action:"forget"});
  assert.equal(withdrawn.memory.status,"empty");
  assert.deepEqual(withdrawn.memory.history.map(v=>[v.version,v.active]),[[3,false],[2,true],[1,true]]);
  assert.deepEqual(withdrawn.plan,before.plan);
  await f.restart();assert.equal(f.app.openDetail(id).memory.history[0].active,false);
});

test("a change in material, evidence or allowed contacts requires a new local decision before dispatch",async t=>{
  const f=fixture(t),id="1000", saved=await f.save(id);
  f.field(id,FIELDS.itemDescription,"A different material");
  await assert.rejects(f.app.confirm(id,{basis:saved.basis,contacts:f.contacts(id)}),{status:409});
  f.sync();
  const changed=f.app.detail(id);
  assert.equal(changed.memory.status,"review");assert.match(changed.memory.problems.join(" " ),/Характеристики изделия/);
  assert.equal(f.app.list().find(r=>r.id===id).memoryStatus,"review");
  await assert.rejects(f.app.confirm(id,{basis:changed.basis,contacts:f.contacts(id)}),{status:409});
  assert.deepEqual(f.app.readyPlans(normalizeSheet(f.raw).rows,()=>assert.fail("Unexpected unavailable plan")),[]);
  const updated=await f.save(id);
  assert.equal(updated.memory.status,"case");
  f.raw.rows[0].modifiedAt="2026-12-03T12:11:00Z"; f.sync();
  assert.equal(f.app.detail(id).memory.status,"case");
  f.addedFiles.set(id,[{id:"77",name:"changed.pdf",parentType:"ROW",parentId:id,attachmentType:"FILE"}]);
  await assert.rejects(f.app.confirm(id,{basis:updated.basis,contacts:f.contacts(id)}),{status:409});
  f.sync();assert.match(f.app.detail(id).memory.problems.join(" "),/Вложения/);
  await f.save(id);
  f.raw.columns.find(c=>String(c.id)===APPROVALS[1][1]).contactOptions=[{email:first}];
  f.sync();
  const invalid=f.app.detail(id);
  assert.equal(invalid.memory.status,"review");
  await assert.rejects(f.save(id),{status:400});
  assert.equal((await f.app.editMemory(id,{revision:invalid.memory.revision,action:"save",reason:"New engineer",contacts:f.contacts(id,"Engineering",first)})).memory.status,"case");
  assert.deepEqual(f.writes,[]);
});

test("two distinct decisions yield a preview, explicit publication applies only within the approved scope",async t=>{
  const f=fixture(t);
  f.field("1002",FIELDS.itemNumber,"ANOTHER-SKU");
  f.field("1003",FIELDS.site,"Other site");f.sync();
  assert.equal((await f.save("1000")).memory.suggestion,null);
  assert.equal((await f.save("1000")).memory.suggestion,null);
  const repeated=await f.save("1001");
  assert.equal(repeated.memory.suggestion.sources.length,2);
  assert.equal(f.app.detail("1002").memory.status,"empty");
  await assert.rejects(f.app.editMemory("1001",{revision:repeated.memory.revision,action:"publish",token:"wrong"}),{status:409});
  await f.activate(repeated);
  const applied=f.app.openDetail("1002");
  assert.equal(applied.memory.status,"rule");
  assert.deepEqual(applied.memory.record.contacts.filter(c=>c.email),[{department:"Engineering",email:second}]);
  assert.equal(f.app.detail("1000").memory.status,"case");
  assert.equal(f.app.detail("1003").memory.status,"empty");
  await f.restart();assert.equal(f.app.openDetail("1002").basis,applied.basis);
  const [rule]=f.app.memoryRules().rules;
  assert.deepEqual(rule.uses.map(r=>[r.id,r.number]),[["1002","20261117-03"]]);
  assert.deepEqual(rule.affected.map(r=>[r.id,r.number]),[["1002","20261117-03"]]);
  f.field("1000",FIELDS.status,"Approved");f.field("1001",FIELDS.status,"Approved");f.sync();
  await f.app.revokeRule(rule);
  await assert.rejects(f.app.revokeRule(rule),{status:409});
  assert.equal(f.app.detail("1002").memory.status,"empty");
  await assert.rejects(f.app.confirm("1002",{basis:applied.basis,contacts:f.contacts("1002")}),{status:409});
  assert.deepEqual(f.app.memoryRules().rules.map(r=>[r.version,r.active]),[[2,false],[1,true]]);
  assert.deepEqual(f.writes,[]);
});

test("different decisions remain exceptions, publishing a revised rule invalidates old drafts and retains provenance",async t=>{
  const f=fixture(t);
  await f.save("1000");await f.activate(await f.save("1001"));
  const original=f.app.openDetail("1003");
  await f.save("1001","Quality");const candidate=await f.save("1002","Quality");
  assert.deepEqual(candidate.memory.suggestion.exceptions.map(s=>s.id),["1000"]);
  assert.equal(candidate.memory.suggestion.previous.version,1);
  await f.save("1001","Quality","Updated evidence");
  await assert.rejects(f.activate(candidate),{status:409});
  await f.activate(f.app.openDetail("1002"));
  const replacement=f.app.openDetail("1003");
  assert.equal(replacement.memory.record.version,2);
  assert.equal(replacement.memory.record.contacts.find(c=>c.email).department,"Quality");
  assert.equal(f.app.detail("1000").memory.record.contacts.find(c=>c.email).department,"Engineering");
  await assert.rejects(f.app.confirm("1003",{basis:original.basis,contacts:f.contacts("1003")}),{status:409});
  f.publish({format:1,documents:[{id:"changed"}],sections:[]});
  assert.equal(f.app.detail("1003").memory.status,"review");
  assert.equal(f.app.detail("1000").memory.status,"review");
});

test("closed cases can support a repeat with another material, while unseen evidence requires the coordinator",async t=>{
  const f=fixture(t);
  await f.save("1000");
  f.field("1000",FIELDS.status,"Approved");
  f.field("1000",FIELDS.itemDescription,"Updated during implementation");
  f.field("1001",FIELDS.itemDescription,"Second material");
  f.field("1002",FIELDS.itemDescription,"Third material");
  f.sync();
  const repeated=await f.save("1001");await f.activate(repeated);
  const foreign=f.app.openDetail("1002");
  assert.equal(foreign.memory.status,"review");assert.match(foreign.memory.problems.join(" "),/Характеристики изделия/);
  assert.equal(f.app.detail("1003").memory.status,"rule");
  f.field("1002",FIELDS.itemDescription,"Second material");f.sync();
  assert.equal(f.app.detail("1002").memory.status,"rule");
  f.field("1002",FIELDS.description,"Other type of change");f.sync();
  assert.equal(f.app.detail("1002").memory.status,"empty");
});

test("competing edits have one winner, blank reasons, empty lists and disabled memory cannot create records",async t=>{
  const f=fixture(t), id="1000", state=f.app.detail(id);
  const input={action:"save",revision:state.memory.revision,reason:"Finish only",contacts:f.contacts(id)};
  await assert.rejects(f.app.editMemory(id,{...input,reason:" "}),{status:400});
  await assert.rejects(f.app.editMemory(id,{...input,contacts:f.contacts(id,"Unknown")}),{status:400});
  const results=await Promise.allSettled([f.app.editMemory(id,input),f.app.editMemory(id,{...input,reason:"Alternate"})]);
  assert.deepEqual(results.map(r=>r.status),["fulfilled","rejected"]);assert.equal(results[1].reason.status,409);
  f.config.jarvisApprovalMemoryEnabled=false;await f.restart();
  assert.equal(f.app.detail(id).memory,undefined);
  assert.deepEqual(f.app.memoryRules(),{enabled:false,rules:[]});
  await assert.rejects(f.app.editMemory(id,input),{status:404});
  f.config.jarvisApprovalMemoryEnabled=true;await f.restart();
  assert.equal(f.app.detail(id).memory.record.reason,"Finish only");
  assert.equal(jarvisSettings({}).jarvisApprovalMemoryEnabled,false);
  assert.throws(()=>jarvisSettings({JARVIS_APPROVAL_MEMORY_ENABLED:"sometimes"}));
});

test("first enable preserves existing dispatch drafts while first-time corrections bind the displayed proposal",async t=>{
  const f=fixture(t), id="1000";
  f.config.jarvisApprovalMemoryEnabled=false;await f.restart();
  const original=f.app.detail(id);
  f.config.jarvisApprovalMemoryEnabled=true;await f.restart();
  const empty=f.app.openDetail(id);
  assert.equal(empty.basis,original.basis);
  await f.app.generate(id,true);
  await assert.rejects(f.app.editMemory(id,{action:"save",revision:empty.memory.revision,reason:"Earlier proposal",contacts:f.contacts(id)}),{status:409});
  assert.equal(f.app.detail(id).memory.status,"empty");
});

test("an independent instance revising the decision after live preflight prevents the sheet write",async t=>{
  const f=fixture(t), id="1000", state=await f.save(id), other=f.secondService();
  try {
    await assert.rejects(f.app.confirm(id,{basis:state.basis,contacts:f.contacts(id)},{beforeWrite:()=>{
      return other.editMemory(id,{action:"forget",revision:state.memory.revision});
    }}),{status:409});
    assert.equal(f.app.detail(id).memory.status,"empty");
    assert.equal(f.app.getAttempt(id),null);assert.deepEqual(f.writes,[]);
  } finally {await other.close();}
});
