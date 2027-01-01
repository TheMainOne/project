import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { aiProgress, allowed, detail, editedDraft, filterItems } from "../public/followup-agent.js";
import { buildFeed } from "../public/work-feed.js";
import { rail, renderList, settings } from "../public/work-layout.js";
import { localizePage } from "../src/locales/presentation.js";

const request={
  id:"req",version:"one",rowId:"135",ecn:"20270101-01",sourceAt:"2026-11-25T00:00:00Z",initiator:"susan",
  recipient:"engineer@example.com",topic:"drawings",status:"review",original:"Please review the drawings.",
  draft:"@engineer@example.com Could you share an update on the drawing?",canSend:true,
};
const auto={mode:"auto",warning:""};

test("the web queue does not expose a send on shadow, stale, unknown or unaddressed records",()=>{
  assert.deepEqual(allowed(auto,request),["send","snooze","skip"]);
  assert.deepEqual(allowed({mode:"shadow"},request),["snooze","skip"]);
  assert.deepEqual(allowed({mode:"future"},request),[]);
  assert.deepEqual(allowed({...auto,warning:"stale"},request),[]);
  assert.deepEqual(allowed(auto,request,true),[]);
  assert.deepEqual(allowed(auto,{...request,version:null}),[]);
  for (const entry of [{recipient:null},{draft:""},{canSend:false},{status:"held"},{status:"resolved"},{status:"waiting"}]) {
    assert.ok(!allowed(auto,{...request,...entry}).includes("send"));
  }
  for (const status of ["skipped","waiting"]) {
    assert.deepEqual(allowed(auto,{...request,status}),[]);
    assert.deepEqual(allowed(auto,{...request,status,customized:true}),["restore"]);
  }
  assert.doesNotMatch(detail(auto,request,{unconfirmed:true}),/data-action=/);
  assert.doesNotMatch(detail(auto,request,{history:true}),/data-action=/);
});

test("editing the question cannot add an address or override the intended recipient",()=>{
  const question="Could you share an update on the drawing?";
  assert.equal(editedDraft(request,question),request.draft);
  assert.equal(editedDraft({...request,recipient:null},question),null);
  assert.equal(editedDraft(request,"Could you check "+"x".repeat(325)+"?"),null);
  for (const edit of ["","Please respond.","What? What?","Can you contact @someone@example.com?","Could you\nsend it?", "x".repeat(350)+"?"]) {
    assert.equal(editedDraft(request,edit),null);
  }
});

