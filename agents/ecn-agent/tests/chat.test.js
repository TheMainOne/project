import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { openStore } from "../src/store.js";
import { jarvisSettings } from "../src/config.js";
import { createChat } from "../src/chat/service.js";
import { parseQuestion } from "../src/chat/query.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

function request(question,thread,extra={}) {
  return {threadId:thread?.id || randomUUID(),requestId:randomUUID(),
    previousRequestId:thread?.turns.at(-1).requestId || null,question,...extra};
}
function setup(t) {
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  t.after(()=>store.close());
  const sheet=normalizedSheet();
  const first=sheet.rows[0];
  Object.assign(first,{itemNumber:"1008051",description:"Create a CSD for a flask."});
  sheet.rows.push({...first,id:"1001",rowNumber:2,ecnNumber:"20261117-02",itemNumber:"2002334",description:"Unrelated line.",status:"Sent for Approvals"});
  store.saveSheet(sheet,store.beginRun());
  const items=["Engineering","Quality"].map((department,i)=>({department,status:"pending",level:1,days:5+i,rowId:"1001",
    draft:"Please check "+department+".",basis:"hidden",operationId:"hidden"}));
  const fail=()=>assert.fail("chat must not perform an external write");
  return {store,config:{publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),language:"en"},
    monitor:{status:()=>({state:"watching"})},jarvis:{getStatus:()=>({enabled:true}),listTasks:()=>[],actions:{propose:fail,confirm:fail}},
    approvals:{detail:()=>({plan:{choices:[{department:"Quality",reason:"Example recommendation",source:"Example basis"}]}}),generate:fail},
    approvalMonitor:{overview:()=>({items,remindersEnabled:true}),summary:()=>({}),confirm:fail,verify:fail}};
}
async function panel(t,enabled=true) {
  const deps=setup(t);
  deps.config.jarvisChatEnabled=enabled;
  const server=createPanelServer(deps);
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{const end=once(server,"close");server.close();server.closeAllConnections();await end;});
  const base="http://127.0.0.1:"+server.address().port;
  return {
    store:deps.store,
    get:path=>fetch(base+path),
    post:(input,suffix="",headers={})=>fetch(base+"/api/jarvis/chat"+suffix,{method:"POST",
      headers:{origin:base,"X-ECN-UI":"1","Content-Type":"application/json",...headers},body:JSON.stringify(input)}),
  };
}

test("bilingual questions, filters, duration boundaries, clarification and context",()=>{
  const examples=[
    ["Какие ECN сейчас задерживает Engineering?",{intent:"pending",overdue:true,department:"Engineering"}],
    ["Покажи все изменения материала 1008051 за последний год",{intent:"material",material:"1008051",daysBack:365}],
    ["Which ECNs need my attention?",{intent:"summary"}],
    ["Which ECNs are approved?",{intent:"approved"}],
    ["Кто уже согласовал 20261117-01?",{intent:"approved",ecn:"20261117-01"}],
    ["Какие ECN я могу закрыть сегодня?",{intent:"closure"}],
    ["Какие согласования просрочены?",{intent:"pending",overdue:true}],
    ["Prepare reminders for approvals pending for over 5 business days.",{intent:"reminders",minDays:6}],
    ["Подготовь напоминания всем, кто задерживает согласование больше недели",{intent:"reminders",minDays:6}],
    ["Подготовь напоминания по согласованиям, которые ждут решения больше 5 рабочих дней.",{intent:"reminders",minDays:6}],
    ["Engineering approval pending at least five days",{intent:"pending",department:"Engineering",minDays:5}],
    ["Покажи комментарии от Jane Smith",{intent:"comments",search:"Jane Smith"}],
    ["Покажи вложения 20261117-01",{intent:"attachments",ecn:"20261117-01"}],
    ["Какие ECN на этапе Initial Review?",{intent:"initial"}],
    ["What are the procedures for SAP?",{intent:"explain"}],
    ["Закрой 20261117-02",{intent:"readonly"}],
    ["Send the reminder",{intent:"readonly"}],
  ];
  for (const [question,expected] of examples) assert.deepEqual(parseQuestion(question),expected,question);
  const query=parseQuestion("Какие согласования ждём от Engineering больше пяти дней?");
  assert.deepEqual(parseQuestion("А у Quality?",{query}),{intent:"pending",department:"Quality",minDays:6});
  assert.deepEqual(parseQuestion("Which ECNs are awaiting approval?",{rowId:"1000"}),{intent:"pending"});
  assert.deepEqual(parseQuestion("Почему предложен отдел Quality?",{rowId:"1000"}),{intent:"why",department:"Quality",rowId:"1000"});
  assert.deepEqual(parseQuestion("Who still needs to approve it?",{rowId:"1000"}),{intent:"pending",rowId:"1000"});
});

