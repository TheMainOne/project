import { test } from "node:test";
import assert from "node:assert/strict";
import { createLearning, LEARNING_KEY } from "../src/learning/service.js";
import { openStore } from "../src/store.js";
import { createProjection } from "../src/operations/projection.js";
import { changed } from "../src/operations/model.js";
import { withLanguage } from "../src/i18n.js";
import { SHEET_ID, normalizedSheet } from "./fixtures.js";

const fixture=()=>{
  const sheet=normalizedSheet();
  Object.assign(sheet.rows[0],{ecnType:"Change",itemNumber:"ITEM-2",site:"A",description:"Update dimensions",customer:"Lab"});
  sheet.rows=Array.from({length:4},(_,i)=>({...sheet.rows[0],id:String(i+1),rowNumber:i+1,ecnNumber:"20261215-0"+(i+1)}));
  return sheet;
};
function setup(t,options={}) {
  const store=openStore(":memory:",SHEET_ID),sheet=fixture();
  const save=()=>store.saveSheet(sheet,store.beginRun());
  save();
  t.after(()=>store.close());
  const deps={store,...options};
  return {store,sheet,save,agent:createLearning(deps),deps};
}

function input(agent,rowId,overrides={}) {
  const {selected,revision}=agent.overview(rowId);
  return {revision,rowId,basis:selected.basis,kind:"sap",original:"Original instruction",
    text:"Verify the UoM in MM03.",reason:"Use the current material master.",...overrides};
}
function correct(agent,rowId,overrides) {
  return agent.correct(input(agent,rowId,overrides));
}
function ruleInput(agent,action="publish",kind="sap") {
  const {rules,revision}=agent.overview();
  const {id,basis,text}=rules.find(r=>r.kind===kind);
  return {revision,id,basis,...(action==="publish" && {text})};
}

test("one correction per ECN and category, two distinct numbers, explicit approval before reuse and revocation",t=>{
  const {agent,store,deps}=setup(t);
  const before=store.readRows();
  correct(agent,"1");
  correct(agent,"1",{reason:"Edited rationale"});
  assert.equal(agent.overview().corrections[0].version,2);
  assert.equal(agent.overview().rules.length,0);
  correct(agent,"2");
  const preview=agent.overview("3");
  assert.equal(preview.rules[0].status,"candidate");
  assert.equal(preview.rules[0].sources.length,2);
  assert.deepEqual(preview.guidance,[]);
  assert.deepEqual(agent.summary(),{proposals:1,corrections:2,active:0});
  const publish={...ruleInput(agent),text:"Review the unit in MM03."};
  agent.publish(publish);
  assert.throws(()=>agent.publish(publish),{status:409});
  const restarted=createLearning(deps);
  const guidance=restarted.guidance(store.row("3"));
  assert.equal(guidance[0].text,publish.text);
  assert.equal(guidance[0].category,"sap");
  assert.deepEqual(guidance[0].sources.map(s=>s.number).sort(),["20261215-01","20261215-02"]);
  assert.deepEqual(restarted.guidance({...store.row("3"),itemNumber:"ITEM-3"}),[]);
  assert.deepEqual(restarted.guidance({...store.row("3"),site:""}),[]);
  assert.deepEqual(restarted.guidance({...store.row("3"),ecnType:"New"}),[]);
  restarted.revoke(ruleInput(restarted,"revoke"));
  assert.deepEqual(agent.guidance(store.row("3")),[]);
  assert.equal(agent.overview().rules[0].status,"revoked");
  assert.deepEqual(agent.overview().history.map(r=>r.action),["revoke","publish","correct","correct","correct"]);
  assert.deepEqual(before,store.readRows());
});

test("case-only exceptions and conflicting decisions are never extrapolated to another row",t=>{
  const {agent,store}=setup(t);
  correct(agent,"1");
  correct(agent,"2",{caseOnly:true,text:"Different decision"});
  assert.equal(agent.overview().rules.length,0);
  correct(agent,"3");
  agent.reject({...ruleInput(agent,"reject"),reason:"Inspect later"});
  assert.equal(agent.overview().rules[0].status,"rejected");
  assert.deepEqual(agent.guidance(store.row("4")),[]);
  agent.publish(ruleInput(agent));
  assert.deepEqual(agent.guidance(store.row("2")),[]);
  assert.equal(agent.guidance(store.row("4")).length,1);
  correct(agent,"2",{caseOnly:false,text:"Different decision"});
  const {rules,revision,corrections}=agent.overview();
  assert.equal(rules[0].status,"conflict");
  assert.deepEqual(agent.guidance(store.row("4")),[]);
  assert.throws(()=>agent.publish(ruleInput(agent)),{status:409});
  agent.withdraw({revision,id:corrections.find(c=>c.rowId==="2").id});
  assert.equal(agent.overview().rules[0].status,"published");
  const next=agent.overview();
  agent.withdraw({revision:next.revision,id:next.corrections[0].id});
  assert.deepEqual(agent.guidance(store.row("4")),[]);
  assert.equal(agent.overview().rules[0].status,"stale");
});

