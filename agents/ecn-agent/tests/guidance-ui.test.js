import {test} from "node:test";
import assert from "node:assert/strict";
import {setImmediate as settle} from "node:timers/promises";
import {registerHooks} from "node:module";
import {guidancePanel} from "../public/guidance.js";

// The agent has no browser dependencies. This small DOM double deliberately
// accepts text nodes only, so archived prose cannot silently become markup.
class Element {
  dataset={};
  children=[];
  attributes=new Map();
  events={};
  constructor(tag) { this.tag=tag; }
  set textContent(text) { this.text=String(text); this.children=[]; }
  get textContent() { return [this.text,...this.children.map(c=>c.textContent)].join(" "); }
  get firstElementChild() { return this.children[0]; }
  set innerHTML(_) { throw new Error("Expected plain text"); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.text=""; this.children=nodes; }
  setAttribute(name,value) { this.attributes.set(name,value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type,fn) { this.events[type]=fn; }
  focus() { this.focused=true; }
  scrollIntoView() { this.scrolled=true; }
  querySelectorAll(selector) {
    const key={"[data-guide-stage]":"guideStage","[data-guide-action]":"guideAction"}[selector];
    assert.ok(key,selector);
    return this.all("details").filter(el=>el.dataset[key]);
  }
  querySelector(selector) {
    assert.equal(selector,".guide-refresh");
    return this.all("button").find(el=>el.className==="guide-refresh");
  }
  all(tag) { return [...(this.tag===tag ? [this] : []),...this.children.flatMap(c=>c.all(tag))]; }
}

function mock(ctx,load) {
  const old=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag),getElementById:()=>null};
  ctx.after(()=>{ if (old===undefined) delete globalThis.document; else globalThis.document=old; });
  return ctx.mock.method(globalThis,"fetch",async (url,options)=>({ok:true,json:()=>load(url,options)}));
}
const rowId="11001", number="20261221-01";
function fixture() {
  return {
    rowId,number,topic:"Packaging",scope:"Catalog",warnings:["Check line 30."],
    route:{confidence:"matrix",manual:true,departments:["Engineering"],
      contacts:[{department:"Engineering",name:"Lee",email:"lee@example.com",reason:"Named delegate"}],
      matrix:[{line:30,title:"Packaging change",quote:"change the packaging",pre:["Engineering"],implementation:["Materials"],
        completion:["Project Management"],confidence:"possible"}],
      alternatives:[{departments:["Quality"],count:3,total:4}]},
    actions:[{id:"planning",label:"Planning review",status:"likely",count:7,total:10,reason:"7 archived reviews",
      examples:[{number:"A",link:"https://app.smartsheet.com/sheets/ABC?rowId=1",excerpt:"<img onerror=malicious()>"},
        {number:"B",link:"javascript:alert(1)"},{number:"C",link:"https://app.smartsheet.com.evil.invalid/"}]},
      {id:"customerNotificationApproval",label:"Letter signature",status:"completed",departments:["VP Quality"]}],
  };
}

test("ECN guidance distinguishes three matrix stages, contact provenance, action evidence and safe links",async ctx=>{
  const fetch=mock(ctx,()=>fixture());
  const panel=guidancePanel(rowId,number,{approvals:true});
  await settle();
  const [{arguments:[path,options]}]=fetch.mock.calls;
  assert.equal(path,"/api/guidance/11001?lang=ru");
  assert.equal(options.method ?? "GET","GET");
  assert.deepEqual(panel.all("dd").map(c=>c.textContent.trim()),["Engineering","Materials","Project Management"]);
  for (const s of ["Возможный вариант","change the packaging","Named delegate","Check line 30.","3 из 4","7 из 10","Planning review","VP Quality",
    "Выполнено или не требуется","<img onerror=malicious()>"]) assert.ok(panel.textContent.includes(s),s);
  assert.deepEqual(panel.all("a").map(a=>a.href),["/approvals?row=11001","https://app.smartsheet.com/sheets/ABC?rowId=1"]);
  assert.ok(panel.all("a").every(a=>a.rel==="noopener noreferrer"));
  assert.deepEqual(panel.all("button"),[]);
});

