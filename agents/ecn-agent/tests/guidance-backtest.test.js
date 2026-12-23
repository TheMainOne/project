import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { intake, withBacktest } from "../src/guidance/backtest.js";
import { buildGuidanceStudy } from "../src/guidance/study.js";
import { guidanceCard } from "../src/guidance/service.js";
import { matrixGuidance } from "../src/guidance/matrix.js";

const kb={version:"official",sections:[{document:"matrix",id:"m30",
  heading:"DWKID-7206 · строка 30 · Catalog Packaging Change",
  text:"Pre-Approval: Engineering\nImplementation Review: Materials - Supply Chain\nCompletion Notification: Customer Service"}]};
const row=(n,extra={})=>({id:String(n),number:"20260110-0"+n,closed:true,completed:"2026-01-09",
  ecnType:"Change",description:"Create a CSD.",itemNumber:"143",fields:[],discussions:[],
  decisions:[{stage:"Pre-Approval",department:"Engineering",decision:"Approved",contact:"person@example.com"}],...extra});
function replay(list,options={}) {
  const rows=new Map(list.map(r=>[r.id,r]));
  const study=buildGuidanceStudy({rows,counts:{}},{version:42,official:kb.version,sections:kb.sections,
    sheetId:"1",archiveSheetId:"2",now:0});
  return withBacktest(study,rows,{kb,...options});
}
const thread=(text,modifiedAt)=>[{id:"t",comments:[{id:"m",text,createdAt:"2026-01-02T12:00:00Z",modifiedAt}]}];

test("replay hides own final evidence and compares departments independently of contact selection",async()=>{
  const original=row(1);
  const after=row(1,{description:"Create a CSD.\n12/25/26 - Purchasing review completed.",
    fields:[{title:"Comment/Updates",value:"Update packaging."},{title:"Effective When",value:"Immediately"},
      {title:"Planning has Reviewed",value:"true"}],
    notes:["Purchasing review not required."],discussions:thread("Update the packaging specification."),
    decisions:[{stage:"Pre-Approval",department:"Quality",decision:"Approved",contact:"other@example.com"},
      {stage:"Implementation Review",department:"Planning",decision:"Reviewed"}]});
  const before=structuredClone(after);
  const hidden=intake(after);
  assert.equal(hidden.description,"Create a CSD.");
  assert.deepEqual(hidden.fields,[{title:"Effective When",value:"Immediately"}]);
  for (const key of ["notes","approvals","discussions","decisions","completed"]) assert.ok(!(key in hidden));
  const a=(await replay([original])).backtest.cases[0];
  const b=(await replay([after])).backtest.cases[0];
  assert.deepEqual(a.proposed,["Engineering"]);
  assert.equal(a.manual,false);
  assert.equal(guidanceCard(hidden,{kb}).route.manual,true);
  for (const field of ["proposed","manual","predicted","check","absent"]) assert.deepEqual(b[field],a[field]);
  assert.deepEqual(a.actual,[]);
  assert.ok(b.actual.includes("planning"));
  assert.ok(b.waived.includes("purchasing"));
  assert.deepEqual(after,before);
  assert.ok(!JSON.stringify(b).includes("@"));
});

test("only earlier completed cases qualify, including late comments, edits and decision dates",async()=>{
  const list=[row(1,{fields:[{title:"ECN START DATE",value:"1/10/26"}]}),row(2),
    row(3,{completed:"2026-01-10"}),row(4,{completed:"2026-01-11"}),row(5,{completed:""}),
    row(6,{decisions:[{stage:"Implementation Review",department:"Planning",date:"2026-01-10",decision:"Reviewed"}]}),
    row(7,{discussions:thread("Review completed.","2026-01-15T10:00:00Z")}),
    row(8,{closed:false}),row(9,{number:"unknown",completed:""})];
  const s=await replay(list);
  assert.equal(s.backtest.cases.length,8);
  const byNumber=n=>s.backtest.cases.find(c=>c.number===list[n-1].number);
  assert.equal(byNumber(1).start,"2026-01-10");
  assert.equal(byNumber(1).dateSource,"field");
  assert.equal(byNumber(1).prior,1);
  assert.equal(byNumber(2).dateSource,"number");
  assert.equal(byNumber(2).prior,1);
  assert.equal(byNumber(3).prior,2);
  assert.equal(byNumber(9).prior,0);
  assert.equal(byNumber(9).dateSource,"unknown");
  assert.equal((await replay(list)).signature,s.signature);
});

test("a request or a blank checkbox alone is neither a confirmed observation nor a waiver",async()=>{
  const s=await replay([row(1,{description:"Please send for Planning review.",
    fields:[{title:"Planning has Reviewed",value:"false"}]})]);
  const result=s.backtest.cases[0];
  assert.deepEqual(result.actual,[]);
  assert.deepEqual(result.waived,[]);
  assert.ok([...result.predicted,...result.check].includes("planning"));
  const other=row(2,{description:"Supplier needs to change the adhesive.\nFrom: example\nChange packaging."});
  assert.equal(matrixGuidance(other,kb.sections).matches.some(m=>m.line===30),false);
});

test("an interrupted replay cannot return a partial study",async()=>{
  const control=new AbortController();
  await assert.rejects(replay([row(1)],{signal:control.signal,onProgress:()=>control.abort()}),{name:"AbortError"});
});

test("HTTP serves a matching complete replay in both languages and handles legacy studies",async ctx=>{
  const study=await replay([row(1),row(2)]);
  const config={jarvisEnabled:true,jarvisArchiveEnabled:true,sheetId:"1",archiveSheetId:"2",
    publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),
    knowledgeSource:{official:()=>kb,guidanceStudy:async()=>study,refresh:async()=>{},implementationSnapshot:()=>{throw Error()}}};
  const server=createPanelServer({config,store:{getMeta:()=>null},jarvis:{},learning:{}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  ctx.after(()=>server.close());
  const base="http://127.0.0.1:"+server.address().port;
  const path=base+"/jarvis/backtest";
  for (const [lang,title] of [["ru","Проверено ECN · 2"],["en","ECNs evaluated · 2"]]) {
    const res=await fetch(path+"?lang="+lang);
    assert.equal(res.status,200);
    assert.equal(res.headers.get("Content-Language"),lang);
    assert.match(res.headers.get("Content-Security-Policy"),/form-action 'self'/);
    assert.ok((await res.text()).includes(title));
  }
  assert.match((await fetch(base+"/quality.css")).headers.get("content-type"),/^text\/css/);
  study.backtest.cases.pop();
  assert.equal((await fetch(path,{redirect:"manual"})).status,303);
  delete study.backtest;
  const old=await fetch(path,{redirect:"manual"});
  assert.equal(old.headers.get("location"),"/jarvis/implementation");
});