test("request and history filters use both coordinators without exposing HTML or arbitrary links",()=>{
  const mine={...request,initiator:"mine",id:"second",status:"waiting"};
  const rows=[request,mine];
  assert.deepEqual(filterItems(rows,{initiator:"susan",status:"review",query:"ENGINEER  2027"}),[request]);
  assert.deepEqual(filterItems(rows,{initiator:"mine",status:"all",query:""}),[mine]);
  assert.deepEqual(filterItems(rows,{initiator:"all",status:"waiting",query:"drawings"}),[mine]);
  assert.match(detail(auto,request),/href="\/\?row=135&amp;tab=comments"/);
  const html='<img src="invalid" onerror="x()">';
  const markup=detail(auto,{...request,original:html,reply:html,topic:html,recipient:html,draft:html,reason:html,rowId:html,ecn:html});
  assert.match(markup,/Ответ исполнителя/);
  assert.doesNotMatch(markup,/<img|href=/);
  assert.match(markup,/&#60;img/);
});

test("Follow-up Agent is discoverable in the workspace and reports summary failure separately",()=>{
  const state={rows:[],events:[],followupAgentMode:"shadow"};
  const ui={page:"home",state,feed:buildFeed(state),filter:"attention",recent:[]};
  const link=/href="\/jarvis\/followup-agent"/;
  assert.match(rail(ui),link);
  assert.match(settings(state),link);
  const summary={review:18,sentToday:11,waiting:24,analyzing:32};
  const page=renderList({...ui,followupAgent:{summary}});
  assert.match(page,link);
  for (const value of Object.values(summary)) assert.ok(page.includes('class="count">'+value+'</b>'));
  assert.match(renderList({...ui,followupAgent:null}),/Сводка недоступна/);
  assert.doesNotMatch(rail({...ui,state:{...state,followupAgentMode:"disabled"}}),link);
  assert.doesNotMatch(settings({...state,followupAgentMode:"disabled"}),link);
  const template=readFileSync(new URL("../public/followup-agent.html",import.meta.url),"utf8");
  assert.match(template,/id="language-switch"/);
  assert.match(localizePage(template,"en"),/<html lang="en">/);
  assert.doesNotMatch(localizePage(template,"en"),/[а-яё]/i);
});

test("AI queue shows the request count separately from ECN coverage and the shared model budget",()=>{
  const summary={analyzing:68,review:3};
  const ai={enabled:true,total:57,processed:22,pending:34,pendingRequests:68,failed:1,used:8,limit:8,running:false};
  const progress=aiProgress({summary,ai},"analyzing");
  assert.match(progress,/data-filter="analyzing" aria-pressed="true"/);
  assert.match(progress,/Поручения на разборе · 68/);
  assert.match(progress,/ECN в очереди · 34/);
  assert.match(progress,/ECN с ошибкой · 1/);
  assert.match(progress,/<progress value="22" max="57"/);
  assert.match(progress,/8 \/ 8/);
  assert.match(progress,/обновления дневного лимита/);
  const monthly=aiProgress({summary,ai:{...ai,monthly:140,monthlyLimit:140,used:2}});
  assert.match(monthly,/за месяц 140 \/ 140/);
  assert.match(monthly,/обновления месячного лимита/);
  assert.equal(aiProgress({summary:{}}),"");
  const fallback=aiProgress({summary,ai:{enabled:false,message:"<img src=/hostile>"}});
  assert.match(fallback,/Разбор с ИИ выключен/);
  assert.doesNotMatch(fallback,/<img|undefined|<progress/);
});

test("only failed AI checks expose retry and the shared limit remains visible",()=>{
  const summary={analyzing:3};
  const ai={enabled:true,failed:1,used:30,limit:30};
  const markup=aiProgress({ai,summary});
  assert.match(markup,/id="retry-ai"/);
  assert.match(markup,/Повторить разбор/);
  assert.match(markup,/общий лимит запросов/);
  assert.match(aiProgress({ai,summary},"",true),/id="retry-ai"[^>]+disabled/);
  assert.match(aiProgress({ai,summary,warning:"paused"}),/id="retry-ai"[^>]+disabled/);
  assert.doesNotMatch(aiProgress({ai:{...ai,failed:0},summary}),/id="retry-ai"/);
  assert.doesNotMatch(aiProgress({ai:{...ai,enabled:false},summary}),/id="retry-ai"/);
});

test("AI work in progress stays out of the decision list and never reveals a draft or send action",()=>{
  const pending={...request,id:"ai",status:"analyzing",ai:{stage:"investigated",roles:[{email:"team@example.org",role:"cc"}]}};
  const rows=[pending,request],filters={initiator:"all",status:"review",query:""};
  assert.deepEqual(filterItems(rows,filters),[request]);
  assert.deepEqual(filterItems(rows,{...filters,status:"analyzing",query:"team@example.org"}),[pending]);
  assert.deepEqual(allowed(auto,pending),[]);
  const card=detail(auto,pending);
  assert.doesNotMatch(card,/data-action|Proposed reminder|Черновик напоминания|Could you share/);
  assert.match(card,/Ожидает независимой проверки/);
  assert.match(card,/В копии/);
});

test("verified model output is evidence only and cannot grant a send or inject markup",()=>{
  const unsafe='<img src="example" onerror="alert(1)">';
  const ai={stage:"verified",reason:"Reason "+unsafe,grouped:1,
    evidence:[{author:unsafe,at:request.sourceAt,text:"Excerpt "+unsafe},{author:"Recipient",at:null,text:"Checked"}],
    roles:[{email:unsafe,role:"assignee"},{email:"team@example.org",role:"answered"},{email:"unknown",role:unsafe}]};
  const item={...request,ai,canSend:false};
  const card=detail(auto,item);
  assert.match(card,/Проверка завершена/);
  assert.match(card,/Найдено повторов · 1/);
  assert.match(card,/На чём основан вывод · 2/);
  assert.match(card,/Ответ получен/);
  assert.match(card,/Роль неясна/);
  assert.match(card,/Excerpt &#60;img/);
  assert.doesNotMatch(card,/<img|data-action="send"/);
  assert.doesNotMatch(detail({mode:"shadow"},{...item,canSend:true}),/data-action="send"/);
  assert.doesNotMatch(detail(auto,item,{history:true}),/Excerpt|На чём основан вывод/);
});

