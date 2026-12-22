import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { digest } from "../src/ai/knowledge.js";
import { createKnowledgeRuntime } from "../src/knowledge/runtime.js";
import { createPanelServer } from "../src/http.js";
import { createImplementationService } from "../src/implementation/service.js";
import { buildImplementationStudy, indexStudy, outcome, implementationCard } from "../src/implementation/analysis.js";

const base={sheetId:"123",archiveSheetId:"456",version:5,official:"v1"};
function item(i,extra={}) {
  return {closed:true,number:"20261201-"+String(i).padStart(2,"0"),id:String(i),
    description:"New MRO part for stockroom.",ecnType:"New",site:"0071",
    link:"https://app.smartsheet.com/sheets/abc?rowId="+i,
    discussions:[{comments:[{text:"Unrelated internal details",createdAt:"2026-11-19"},
      {text:"Sent to @test@example.com for Planning review.",createdAt:"2026-11-20"}]}],...extra};
}
const sourceRows=()=>[item(1,{notes:["11/19/26 - Sent for planning review."],
  decisions:[{department:"Planning",stage:"Implementation Review",decision:"Reviewed"}]}),
  item(2),item(3),item(4,{discussions:[]}),item(5,{site:"1501",discussions:[],notes:["Planning review not required."]})];
