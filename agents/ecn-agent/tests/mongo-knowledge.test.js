import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { publish } from "../scripts/knowledge.js";
import { activateVersion, checkoutSources, localKnowledge, migrateKnowledge } from "../scripts/migrate-knowledge.js";
import { mongoKnowledgeStore, hashBytes } from "../src/knowledge/mongo-store.js";
import { archiveTables, memorySchema, memoryTables, rowsOf } from "../src/knowledge/records.js";
import { createKnowledgeRuntime, createSharedArchiveService } from "../src/knowledge/runtime.js";
import { digest, loadKnowledge, knowledgeVersion } from "../src/ai/knowledge.js";
import { createArchiveReader } from "../src/archive/reader.js";
import { syntheticArchive, archiveResponse, updateArchiveCell, csdRequest } from "./support/archive-fixture.js";
import { withArchiveContacts } from "../src/archive/contacts.js";
import { ECN_ARCHIVE_SHEET_ID, ECN_ARCHIVE_NUMBER_COLUMN_ID } from "../src/config.js";

// A shared collection fixture for two clients. No working MongoDB or Smartsheet
// credentials are read by these regression tests.
function collections() {
  const all=new Map();
  function collection(name) {
    if (!all.has(name)) all.set(name,new Map());
    const docs=all.get(name);
    function matches(doc,query) {
      return doc && Object.entries(query).every(([key,value])=>value?.$in ? value.$in.includes(doc[key]) : doc[key]===value);
    }
    return {
      async bulkWrite(batch) {
        for (const {updateOne:{filter,update}} of batch)
          if (!docs.has(filter._id)) docs.set(filter._id,structuredClone({...filter,...update.$setOnInsert}));
      },
      async insertOne(doc) {
        if (docs.has(doc._id)) throw Object.assign(new Error("duplicate"),{code:11000});
        docs.set(doc._id,structuredClone(doc));
      },
      async updateOne(filter,update) {
        const doc=docs.get(filter._id);
        if (!matches(doc,filter)) return {matchedCount:0};
        Object.assign(doc,structuredClone(update.$set));
        return {matchedCount:1};
      },
      async findOne(query) { return structuredClone([...docs.values()].find(doc=>matches(doc,query)) || null); },
      find(query) {
        const result=[...docs.values()].filter(doc=>matches(doc,query));
        return {sort({part}) { result.sort((a,b)=>part*(a.part-b.part)); return this; },async toArray(){return structuredClone(result);}};
      },
    };
  }
  return {collection,all};
}

async function seed(store) {
  const kb={format:1,documents:[{id:"guide",title:"Test guide",revision:"1",kind:"procedure"}],
    sections:[{id:"kb:guide:1",document:"guide",heading:"CSD",text:"Customer drawing review."}]};
  const official=digest(kb);
  await store.putVersion(official,kb);
  const archive=rowsOf(null,archiveTables);
  await store.commit(null,{official,archive:await store.putRows(archiveTables,archive),memory:await store.putRows(memoryTables,rowsOf(null,memoryTables)),
    editions:await store.putEditions(archive),sources:""});
  return official;
}

test("large source files round-trip, duplicate imports reuse the asset, damaged chunks are rejected",async()=>{
  const db=collections(), store=mongoKnowledgeStore(db), data=Buffer.alloc(1024*1024+71,42);
  const key=await store.putBytes(data);
  assert.equal(key,hashBytes(data));
  assert.deepEqual(await store.bytes(key),data);
  assert.equal(await store.putBytes(data),key);
  assert.equal(db.all.get("kb_chunks").size,3);
  db.all.get("kb_chunks").get(key+".1").data[8]++;
  await assert.rejects(store.bytes(key),/целостност/);
});

test("imports both laptops without changing the current publication or overwriting conflicting corrections",async t=>{
  const root=mkdtempSync(join(tmpdir(),"ecn-kb-import-test-"));
  t.after(()=>rmSync(root,{recursive:true,force:true}));
  function laptop(name,caseId) {
    const dir=join(root,name), path=join(dir,"ecn.sqlite"), source=join(dir,"sources");
    mkdirSync(source,{recursive:true});
    writeFileSync(join(source,"manifest.json"),JSON.stringify({documents:[{
      id:"work",title:"Work instructions",revision:name,kind:"procedure",file:"work.md",
    }]}));
    writeFileSync(join(source,"work.md"),"# Work\nEdition "+name);
    const {version}=publish(dir), db=new DatabaseSync(path);
    try {
      memorySchema(db);
      db.prepare("INSERT INTO approval_memory VALUES (?,?,?,?,?)").run("case",caseId,1,null,JSON.stringify({reason:name}));
    } finally { db.close(); }
    return {capture:localKnowledge(dir,path),version};
  }
  const store=mongoKnowledgeStore(collections()), a=laptop("A","11"), b=laptop("B","22");
  await migrateKnowledge(store,a.capture);
  const imported=await migrateKnowledge(store,b.capture);
  assert.equal(imported.active,a.version);
  const head=await store.requiredHead(), rows=await store.readRows(head.memory,memoryTables);
  assert.deepEqual(rows.approval_memory.map(r=>r.entry_key),["11","22"]);
  assert.ok((await migrateKnowledge(store,b.capture,{verify:true})).alreadyImported);
  await assert.rejects(migrateKnowledge(store,laptop("C","11").capture),/Расходятся/);
  assert.deepEqual(await store.requiredHead(),head);
  await activateVersion(store,b.version);
  assert.equal((await migrateKnowledge(store,a.capture)).active,b.version);
  const out=join(root,"editor");
  await checkoutSources(store,out);
  const draft=join(out,"sources","work.md");
  assert.equal(readFileSync(draft,"utf8"),"# Work\nEdition B");
  writeFileSync(draft,"my edits");
  await assert.rejects(checkoutSources(store,out));
  assert.equal(readFileSync(draft,"utf8"),"my edits");
});

