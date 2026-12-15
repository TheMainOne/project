import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { openStore } from "../src/store.js";
import { changed } from "../src/operations/model.js";
import { createProjection } from "../src/operations/projection.js";
import { mergeOperational, readLegacy } from "../src/operations/import.js";
import { SHEET_ID } from "./fixtures.js";

function request(n = 1, threadId = randomUUID(), previousRequestId = null) {
  const turn = {
    requestId:randomUUID(), question:"  Кто  согласует\nECN 20261125-02? ", answer:"Engineering",
    createdAt:new Date(Date.UTC(2026,11,15,9,n)).toISOString(), mode:"local",
    context:{rowId:"731"}, sources:[{label:"20261125-02",url:"/?row=731"}],
    drafts:[{label:"Engineering",text:"Please review.",url:"/jarvis/approval-monitor"}],
  };
  return {threadId, previousRequestId, turn};
}

function local(t) {
  const store = openStore(":memory:", SHEET_ID);
  t.after(() => store.close());
  return store.chat;
}

test("chat lists recent titles only and accepts a retried request without rewriting its answer", t => {
  const chat = local(t), first = request(1), other = request(2);
  const {threadId:id, turn} = first;
  assert.equal(chat.get(id), null);
  assert.deepEqual(chat.append(first), {id,title:"Кто согласует ECN 20261125-02?",updatedAt:turn.createdAt,turns:[turn],truncated:false});
  other.turn.question = "😀".repeat(110);
  chat.append(other);
  assert.deepEqual(chat.list(), [
    {id:other.threadId,title:"😀".repeat(95)+"…",updatedAt:other.turn.createdAt},
    {id,title:"Кто согласует ECN 20261125-02?",updatedAt:turn.createdAt},
  ]);
  const second = request(3,id,turn.requestId);
  second.turn.question = "And why?";
  const saved = chat.append(second);
  assert.equal(chat.list()[0].id, id);
  assert.deepEqual(chat.append({...first,turn:{...turn,answer:"changed"}}), saved);
  assert.deepEqual(chat.get(id).turns, [turn,second.turn]);
  assert.throws(() => chat.append({...first,turn:{...turn,question:"changed"}}), {status:409});
  assert.throws(() => chat.append({...first,threadId:randomUUID()}), {status:409});
  assert.throws(() => chat.append(request(4,id)), {status:409});
  assert.throws(() => chat.append(request(4,id,turn.requestId)), {status:409});
  assert.throws(() => chat.remove(id,turn.requestId), {status:409});
  chat.remove(id,second.turn.requestId);
  assert.equal(chat.get(id),null);
  assert.throws(() => chat.append(second), {status:409});
  assert.equal(chat.list().length,1);
});

test("retention keeps the latest 40 complete turns, preserves the title, and signals truncation", t => {
  const chat = local(t), first = request();
  const turns = [first.turn];
  const {id,title} = chat.append(first);
  for (let n=2; n<=42; n++) {
    const next = request(n,id,turns.at(-1).requestId);
    next.turn.question = "Question " + n;
    turns.push(next.turn);
    assert.equal(chat.append(next).truncated, n>40);
  }
  assert.deepEqual(chat.get(id).turns, turns.slice(-40));
  assert.equal(chat.get(id).title, title);
});

test("thread and UTF-8 storage quotas reject excess writes without deleting existing chats", t => {
  const chat = local(t), first = request();
  chat.append(first);
  const huge = request(2,first.threadId,first.turn.requestId);
  huge.turn.answer = "я".repeat(2*1024*1024);
  assert.throws(() => chat.append(huge), {status:429,code:"CHAT_FULL"});
  assert.deepEqual(chat.get(first.threadId).turns, [first.turn]);
  for (let n=2; n<=30; n++) chat.append(request(n));
  assert.throws(() => chat.append(request(31)), {status:429,code:"CHAT_FULL"});
  const next = request(31,first.threadId,first.turn.requestId);
  chat.append(next);
  chat.remove(first.threadId,next.turn.requestId);
  chat.append(request(32));
  assert.equal(chat.list().length,30);
});

test("stale Mongo projections roll back a racing reply and refresh before retrying or deleting", t => {
  const commits = [];
  function laptop() {
    let revision = 0;
    const projection = createProjection("main", changes => {
      if (revision !== commits.length) throw changed();
      commits.push(changes);
      revision++;
    });
    const refresh = () => {
      while (revision < commits.length) projection.apply(commits[revision++],false);
    };
    refresh();
    const store = openStore(null,SHEET_ID,{operations:{database:() => projection.database}});
    t.after(() => projection.dispose());
    return {chat:store.chat, refresh};
  }
  const first = laptop(), start = request();
  first.chat.append(start);
  const second = laptop();
  const next = request(2,start.threadId,start.turn.requestId);
  const racing = request(2,start.threadId,start.turn.requestId);
  const result = first.chat.append(next);
  const count = commits.length;
  assert.throws(() => second.chat.append(racing), {status:409});
  assert.equal(second.chat.get(start.threadId).turns.length,1);
  second.refresh();
  assert.throws(() => second.chat.append(racing), {status:409,code:"CHAT_CONFLICT"});
  assert.deepEqual(second.chat.append(next),result);
  assert.equal(commits.length,count);
  second.chat.remove(start.threadId,next.turn.requestId);
  first.refresh();
  assert.deepEqual(first.chat.list(),[]);
  assert.equal(commits.length,count+1);
  assert.equal(commits.at(-1)[0].row,null);
});

test("local conversations survive restart and migration even when the other laptop has a sheet snapshot", t => {
  const dir = mkdtempSync(join(tmpdir(),"jarvis-chat-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  function snapshot(name, input) {
    const config = {databasePath:join(dir,name+".sqlite"),sheetId:SHEET_ID,
      numberingDatabasePath:join(dir,"numbering.sqlite"),reviewDatabasePath:join(dir,"reviews.sqlite")};
    const store = openStore(config.databasePath,SHEET_ID);
    const saved = store.chat.append(input);
    store.close();
    const restored = openStore(config.databasePath,SHEET_ID);
    try { assert.deepEqual(restored.chat.get(input.threadId),saved); }
    finally { restored.close(); }
    assert.throws(() => openStore(config.databasePath,"different"), /Smartsheet/);
    const source = readLegacy(config);
    try { return source.tables; }
    finally { source.close(); }
  }
  const remote = request(), local = request();
  const cloud = snapshot("cloud",remote);
  cloud.main.meta.push({key:"lastSyncAt",value:JSON.stringify(remote.turn.createdAt)});
  const merged = mergeOperational(cloud,snapshot("local",local));
  const ids = merged.main.meta.map(row => JSON.parse(row.value)?.id).filter(Boolean);
  assert.deepEqual(ids.sort(),[remote.threadId,local.threadId].sort());
  const fork = snapshot("fork",request(3,remote.threadId));
  assert.throws(() => mergeOperational(cloud,fork), /meta/);
});