test("guidance rejects a mismatched ECN, retains the retry and refreshes on change",async ctx=>{
  let data={...fixture(),number:"OLD"};
  const fetch=mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number,{version:"1"});
  await settle();
  assert.doesNotMatch(panel.textContent,/Lee/);
  data=fixture();
  const retry=panel.all("button")[0];
  assert.equal(retry.type,"button");
  await retry.events.click();
  assert.match(panel.textContent,/Lee/);
  panel.open=false;
  assert.equal(guidancePanel(rowId,number,{version:"1",previous:panel}),panel);
  assert.equal(fetch.mock.callCount(),2);
  const updated=guidancePanel(rowId,number,{version:"2",previous:panel});
  await settle();
  assert.notEqual(updated,panel);
  assert.equal(updated.open,false);
  assert.equal(fetch.mock.callCount(),3);
});

test("a late response from another ECN cannot replace the current guidance",async ctx=>{
  const first=Promise.withResolvers();
  mock(ctx,url=>url.includes("11001") ? first.promise : {...fixture(),rowId:"11002",topic:"New topic"});
  const before=guidancePanel(rowId,number,{version:"1"});
  const current=guidancePanel("11002",number,{version:"1",previous:before});
  await settle();
  assert.match(current.textContent,/New topic/);
  first.resolve({...fixture(),topic:"Old topic"});
  await settle();
  assert.match(before.textContent,/Old topic/);
  assert.doesNotMatch(current.textContent,/Old topic/);
});

function execution(version="p1") {
  const data=fixture();
  const planning={...data.actions[0],editable:true,sources:["DWKID-7206"],
    examples:[{...data.actions[0].examples[0],archived:true,number:"A & B"}]};
  const next={id:"planning",label:planning.label,stage:"review",reason:planning.reason};
  data.report=true;
  data.executionPlan={
    version,total:4,completed:1,editable:true,history:[],next,
    impacts:[{id:"packaging",label:"Packaging",source:"Description",quote:"New box"},
      {id:"supplier",label:"Supplier",quote:"Maybe a new vendor",conditional:true}],
    stages:[
      {id:"preApproval",label:"Pre-Approval",items:[{id:"approve",label:"Review route",status:"completed",editable:false}]},
      {id:"implementation",label:"Implementation",items:[]},
      {id:"review",label:"Review",items:[planning]},
      {id:"notification",label:"Notification",items:[{id:"letter",label:"Letter approval",status:"check",editable:true}]},
      {id:"closure",label:"Closure",items:[{id:"finish",label:"Close ECN",status:"blocked",editable:false}]}
    ]
  };
  return data;
}
function step(panel,id) {
  return panel.all("details").find(item=>item.dataset.guideAction===id);
}
function stage(panel,id) {
  return panel.all("details").find(item=>item.dataset.guideStage===id);
}
function click(panel,name) {
  const b=panel.all("button").find(button=>button.textContent.trim()===name || button.className===name);
  assert.ok(b,name);
  assert.equal(b.type,"button");
  assert.ok(!b.disabled);
  return b.events.click({currentTarget:b});
}

test("open reviews are visible and accessible while the approval route is the next step",async ctx=>{
  const data=execution();
  data.executionPlan.next={stage:"preApproval",id:"approve",label:"Check route"};
  mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number);
  await settle();
  assert.equal(stage(panel,"review").open,false);
  click(panel,"guide-shortcut");
  assert.equal(step(panel,"planning").open,true);
  assert.equal(stage(panel,"review").open,true);
});

