import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createArchiveReader } from "../src/archive/reader.js";
import { createArchiveService } from "../src/archive/service.js";
import { ECN_ARCHIVE_NUMBER_COLUMN_ID, ECN_ARCHIVE_SHEET_ID } from "../src/config.js";
import { archiveLibraryPath, digest, knowledgeVersion, loadKnowledge } from "../src/ai/knowledge.js";
import { reviewContext, snapshot } from "../src/ai/context.js";
import { routingCatalog } from "../src/routing/evidence.js";
import { contactKey, matchingPrecedents } from "../src/archive/analysis.js";
import { archiveResponse, syntheticArchive, updateArchiveCell, csdRequest } from "./support/archive-fixture.js";

function setup(t) {
  const dir=mkdtempSync(join(tmpdir(),"ecn-archive-test-"));
  const config={knowledgeDirectory:dir,archiveSheetId:ECN_ARCHIVE_SHEET_ID,archiveNumberColumnId:ECN_ARCHIVE_NUMBER_COLUMN_ID,
    token:"synthetic-token",jarvisEnabled:true,jarvisArchiveEnabled:true};
  mkdirSync(join(dir,"versions"));
  function publishBase(revision) {
    const kb={format:1,documents:[{id:"matrix",title:"Test annex",kind:"procedure",revision}],
      sections:[{id:"kb:matrix:1",document:"matrix",heading:"DWKID-7206 · строка 4 · Test-only alteration",
        text:"Pre-Approval: Engineering\nImplementation Review: Quality\nCompletion Notification: Materials"},
        {id:"kb:matrix:2",document:"matrix",heading:"CSD customer drawing",text:"Compare the customer drawing and the item."}]};
    const version=digest(kb);writeFileSync(join(dir,"versions",version+".json"),JSON.stringify(kb));
    writeFileSync(join(dir,"active.json"),JSON.stringify({version}));return version;
  }
  const base=publishBase("A"), sheet=syntheticArchive(), calls=[];
  const reader=createArchiveReader(config,async(url,options)=>{
    calls.push(url.pathname);assert.equal(options.headers.Authorization,"Bearer synthetic-token");
    return archiveResponse(sheet,url,options.method);
  });
  const service=createArchiveService(config,reader);
  t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
  const selection=id=>({id,revision:service.detail(id).revision});
  return {service,sheet,dir,base,calls,reader,config,publishBase,selection};
}
const params=(values={})=>new URLSearchParams(values);

test("a manual scan upgrades a legacy publication once and preserves the reviewed text and revision",async t=>{
  const f=setup(t);
  await f.service.scan({});
  f.service.decide("edit",{...f.selection("8101"),referenceId:"local:csd",statement:"Checked by coordinator"});
  await f.service.publish({items:[f.selection("8101")]});
  const approved=f.selection("8101");
  const db=new DatabaseSync(archiveLibraryPath(f.dir));
  try {
    const legacy=JSON.parse(db.prepare("SELECT content FROM archive_library").get().content);
    delete legacy.documents[0].preApproval;
    db.prepare("UPDATE archive_library SET version=?,content=?").run(digest(legacy),JSON.stringify(legacy));
    db.exec("UPDATE archive_runs SET result=json_remove(result,'$.contactFormat')");
  } finally { db.close(); }
  const old=knowledgeVersion(f.dir);
  await f.service.scan({});
  const kb=loadKnowledge(f.dir),doc=kb.documents.find(d=>d.archive);
  assert.notEqual(kb.version,old);
  assert.deepEqual(f.selection("8101"),approved);
  assert.equal(doc.archive.statement,"Checked by coordinator");
  assert.equal(doc.preApproval.decisions[0].contactKey,contactKey("former@example.test"));
  const n=f.calls.length;
  await f.service.scan({});
  assert.equal(f.calls.length,n+1);
  assert.ok(f.calls.at(-1).endsWith("/version"));
});

test("contact arrays cannot turn multiple people into one vote, and the private keys stay out of AI evidence",async t=>{
  const f=setup(t), column=f.sheet.columns.find(c=>c.title==="Engineering Contact");
  const cell=f.sheet.rows[0].cells.find(c=>c.columnId===column.id);
  cell.objectValue={contacts:[{name:"A",email:"former@example.test"},{name:"B",email:"other@example.test"}]};
  await f.service.scan({});
  await f.service.publish({items:[f.selection("8101")]});
  const kb=loadKnowledge(f.dir),doc=kb.documents.find(d=>d.archive);
  assert.equal(doc.preApproval.decisions[0].contactKey,"");
  const row={id:"99",description:csdRequest,ecnType:"Change",site:"0071",itemNumber:"SYNTHETIC-ITEM",attachments:[],discussions:[]};
  const evidence=reviewContext(row,snapshot(row,kb,"test"),kb,[]).sources;
  assert.doesNotMatch(JSON.stringify([matchingPrecedents(kb,row),evidence]),/contactKey|customerKey|@example/);
  cell.objectValue.contacts.pop();
  f.sheet.version++;
  await f.service.scan({});
  assert.equal(f.service.detail("8101").state,"draft");
  assert.equal(knowledgeVersion(f.dir),f.base);
});

