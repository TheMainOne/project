import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { telegramSettings } from "../src/config.js";
import { createNotificationFeed } from "../src/notifications/feed.js";
import { decodeUpdate, parseCommand, reminderTime } from "../src/telegram/commands.js";
import { openTelegramLedger } from "../src/telegram/ledger.js";
import { createTelegramService } from "../src/telegram/service.js";
import { telegramConversation } from "../src/telegram/conversation.js";

const botId=12345, userId=77;
const settings={enabled:true,botId:String(botId),token:"12345:synthetic-test-only-token",pairs:["77:77"]};
const task=(n=1)=>({id:"synthetic-task-"+n,rowId:String(100+n),sourceVersion:"revision-"+n,eventId:n,
  ecnNumber:"20261130-"+String(n).padStart(2,"0"),status:"QUEUED",attempts:0,customer:"SECRET CUSTOMER",
  result:{sources:[{id:"private-source"}],analysis:{draftComment:"Internal comment"}}});

test("an answer from another channel requires a particular question and a fresh explicit Telegram confirmation",async()=>{
  const row=task(),config={jarvisCommunicationEnabled:true,port:4310,followupEmail:"operator@example.test"};
  const selection=[{key:"first",basis:"v1",subject:"Private drawing",note:"Sensitive note"},{key:"second",basis:"v2",subject:"Private deadline"}];
  let open=selection, pending,marked=[];
  const jarvis={listTasks:()=>[row],getTask:()=>row,getStatus:()=>({}),actions:{list:()=>[]}};
  const store={row:()=>({id:row.rowId}),readRows:()=>[{id:row.rowId}],latestCommentEvents:()=>[]};
  const feed=createNotificationFeed({jarvis,store,config,followups:{
    overview:()=>({requests:open,items:open.length ? [{rowId:row.rowId,sourceId:"s"}] : [],audit:[]}),
    act:(op,ref)=>{assert.equal(op,"answer");assert.deepEqual(ref,{rowId:row.rowId,key:"second",basis:"v2",channel:"teams",note:""});
      marked.push(ref.key);open=open.filter(q=>q.key!==ref.key);},
  }});
  const chat=telegramConversation({jarvis,feed,config,ledger:{button:()=>pending}});
  const intent=parseCommand("я уже получил ответ по Teams #1");assert.deepEqual(intent,{op:"answerReceived",channel:"teams",alias:"1"});
  const handle=request=>chat.handle({peer:"77:77",request});
  const choose=await handle({intent});assert.deepEqual(choose.view.buttons.flat().map(b=>b.text),["Вопрос 1","Вопрос 2"]);
  const cancel=parseCommand("Не отправляй этот комментарий, я уже получил ответ по Teams #1");
  assert.deepEqual((await handle({intent:cancel})).view.buttons,choose.view.buttons);
  pending=choose.view.buttons[1][0].binding;
  const prompt=await handle({button:"opaque"});assert.equal(prompt.view.buttons[0][0].text,"Отметить ответ");
  assert.doesNotMatch(JSON.stringify([choose.view,prompt.view]),/Private|Sensitive/);
  assert.deepEqual(marked,[]);
  const chosen=pending;open=open.map(q=>({...q,basis:"expired"}));
  assert.match((await handle({button:"opaque"})).view.text,/актуальна/);assert.deepEqual(marked,[]);
  open=selection;pending=chosen;
  pending=(await handle({button:"opaque"})).view.buttons[0][0].binding;
  assert.equal((await handle({button:"opaque"})).consume,"opaque");
  assert.deepEqual(marked,["second"]);assert.equal(open[0].key,"first");
  const notice={kind:"followup",key:"followup/"+row.rowId+"/s",taskId:row.id,rowId:row.rowId,sourceVersion:row.sourceVersion};
  assert.ok(chat.notification(notice));open=[];assert.equal(chat.notification(notice),null);
});