test("changed material, attachments and unknown or changed procedures suspend published guidance",t=>{
  let version="v1";
  const config={knowledgeSource:{official(){if (version===null) throw Error("private provider error");return {version};}}};
  const {agent,sheet,save,store}=setup(t,{config});
  correct(agent,"1");correct(agent,"2");
  const waiting=ruleInput(agent),edit=input(agent,"1");
  sheet.rows[0].description="Changed dimensions";
  save();
  assert.throws(()=>agent.publish(waiting),{status:409});
  assert.throws(()=>agent.correct(edit),{status:409});
  assert.equal(agent.overview().rules[0].status,"stale");
  correct(agent,"1");
  agent.publish(ruleInput(agent));
  assert.equal(agent.summary().active,1);
  const target=store.row("4");
  version="v2";
  assert.deepEqual(agent.guidance(target),[]);
  for (version of [null,undefined]) {
    assert.deepEqual(agent.guidance(target),[]);
    assert.equal(agent.summary().active,0);
    assert.throws(()=>correct(agent,"1"),{status:409,code:"LEARNING"});
  }
  version="v1";
  assert.equal(agent.guidance(target).length,1);
  const revocation=ruleInput(agent,"revoke");
  sheet.rows[0].attachments=[{id:"11",parentId:"1",parentType:"ROW",name:"drawing.pdf"}];save();
  assert.deepEqual(agent.guidance(target),[]);
  sheet.rows[0].attachments=[];sheet.rows[0].itemNumber="ITEM-3";save();
  assert.equal(agent.summary().active,0);
  assert.deepEqual(agent.guidance(target),[]);
  agent.revoke(revocation);
  assert.equal(agent.overview().rules[0].active,false);
});

test("normal approval, status and comment changes invalidate an open form but preserve reviewed examples",t=>{
  const {agent,store,sheet,save}=setup(t);
  for (const rowId of ["1","2"]) correct(agent,rowId,{kind:"approval",text:"Engineering only"});
  agent.publish(ruleInput(agent,"publish","approval"));
  const source=sheet.rows[0],target=store.row("4");
  for (const change of [
    {status:"Sent for Approvals"},
    {approvals:[{department:"Engineering",contacts:[{email:"engineering@example.test"}],status:"Approved"}]},
    {discussions:[{id:"41",comments:[{id:"51",text:"Changed drawing reviewed."}]}]},
    {status:"Approved",fields:[{columnId:"60",title:"Comment/Updates",value:"Ready for closure."}]},
  ]) {
    const draft=input(agent,"1",{kind:"approval"});
    Object.assign(source,change);save();
    assert.throws(()=>agent.correct(draft),{status:409});
    assert.equal(agent.guidance(target)[0].text,"Engineering only");
    assert.equal(agent.summary().active,1);
  }
});

test("only reviewed evidence survives removal from the sheet, and reusing a number invalidates it",t=>{
  const {agent,store,sheet,save,deps}=setup(t);
  correct(agent,"1");correct(agent,"2");
  const target=store.row("4"),pending=ruleInput(agent);
  const first=sheet.rows.shift();save();
  assert.equal(agent.overview().rules[0].status,"stale");
  assert.throws(()=>agent.publish(pending),{status:409});
  assert.throws(()=>agent.publish(ruleInput(agent)),{status:409});
  sheet.rows.push(first);save();
  agent.publish(ruleInput(agent));
  sheet.rows=sheet.rows.filter(r=>r.id==="3" || r.id==="4");save();
  const restarted=createLearning(deps);
  assert.equal(restarted.summary().active,1);
  assert.equal(restarted.guidance(target)[0].sources.filter(s=>s.missing).length,2);
  sheet.rows.push({...first,id:"5"});save();
  assert.equal(agent.overview().rules[0].status,"stale");
  assert.deepEqual(agent.guidance(target),[]);
  sheet.rows.pop();save();
  agent.revoke(ruleInput(agent,"revoke"));
  assert.deepEqual(agent.guidance(target),[]);
  assert.throws(()=>agent.publish(ruleInput(agent)),{status:409});
  assert.equal(agent.overview().history[0].action,"revoke");
});

