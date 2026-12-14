import { randomBytes, randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";

const week=7*86400000;

export function openTelegramLedger(filename,{botId,pairs},now=Date.now,operations) {
  const db=operations?.database("main") ?? new DatabaseSync(filename);
  const instance=randomUUID();
  db.exec(`PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL;
    CREATE TABLE IF NOT EXISTS tg_bot(bot TEXT PRIMARY KEY, offset INTEGER DEFAULT 0, received INTEGER DEFAULT 0,
      poller TEXT, poll_until INTEGER DEFAULT 0, send_after INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS tg_peers(bot TEXT,peer TEXT, initialized INTEGER DEFAULT 0, context TEXT, PRIMARY KEY(bot,peer));
    CREATE TABLE IF NOT EXISTS tg_inbox(bot TEXT, update_id INTEGER, peer TEXT NOT NULL, request TEXT NOT NULL, at INTEGER NOT NULL,
      state TEXT NOT NULL DEFAULT 'ready', owner TEXT, lease INTEGER, PRIMARY KEY(bot,update_id));
    CREATE TABLE IF NOT EXISTS tg_outbox(id INTEGER PRIMARY KEY,bot TEXT NOT NULL,peer TEXT NOT NULL,event TEXT NOT NULL,
      spec TEXT NOT NULL,state TEXT NOT NULL,due INTEGER NOT NULL,attempts INTEGER DEFAULT 0,lease INTEGER, message_id INTEGER,
      UNIQUE(bot,peer,event));
    CREATE INDEX IF NOT EXISTS tg_ready ON tg_outbox(bot,state,due);
    CREATE INDEX IF NOT EXISTS tg_message ON tg_outbox(bot,peer,message_id);
    CREATE TABLE IF NOT EXISTS tg_buttons(code TEXT PRIMARY KEY, delivery INTEGER NOT NULL REFERENCES tg_outbox(id),
      binding TEXT NOT NULL, expires INTEGER NOT NULL, used INTEGER DEFAULT 0);
    CREATE INDEX IF NOT EXISTS tg_button_expiry ON tg_buttons(expires);
    CREATE TABLE IF NOT EXISTS tg_quiet(bot TEXT,peer TEXT,task TEXT,version TEXT,until_at INTEGER,PRIMARY KEY(bot,peer,task));`);

  function tx(work) {
    db.exec("BEGIN IMMEDIATE");
    try { const result=work();db.exec("COMMIT");return result; }
    catch(error){db.exec("ROLLBACK");throw error;}
  }
  const insert=db.prepare("INSERT OR IGNORE INTO tg_outbox(bot,peer,event,spec,state,due) VALUES (?,?,?,?,?,?)");
  const enqueue=(peer,key,spec,state="ready",due=now())=>insert.run(botId,peer,key,JSON.stringify(spec),state,due).changes;
  const bot=()=>db.prepare("SELECT * FROM tg_bot WHERE bot=?").get(botId);
  tx(()=>{
    db.prepare("INSERT OR IGNORE INTO tg_bot(bot) VALUES (?)").run(botId);
    for(const {peer} of db.prepare("SELECT peer FROM tg_peers WHERE bot=?").all(botId)) {
      if(pairs.includes(peer)) continue;
      db.prepare("DELETE FROM tg_buttons WHERE delivery IN (SELECT id FROM tg_outbox WHERE bot=? AND peer=?)").run(botId,peer);
      db.prepare("UPDATE tg_outbox SET state='skipped' WHERE bot=? AND peer=? AND state='ready'").run(botId,peer);
      db.prepare("UPDATE tg_inbox SET state='done',request='{}' WHERE bot=? AND peer=?").run(botId,peer);
      db.prepare("DELETE FROM tg_quiet WHERE bot=? AND peer=?").run(botId,peer);
      db.prepare("DELETE FROM tg_peers WHERE bot=? AND peer=?").run(botId,peer);
    }
    for(const peer of pairs) db.prepare("INSERT OR IGNORE INTO tg_peers(bot,peer) VALUES (?,?)").run(botId,peer);
  });

  function pollLease() {
    return !!db.prepare("UPDATE tg_bot SET poller=?,poll_until=? WHERE bot=? AND (poller=? OR poll_until<=?)")
      .run(instance,now()+45000,botId,instance,now()).changes;
  }
  function offset() {const b=bot();return now()-b.received>=week ? 0 : b.offset;}
  function ingest(updates,decode) {
    return tx(()=>{
      const acks=[];
      const b=bot();
      if(b.poller!==instance || b.poll_until<=now()) return acks;
      let next=offset();
      for(const update of updates) {
        const id=update?.update_id;
        if(!Number.isSafeInteger(id) || id<next || id<0) continue;
        next=id+1;
        const input=decode(update);
        if(!input || !pairs.includes(input.peer)) continue;
        const inserted=db.prepare("INSERT OR IGNORE INTO tg_inbox(bot,update_id,peer,request,at) VALUES (?,?,?,?,?)")
          .run(botId,id,input.peer,JSON.stringify(input.request),now());
        if(inserted.changes && input.ack) acks.push(input.ack);
      }
      if(next!==offset()) db.prepare("UPDATE tg_bot SET offset=?,received=? WHERE bot=?").run(next,now(),botId);
      return acks;
    });
  }
  function claimInput() {
    return tx(()=>{
      const row=db.prepare("SELECT * FROM tg_inbox WHERE bot=? AND state<>'done' ORDER BY at,update_id LIMIT 1").get(botId);
      if(!row || !pairs.includes(row.peer) || (row.state==="working" && row.lease>now())) return null;
      db.prepare("UPDATE tg_inbox SET state='working',owner=?,lease=? WHERE bot=? AND update_id=?")
        .run(instance,now()+300000,botId,row.update_id);
      return {...row,request:JSON.parse(row.request)};
    });
  }
  function observe(facts, snapshotReady=true) {
    tx(()=>{
      for(const peer of pairs) {
        const {initialized}=db.prepare("SELECT initialized FROM tg_peers WHERE bot=? AND peer=?").get(botId,peer);
        for(const fact of facts) {
          let state=(initialized || fact.kind==="monitor") && !isQuiet(peer,fact) ? "ready" : "skipped";
          if(fact.kind==="review" && state==="ready") {
            const merged=db.prepare("UPDATE tg_outbox SET spec=? WHERE bot=? AND peer=? AND event=? AND state='ready'")
              .run(JSON.stringify({...fact,kind:"arrivalReady"}),botId,peer,"arrival/"+fact.rowId);
            if(merged.changes) state="skipped";
          }
          if(fact.kind==="discussion" && db.prepare("SELECT 1 FROM tg_outbox WHERE bot=? AND peer=? AND event=? AND state='ready'")
            .get(botId,peer,"arrival/"+fact.rowId)) state="skipped";
          enqueue(peer,fact.key,fact,state);
          if(fact.taskId) {
            db.prepare(`UPDATE tg_outbox SET spec=? WHERE bot=? AND peer=? AND event=? AND state='ready'
              AND json_extract(spec,'$.sourceVersion') IS NOT ?`).run(JSON.stringify(fact),botId,peer,fact.key,fact.sourceVersion);
          }
        }
        if(!initialized && snapshotReady) db.prepare("UPDATE tg_peers SET initialized=1 WHERE bot=? AND peer=?").run(botId,peer);
      }
      db.prepare("DELETE FROM tg_buttons WHERE expires<=?").run(now());
    });
  }
  function button(peer,code,messageId) {
    const row=db.prepare(`SELECT b.binding,b.used FROM tg_buttons b JOIN tg_outbox o ON o.id=b.delivery
      WHERE b.code=? AND o.bot=? AND o.peer=? AND b.expires>? AND o.state='sent' AND o.message_id=?`)
      .get(code,botId,peer,now(),messageId);
    return row && {...JSON.parse(row.binding),used:!!row.used};
  }
  function context(peer,messageId) {
    if(messageId) {
      const row=db.prepare("SELECT spec FROM tg_outbox WHERE bot=? AND peer=? AND message_id=?").get(botId,peer,messageId);
      const spec=row && JSON.parse(row.spec);
      return spec?.target || (spec?.taskId ? {taskId:spec.taskId,sourceVersion:spec.sourceVersion} : null);
    }
    const row=db.prepare("SELECT context FROM tg_peers WHERE bot=? AND peer=?").get(botId,peer);
    return JSON.parse(row?.context || "null");
  }
  function finishInput(input,{view,target,quiet,consume}) {
    return tx(()=>{
      const done=db.prepare("UPDATE tg_inbox SET state='done',request='{}',owner=NULL,lease=NULL WHERE bot=? AND update_id=? AND owner=? AND state='working'")
        .run(botId,input.update_id,instance);
      if(!done.changes)return;
      if(consume)db.prepare("UPDATE tg_buttons SET used=1 WHERE code=?").run(consume);
      if(target!==undefined) db.prepare("UPDATE tg_peers SET context=? WHERE bot=? AND peer=?").run(JSON.stringify(target),botId,input.peer);
      if(quiet) {
        const {taskId,sourceVersion,until}=quiet;
        db.prepare("INSERT OR REPLACE INTO tg_quiet VALUES (?,?,?,?,?)").run(botId,input.peer,taskId,sourceVersion,until);
        db.prepare(`UPDATE tg_outbox SET state='skipped' WHERE bot=? AND peer=? AND state='ready'
          AND json_extract(spec,'$.taskId')=? AND (json_extract(spec,'$.kind')='reminder' OR
            (json_extract(spec,'$.kind')<>'reply' AND json_extract(spec,'$.sourceVersion')=?))`)
          .run(botId,input.peer,taskId,sourceVersion);
        if(until!==null)enqueue(input.peer,"reminder/"+input.update_id,{kind:"reminder",taskId,sourceVersion}, "ready",until);
      }
      if(view)enqueue(input.peer,"reply/"+input.update_id,{kind:"reply",...view,target:target || null});
    });
  }
  function claimOutput(factsReady=true, unavailable=[]) {
    return tx(()=>{
      db.prepare("UPDATE tg_outbox SET state='unknown' WHERE bot=? AND state='sending' AND lease<=?").run(botId,now());
      if(bot().send_after>now()) return null;
      const row=db.prepare(`SELECT * FROM tg_outbox WHERE bot=? AND state='ready' AND due<=?
        AND (? OR json_extract(spec,'$.key') IS NULL)
        AND json_extract(spec,'$.kind') NOT IN (SELECT value FROM json_each(?))
        ORDER BY (json_extract(spec,'$.kind')='reply') DESC,due,id LIMIT 1`).get(botId,now(),Number(factsReady),JSON.stringify(unavailable));
      if(!row || !pairs.includes(row.peer)) return null;
      db.prepare("UPDATE tg_outbox SET state='sending',attempts=attempts+1,lease=? WHERE id=?").run(now()+30000,row.id);
      db.prepare("UPDATE tg_bot SET send_after=? WHERE bot=?").run(now()+2000,botId);
      return {...row,spec:JSON.parse(row.spec)};
    });
  }
  function isQuiet(peer,spec) {
    if(!spec.taskId || spec.kind==="reply") return false;
    const q=db.prepare("SELECT until_at FROM tg_quiet WHERE bot=? AND peer=? AND task=? AND version=?").get(botId,peer,spec.taskId,spec.sourceVersion);
    if(!q)return false;
    return q.until_at===null || q.until_at>now();
  }
  function keyboard(row,buttons) {
    return tx(()=>{
      const keys=[];
      for(const line of buttons || []) {
        const cells=[];
        for(const {text,binding,expires} of line) {
          const code=randomBytes(16).toString("base64url");
          db.prepare("INSERT INTO tg_buttons(code,delivery,binding,expires) VALUES (?,?,?,?)")
            .run(code,row.id,JSON.stringify(binding),Math.min(expires || Infinity,now()+week));
          cells.push({text,callback_data:code});
        }
        if(cells.length)keys.push(cells);
      }
      return keys;
    });
  }
  function delivered(id,state,messageId=null,retryAt=0,sentSpec=null) {
    tx(()=>{
      const changed=db.prepare("UPDATE tg_outbox SET state=?,message_id=?,due=?,spec=COALESCE(?,spec),lease=NULL WHERE id=? AND bot=? AND state IN ('sending','unknown')")
        .run(state,messageId,retryAt,sentSpec ? JSON.stringify(sentSpec) : null,id,botId);
      if(!changed.changes)return;
      if(state==="sent"){
        const delivery=db.prepare("SELECT peer,spec FROM tg_outbox WHERE id=?").get(id);
        const {peer}=delivery, spec=JSON.parse(delivery.spec);
        if(spec.taskId){
          const previous=context(peer);
          const next=!previous || previous.taskId===spec.taskId ? {taskId:spec.taskId,sourceVersion:spec.sourceVersion} : {ambiguous:true};
          db.prepare("UPDATE tg_peers SET context=? WHERE bot=? AND peer=?").run(JSON.stringify(next),botId,peer);
        }
        if(spec.noticeKey){
          enqueue(peer,spec.noticeKey,{kind:"receipt"},"skipped");
          db.prepare("UPDATE tg_outbox SET state='skipped' WHERE bot=? AND peer=? AND event=? AND state='ready'")
            .run(botId,peer,spec.noticeKey);
        }
      }
      if(state==="ready") {
        db.prepare("DELETE FROM tg_buttons WHERE delivery=?").run(id);
        db.prepare("UPDATE tg_bot SET send_after=MAX(send_after,?) WHERE bot=?").run(retryAt,botId);
      }
    });
  }
  function counts() {
    const rows=db.prepare("SELECT state,COUNT(*) AS n FROM tg_outbox WHERE bot=? AND state IN ('ready','unknown','failed') GROUP BY state").all(botId);
    return Object.fromEntries(rows.map(r=>[r.state,r.n]));
  }
  return {pollLease,offset,ingest,claimInput,observe,context,button,finishInput,claimOutput,isQuiet,keyboard,delivered,counts,
    close(){db.prepare("UPDATE tg_bot SET poll_until=0 WHERE bot=? AND poller=?").run(botId,instance);db.close();}};
}
