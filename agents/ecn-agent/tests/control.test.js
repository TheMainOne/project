import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { jarvisSettings } from "../src/config.js";
import { createControl } from "../src/control/service.js";
import { createOrchestrator } from "../src/core/orchestrator.js";
import { policyMode } from "../src/core/policy-engine.js";
import { createPanelServer } from "../src/http.js";
import { createLearning } from "../src/learning/service.js";
import { createNumberer } from "../src/numbering.js";
import { createProjection } from "../src/operations/projection.js";
import { openStore } from "../src/store.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

const path="/api/jarvis/control";
const save=(changes,version=0)=>({version,confirmed:true,changes});
const setting=(data,key)=>data.settings.find(s=>s.key===key);
const defaults={
  ...jarvisSettings({JARVIS_ENABLED:"true",JARVIS_ACTIONS_ENABLED:"true",JARVIS_APPROVAL_REMINDERS_ENABLED:"true",
    JARVIS_ARCHIVE_ENABLED:"true",JARVIS_SAP_PLAN_ENABLED:"true",JARVIS_COMMUNICATION_ENABLED:"true"}),
  language:"en",publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),autoNumber:true,
  token:"fake-sheet-token",openaiKey:"fake-openai-key",followupEmail:"fake@example.org",
};

async function panel(t,overrides={},deviceName="Office",now=Date.now) {
  const config={...defaults,...overrides};
  await config.operations?.refresh();
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true,operations:config.operations});
  const numberer=createNumberer({enabled:()=>config.autoNumber,ledger:{assignments:()=>[]}});
  const monitor={status:()=>({state:"watching",numbering:numberer.status()})};
  const actions={outstanding:()=>[],confirm:()=>assert.fail("Unexpected dispatch"),close(){}};
  const jarvis=createOrchestrator({config,store,monitor,actions});
  const learning=createLearning({config,store});
  const control=createControl({config,store,monitor,jarvis,learning,deviceName,now});
  const server=createPanelServer({config,store,monitor,jarvis,control,learning,
    approvalMonitor:{overview:()=>({items:[]}),summary:()=>({})},archive:{list:()=>[]}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    const closed=once(server,"close");
    server.close();
    server.closeAllConnections();
    await closed;
    await control.close();
    await jarvis.close();
    store.close();
    config.operations?.dispose();
  });
  const base="http://127.0.0.1:"+server.address().port;
  const get=(route=path)=>fetch(base+route);
  const post=(data,headers={},route=path)=>fetch(base+route,{method:"POST",headers:{
    origin:base,"X-ECN-UI":"1","Content-Type":"application/json",...headers},body:JSON.stringify(data)});
  return {control,config,store,numberer,get,post,read:async route=>(await get(route)).json()};
}

test("implementation monitoring can be switched off independently of the existing checklist",async t=>{
  const {get,post,read,store}=await panel(t);
  const sheet=normalizedSheet();
  sheet.rows[0].status="Approved";
  sheet.commentsLoaded=true;
  store.saveSheet(sheet,store.beginRun());
  const path="/api/jarvis/implementation-monitor";
  assert.equal((await read(path)).summary.ecns,1);
  assert.ok((await read("/api/jarvis/status")).agents.some(a=>a.id==="implementation-monitor"));
  assert.equal((await post(save({implementationMonitoring:"disabled"}))).status,200);
  assert.equal((await get(path)).status,404);
  assert.equal((await read("/api/jarvis/status")).implementationMonitorEnabled,undefined);
  assert.equal(store.checklists.list().length,1);
  assert.equal((await post(save({implementationMonitoring:"auto"},1))).status,200);
  assert.equal((await read(path)).summary.ecns,1);
});