function fixture(t,{followups,approvals}={}) {
  const dir=mkdtempSync(join(tmpdir(),"jarvis-telegram-test-"));
  const config={databasePath:join(dir,"test.sqlite"),port:4310,telegram:settings,numberingTimeZone:"America/New_York"};
  if(followups)config.followupEmail="operator@example.test";
  const rows=[],messages=[],updates=[],answers=[],offsets=[],attempts=[];
  let now=Date.parse("2026-11-30T20:00:00Z"),failNext,seq=100,service;
  const jarvis={listTasks:()=>rows,getTask:id=>rows.find(r=>r.id===id),getStatus:()=>({}),actions:{list:()=>[]}};
  const store={getMeta:()=>"synthetic-snapshot",tasks:{materialize(){}},readRows:()=>[],latestCommentEvents:()=>[]};
  function open(){
    service=createTelegramService({config,store,jarvis,followups,approvals,now:()=>now,fetchImpl:async(address,opts)=>{
      const url=new URL(address), data=JSON.parse(opts.body);
      assert.equal(url.origin,"https://api.telegram.org");
      assert.equal(opts.redirect,"error");
      const ok=result=>Response.json({ok:true,result});
      if(url.pathname.endsWith("/getUpdates")){
        offsets.push(data.offset);
        return ok(updates.filter(u=>u.update_id>=data.offset));
      }
      if(url.pathname.endsWith("/answerCallbackQuery")){answers.push(data.callback_query_id);return ok(true);}
      assert.ok(url.pathname.endsWith("/sendMessage"));
      attempts.push(data);
      if(failNext){const failure=failNext;failNext=null;return failure();}
      const message={...data,message_id:messages.length+1,chat:{id:Number(data.chat_id)},from:{id:botId,is_bot:true}};
      messages.push(message);return ok(message);
    }});
  }
  open();
  t.after(async()=>{await service.close();rmSync(dir,{recursive:true,force:true});});
  async function tick(delta=2100){now+=delta;await service.runOnce();}
  function push(data){updates.push({update_id:++seq,...data});}
  function send(text,from=userId,chat=userId,extra={}){
    push({message:{from:{id:from,is_bot:false},chat:{id:chat},text,...extra}});
  }
  function click(message,label,opts={}){
    const key=message.reply_markup.inline_keyboard.flat().find(b=>b.text===label);
    assert.ok(key,label);
    push({callback_query:{id:"cb-"+(seq+1),from:{id:opts.from??userId},message:{
      message_id:opts.messageId??message.message_id,chat:{id:opts.chat??userId},
      from:{id:opts.bot??botId,is_bot:true}},data:key.callback_data}});
  }
  return {config,rows,messages,updates,answers,offsets,attempts,jarvis,store,send,click,tick,
    scan:()=>service.scan(),poll:()=>service.pollOnce(),status:()=>service.status(),
    setClock:iso=>{now=Date.parse(iso);},failure:fn=>{failNext=fn;},restart:async()=>{await service.close();open();}};
}

test("Telegram suspends polling and delivery outside working hours and resumes pending work",async t=>{
  const f=fixture(t);
  let allowed=false;
  f.config.automationAllowed=()=>allowed;
  f.send("/help");
  await f.poll();await f.tick();
  assert.deepEqual(f.offsets,[]);
  allowed=true;
  await f.poll();
  assert.equal(f.offsets.length,1);
  allowed=false;
  await f.tick();
  assert.deepEqual(f.attempts,[]);
  allowed=true;
  await f.tick();
  assert.equal(f.messages.length,1);
});

test("Telegram stays off by default and validates recipient pairs without exposing credentials",async()=>{
  assert.deepEqual(telegramSettings({}),{enabled:false});
  let called=false;
  const off=createTelegramService({config:{telegram:{enabled:false}},fetchImpl:()=>{called=true;}});
  off.start();await off.close();assert.equal(called,false);
  const env={JARVIS_ENABLED:"true",JARVIS_TELEGRAM_ENABLED:"true",JARVIS_TELEGRAM_BOT_TOKEN:settings.token,
    JARVIS_TELEGRAM_RECIPIENTS:"77:77,88:-999,77:77"};
  assert.deepEqual(telegramSettings(env).pairs,["77:77","88:-999"]);
  for(const broken of [{JARVIS_ENABLED:"false"},{JARVIS_TELEGRAM_BOT_TOKEN:"bad"},{JARVIS_TELEGRAM_RECIPIENTS:"77"},
    {JARVIS_TELEGRAM_RECIPIENTS:"77:0"}]){
    assert.throws(()=>telegramSettings({...env,...broken}),e=>!e.message.includes(settings.token));
  }
  const pairs={...settings,pairs:["77:77","88:-999"]};
  const msg=(id,chat)=>({message:{text:"help",from:{id},chat:{id:chat}}});
  assert.equal(decodeUpdate(msg(77,-999),pairs),null);
  assert.equal(decodeUpdate(msg(88,77),pairs),null);
  assert.equal(decodeUpdate(msg(88,-999),pairs).peer,"88:-999");
});