test("manual archive scans scope by closure, completion date and site, and distinguish actual pre-approval from other stages",async t=>{
  const f=setup(t);
  assert.equal(f.service.list(params()).total,0);assert.deepEqual(f.calls,[]);
  const run=await f.service.scan({site:"0071 CleanPack",from:"2026-01-01",to:"2026-01-31"});
  assert.equal(run.matched,2);assert.equal(run.analyzed,2);
  const first=f.service.detail("8101"),second=f.service.detail("8102");
  assert.deepEqual(first.comparison,{expected:["Engineering"],confirmed:["Engineering"],unverified:[],additional:[]});
  assert.equal(first.row.link,"https://app.smartsheet.com/sheets/synthetic?rowId=8101");
  assert.equal(first.row.decisions.find(d=>d.stage==="Implementation Review").decision,"Reviewed");
  assert.ok(first.references.some(r=>r.id==="kb:matrix:2"));
  assert.ok(first.examples.some(e=>e.number===second.row.number && e.different));
  assert.deepEqual(second.comparison.unverified,["Engineering"]);assert.deepEqual(second.comparison.confirmed,[]);
  assert.match(second.statement,/отклонили — Quality/);assert.match(second.statement,/получили на согласование — Engineering/);
  assert.throws(()=>f.service.detail("8103"),{status:404});
  const calls=f.calls.length;
  assert.equal((await f.service.scan(run.filters)).analyzed,0);
  assert.ok(f.calls.slice(calls).every(path=>path.endsWith("/version")));
  const wider=await f.service.scan({});assert.equal(wider.matched,4);assert.equal(wider.analyzed,2);
  assert.equal(f.service.list(params({site:"0071"})).total,2);
  assert.equal(f.service.list(params({site:"1501",to:"2026-01-31"})).total,1);
  assert.equal((await f.service.scan({site:"1501",from:"2026-01-01"})).undated,1);
  assert.throws(()=>f.service.detail("8107"),{status:404});
  assert.equal(f.service.detail("8104").referenceId,"kb:matrix:1");
  assert.deepEqual(f.service.detail("8104").comparison.additional,["Quality"]);
  assert.match(f.service.detail("8105").statement,/не указан/);
  await assert.rejects(f.service.scan({from:"2026-02-31"}),{status:400});
  assert.equal(knowledgeVersion(f.dir),f.base);
});

test("review, publication, retrieval and revocation are versioned and preserve the authority of the original rule",async t=>{
  const f=setup(t);await f.service.scan({});
  const first=f.selection("8101");
  f.service.decide("edit",{...first,referenceId:"local:csd",statement:"Historical drawing reviewed by Engineering."});
  await assert.rejects(f.service.publish({items:[first]}),{status:409});
  const edited=f.selection("8101");
  f.service.decide("reject",f.selection("8102"));
  await assert.rejects(f.service.publish({items:[edited,f.selection("8102")]}),{status:409});
  assert.equal(knowledgeVersion(f.dir),f.base);
  await f.service.publish({items:[edited]});
  const kb=loadKnowledge(f.dir);assert.equal(kb.version,knowledgeVersion(f.dir));assert.notEqual(kb.version,f.base);
  const doc=kb.documents.find(d=>d.archive);assert.equal(doc.kind,"precedent");assert.equal(doc.archive.number,"20260110-01");
  assert.doesNotMatch(JSON.stringify(doc),/former@example/);
  const row={id:"99",description:csdRequest,ecnType:"Change",site:"0071",itemNumber:"SYNTHETIC-ITEM",attachments:[],discussions:[]};
  assert.equal(matchingPrecedents(kb,row)[0].statement,"Historical drawing reviewed by Engineering.");
  assert.ok(reviewContext(row,snapshot(row,kb,"test"),kb,[]).sources.some(s=>s.kind==="precedent" && s.label.includes("20260110-01")));
  assert.ok(routingCatalog(row,kb).rules.every(r=>!r.id.includes("archive:")));
  await assert.rejects(f.service.publish({items:[edited]}),{status:409});
  const reopened=createArchiveService(f.config,f.reader);
  try {assert.equal(reopened.detail("8101").state,"published");}
  finally {await reopened.close();}
  f.service.decide("revoke",f.selection("8101"));
  assert.equal(knowledgeVersion(f.dir),f.base);assert.equal(loadKnowledge(f.dir).documents.length,1);
  assert.deepEqual(f.service.detail("8101").history.map(h=>h.action),["revoked","published","edited","analyzed"]);
  f.service.decide("restore",f.selection("8101"));assert.equal(f.service.detail("8101").state,"draft");
});