test("replacing and restoring reviewed evidence never bypasses a new decision",t=>{
  const {agent,store}=setup(t);
  correct(agent,"1");correct(agent,"2");
  agent.publish(ruleInput(agent));
  const old=ruleInput(agent,"revoke"),target=store.row("4");
  correct(agent,"1",{text:"Use a different procedure."});
  assert.equal(agent.overview().rules[0].status,"conflict");
  assert.deepEqual(agent.guidance(target),[]);
  correct(agent,"1");
  assert.equal(agent.overview().rules[0].status,"candidate");
  assert.deepEqual(agent.guidance(target),[]);
  agent.publish(ruleInput(agent));
  assert.equal(agent.guidance(target)[0].version,2);
  assert.throws(()=>agent.revoke(old),{status:409});
  const {corrections,revision}=agent.overview();
  agent.withdraw({revision,id:corrections.find(c=>c.rowId==="1").id});
  correct(agent,"1");
  assert.equal(agent.overview().corrections.find(c=>c.rowId==="1").version,5);
  assert.equal(agent.overview().rules[0].status,"candidate");
  assert.deepEqual(agent.guidance(target),[]);
});

test("revoking a suspended publication keeps its own source list and does not decide a replacement proposal",t=>{
  const {agent,store}=setup(t);
  correct(agent,"1");correct(agent,"2");
  agent.publish({...ruleInput(agent),text:"Published after manual review."});
  const publication=agent.overview().history[0];
  for (const correction of agent.overview().corrections) {
    agent.withdraw({revision:agent.overview().revision,id:correction.id});
  }
  assert.equal(agent.overview().rules[0].status,"stale");
  correct(agent,"3",{text:"New proposal."});correct(agent,"4",{text:"New proposal."});
  const updated=agent.overview().rules[0];
  assert.equal(updated.status,"candidate");
  assert.equal(updated.publication.text,publication.text);
  assert.deepEqual(updated.publication.sources,publication.sources);
  agent.revoke(ruleInput(agent,"revoke"));
  const {history,rules}=agent.overview();
  assert.equal(history[0].text,publication.text);
  assert.deepEqual(history[0].sources,publication.sources);
  assert.equal(rules[0].text,"New proposal.");
  assert.equal(rules[0].status,"candidate");
  assert.equal(rules[0].active,false);
  assert.deepEqual(agent.guidance(store.row("1")),[]);
});

test("every learning category is independent, notification is scoped by customer, duplicate numbers do not count twice",t=>{
  const {agent,sheet,save,store}=setup(t);
  for (const kind of ["approval","sap","closure","notification","comment"]) {
    for (const rowId of ["1","2"]) correct(agent,rowId,{kind,text:"Advice about "+kind});
    agent.publish(ruleInput(agent,"publish",kind));
  }
  const target=store.row("4");
  assert.equal(agent.guidance(target).length,5);
  assert.equal(agent.guidance({...target,customer:"Other"}).length,4);
  assert.equal(agent.guidance({...target,ecnNumber:""}).length,0);
  const before=agent.overview();
  sheet.rows[1].ecnNumber=sheet.rows[0].ecnNumber;save();
  correct(agent,"2");
  assert.equal(agent.summary().active,0);
  assert.throws(()=>agent.publish(ruleInput(agent)),{status:409});
  assert.equal(agent.overview().history.length,before.history.length+1);
});

test("two row IDs for one ECN do not count twice, and unnumbered materials use the full description",t=>{
  const {agent,sheet,save,store}=setup(t);
  const long="Technical change ".repeat(40);
  for (const row of sheet.rows) Object.assign(row,{itemNumber:"",description:long+"A"});
  sheet.rows[1].ecnNumber=sheet.rows[0].ecnNumber;
  sheet.rows[3].description=long+"B";
  save();
  correct(agent,"1");correct(agent,"2");
  assert.deepEqual(agent.overview().rules,[]);
  correct(agent,"3",{text:"Different instruction."});
  assert.equal(agent.overview().rules[0].status,"conflict");
  assert.throws(()=>agent.publish(ruleInput(agent)),{status:409});
  correct(agent,"3");
  agent.publish(ruleInput(agent));
  assert.equal(agent.guidance(store.row("3")).length,1);
  assert.deepEqual(agent.guidance(store.row("4")),[]);
});