test("panel keeps a conversation through reloads, narrows filters, creates only drafts, rejects stale writes and removes the selected thread",async t=>{
  const {get,post,store}=await panel(t);
  const url="/api/jarvis/chat";
  assert.equal((await get("/jarvis/chat")).status,200);
  assert.equal((await (await get("/api/state")).json()).chatEnabled,true);
  assert.equal((await (await get("/api/jarvis/status")).json()).chatEnabled,true);
  const init=await (await get(url+"?rowId=1000")).json();
  assert.equal(init.context.ecnNumber,"20261117-01");
  const first=request("Какие ECN задерживает Engineering?");
  const a=await (await post(first)).json();
  assert.match(a.turns[0].answer,/Engineering/);
  assert.doesNotMatch(a.turns[0].answer,/Quality/);
  const b=await (await post(request("А у Quality?",a))).json();
  assert.match(b.turns[1].answer,/Quality/);
  const draft=request("Подготовь напоминания",b);
  const c=await (await post(draft)).json();
  assert.equal(c.turns[2].drafts.length,1);
  assert.match(c.turns[2].drafts[0].url,/department=Quality/);
  assert.doesNotMatch(JSON.stringify(c),/hidden/);
  assert.deepEqual(await (await post(draft)).json(),c);
  assert.deepEqual(await (await get(url+"/"+a.id)).json(),c);
  assert.equal((await post(request("Show all",a))).status,409);
  assert.equal((await post({previousRequestId:first.requestId},"/"+a.id+"/delete")).status,409);
  assert.equal((await post({previousRequestId:draft.requestId},"/"+a.id+"/delete")).status,200);
  assert.equal(store.chat.list().length,0);
  assert.equal((await get(url+"/"+a.id)).status,404);
});

test("row scope survives a follow-up, requests missing identifiers, handles renamed rows and never approves",async t=>{
  const deps=setup(t),chat=createChat(deps);
  let thread=await chat.ask(request("Why was Quality suggested?"));
  assert.match(thread.turns[0].answer,/Specify an ECN/);
  thread=await chat.ask(request("20261117-01",thread));
  assert.match(thread.turns[1].answer,/Example recommendation/);
  assert.equal(thread.context.rowId,"1000");
  thread=await chat.ask(request("Одобри эту заявку",thread));
  assert.match(thread.turns[2].answer,/не отправляет/);
  const sheet=normalizedSheet();
  sheet.rows[0].ecnNumber="20261118-03";
  deps.store.saveSheet(sheet,deps.store.beginRun());
  thread=await chat.ask(request("Show the latest comments.",thread));
  assert.match(thread.turns[3].answer,/row changed/);
  assert.equal(thread.context,undefined);
});

test("a position in a filtered list resolves to the original row or asks for clarification",async t=>{
  const chat=createChat(setup(t));
  const list=await chat.ask(request("Which approvals are overdue?"));
  const invalid=await chat.ask(request("What about the third?",list));
  assert.match(invalid.turns.at(-1).answer,/not in the list/);
  const second=await chat.ask(request("А вторая?",invalid));
  assert.equal(second.context.rowId,"1001");
  assert.match(second.turns.at(-1).answer,/20261117-02/);
});