test("execution plan opens the current stage, jumps to the next step and links to safely encoded case histories",async ctx=>{
  const fetch=mock(ctx,()=>execution());
  const panel=guidancePanel(Number(rowId),number,{expanded:false,approvals:true});
  await settle();
  assert.equal(panel.open,false);
  panel.open=true;
  for (const text of ["План выполнения ECN","Следующий шаг","New box","Supplier · уточнить","DWKID-7206","Заблокировано"])
    assert.ok(panel.textContent.includes(text),text);
  assert.equal(panel.all("progress")[0].max,4);
  assert.equal(panel.all("progress")[0].value,1);
  assert.equal(panel.querySelectorAll("[data-guide-stage]").length,5);
  assert.equal(stage(panel,"review").open,true);
  assert.equal(step(panel,"planning").open,false);
  assert.equal(stage(panel,"notification").open,false);
  assert.deepEqual(step(panel,"finish").all("button"),[]);
  assert.deepEqual(step(panel,"approve").all("button"),[]);
  stage(panel,"review").open=false;
  click(panel,"guide-next");
  assert.equal(stage(panel,"review").open,true);
  assert.equal(step(panel,"planning").open,true);
  assert.equal(step(panel,"planning").firstElementChild.focused,true);
  assert.equal(step(panel,"planning").scrolled,true);
  assert.deepEqual(panel.all("a").map(a=>a.href),["/approvals?row=11001","https://app.smartsheet.com/sheets/ABC?rowId=1",
    "/jarvis/action-matrix?case=A%20%26%20B","/jarvis/action-matrix","/jarvis/guidance","/jarvis/backtest"]);
  assert.equal(fetch.mock.callCount(),1);
});

test("execution decisions require a reason, stay with their ECN through a refresh and advance the plan once",async ctx=>{
  const saving=Promise.withResolvers();
  const fetch=mock(ctx,(_url,options)=>options.method==="POST" ? saving.promise : execution());
  const panel=guidancePanel(rowId,number,{version:"1"});
  await settle();
  click(panel,"guide-next");
  const planning=step(panel,"planning");
  click(planning,"Отметить выполненным");
  const input=planning.all("textarea")[0];
  assert.ok(input.attributes.has("data-draft"));
  assert.equal(input.maxLength,500);
  for (const value of ["   ","x".repeat(501)]) {
    input.value=value;
    await click(planning,"Сохранить");
    assert.match(planning.textContent,/Укажи причину/);
  }
  assert.equal(fetch.mock.callCount(),1);
  input.value="  Confirmed <ok>  ";
  assert.equal(guidancePanel(rowId,number,{version:"2",previous:panel}),panel);
  const request=click(planning,"Сохранить");
  assert.equal(input.disabled,true);
  await planning.all("button").find(b=>b.className==="guide-save").events.click();
  assert.equal(fetch.mock.callCount(),2);
  const [url,options]=fetch.mock.calls[1].arguments;
  assert.equal(url,"/api/guidance/11001/decision?lang=ru");
  assert.equal(options.method,"POST");
  assert.equal(options.headers["X-ECN-UI"],"1");
  assert.equal(options.headers["Content-Type"],"application/json");
  assert.deepEqual(JSON.parse(options.body),{action:"planning",decision:"complete",reason:"Confirmed <ok>",version:"p1"});
  const response=execution("p2");
  const plan=response.executionPlan;
  const item=plan.stages[2].items[0];
  item.manual={decision:"complete",at:"2026-12-22T12:00:00Z",reason:"Confirmed <ok>"};
  item.status="completed";
  plan.history.push({...item.manual,label:item.label});
  plan.completed=2;
  plan.next={stage:"notification",id:"letter",label:"Letter approval"};
  saving.resolve(response);
  await request;
  assert.equal(panel.all("textarea").length,0);
  assert.equal(panel.all("progress")[0].value,2);
  assert.equal(stage(panel,"notification").open,true);
  assert.equal(step(panel,"planning").open,true);
  assert.match(panel.textContent,/План обновлён/);
  assert.match(panel.textContent,/История решений · 1/);
  assert.match(step(panel,"planning").textContent,/Ручная отметка · Выполнено · Confirmed <ok>/);
  assert.doesNotMatch(step(panel,"planning").textContent,/Отметить выполненным/);
  click(step(panel,"planning"),"Вернуть автоопределение");
  assert.equal(panel.all("textarea")[0].required,false);
  fetch.mock.mockImplementationOnce(async()=>({ok:true,json:()=>execution("p3")}));
  await click(panel,"Сохранить");
  assert.deepEqual(JSON.parse(fetch.mock.calls[2].arguments[1].body),{action:"planning",decision:"reset",reason:"",version:"p2"});
  assert.doesNotMatch(step(panel,"planning").textContent,/Ручная отметка/);
});