test("one anonymized arrival, durable snooze, one reminder next morning after restart",async t=>{
  const f=fixture(t);
  f.rows.push(task(40));f.scan();await f.tick(); // Historical rows are the recipient's baseline.
  assert.equal(f.messages.length,0);
  const fresh=task(41);fresh.status="COMPLETED";f.rows.push(fresh);
  f.scan();await f.tick();f.scan();await f.tick();
  assert.equal(f.messages.length,1);
  const alert=f.messages[0];
  assert.match(alert.text,/новая задача ECN.*Разбор готов.*#41/);
  assert.ok(alert.protect_content);
  assert.ok(alert.link_preview_options.is_disabled);
  assert.doesNotMatch(JSON.stringify(alert),/SECRET|private-source|20261130|Internal comment/);
  f.click(alert,"Напомнить завтра");
  await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/2026-12-01 в 09:00/);
  await f.restart();f.scan();await f.poll();
  assert.equal(f.offsets.at(-1),102);
  assert.equal(f.answers.length,1);
  f.setClock("2026-12-01T13:59:59Z");await f.tick(0);
  assert.equal(f.messages.length,2);
  f.setClock("2026-12-01T14:00:00Z");await f.tick(0);
  assert.match(f.messages[2].text,/напоминание · #41/i);
  await f.restart();await f.tick();assert.equal(f.messages.length,3);
  f.click(alert,"Напомнить завтра");await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/уже обработана/);
});

test("explicit ambiguity, reply context, authorization, message binding and stale revisions",async t=>{
  const f=fixture(t);
  f.rows.push(task(1),task(2));f.scan();
  f.send("show details",55,77);f.send("show details",77,55);
  await f.poll();await f.tick();assert.equal(f.messages.length,0);
  f.send("show details");await f.poll();await f.tick();
  const choices=f.messages.at(-1);
  assert.match(choices.text,/Уточни/);
  const label=choices.reply_markup.inline_keyboard[0][0].text;
  f.click(choices,label,{bot:1});f.click(choices,label,{from:55});
  await f.poll();await f.tick();assert.equal(f.messages.length,1);
  f.click(choices,label,{messageId:1234});await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/устарела/);
  f.click(choices,label);await f.poll();await f.tick();
  const detail=f.messages.at(-1);
  assert.match(detail.text,/Задача #1/);
  f.send("why Engineering?",77,77,{reply_to_message:detail});await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/Задача #1.*Источников.*1/);
  f.rows[0].sourceVersion="new-revision";
  f.click(detail,"Скрыть");await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/версия больше не актуальна/);
});

test("a queued arrival follows the first active row revision to delivery without duplicating the review",async t=>{
  const f=fixture(t);f.scan();
  const first=task();f.rows.push(first);f.scan();
  first.status="STALE";
  f.rows.push({...task(8),rowId:first.rowId,status:"COMPLETED"});
  await f.tick();
  const alert=f.messages[0];
  assert.match(alert.text,/новая задача.*Разбор готов.*#8/);
  f.scan();await f.tick();assert.equal(f.messages.length,1);
  f.send("details",77,77,{reply_to_message:alert});await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/Задача #8/);
});

test("confirmed Telegram flood control retries once while ambiguous delivery is never replayed, even after restart",async t=>{
  const f=fixture(t);f.scan();f.rows.push(task());f.scan();
  f.failure(()=>Response.json({ok:false,error_code:429,parameters:{retry_after:10}},{status:429}));
  await f.tick();assert.equal(f.attempts.length,1);
  await f.tick(9999);assert.equal(f.attempts.length,1);
  await f.tick(1);assert.equal(f.messages.length,1);
  f.rows.push(task(2));f.scan();
  f.failure(()=>{throw new TypeError("private provider error at "+settings.token);});
  await f.tick();assert.equal(f.status().deliveries.unknown,1);
  await f.restart();f.scan();await f.tick(300000);
  assert.equal(f.attempts.length,3);
  assert.doesNotMatch(JSON.stringify(f.status()),/synthetic-test-only|private provider/);
});

test("one reminder replaces queued events for the snoozed version and dismiss survives restart",async t=>{
  const f=fixture(t);f.scan();
  const row=task();f.rows.push(row);f.scan();await f.tick();
  const arrival=f.messages[0];
  row.status="COMPLETED";f.scan(); // Review is already queued when the user snoozes.
  f.click(arrival,"Напомнить завтра");await f.poll();await f.tick();
  await f.restart();f.setClock("2026-12-01T15:00:00Z");await f.tick();await f.tick();
  assert.deepEqual(f.messages.map(m=>m.text.includes("Готов разбор")), [false,false,false]);
  assert.match(f.messages[2].text,/напоминание/);
  f.send("Больше не напоминай #1");await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/скрыты/);
  f.store.latestCommentEvents=()=>[{rowId:row.rowId,id:100}];
  await f.restart();await f.tick();await f.tick();
  assert.equal(f.messages.length,4);
});