test("a published assignment is visible to a second runtime only until its source is revoked",async t=>{
  const store=mongoKnowledgeStore(collections());
  await seed(store);
  const a=createKnowledgeRuntime(store), b=createKnowledgeRuntime(store);
  const config={jarvisEnabled:true,jarvisArchiveEnabled:true,token:"synthetic",archiveSheetId:ECN_ARCHIVE_SHEET_ID,archiveNumberColumnId:ECN_ARCHIVE_NUMBER_COLUMN_ID};
  const sheet=syntheticArchive();
  const email="engineer@example.test";
  for (const id of [8101,8102]) updateArchiveCell(sheet,id,"Engineering Contact",email);
  updateArchiveCell(sheet,8102,"Engineering Contact approval","Approved");
  updateArchiveCell(sheet,8102,"Quality Contact approval","");
  const reader=createArchiveReader(config,async(url,options)=>archiveResponse(sheet,url,options.method));
  const archive=createSharedArchiveService(config,a,reader);
  t.after(async()=>{await archive.close();await a.close();await b.close();});
  const row={id:"99",description:csdRequest,ecnType:"Change",site:"0071",itemNumber:"SYNTHETIC-ITEM"};
  const groups=[{department:"Engineering",options:[{email}]}];
  const plan={choices:[{department:"Engineering",email:""}]};
  async function proposed(){
    await b.refresh();
    return withArchiveContacts(plan,row,groups,loadKnowledge(b)).choices[0].email;
  }
  await archive.scan({});
  assert.equal(await proposed(),"");
  await archive.publish({items:[{id:"8101",revision:1},{id:"8102",revision:1}]});
  assert.equal(await proposed(),email);
  await archive.decide("revoke",{id:"8101",revision:2});
  assert.equal(await proposed(),"");
});

test("two agents share manual archive decisions, approved search editions and approval corrections",async t=>{
  const store=mongoKnowledgeStore(collections()), official=await seed(store);
  const a=createKnowledgeRuntime(store), b=createKnowledgeRuntime(store);
  const config={jarvisEnabled:true,jarvisArchiveEnabled:true,token:"synthetic",archiveSheetId:ECN_ARCHIVE_SHEET_ID,archiveNumberColumnId:ECN_ARCHIVE_NUMBER_COLUMN_ID};
  const sheet=syntheticArchive(), reader=createArchiveReader(config,async(url,options)=>archiveResponse(sheet,url,options.method));
  const left=createSharedArchiveService({...config,knowledgeSource:a},a,reader), right=createSharedArchiveService({...config,knowledgeSource:b},b,reader);
  t.after(async()=>{await left.close();await right.close();await a.close();await b.close();});
  await a.refresh(); await b.refresh();
  assert.equal(knowledgeVersion(a),official);
  await left.scan({});
  const review=await right.detail("8101");
  assert.equal(review.state,"draft");
  await right.publish({items:[{id:review.id,revision:review.revision}]});
  await a.refresh();
  assert.ok(loadKnowledge(a).documents.some(doc=>doc.archive));
  const published=await left.detail(review.id);
  await assert.rejects(right.decide("revoke",{id:review.id,revision:review.revision}),{status:409});
  await left.decide("revoke",{id:review.id,revision:published.revision});
  await b.refresh();
  assert.equal(knowledgeVersion(b),official);
  const save=db=>db.prepare("INSERT INTO approval_memory VALUES (?,?,?,?,?)").run("case","111",1,null,"{}");
  await a.mutateMemory(save);
  await b.refresh();
  assert.equal(b.memoryDb.prepare("SELECT version FROM approval_memory WHERE entry_key='111'").get().version,1);
  const before=await store.head();
  await b.mutateMemory(db=>db.prepare("INSERT INTO approval_memory VALUES (?,?,?,?,?)").run("case","111",2,null,"{}"));
  await assert.rejects(store.commit({memory:before.memory},{memory:before.memory}),{status:409});
  await a.refresh();
  assert.equal(a.memoryDb.prepare("SELECT max(version) AS v FROM approval_memory").get().v,2);
});