const raw=items=>({rows:new Map(items.map(r=>[r.id,r])),counts:{threads:3,comments:6}});
const live={...item(8),status:"Initial Review",ecnNumber:"20261204-01",discussions:[],approvals:[]};
function fixture(t) {
  const head={format:1,official:base.official,archive:"keep-drafts",ruleStudy:"keep-preapproval"};
  const blobs=new Map(), commits=[];
  const storage={
    requiredHead:async()=>({...head}),official:async version=>({version,sections:[],documents:[]}),
    readRows:async()=>({approval_memory:[],approval_memory_uses:[]}),
    async putJson(value){const hash=digest(value);blobs.set(hash,structuredClone(value));return hash;},
    async json(key){return structuredClone(blobs.get(key));},
    async commit(expected,changes) {
      assert.deepEqual(Object.keys(changes).filter(k=>!["implementationReview","implementationStudy","guidanceStudy"].includes(k)),[]);
      if (changes.implementationStudy) {
        const guidance=blobs.get(changes.guidanceStudy), study=blobs.get(changes.implementationStudy);
        assert.equal(guidance.version,study.version);
        assert.equal(guidance.cases.length,study.totals.valid);
        assert.equal(guidance.official,study.official);
      } else assert.equal(changes.guidanceStudy,undefined);
      for(const [key,value] of Object.entries(expected))
        assert.deepEqual(head[key] ?? {$exists:false},value);
      commits.push(changes);Object.assign(head,changes);
    },
  };
  const rows=sourceRows();
  const reader={version:async()=>base.version,snapshot:async()=>raw(rows)};
  function open() {
    const knowledgeSource=createKnowledgeRuntime(storage);
    t.after(()=>knowledgeSource.close());
    const config={...base,jarvisEnabled:true,jarvisLearningEnabled:true,jarvisArchiveEnabled:true,knowledgeSource,
      publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
    const store={readRows:()=>[live],getMeta:key=>key==="commentsInitialized" ? true : null};
    const service=createImplementationService({config,store,reader});
    return {config,store,service};
  }
  return {...open(),reader,head,rows,commits,open};
}

test("study preserves timeline, excludes duplicates and counts ECNs instead of messages or checked cells",()=>{
  const data=buildImplementationStudy(raw([...sourceRows(),item(6,{closed:false}),item(7),
    item(8,{number:item(7).number}),item(9,{description:"New MRO part. Also change packaging."})]),base);
  assert.equal(data.totals.duplicates,2);
  assert.equal(data.totals.mixed,1);
  assert.equal(data.totals.valid,6);
  assert.equal(data.cases.find(r=>r.number===item(1).number).evidence.length,3);
  assert.doesNotMatch(JSON.stringify(data),/test@example|Unrelated internal details/);
  const p=[...indexStudy(data).values()].map(x=>x.proposal);
  const global=p.find(x=>x.action==="planning" && !x.site && !x.mixed);
  assert.deepEqual([global.total,global.support,global.requested,global.completed,global.unknown,global.notRequired],
    [5,3,2,1,1,1]);
  assert.ok(global.eligible);
  assert.ok(p.find(x=>x.site==="0071").eligible);
  assert.ok(!p.find(x=>x.mixed).eligible);
});

test("implementation never derives a waiver from absence or splits a joint review",()=>{
  assert.equal(outcome([]),"unknown");
  assert.equal(outcome([{state:"completed"},{state:"notRequired"}]),"conflict");
  assert.equal(outcome([{state:"completed",at:"2026-10-01"},{state:"pending",at:"2026-10-02"}]),"conflict");
  const joint={department:"Purchasing/Planning",stage:"Implementation Review",decision:"Reviewed"};
  const data=buildImplementationStudy(raw([1,2,3].map(i=>item(i,{decisions:[joint],discussions:[]}))),base);
  for (const {proposal} of indexStudy(data).values()) {
    assert.equal(proposal.action,"purchasingPlanning");
    assert.equal(proposal.eligible,false);
  }
  const card=implementationCard({...live,fields:[{title:"Purchasing/Planning has Reviewed",value:"true"}]},[]);
  assert.equal(card.actions.find(x=>x.action==="planning").state,"unknown");
  assert.equal(card.actions.find(x=>x.action==="purchasing").state,"unknown");
});

test("only an explicit decision enables suggestions, with site and current evidence taking precedence",async t=>{
  const {service,open,head,commits}=fixture(t);
  const before=await service.overview();
  assert.equal(before.ready,false);
  await service.scan({token:before.token});
  const loaded=await service.overview();
  const {key}=loaded.proposals.find(p=>!p.site);
  const rules=async()=> (await service.checklistRules()).proposals.find(p=>p.key===key);
  assert.equal((await rules()).status,"pending");
  const plan=card=>card.actions.find(a=>a.action==="planning");
  assert.equal(plan(loaded.selected).state,"unknown");
  const input={token:loaded.token,key,action:"approve",reason:"Verified the route"};
  const detail=await service.inspect({...input,filter:"support"});
  assert.equal(detail.total,3);
  assert.equal((await service.inspect({...input,filter:"unknown"})).total,1);
  assert.equal((await service.inspect({...input,query:"20261201-02"})).total,1);
  await assert.rejects(service.decide({...input,reason:"  "}),{status:400});
  assert.equal(commits.length,1);
  await service.decide(input);
  assert.equal((await rules()).status,"approved");
  await assert.rejects(service.decide(input),{status:409});
  const approved=await open().service.overview();
  assert.equal(plan(approved.selected).state,"recommended");
  assert.equal(plan(implementationCard(live,approved.proposals,{commentsAvailable:false})).state,"unknown");
  assert.equal(plan(implementationCard({...live,notes:["Planning review not required."]},approved.proposals)).state,"notRequired");
  assert.equal(plan(implementationCard({...live,description:"New MRO part. Also change BOM."},approved.proposals)).state,"unknown");
  const site=approved.proposals.find(p=>p.site);
  await service.decide({...input,action:"reject",key:site.key,token:approved.token});
  const rejected=await service.overview();
  assert.equal(plan(rejected.selected).state,"unknown");
  assert.equal(plan(implementationCard({...live,site:"1501"},rejected.proposals)).state,"recommended");
  await service.decide({...input,action:"revoke",token:rejected.token});
  const revoked=await service.overview();
  assert.equal((await rules()).status,"revoked");
  assert.equal(plan(implementationCard({...live,site:"1501"},revoked.proposals)).state,"unknown");
  assert.deepEqual((await service.inspect({token:revoked.token,key})).history.map(x=>x.status),["revoked","approved"]);
  assert.equal(head.archive,"keep-drafts");assert.equal(head.ruleStudy,"keep-preapproval");
});

test("re-scan notices comment changes, retires old decisions and preserves evidence across failures",async t=>{
  const {service,reader,rows,head,commits,config}=fixture(t);
  const run=async()=>service.scan({token:(await service.overview()).token});
  await run();const initial=await service.overview();
  const previousGuidance=head.guidanceStudy;
  const p=initial.proposals[0];
  await service.decide({token:initial.token,key:p.key,action:"approve",reason:"Check"});
  assert.equal((await run()).unchanged,true);
  rows[1].discussions[0].comments[1].text="Planning review completed.";
  await run();
  const changed=await service.overview();
  assert.notEqual(head.guidanceStudy,previousGuidance);
  const savedGuidance=head.guidanceStudy;
  assert.equal(changed.proposals.find(x=>x.key===p.key).status,"stale");
  assert.equal(changed.selected.actions.some(a=>a.state==="recommended"),false);
  assert.equal(commits.length,3);
  reader.snapshot=async()=>{throw new Error("Incomplete read");};
  await assert.rejects(run(),/Incomplete read/);
  reader.snapshot=async()=>raw([]);
  await assert.rejects(run(),{status:422});
  let version=4;reader.version=async()=>version++;reader.snapshot=async()=>raw(rows);
  await assert.rejects(run(),{status:409});
  assert.equal((await service.overview()).token,changed.token);
  assert.equal(head.guidanceStudy,savedGuidance);
  assert.equal(service.progress().busy,false);
  head.official="new";
  assert.equal((await service.overview()).refreshRequired,true);
  config.jarvisLearningEnabled=false;
  await assert.rejects(service.overview(),{status:403});
});

test("active ECNs exclude terminal rows and suppress suggestions before discussion sync",async t=>{
  const {service,store}=fixture(t);
  await service.scan({token:(await service.overview()).token});
  const {proposals,token}=await service.overview();
  const key=proposals.find(p=>!p.site && p.action==="planning").key;
  await service.decide({token,key,action:"approve",reason:"Check planning"});
  store.readRows=()=>[live,{...live,id:"20",ecnNumber:""},...["Complete and Closed","Declined","Deleted/Canceled"]
    .map((status,i)=>({...live,id:String(30+i),status}))];
  store.getMeta=()=>null;
  const first=await service.overview();
  assert.deepEqual(first.rows.map(r=>r.id),[live.id]);
  assert.equal(first.selected.commentsAvailable,false);
  assert.equal(first.selected.actions.find(a=>a.action==="planning").state,"unknown");
  await assert.rejects(service.overview("30"),{status:404});
  store.getMeta=k=>k==="commentsInitialized";
  const synced=await service.overview(live.id);
  assert.equal(synced.selected.actions.find(a=>a.action==="planning").state,"recommended");
});

test("local dashboard requires an enabled service, same-origin UI requests, and valid individual proposals",async t=>{
  const {config,store,service}=fixture(t);
  await service.scan({token:(await service.overview()).token});
  const server=createPanelServer({config,store,jarvis:{},learning:{}});
  server.listen(0,"127.0.0.1");await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const origin="http://127.0.0.1:"+server.address().port;
  const api=origin+"/api/jarvis/implementation";
  const post=(path,body,extra={})=>fetch(api+"/"+path,{method:"POST",headers:{origin,"x-ecn-ui":"1",
    "content-type":"application/json",...extra},body:JSON.stringify(body)});
  assert.equal((await fetch(origin+"/jarvis/implementation")).status,200);
  const data=await (await fetch(api+"?rowId=8")).json();
  assert.equal(data.selected.id,"8");
  assert.equal((await fetch(api+"?rowId=10")).status,404);
  assert.equal((await fetch(api+"/progress")).status,200);
  const input={key:data.proposals[0].key,token:data.token};
  assert.equal((await post("inspect",input)).status,200);
  assert.equal((await post("scan",{token:data.token},{"x-ecn-ui":"0"})).status,403);
  assert.equal((await post("decide",input,{origin:"http://example.org"})).status,403);
  assert.equal((await post("decide",{...input,action:"approve",reason:"Test",all:true})).status,400);
  assert.equal((await post("decide",{...input,action:"approve",reason:"Test"})).status,200);
  assert.equal((await post("publish",input)).status,404);
  config.jarvisArchiveEnabled=false;
  assert.equal((await fetch(api)).status,403);
});