test("control panel exposes bilingual preferences, usage, learning and recent errors without credentials",async t=>{
  const {get,read,store}=await panel(t);
  store.saveSheet(normalizedSheet(),store.beginRun());
  store.addEvent("sync_error","Mock error");
  for (const language of ["en","ru"]) {
    store.setLanguage(language);
    const page=await get("/jarvis/control");
    assert.equal(page.status,200);
    assert.equal(page.headers.get("content-language"),language);
    assert.match(await page.text(),/src="\/control.js"/);
    const data=await read();
    assert.equal(data.storage,"local");
    assert.equal(data.devices[0].current,true);
    assert.equal(data.devices[0].name,"Office");
    assert.equal(data.lastSyncAt,store.getMeta("lastSyncAt"));
    assert.equal(data.errors[0].message,"Mock error");
    assert.deepEqual(data.usage,{daily:0,monthly:0});
    assert.deepEqual(data.learning,{corrections:0,proposals:0,active:0});
    assert.equal(/[а-яё]/i.test(setting(data,"numbering").label),language==="ru");
    assert.doesNotMatch(JSON.stringify(data),/fake-sheet-token|fake-openai-key|fake@example.org/);
  }
});

test("weekly follow-ups have an independent live switch and explain automatic replies in both languages",async t=>{
  const {config,read,post,store}=await panel(t,{weeklyFollowups:true,jarvisActionsEnabled:false});
  assert.equal(config.weeklyFollowups,true);
  for (const language of ["ru","en"]) {
    store.setLanguage(language);
    const data=await read();
    const field=setting(data,"weeklyFollowups");
    assert.equal(field.group,"actions");
    assert.equal(field.risk,true);
    assert.deepEqual(field.options,["disabled","auto"]);
    assert.equal(field.defaultValue,"auto");
    assert.equal(field.value,"auto");
    assert.equal(field.locked,"");
    assert.match(field.label,language==="ru" ? /Еженедельные/ : /Weekly/);
    assert.match(field.description,language==="ru" ? /понедельникам.*09:00.*Нью-Йорку.*существующие.*7 дней/ : /Mondays.*09:00.*New York.*existing.*7 days/);
    assert.match(field.description,/Comment\/Updates/);
    assert.equal(setting(data,"followup").value,"disabled");
  }
  assert.equal((await post(save({weeklyFollowups:"confirm"}))).status,422);
  assert.equal((await post(save({weeklyFollowups:"disabled"}))).status,200);
  assert.equal(config.weeklyFollowups,false);
  assert.equal((await post(save({weeklyFollowups:"auto"},1))).status,200);
  assert.equal(config.weeklyFollowups,true);
  assert.equal(config.jarvisFollowupSendMode,"disabled");
});

test("weekly follow-ups stay locked without all three local permissions",async t=>{
  for (const overrides of [{weeklyFollowups:false},{weeklyFollowups:"true"},
    {weeklyFollowups:true,token:""},{weeklyFollowups:true,followupEmail:""}]) {
    const {config,read,post}=await panel(t,overrides);
    const field=setting(await read(),"weeklyFollowups");
    assert.deepEqual(field.options,["disabled"]);
    assert.ok(field.locked);
    assert.equal(field.value,"disabled");
    assert.equal(config.weeklyFollowups,false);
    assert.equal((await post(save({weeklyFollowups:"auto"}))).status,403);
  }
});