test("chat is optional, enforces same-origin JSON and rejects extra action or model arguments",async t=>{
  assert.throws(()=>jarvisSettings({JARVIS_CHAT_ENABLED:"sometimes"}));
  const off=await panel(t,false);
  for (const route of ["/jarvis/chat","/chat.js","/chat.css","/api/jarvis/chat"]) assert.equal((await off.get(route)).status,404);
  const {get,post,store}=await panel(t);
  const input=request("Help");
  for (const [headers,status] of [[{origin:"https://other.invalid"},403],[{"X-ECN-UI":""},403],[{"Content-Type":"text/plain"},415]])
    assert.equal((await post(input,"",headers)).status,status);
  for (const data of [{action:"confirm"},{useAi:1},{question:"  "},{question:"?".repeat(2001)},{rowId:1},{model:"another"},{requestId:"not-an-id"}])
    assert.equal((await post({...input,...data})).status,400);
  assert.equal((await get("/api/jarvis/chat?rowId=0")).status,400);
  assert.equal((await post({...input,rowId:"555"})).status,404);
  assert.equal((await post(input,"/"+input.threadId+"/confirm")).status,404);
  assert.deepEqual(store.chat.list(),[]);
});

function response(data) {
  return new Response(JSON.stringify({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(data)}]}]}));
}
test("AI is opt-out, limited to relevant excerpts, does not send a local-only turn, and accepts only traceable quotes",async t=>{
  const deps=setup(t),calls=[];
  deps.config.openaiKey="mock-key";
  deps.config.knowledgeSource={official:()=>({version:"v1",documents:[{id:"a",title:"Engineering SOP",revision:"1.0",kind:"procedure"}],
    sections:[{id:"s1",document:"a",heading:"CSD",text:"Use engineering review for CSD."}]}),edition:()=>null};
  const fetchImpl=async(_,options)=>{
    const payload=JSON.parse(options.body);
    calls.push(payload);
    assert.equal(payload.store,false);
    const data=JSON.parse(payload.input[0].content[0].text);
    const section=data.sources.find(s=>s.label.startsWith("Engineering SOP"));
    return response({answer:"Use engineering review for CSD.",citations:[{id:section.id,quote:"engineering review for CSD"}]});
  };
  const chat=createChat({...deps,fetchImpl});
  const first=await chat.ask(request("Private local phrase",null,{rowId:"1000",useAi:false}));
  assert.equal(first.turns[0].mode,"local");
  assert.equal(calls.length,0);
  const next=request("Explain the CSD procedure",first);
  const [a,b]=await Promise.all([chat.ask(next),chat.ask(next)]);
  assert.deepEqual(a,b);
  assert.equal(calls.length,1);
  assert.doesNotMatch(JSON.stringify(calls),/mock-key|Private local phrase|Unrelated line|2002334/);
  assert.equal(a.turns.at(-1).mode,"ai");
  assert.equal(a.turns.at(-1).sources[0].detail,"engineering review for CSD");
  assert.deepEqual(await chat.ask(next),a);
  assert.equal(calls.length,1);
  deps.config.jarvisChatAiEnabled=false;
  const local=createChat({...deps,fetchImpl});
  await local.ask(request("Explain the CSD procedure"));
  assert.equal(calls.length,1);
});

test("unverified quotes, unknown ECNs and OpenAI outages fall back to local evidence without side effects",async t=>{
  const deps=setup(t);
  deps.config.openaiKey="mock";
  deps.monitor.status=()=>({state:"error"});
  for (const reply of [
    {answer:"Unsupported",citations:[{id:"S1",quote:"invented quote"}]},
    {answer:"Unsupported ECN 20300101-01",citations:[{id:"S1",quote:"Create a CSD"}]},
    {answer:"Unsupported",citations:[{id:"S7",quote:"Create a CSD"}]},
    null,
  ]) {
    const chat=createChat({...deps,fetchImpl:async()=>reply ? response(reply) : new Response("",{status:503})});
    const result=await chat.ask(request("Explain this change",null,{rowId:"1000"}));
    assert.equal(result.turns[0].mode,"local");
    assert.match(result.turns[0].notice,/out of date/);
    assert.doesNotMatch(JSON.stringify(result),/Unsupported|invented|20300101/);
    assert.match(result.turns[0].sources[0].detail,/Create a CSD/);
  }
});