test("approval memory, current SAP steps and last completed draft are read-only baselines, never implicit corrections",t=>{
  const forbidden=()=>{throw new Error("No external operations");};
  const approvals={openDetail:forbidden,generate:forbidden,detail:()=>({memory:{status:"case",
    record:{proposal:[{department:"Quality",email:"old@example.test"}],
      contacts:[{department:"Engineering",email:"new@example.test"}],reason:"CSD only"}}})};
  const sap={analyze:forbidden,status:()=>({latest:{plan:{steps:[{instruction:"Current SAP instruction."}]}}})};
  const tasks={list:()=>[{rowId:"1",id:"x",status:"COMPLETED"}],get:()=>({result:{analysis:{draftComment:"Draft only"}}})};
  const {agent,store}=setup(t,{approvals,sap,tasks});
  const {selected}=agent.overview("1");
  assert.match(selected.originals.approval,/Quality/);
  assert.match(selected.suggestions.approval,/Engineering/);
  assert.equal(selected.reasons.approval,"CSD only");
  assert.match(selected.originals.sap,/Current SAP/);
  assert.equal(selected.originals.comment,"Draft only");
  assert.equal(store.shared.get(LEARNING_KEY),null);
  const old=input(agent,"1");
  sap.status=()=>({stale:true});
  assert.throws(()=>agent.correct(old),{status:409});
  assert.equal(store.shared.get(LEARNING_KEY),null);
});

test("strict valid inputs, no broad fallback when scope is missing, guidance obeys runtime switch",t=>{
  const config={jarvisLearningEnabled:true};
  const {agent,store,sheet,save}=setup(t,{config});
  const valid=input(agent,"1");
  for (const extra of [{category:"other"},{rowId:1},{kind:"unknown"},{basis:null},{reason:null},{text:"\0"},
    {caseOnly:"false"},{revision:"0"},{active:true}]) assert.throws(()=>agent.correct({...valid,...extra}),{status:400});
  assert.throws(()=>agent.correct({...valid,text:" "}),{status:422});
  assert.throws(()=>agent.correct({...valid,original:"a".repeat(1801)}),{status:413});
  assert.throws(()=>agent.overview("9876"),{status:404});
  assert.equal(agent.overview().revision,0);
  sheet.rows[0].itemNumber="";sheet.rows[0].description="";save();
  assert.throws(()=>correct(agent,"1"),{status:422});
  correct(agent,"1",{caseOnly:true});
  correct(agent,"2");correct(agent,"3");agent.publish(ruleInput(agent));
  assert.equal(agent.guidance(store.row("4")).length,1);
  config.jarvisLearningEnabled=false;
  assert.equal(agent.overview().enabled,false);
  assert.deepEqual(agent.guidance(store.row("4")),[]);
  withLanguage("en",()=>assert.throws(()=>correct(agent,"2"),/disabled/));
});

test("shared operations project only confirmed changes, roll back stale laptop decisions, keep history after refresh",t=>{
  const commits=[];
  function laptop() {
    let revision=0;
    const view=createProjection("main",changes=>{
      if (revision!==commits.length) throw changed();
      commits.push(changes);revision++;
    });
    const refresh=()=>{while (revision<commits.length) view.apply(commits[revision++],false);};
    refresh();
    const store=openStore(null,SHEET_ID,{operations:{database:()=>view.database}});
    t.after(()=>view.dispose());
    return {store,refresh,agent:createLearning({store})};
  }
  const a=laptop();
  a.store.saveSheet(fixture(),a.store.beginRun());
  correct(a.agent,"1");correct(a.agent,"2");
  const b=laptop(),racing=ruleInput(b.agent,"reject");
  a.agent.publish(ruleInput(a.agent));
  assert.deepEqual(commits.at(-1).map(c=>[c.table,c.row.key]),[["meta",LEARNING_KEY]]);
  assert.throws(()=>b.agent.reject(racing),{status:409});
  assert.equal(b.agent.summary().active,0);
  b.refresh();
  assert.throws(()=>b.agent.reject(racing),{status:409});
  assert.equal(b.agent.summary().active,1);
  b.agent.revoke(ruleInput(b.agent,"revoke"));
  a.refresh();
  assert.equal(a.agent.summary().active,0);
  assert.equal(a.agent.overview().history[0].action,"revoke");
});