test("a conflict preserves the draft, requires a fresh check and never retries a decision automatically",async ctx=>{
  const fetch=mock(ctx,()=>execution());
  const panel=guidancePanel(rowId,number);
  await settle();
  click(step(panel,"planning"),"Исключить из плана");
  const why="Already reviewed by planning";
  panel.all("textarea")[0].value=why;
  fetch.mock.mockImplementationOnce(async()=>({ok:false,status:409}));
  await click(panel,"Сохранить");
  assert.match(panel.textContent,/Статус мог измениться/);
  assert.equal(panel.all("textarea")[0].value,why);
  assert.equal(panel.all("button").find(b=>b.className==="guide-save").disabled,true);
  const fresh=execution("p9");
  fresh.executionPlan.stages[2].items[0].recheck=true;
  fetch.mock.mockImplementationOnce(async()=>({ok:true,json:()=>fresh}));
  await click(step(panel,"planning"),"Обновить план");
  assert.match(panel.textContent,/Проверь новые данные и черновик/);
  assert.match(step(panel,"planning").textContent,/Перепроверить/);
  assert.equal(panel.all("textarea")[0].value,why);
  assert.equal(step(panel,"planning").open,true);
  assert.deepEqual(fetch.mock.calls.map(call=>call.arguments[1].method || "GET"),["GET","POST","GET"]);
  await click(panel,"Сохранить");
  assert.deepEqual(JSON.parse(fetch.mock.calls[3].arguments[1].body),{version:"p9",decision:"waive",action:"planning",reason:why});
});

test("a refreshed read-only plan cannot save a pending draft or show edit buttons",async ctx=>{
  const data=execution();
  const fetch=mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number);
  await settle();
  click(step(panel,"planning"),"Исключить из плана");
  panel.all("textarea")[0].value="Old draft <safe>";
  data.executionPlan.editable=false;
  await click(panel,"guide-refresh");
  assert.match(panel.textContent,/Черновик · Old draft <safe>/);
  assert.equal(panel.all("textarea").length,0);
  assert.equal(stage(panel,"review").all("button").length,0);
  assert.equal(fetch.mock.callCount(),2);
});

test("final verification can only be completed and reset, never waived",async ctx=>{
  const data=execution();
  const verify={id:"verify",label:"Verify",status:"required",editable:true};
  data.executionPlan.stages[4].items.unshift(verify);
  mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number);
  await settle();
  const choices=()=>step(panel,"verify").all("button").map(b=>b.textContent.trim());
  assert.deepEqual(choices(),["Отметить выполненным"]);
  verify.manual={decision:"complete",reason:"Verified"};
  verify.status="completed";
  await click(panel,"guide-refresh");
  assert.deepEqual(choices(),["Вернуть автоопределение"]);
  verify.recheck=true;
  await click(panel,"guide-refresh");
  assert.deepEqual(choices(),["Отметить выполненным","Вернуть автоопределение"]);
});

function assessment(version="p1") {
  const data=execution(version);
  const options=[{value:"yes",label:"Yes"},{value:"no",label:"No"}];
  data.executionPlan.questions=[
    {id:"supplier",label:"Supplier change?",why:"Affects Purchasing",value:"",options},
    {id:"pgs",label:"Revise PGS?",why:"Review signatures",value:"yes",options},
    {id:"dimensions",label:"Size change?",why:"Check carton",value:"no",options},
  ];
  data.executionPlan.impactAnalysis=[
    {id:"planning",label:"Planning",status:"check",reason:"<strong>Verify</strong>",sources:["DWKID-7206"],count:6,total:8},
    {id:"bom",label:"BOM",status:"unknown",reason:"Insufficient evidence"},
    {id:"verifySap",label:"Check SAP",status:"conflict",reason:"Disagree"},
    {id:"poText",label:"PO text",status:"unknown"},
  ];
  return data;
}
const area=(panel,id)=>panel.all("details").find(d=>d.dataset.area===id);
const input=(panel,id)=>panel.all("select").find(s=>s.dataset.question===id);
function choose(panel,id,value) {
  const el=input(panel,id);
  assert.ok(!el.disabled);
  el.value=value;
  el.events.change();
}

