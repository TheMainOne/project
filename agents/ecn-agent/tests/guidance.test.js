import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createPanelServer } from "../src/http.js";
import { buildGuidanceStudy } from "../src/guidance/study.js";
import { guidanceCard, guidanceFor } from "../src/guidance/service.js";
import { withLanguage } from "../src/i18n.js";

const matrix=(num,title,pre)=>({document:"matrix",id:"test"+num,
  heading:"DWKID-7206 · строка "+num+" · "+title,
  text:"Pre-Approval: "+pre+"\nImplementation Review: Materials - Supply Chain\nCompletion Notification: Customer Service"});
const kb={version:"v",sections:[matrix(28,"Discontinuation/Reactivation Of Product","Engineering, Production/Operations"),
  matrix(30,"Catalog Packaging Change","Engineering"),matrix(31,"Custom Packaging Change","Engineering, Quality"),
  ...[39,48,49].map(n=>({id:"kb:handbook:"+n}))]};
const cfg={jarvisEnabled:true,jarvisArchiveEnabled:true,sheetId:"1",archiveSheetId:"2"};
const meta={...cfg,official:kb.version,sections:kb.sections,version:42};
const example=(n,extra={})=>({number:"20250101-"+n,closed:true,site:"0010",id:String(n),
  description:"Please set up an MRO item for stockroom.",ecnType:"New",discussions:[],
  decisions:[{stage:"Pre-Approval",department:"Engineering",decision:"Approved",contact:"ok@example.com"},
    {stage:"Implementation Review",department:"Purchasing",decision:"Reviewed"}],...extra});
const makeStudy=list=>buildGuidanceStudy({rows:new Map(list.map(r=>[r.id,r])),counts:{}},meta);
const eight=()=>Array.from({length:8},(_,i)=>example(i+1));
const live={...example(20),number:undefined,decisions:[],ecnNumber:"20260101-20",status:"Initial Review",fields:[],approvals:[]};
const groups=[{department:"Engineering",options:[{email:"ok@example.com",name:"A"}]}];

test("only unique closed requests count. A failed approval cannot become a route or a contact",()=>{
  const study=makeStudy([...eight(),example(9,{number:"20250101-1"}),example(10,{closed:false}),
    example(11,{description:""}),example(12,{decisions:[{stage:"Pre-Approval",department:"Quality",decision:"Declined"}]})]);
  assert.equal(study.totals.duplicates,2);
  assert.equal(study.totals.excluded,1);
  assert.equal(study.totals.incomplete,1);
  assert.equal(study.totals.eligible,8);
  assert.equal(study.totals.routes,7);
  assert.ok(!JSON.stringify(study).includes("ok@example.com"));
  const out=guidanceCard({...live,ecnNumber:"20250101-2"},{kb,study,groups});
  assert.equal(out.route.alternatives[0].total,6);
  assert.equal(out.actions.find(s=>s.id==="purchasing").total,7);
  assert.equal(out.route.contacts[0].name,"A");
  assert.equal(out.route.manual,true);
  assert.equal(guidanceCard(live,{kb,study,groups:[]}).route.contacts.length,0);
});

test("separate a historical suggestion, a current waiver, a coordinator decision and a personal correction",()=>{
  const study=makeStudy(eight());
  const before=structuredClone(live);
  const data=guidanceCard(live,{kb,study,groups});
  assert.equal(data.actions.find(a=>a.id==="purchasing").status,"likely");
  assert.ok(!data.actions.some(a=>a.id==="planning"));
  assert.deepEqual(live,before);
  const item={...live,fields:[{title:"Comment/Updates",value:"Purchasing review not required."}]};
  assert.equal(guidanceCard(item,{kb,study,groups}).actions.find(a=>a.id==="purchasing").status,"notRequired");
  const decision={rule:{id:"cgs-new",departments:["Quality"],reason:{ru:"ok",en:"ok"}}};
  assert.deepEqual(guidanceCard(live,{kb,study,decision}).route.departments,["Quality"]);
  const detail={memory:{status:"case",record:{active:true,reason:"case",contacts:[{department:"Materials",email:"a@example.com"}]}}};
  assert.deepEqual(guidanceCard(live,{kb,study,decision,detail}).route.departments,["Materials"]);
  assert.deepEqual(guidanceCard(live,{kb,study,decision:{...decision,manual:true}}).route.departments,[]);
});

