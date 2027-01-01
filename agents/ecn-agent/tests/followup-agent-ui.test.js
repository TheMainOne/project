import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { allowed, detail, editedDraft, filterItems } from "../public/followup-agent.js";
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
  const summary={review:18,sentToday:11,waiting:24};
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