test("impact display separates unknowns and conflicts, reveals an actual step, folds other areas",async ctx=>{
  mock(ctx,()=>assessment());
  const panel=guidancePanel(rowId,number);
  await settle();
  assert.match(panel.textContent,/Влияние изменения/);
  assert.equal(panel.all("button").some(b=>b.className==="guide-shortcut"),false);
  assert.match(area(panel,"planning").textContent,/6 из 8/);
  assert.match(area(panel,"planning").textContent,/<strong>Verify<\/strong>/);
  assert.match(area(panel,"bom").textContent,/Нет данных/);
  assert.equal(area(panel,"bom").all("button").length,0);
  assert.match(area(panel,"verifySap").textContent,/Противоречие/);
  const more=panel.all("details").find(d=>d.className==="guide-more");
  assert.equal(more.open,false);
  assert.deepEqual(more.all("details").slice(1),[area(panel,"poText")]);
  click(area(panel,"planning"),"guide-jump");
  assert.equal(step(panel,"planning").open,true);
});

test("the plan opens the two focused decisions, keeps other answers editable and renders verified sources as text",async ctx=>{
  const data=assessment();
  const plan=data.executionPlan;
  const review=plan.stages.find(s=>s.id==="review").items[0];
  review.waiverBlocked=true;
  review.aiEvidence={fact:"<b>Carton</b>",rule:"Review the planning impact",source:"Revision 4",warning:"Check quantity",file:true};
  const question=plan.questions[0];
  question.rank=2;
  plan.questions.push({...question,id:"purchasingReview",label:"Purchasing?",rank:1,targets:["purchasing"]});
  mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number);
  await settle();
  const group=panel.all("details").find(d=>d.className==="guide-questions");
  assert.equal(group.open,true);
  assert.deepEqual(group.all("select").slice(0,2).map(s=>s.dataset.question),["purchasingReview","supplier"]);
  const other=group.all("details").find(d=>d.className==="guide-other-questions");
  assert.equal(other.open,false);
  assert.equal(input(other,"pgs").value,"yes");
  assert.equal(input(other,"pgs").disabled,false);
  const item=step(panel,"planning");
  assert.equal(item.all("button").some(b=>b.textContent.includes("Исключить из плана")),false);
  assert.equal(item.all("b").length,0);
  for (const text of Object.values(review.aiEvidence).filter(v=>typeof v==="string")) assert.ok(item.textContent.includes(text));
  assert.match(item.textContent,/ИИ из вложения/);
});

test("a review becoming mandatory preserves the exclusion draft text without a submit button",async ctx=>{
  const data=assessment();
  mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number);
  await settle();
  click(step(panel,"planning"),"Исключить из плана");
  panel.all("textarea")[0].value="Previous explanation";
  data.executionPlan.stages.find(s=>s.id==="review").items[0].waiverBlocked=true;
  await click(panel,"guide-refresh");
  assert.match(panel.textContent,/Previous explanation/);
  assert.equal(step(panel,"planning").all("textarea").length,0);
  assert.ok(!step(panel,"planning").textContent.includes("Исключить из плана"));
});

test("batch answers submit changed fields including clears once, refresh route and retain a separate decision draft",async ctx=>{
  const gate=Promise.withResolvers();
  const fetch=mock(ctx,(_url,opts)=>opts.method==="POST"?gate.promise:assessment());
  const panel=guidancePanel(rowId,number,{version:"row1"});
  await settle();
  assert.equal(input(panel,"pgs").value,"yes");
  choose(panel,"pgs","");
  assert.equal(guidancePanel(rowId,number,{version:"row2",previous:panel}),panel);
  choose(panel,"supplier","yes");
  click(step(panel,"planning"),"Отметить выполненным");
  panel.all("textarea")[0].value="Keep this explanation";
  const save=click(panel,"guide-answer-save");
  assert.equal(input(panel,"supplier").disabled,true);
  assert.equal(fetch.mock.callCount(),2);
  const [url,opts]=fetch.mock.calls[1].arguments;
  assert.equal(url,"/api/guidance/"+rowId+"/answers?lang=ru");
  assert.equal(opts.headers["X-ECN-UI"],"1");
  assert.equal(opts.headers["Content-Type"],"application/json");
  assert.deepEqual(JSON.parse(opts.body),{version:"p1",answers:{supplier:"yes",pgs:""}});
  const result=assessment("p2");
  result.route.departments=["Quality","New department"];
  result.executionPlan.impactAnalysis[0].status="required";
  result.executionPlan.questions[0].value="yes";
  result.executionPlan.questions[1].value="";
  gate.resolve(result);
  await save;
  assert.equal(panel.all("textarea")[0].value,"Keep this explanation");
  assert.match(panel.textContent,/New department/);
  assert.match(area(panel,"planning").textContent,/Требуется/);
  assert.match(panel.textContent,/Ответы сохранены/);
  assert.equal(input(panel,"supplier").value,"yes");
  assert.equal(panel.all("button").find(b=>b.className==="guide-answer-save").disabled,true);
});