test("only a confirmed, strictly typed local request can change settings; concurrent saves conflict atomically",async t=>{
  const {post,get,read}=await panel(t);
  const valid=save({dailyLimit:9});
  for (const [headers,status] of [[{origin:"https://example.org"},403],[{"X-ECN-UI":"0"},403],[{"Content-Type":"text/plain"},415]])
    assert.equal((await post(valid,headers)).status,status);
  for (const input of [null,[],{...valid,confirmed:1},{...valid,confirmed:false},{...valid,force:true},save({},0),
    save({token:"no"}),save({constructor:"no"}),save({["__proto__"]:"no"}),save({analysis:"auto"},"0")])
    assert.equal((await post(input)).status,400,JSON.stringify(input));
  for (const changes of [{dailyLimit:-1},{dailyLimit:1.1},{dailyLimit:"1"},{dailyLimit:1001},{monthlyLimit:10001},
    {dailyLimit:10,monthlyLimit:false},{reminders:"auto"},{actions:"auto"},{followup:"auto"},{numbering:true},{analysis:["auto"]}])
    assert.equal((await post(save(changes))).status,422,JSON.stringify(changes));
  assert.equal((await get(path+"/unknown")).status,404);
  assert.equal((await read()).version,0);
  const results=await Promise.all([post(valid),post(save({monthlyLimit:100}))]);
  assert.deepEqual(results.map(r=>r.status).sort(),[200,409]);
  const data=await read();
  assert.equal(data.version,1);
  assert.equal(data.history.length,1);
  assert.equal(data.history[0].device,"Office");
  const [winner,loser]=results[0].ok ? ["dailyLimit","monthlyLimit"] : ["monthlyLimit","dailyLimit"];
  assert.equal(setting(data,loser).override,null);
  assert.equal(data.history[0].changes[0].key,winner);
  assert.equal((await post(save({[winner]:setting(data,winner).override},1))).status,422);
  assert.equal((await read()).version,1);
});

test("live policy, budget, row guidance and HTTP endpoints follow the panel and reset without restarting",async t=>{
  const {post,get,read,config,store,numberer}=await panel(t);
  store.saveSheet(normalizedSheet(),store.beginRun());
  const routes=["/api/jarvis/chat","/api/jarvis/learning","/api/jarvis/approval-monitor","/api/jarvis/archive"];
  const initial=await read();
  assert.equal((await read("/api/state")).controlEnabled,true);
  assert.deepEqual((await read("/api/rows/1000")).learningGuide,[]);
  for (const route of routes) assert.equal((await get(route)).status,200,route);
  const changes={numbering:"disabled",analysis:"auto",routing:"auto",sap:"auto",communication:"auto",
    monitoring:"disabled",actions:"disabled",archive:"disabled",learning:"disabled",chat:"disabled",dailyLimit:0,monthlyLimit:70};
  const data=await (await post(save(changes))).json();
  assert.equal(data.version,1);
  assert.equal(data.learning,null);
  assert.equal(setting(data,"reminders").value,"disabled");
  assert.equal(setting(data,"followup").value,"disabled");
  const state=await read("/api/state"), status=await read("/api/jarvis/status");
  assert.equal(state.mode,"observe");
  assert.deepEqual(await numberer.run(),{assigned:0,checked:0,writes:0,error:null});
  assert.equal(state.chatEnabled,false);
  assert.equal(state.learningEnabled,false);
  assert.equal(status.actionsEnabled,false);
  assert.equal(status.dailyLimit,0);
  assert.equal(status.monthlyLimit,70);
  assert.equal(config.jarvisPreparationMode,"auto");
  assert.equal((await read("/api/rows/1000")).learningGuide,undefined);
  for (const mode of ["approval.remind","approval.monitor","archive.publish","followup.send","approval.dispatch","comment.send"])
    assert.equal(policyMode(mode,config),"DISABLED",mode);
  for (const mode of ["ecn.analyze","approval.prepare","sap.plan","communication.review"])
    assert.equal(policyMode(mode,config),"AUTO",mode);
  for (const route of routes) assert.equal((await get(route)).status,route.endsWith("learning") ? 403 : 404,route);
  assert.equal((await post({},{},"/api/jarvis/learning/correct")).status,403);
  assert.equal((await post({},{},"/api/jarvis/approval-monitor/confirm")).status,404);
  assert.equal((await post({},{},"/api/jarvis/archive/analyze")).status,404);
  assert.equal((await post({},{},"/api/jarvis/chat")).status,404);
  const id="aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
  assert.equal((await post({version:id},{},"/api/jarvis/actions/"+id+"/confirm")).status,403);
  const reset=Object.fromEntries(Object.keys(changes).map(key=>[key,null]));
  const restored=await (await post(save(reset,1))).json();
  assert.deepEqual(restored.settings,initial.settings);
  assert.equal(restored.history[0].version,2);
  assert.ok(restored.history[0].changes.every(c=>c.to===null));
  assert.equal(config.jarvisPreparationMode,"numbered");
  assert.equal((await read("/api/state")).mode,"auto_number");
  assert.equal((await read("/api/jarvis/status")).dailyLimit,defaults.jarvisDailyLimit);
  for (const mode of ["approval.remind","followup.send","approval.dispatch"]) assert.equal(policyMode(mode,config),"CONFIRM");
  for (const route of routes) assert.equal((await get(route)).status,200,route);
});