test("reply selection survives restart, duplicate ECN numbers require clarification and new alerts cannot silently retarget an action",async t=>{
  const f=fixture(t);f.scan();
  f.rows.push(task(1));f.scan();await f.tick();
  f.rows.push({...task(2),ecnNumber:f.rows[0].ecnNumber});f.scan();await f.tick();
  const second=f.messages[1];
  f.send("remind me tomorrow");await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/Уточни/);
  f.send("details "+f.rows[0].ecnNumber);await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/несколько задач/);
  await f.restart();
  f.send("remind me tomorrow",77,77,{reply_to_message:second});await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/#2.*Напомню/);
});

test("a written 'tomorrow' received after midnight uses the day the user sent it",async t=>{
  const f=fixture(t);
  f.rows.push(task());f.scan();
  f.setClock("2026-12-01T11:30:00Z");
  f.send("Remind me tomorrow #1",77,77,{date:Date.parse("2026-12-01T04:55:00Z")/1000});
  await f.poll();await f.tick();
  assert.match(f.messages[0].text,/2026-12-01 в 09:00/);
  f.setClock("2026-12-01T14:00:00Z");await f.tick(0);
  assert.match(f.messages[1].text,/напоминание/);
});

test("expiry, changed proposals and negative instructions cannot trigger an outbound action",async t=>{
  const f=fixture(t),row={...task(),status:"COMPLETED",needsConfirmation:true};f.rows.push(row);
  const a={id:"action-123",taskId:row.id,type:"comment.send",version:"v1",sourceVersion:row.sourceVersion,
    status:"WAITING_FOR_USER",expiresAt:"2026-11-30T20:30:00.000Z"};
  let writes=0;f.jarvis.actions={list:()=>[a],detail:()=>a,confirm(){writes++;return {status:"COMPLETED"};}};
  f.scan();
  f.send("Do not send this comment #1");await f.poll();await f.tick();
  const cancel=f.messages.at(-1);
  assert.ok(!cancel.reply_markup.inline_keyboard.flat().some(b=>b.text==="Подтвердить"));
  f.send("confirm #1");await f.poll();await f.tick();
  const old=f.messages.at(-1);a.version="v2";
  f.click(old,"Подтвердить");await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/актуальна/);
  f.send("confirm #1");await f.poll();await f.tick();
  const fresh=f.messages.at(-1);
  f.setClock("2026-11-30T20:30:00Z");
  f.click(fresh,"Подтвердить");await f.poll();await f.tick();
  assert.match(f.messages.at(-1).text,/устарела/);
  assert.equal(writes,0);
});

test("week-old follow-up query and threaded draft use the follow-up service and stage only the selected source",async t=>{
  const row={...task(3),status:"COMPLETED"},staged=[],asked=[];
  const reports={items:[{rowId:row.rowId,sourceId:"10",basis:"a",discussionId:"20",draft:"Confidential request one"},
    {rowId:row.rowId,sourceId:"11",basis:"b",operationId:"source-op",discussionId:"22",draft:"Confidential request two"}],audit:[],awaitingRowIds:[row.rowId]};
  const f=fixture(t,{followups:{overview:(_rows,_audit,days)=>{asked.push(days);return reports;}}});
  f.rows.push(row);f.jarvis.actions.propose=(input,key)=>{
    staged.push({input,key});return {id:"test-action",version:"v",type:"comment.send",status:"WAITING_FOR_USER",expiresAt:"2026-11-30T20:30:00Z"};
  };
  f.scan();f.send("Покажи все ECN, ожидающие ответа больше недели");await f.poll();await f.tick();
  assert.ok(asked.includes(7));assert.match(f.messages.at(-1).text,/семи дней/);
  f.send("Подготовь follow-up #3");await f.poll();await f.tick();
  assert.deepEqual(staged,[]);
  f.click(f.messages.at(-1),"Запрос 2");await f.poll();await f.tick();
  assert.deepEqual(staged.map(s=>s.input.payload),[{text:reports.items[1].draft,discussionId:"22",followup:{basis:"b",operationId:"source-op"}}]);
  assert.match(f.messages.at(-1).text,/&action=test-action/);
  assert.doesNotMatch(JSON.stringify(f.messages),/Confidential|discussionId/);
});