test("answer conflict preserves the draft, asks to refresh, displays the saved value and drops unavailable fields",async ctx=>{
  const fetch=mock(ctx,()=>assessment());
  const panel=guidancePanel(rowId,number);
  await settle();
  choose(panel,"supplier","yes");
  choose(panel,"pgs","");
  fetch.mock.mockImplementationOnce(async()=>({ok:false,status:409}));
  await click(panel,"guide-answer-save");
  assert.match(panel.textContent,/проверь ответы/);
  assert.equal(panel.all("button").find(b=>b.className==="guide-answer-save").disabled,true);
  const fresh=assessment("p9");
  fresh.executionPlan.questions[0].value="no";
  fresh.executionPlan.questions.splice(1,1);
  fetch.mock.mockImplementationOnce(async()=>({ok:true,json:()=>fresh}));
  await click(panel,"guide-refresh");
  assert.match(panel.textContent,/Сохранено · No/);
  assert.match(panel.textContent,/Черновик · Revise PGS/);
  assert.equal(input(panel,"supplier").value,"yes");
  assert.deepEqual(fetch.mock.calls.map(call=>call.arguments[1].method || "GET"),["GET","POST","GET"]);
  await click(panel,"guide-answer-save");
  assert.deepEqual(JSON.parse(fetch.mock.calls[3].arguments[1].body),{version:"p9",answers:{supplier:"yes"}});
});

test("a read-only plan has disabled questions and no submit button",async ctx=>{
  const data=assessment();
  data.executionPlan.editable=false;
  mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number);
  await settle();
  assert.ok(panel.all("select").every(s=>s.disabled));
  assert.equal(panel.all("button").some(b=>b.className==="guide-answer-save"),false);
});

test("English execution and decision controls use the same selected request language",async ctx=>{
  const fetch=mock(ctx,()=>assessment());
  document.documentElement={lang:"en"};
  // Load the same browser module with a separate i18n instance, as on a page reload.
  const hooks=registerHooks({
    resolve(specifier,context,next) {
      return next(specifier==="./i18n.js" && context.parentURL?.endsWith("guidance.js?en") ? "./i18n.js?en" : specifier,context);
    }
  });
  let english;
  try { english=await import("../public/guidance.js?en"); }
  finally { hooks.deregister(); }
  const panel=english.guidancePanel(rowId,number);
  await settle();
  for (const s of ["ECN execution plan","Next step","Supplier · check","Case history","Action matrix","Blocked",
    "Backtesting","Impact analysis","Clarifying questions","Unknown","Recalculate plan","optional"])
    assert.ok(panel.textContent.includes(s),s);
  click(step(panel,"planning"),"Mark complete");
  assert.match(panel.textContent,/Nothing will be sent to Smartsheet/);
  click(panel,"Cancel");
  assert.equal(panel.all("textarea").length,0);
  click(step(panel,"planning"),"Exclude from plan");
  panel.all("textarea")[0].value="Not applicable";
  await click(panel,"Save");
  assert.match(panel.textContent,/Plan updated. Excluded/);
  choose(panel,"supplier","no");
  await click(panel,"guide-answer-save");
  assert.deepEqual(fetch.mock.calls.map(call=>call.arguments[0]),["/api/guidance/11001?lang=en","/api/guidance/11001/decision?lang=en",
    "/api/guidance/11001/answers?lang=en"]);
});