test("source drift, deletions, failed scans and new procedure editions cannot silently publish stale observations",async t=>{
  const f=setup(t);await f.service.scan({});
  updateArchiveCell(f.sheet,8102,"Engineering Contact approval","Approved");
  await assert.rejects(f.service.publish({items:[f.selection("8101"),f.selection("8102")]}),{status:409});
  assert.equal(knowledgeVersion(f.dir),f.base);
  await f.service.publish({items:[f.selection("8101")]}); // Unrelated archive edit.
  const fresh=await f.service.scan({});assert.equal(fresh.analyzed,1);
  const published=f.selection("8101");
  const newBase=f.publishBase("B");assert.equal(loadKnowledge(f.dir).version,newBase);
  assert.equal(f.service.detail("8101").currentBase,false);
  await assert.rejects(f.service.publish({items:[f.selection("8102")]}),{status:409});
  await f.service.scan({});assert.equal(f.service.detail("8101").state,"draft");
  assert.throws(()=>f.service.decide("edit",{...published,statement:"older",referenceId:""}),{status:409});
  await f.service.publish({items:[f.selection("8102")]});
  const edition=knowledgeVersion(f.dir);
  f.sheet.rows=f.sheet.rows.filter(r=>r.id!==8102);f.sheet.version++;
  await assert.rejects(f.service.scan({}),{code:"archive_changed"}); // Incomplete page.
  assert.equal(knowledgeVersion(f.dir),edition);
  f.sheet.totalRowCount=f.sheet.rows.length;
  const scan=await f.service.scan({site:"1501"});assert.equal(scan.stale,1);
  assert.equal(f.service.detail("8102").state,"stale");assert.equal(knowledgeVersion(f.dir),newBase);
  assert.ok(f.service.detail("8101").currentBase);
});

test("archive reader verifies every page, the final version, schema and permitted source links",async t=>{
  const f=setup(t), template=f.sheet.rows[0];
  f.sheet.rows=Array.from({length:251},(_,i)=>({...template,id:9000+i,permaLink:"https://outside.example.test/row"}));f.sheet.totalRowCount=251;
  const s=AbortSignal.timeout(5000), rows=await f.reader.snapshot(f.sheet.version,s);
  assert.equal(rows.size,251);assert.equal(rows.get("9000").link,"");
  assert.equal(f.calls.filter(url=>!url.endsWith("/version")).length,2);
  f.sheet.rows[250].id=9000;await assert.rejects(f.reader.snapshot(f.sheet.version,s),{code:"archive_changed"});
  f.sheet.rows[250].id=9250;
  const unstable=createArchiveReader(f.config,async(url,options)=>{
    if(url.pathname.endsWith("/version"))return Response.json({version:f.sheet.version+1});
    return archiveResponse(f.sheet,url,options.method);
  });
  await assert.rejects(unstable.snapshot(f.sheet.version,s),{code:"archive_changed"});
  f.sheet.columns=f.sheet.columns.filter(c=>c.title!=="Engineering Contact approval");
  await assert.rejects(f.reader.snapshot(f.sheet.version,s),{code:"archive_schema"});
});

test("an overlapping scan and publication preserve the reviewed revision; textual matches are labeled as proposals",async t=>{
  const f=setup(t);
  updateArchiveCell(f.sheet,8104,"Description of Change or New or Discontinued Item","Test-only alteration for new tooling");
  await f.service.scan({});
  const draft=f.service.detail("8104");
  assert.equal(draft.referenceMethod,"candidate");assert.equal(draft.referenceId,"kb:matrix:1");
  assert.deepEqual(draft.comparison.additional,["Quality"]);
  let begin, release;
  const started=new Promise(resolve=>{begin=resolve;}), unblock=new Promise(resolve=>{release=resolve;});
  const slow=createArchiveService(f.config,{...f.reader,async version(signal){begin();await unblock;return f.reader.version(signal);}});
  try {
    const publishing=slow.publish({items:[f.selection("8104")]});await started;
    assert.throws(()=>slow.scan({}),{status:409});
    f.service.decide("edit",{id:draft.id,revision:draft.revision,referenceId:"",statement:"Coordinator changed the source."});
    release();await assert.rejects(publishing,{status:409});
    assert.equal(loadKnowledge(f.dir).version,f.base);
    assert.equal(f.service.detail("8104").referenceId,"");
  } finally {release();await slow.close();}
  const denied=createArchiveReader(f.config,async()=>new Response("synthetic-private-body",{status:403}));
  await assert.rejects(denied.version(AbortSignal.timeout(1000)),err=>err.status===403 && err.message.includes("ECN Archive") && !err.message.includes("private-body"));
});
