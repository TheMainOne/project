import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { openStore } from "../src/store.js";
import { createProjection } from "../src/operations/projection.js";
import { language, t as text, withLanguage, usePreferredLanguage } from "../src/i18n.js";
import { localizeResponse } from "../src/locales/presentation.js";
import { normalizedSheet, SHEET_ID } from "./fixtures.js";

const pages=["/","/approvals","/followups","/jarvis","/jarvis/approval-monitor","/jarvis/archive","/jarvis/chat"];
const publicDirectory=fileURLToPath(new URL("../public/",import.meta.url));

async function dashboard(t,store,config={}) {
  const server=createPanelServer({
    config:{publicDirectory,...config},store,monitor:{status:()=>({error:null})},
    jarvis:{getStatus:()=>({enabled:true})},archive:{},
    approvalMonitor:{summary:()=>({pending:1}),overview:()=>({title:text("Согласования","Approvals")})},
  });
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(async()=>{
    const closed=once(server,"close");
    server.close();
    server.closeAllConnections();
    await closed;
  });
  const base="http://127.0.0.1:"+server.address().port;
  return {
    get:path=>fetch(base+path),
    post:(body,headers={})=>fetch(base+"/api/language",{method:"POST",
      headers:{origin:base,"Content-Type":"application/json","X-ECN-UI":"1",...headers},
      body:typeof body==="string" ? body : JSON.stringify(body)}),
  };
}

test("all seven pages, dynamic handlers and HTTP errors use the selected language",async t=>{
  const store=openStore(":memory:",SHEET_ID);
  t.after(()=>store.close());
  const {get,post}=await dashboard(t,store,{language:"en"});
  assert.equal((await get("/")).headers.get("content-language"),"en");
  for (const lang of ["ru","en"]) {
    const result=await post({language:lang});
    assert.equal(result.status,200);
    assert.equal(store.getMeta("language"),lang);
    for (const path of pages) {
      const response=await get(path);
      assert.equal(response.status,200,path);
      assert.equal(response.headers.get("content-language"),lang);
      const html=await response.text();
      assert.match(html,new RegExp('<html lang="'+lang+'">'));
      assert.equal(html.match(/id="language-switch"/g)?.length,1);
      assert.match(html,/href="\/i18n.css"/);
      assert.match(html,/src="\/i18n.js"/);
      assert.equal(/[а-яё]/i.test(html),lang==="ru",path);
    }
    const data=await (await get("/api/jarvis/approval-monitor")).json();
    assert.equal(data.title,lang==="en" ? "Approvals" : "Согласования");
    const missing=await get("/api/rows/777");
    assert.equal(missing.status,404);
    assert.equal(/[а-яё]/i.test((await missing.json()).error),lang==="ru");
    const attachment=await get("/api/rows/777/attachments/42/open");
    assert.equal(/[а-яё]/i.test(await attachment.text()),lang==="ru");
  }
});

test("only an explicit local language choice can write the preference",async t=>{
  const store=openStore(":memory:",SHEET_ID);
  t.after(()=>store.close());
  const {post,get}=await dashboard(t,store);
  for(const [body,headers,status] of [
    [{language:"en"},{origin:"https://example.test"},403],
    [{language:"en"},{"X-ECN-UI":"0"},403],
    [{language:"en"},{"Content-Type":"text/plain"},415],
    [{language:"en",paused:true},{},400],[{language:"fr"},{},400],
    ["{",{},400],["x".repeat(150),{},413],
  ]) assert.equal((await post(body,headers)).status,status);
  assert.equal((await get("/api/language?language=en")).status,404);
  assert.equal(store.getMeta("language"),null);
});

test("the operations projection shares the language without rewriting ECNs, task IDs or event history",async t=>{
  const commits=[];
  const laptop=()=>{
    let rev=0;
    const view=createProjection("main",batch=>{rev++;commits.push(batch);});
    const operations={database:()=>view.database,refresh(){while(rev<commits.length) view.apply(commits[rev++],false);}};
    operations.refresh();
    const store=openStore(null,SHEET_ID,{operations,jarvisEnabled:true});
    t.after(()=>view.dispose());
    return {store,operations};
  };
  const first=laptop();
  const sheet=normalizedSheet();
  sheet.rows[0].description="Выбери сотрудника";
  first.store.saveSheet(sheet,first.store.beginRun());
  first.store.tasks.materialize();
  const second=laptop();
  const a=await dashboard(t,first.store,{operations:first.operations});
  const b=await dashboard(t,second.store,{operations:second.operations});
  const tasks=first.store.tasks.list();
  const log=first.store.state().events;
  const count=commits.length;
  assert.equal((await a.post({language:"en"})).status,200);
  assert.equal(commits.length,count+1);
  assert.deepEqual(commits.at(-1).map(c=>[c.table,c.row.key]),[["meta","language"]]);
  assert.equal((await b.get("/")).headers.get("content-language"),"en");
  const report=await (await b.get("/api/state")).json();
  assert.equal(report.rows[0].description,sheet.rows[0].description);
  assert.doesNotMatch(report.events[0].message,/[а-яё]/i);
  assert.deepEqual(second.store.state().events,log);
  assert.deepEqual(second.store.tasks.list(),tasks);
  assert.equal((await b.post({language:"ru"})).status,200);
  assert.equal((await a.get("/")).headers.get("content-language"),"ru");
  assert.equal(laptop().store.getMeta("language"),"ru");
});

test("localize system messages without touching source data, quotes or manual corrections",()=>{
  const original="Требуется актуальный результат предыдущей задачи.";
  const source={description:original,fields:[{value:original}],discussions:[{comments:[{text:original}]}],
    payload:{message:original},memory:{record:{reason:original,contacts:[]}},analysis:{summary:{text:original}},
    topics:[{status:"uncertain",reason:original}]};
  const data={source,description:"Разобрать ECN 20261215-01",type:"ecn.analysis",status:"BLOCKED",
    reason:original,plan:{error:true,note:"OpenAI вернул HTTP 401. Проверь OPENAI_API_KEY в .env и перезапусти агент."},
    suggestion:{notes:["В строке уже указан другой согласующий."]},
    waiting:[{reason:"В переписке есть комментарий без достоверной даты."}],
    history:[{status:"BLOCKED",at:"2026-12-15",reason:original}],
    events:[{message:"Автонумерация. Кандидатов 1, присвоено 1, отложено 0."}]};
  const {source:unchanged,...result}=localizeResponse(data,"en");
  assert.deepEqual(unchanged,source);
  assert.doesNotMatch(JSON.stringify(result),/[а-яё]/i);
  assert.match(result.description,/20261215-01/);
  assert.match(result.plan.note,/HTTP 401/);
  assert.equal(localizeResponse(data,"ru").reason,original);
});

test("a request retains its language across awaits while recurring jobs read the preference again",async()=>{
  await withLanguage("en",async()=>{
    assert.equal(language(),"en");
    const background=usePreferredLanguage(()=>new Promise(resolve=>setImmediate(()=>resolve(language()))));
    assert.equal(await background,"ru");
    assert.equal(language(),"en");
  });
});