test("monitor error before the first snapshot and independent command handling during a source failure",async t=>{
  const f=fixture(t);f.jarvis.getStatus=()=>({monitorState:"error"});f.store.getMeta=()=>null;
  await f.tick();assert.match(f.messages[0].text,/ошибка синхронизации/);
  f.jarvis.getStatus=()=>({});f.store.getMeta=()=>"first-snapshot";f.rows.push(task());
  await f.tick();assert.equal(f.messages.length,1);
  f.store.latestCommentEvents=()=>{throw new Error("internal credential");};
  f.send("/help");await f.poll();await f.tick(16000);
  assert.match(f.messages.at(-1).text,/Я могу/);assert.match(f.status().error,/обновить список/);
  assert.doesNotMatch(JSON.stringify(f.status()),/credential/);
});

test("a second poller cannot steal the cursor and a crash cannot resend an in-flight message",t=>{
  const dir=mkdtempSync(join(tmpdir(),"tg-lease-test-")),db=join(dir,"test.sqlite");
  let now=100000;
  const a=openTelegramLedger(db,settings,()=>now),b=openTelegramLedger(db,settings,()=>now);
  t.after(()=>{a.close();b.close();rmSync(dir,{recursive:true,force:true});});
  assert.equal(a.pollLease(),true);assert.equal(b.pollLease(),false);
  a.ingest([{update_id:100}],()=>null);assert.equal(a.offset(),101);
  a.observe([]);a.observe([{kind:"arrival",key:"arrival/1",taskId:"one",sourceVersion:"1"}]);
  const sending=a.claimOutput();
  const key=a.keyboard(sending,[[{text:"test",binding:{op:"confirm"}}]])[0][0].callback_data;
  now+=46000;assert.equal(b.pollLease(),true);
  assert.equal(b.claimOutput(),null);assert.equal(b.counts().unknown,1);
  assert.equal(b.button("77:77",key,99),undefined);
  a.ingest([{update_id:102}],()=>null);assert.equal(b.offset(),101);
  now+=8*86400000;assert.equal(b.offset(),0);
  assert.equal(b.pollLease(),true);
  b.ingest([{update_id:50}],()=>null);assert.equal(b.offset(),51);
});

test("feed projects arrivals, reviews, pending proposed approvals, follow-ups, verified answers and monitor errors",()=>{
  const row={...task(),status:"COMPLETED",needsConfirmation:true};
  const report={items:[{rowId:row.rowId,sourceId:"topic"}],audit:[{status:"resolved",rowId:row.rowId,sourceId:"topic"}]};
  const feed=createNotificationFeed({jarvis:{listTasks:()=>[row],getStatus:()=>({monitorState:"error"}),actions:{
    list:()=>[{id:"a",version:"v",status:"WAITING_FOR_USER"}]}},config:{followupEmail:"synthetic@example.test"},
    store:{readRows:()=>[{id:row.rowId}],latestCommentEvents:()=>[{rowId:row.rowId,id:7}]},followups:{overview:()=>report},
    approvals:{readyPlans:()=>[{rowId:row.rowId,basis:"hash"}]}});
  const facts=feed.collect();
  assert.deepEqual(facts.map(f=>f.kind),["arrival","review","action","discussion","approvers","followup","answered","monitor"]);
  assert.equal(new Set(facts.map(f=>f.key)).size,facts.length);
  assert.doesNotMatch(JSON.stringify(facts),/SECRET|example.test|20261130|private-source/);
});

test("Russian and English intervals use the work timezone on DST changes",()=>{
  assert.deepEqual(parseCommand("Напомни #12 в пятницу"),{op:"snooze",weekday:5,alias:"12"});
  assert.deepEqual(parseCommand("Remind me in three days"),{op:"snooze",days:3});
  assert.deepEqual(parseCommand("Напомни #1 и #2 завтра"),{op:"clarify"});
  assert.deepEqual(parseCommand("draft a comment #7: Test"),{op:"draft",alias:"7",text:"Test"});
  assert.deepEqual(parseCommand("draft a comment #7: See 20261130-02"),{op:"draft",alias:"7",text:"See 20261130-02"});
  assert.deepEqual(parseCommand("В этом случае нужен только Quality. Production не требуется"),{op:"editApproval",only:2});
  assert.deepEqual(parseCommand("Which ECNs are waiting for a response for more than a week?"),{op:"followups",filter:"followups-week"});
  assert.deepEqual(parseCommand("Какие задачи на сегодня?"),{op:"list",filter:"today"});
  for(const [start,expected] of [["2026-03-07T18:00:00Z","2026-03-08T13:00:00.000Z"],["2026-10-31T18:00:00Z","2026-11-01T14:00:00.000Z"]]){
    assert.equal(new Date(reminderTime(Date.parse(start),{days:1},"America/New_York")).toISOString(),expected);
  }
});