test("packaging change, signature, client consent and internal completion distribution are separate",()=>{
  const row={...live,ecnType:"Change",description:"Update the packaging specification for a custom product."};
  const out=guidanceCard(row,{kb});
  assert.deepEqual(out.route.matrixRows,[31]);
  assert.deepEqual(out.route.departments,["Engineering","Quality"]);
  const action=id=>out.actions.find(a=>a.id===id);
  assert.equal(action("customerSignoff").status,"required");
  assert.equal(action("packagingSpecApproval").status,"check");
  assert.equal(action("customerNotification").status,"check");
  assert.deepEqual(action("customerNotificationApproval").departments,["VP Marketing","VP Quality"]);
  assert.ok(!action("customerNotification").departments.includes("Customer Service"));
  const simple=guidanceCard({...live,description:"Create a CSD.",itemNumber:"41",ecnType:"Change"},{kb});
  assert.deepEqual(simple.route.departments,["Engineering"]);
  assert.equal(simple.actions.some(x=>x.id==="customerNotification"),false);
});

test("reactivation outranks incidental tubing, reveals a pricing worksheet and never marks Pricing review complete",()=>{
  const row={...live,description:"Reactivation of the two vials due to tubing leadtime.",
    discussions:[{comments:[{text:"You will need to fill out the pricing worksheet."}]}]};
  const out=withLanguage("en",()=>guidanceCard(row,{kb}));
  assert.match(out.topic,/reac/i);
  assert.deepEqual(out.route.matrixRows,[28]);
  assert.ok(out.warnings.some(w=>w.includes("New")));
  assert.ok(out.actions.some(a=>a.id==="pricingWorksheet" && a.status==="required"));
  assert.ok(!out.actions.some(a=>a.id==="pricing"));
  assert.equal(out.route.manual,true);
});

test("mismatched data never supplies examples. Missing category retrieves adhesive references only as uncertain evidence",async()=>{
  const study=makeStudy([example(1,{ecnType:"Change",description:"Adhesive component change."}),...eight().slice(1)]);
  const row={...live,ecnType:"",description:"Supplier needs to change the adhesive."};
  const store={row:()=>row,getMeta:()=>null};
  const config={...cfg,knowledgeSource:{official:()=>kb,guidanceStudy:async()=>study}};
  const out=await guidanceFor("20",{store,config});
  assert.deepEqual(out.route.departments,[]);
  assert.equal(out.route.alternatives[0].count,1);
  study.official="old";
  assert.equal((await guidanceFor("20",{store,config})).route.alternatives.length,0);
});

test("GET guidance, report and static assets are local, read-only and bilingual",async ctx=>{
  const study=makeStudy(eight());
  const config={...cfg,publicDirectory:fileURLToPath(new URL("../public/",import.meta.url)),
    knowledgeSource:{official:()=>kb,guidanceStudy:async()=>study,refresh:async()=>{},implementationSnapshot:()=>{throw Error()}}};
  const store={row:id=>id==="20" ? live : null,getMeta:()=>null};
  const server=createPanelServer({store,config,jarvis:{},learning:{}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  ctx.after(()=>server.close());
  const base="http://127.0.0.1:"+server.address().port;
  for(const path of ["/guidance.js","/guidance.css","/guidance-report.css","/jarvis/guidance"]) {
    const res=await fetch(base+path); assert.equal(res.status,200,path);
    await res.text();
  }
  const res=await fetch(base+"/api/guidance/20?lang=en");
  assert.equal(res.status,200);
  assert.equal(res.headers.get("Content-Language"),"en");
  const data=await res.json();
  assert.equal(data.rowId,"20");
  assert.ok(data.actions.some(a=>a.label==="Purchasing review"));
  assert.equal((await fetch(base+"/api/guidance/19")).status,404);
  assert.equal((await fetch(base+"/api/guidance/20",{headers:{Origin:"http://evil.test"}})).status,403);
  assert.ok((await fetch(base+"/api/guidance/20",{method:"POST"})).status>=400);
});