test("operations projections share settings and presence but cannot elevate local permissions",async t=>{
  const commits=[],devices=new Map();
  let time=Date.UTC(2026,11,16);
  function operations() {
    let revision=0;
    const view=createProjection("main",batch=>{
      assert.equal(revision,commits.length);
      commits.push(batch);
      revision++;
    });
    return {
      dispose:()=>view.dispose(),
      database:()=>view.database,
      refresh(){while (revision<commits.length) view.apply(commits[revision++],false);},
      async deviceStatus(info){if (info) devices.set(info.id,info);return [...devices.values()];},
    };
  }
  const a=await panel(t,{operations:operations(),jarvisFollowupSendMode:"auto",weeklyFollowups:true},"Office",()=>time);
  const b=await panel(t,{operations:operations(),autoNumber:false,openaiKey:"",jarvisActionsEnabled:false,
    jarvisApprovalRemindersEnabled:false,jarvisArchiveEnabled:false,jarvisLearningEnabled:false},"Home",()=>time);
  a.control.start();
  b.control.start();
  const changes={numbering:"auto",routing:"numbered",chat:"ai",actions:"confirm",reminders:"confirm",followup:"auto",
    weeklyFollowups:"auto",learning:"advisory",archive:"manual",dailyLimit:12};
  assert.equal((await a.post(save(changes))).status,200);
  assert.equal((await b.post(save({dailyLimit:20}))).status,409);
  const data=await b.read();
  assert.equal(data.storage,"mongo");
  assert.equal(data.version,1);
  assert.equal(b.config.jarvisDailyLimit,12);
  assert.equal(b.config.jarvisPreparationMode,"manual");
  assert.equal(b.config.jarvisChatAiEnabled,false);
  assert.equal(setting(data,"chat").value,"local");
  for (const key of ["numbering","actions","reminders","followup","weeklyFollowups","learning","archive"]) {
    const field=setting(data,key);
    assert.ok(field.locked);
    assert.equal(field.override,changes[key]);
    assert.equal(field.value,"disabled");
    assert.equal((await b.post(save({[key]:changes[key]},1))).status,403,key);
  }
  assert.equal(policyMode("followup.send",a.config),"AUTO");
  assert.equal(policyMode("followup.send",b.config),"DISABLED");
  const c=await panel(t,{operations:operations()},"Confirm-only",()=>time);
  assert.equal(policyMode("followup.send",c.config),"CONFIRM");
  assert.equal((await c.post(save({followup:"auto"},1))).status,422);
  assert.equal(b.config.autoNumber,false);
  assert.equal((await b.post(save({dailyLimit:3},1))).status,200);
  const updated=await a.read();
  assert.equal(a.config.jarvisDailyLimit,3);
  assert.deepEqual(updated.history.map(h=>h.device),["Home","Office"]);
  assert.deepEqual(updated.devices.map(d=>[d.name,d.current,d.online]),[["Office",true,true],["Home",false,true]]);
  time+=181000;
  assert.equal((await a.read()).devices[1].online,false);
  await b.control.close();
  assert.equal((await a.read()).devices[1].monitorState,"stopped");
});
