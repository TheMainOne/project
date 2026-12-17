import { test } from "node:test";
import assert from "node:assert/strict";
import { createLearning, LEARNING_KEY } from "../src/learning/service.js";
import { learningIntent, parseDepartments } from "../src/learning/intent.js";
import { withLanguage } from "../src/i18n.js";
import { openStore } from "../src/store.js";
import { SHEET_ID, normalizedSheet } from "./fixtures.js";

const requests=[
  "Create a CSD using the attached print.",
  "Please prepare a customer specification drawing.",
  "Generate CSD for the existing flask.",
  "Using the attached print please create a CSD of this item.",
  "Подготовьте клиентский чертёж по приложенному эскизу.",
];
const engineering=["Engineering"], quality=["Quality"];
function setup(t,{descriptions=requests,changes}={}) {
  const store=openStore(":memory:",SHEET_ID);
  const sheet=normalizedSheet();
  sheet.rows=descriptions.map((description,i)=>({...sheet.rows[0],description,site:"0071",ecnType:"Change",customer:"Test",
    id:String(i+1),rowNumber:i+1,itemNumber:"ITEM-"+(i+1),ecnNumber:"20261215-0"+(i+1)}));
  changes?.(sheet.rows);
  const save=()=>store.saveSheet(sheet,store.beginRun());
  save();
  t.after(()=>store.close());
  const sends=[];
  const deps={store,approvals:{learningExamples:()=>sends}};
  const agent=createLearning(deps);
  const target=i=>store.row(String(i));
  function send(i,departments=engineering,suggested=quality) {
    const row=target(i);
    const receipt={rowId:row.id,number:row.ecnNumber,at:"2026-12-10T14:00:00Z",
      departments,suggested,suggestionKnown:suggested.length>0,row,knowledgeVersion:""};
    sends.push(receipt);
    return receipt;
  }
  function correct(i,options={}) {
    const rowId=String(i);
    const {selected,revision}=agent.overview(rowId);
    agent.correct({rowId,revision,basis:selected.basis,kind:"approval",text:"Engineering only",reason:"CSD",...options});
  }
  function input(fields={}) {
    const {rules,revision}=agent.overview();
    const {id,basis}=rules.find(r=>r.semantic);
    return {id,basis,revision,...fields};
  }
  const guide=i=>agent.guidance(target(i));
  const publish=(fields={})=>agent.publish(input({text:"Confirm the drawing.",departments:engineering,...fields}));
  return {agent,store,deps,sheet,sends,save,send,target,guide,correct,input,publish};
}

test("different CSD phrasings describe one action, while incomplete, compound and negative requests are excluded",()=>{
  const intent=(description,overrides={})=>learningIntent({material:"ITEM-1",type:"Change",description,...overrides});
  for (const request of [...requests,"Создать CSD для существующего изделия.","Per the attached drawing, create a CSD for item #ITEM-1."])
    assert.equal(intent(request),"csd-create",request);
  for (const request of [
    "Do not create a CSD.","Do not create a CSD, update the BOM.","Create a CSD unless pricing changes.",
    "CSD is not required.","Create a CSD and change packaging material.","Create CSD. Change supplier.",
    "Please create a CSD for a new item.","Create CSD for ITEM-2.","Create CSD for an existing flask and update the label.",
    "Use the attached print.","Do NOT create a customer drawing.","Не создавать клиентский чертеж.",
    "Создать CSD и проверить стоимость.","Create CSD "+". ".repeat(600)+"change price."
  ]) assert.equal(intent(request),null,request);
  for (const overrides of [{type:"New"},{type:"Delete"},{material:""},{material:"ITEM-1, ITEM-2"}])
    assert.equal(intent(requests[0],overrides),null);
  assert.equal(intent("Please update the CSD."),"csd-update");
  assert.equal(intent("Replace the packaging material."),"packaging-material");
  assert.equal(intent("Замените упаковочный материал."),"packaging-material");
  assert.equal(intent("Change label artwork."),"label-artwork");
  assert.equal(intent("Обновить состав изделия."),"bom-update");
  assert.equal(intent("Revise the bill of materials for this product."),"bom-update");
});

test("a proposed department without a named person still counts in the manual baseline",t=>{
  const {agent,deps}=setup(t);
  deps.approvals.detail=()=>({plan:{choices:[{department:"Engineering",email:""}]}});
  assert.deepEqual(agent.overview("1").selected.originalDepartments,engineering);
  deps.approvals.detail=()=>({memory:{status:"case",record:{proposal:[{department:"Engineering",email:""}],
    contacts:[{department:"Engineering",email:""},{department:"Quality",email:"q@example.test"}]}}});
  const {selected}=agent.overview("1");
  assert.deepEqual(selected.originalDepartments,engineering);
  assert.deepEqual(selected.suggestedDepartments,quality);
});

test("legacy notes are parsed only as complete, unambiguous department lists",()=>{
  assert.deepEqual(parseDepartments("Engineering only"),engineering);
  assert.deepEqual(parseDepartments("Только Engineering."),engineering);
  assert.deepEqual(parseDepartments("Engineering · engineer@example.test\nMarketing & Project Management"),
    ["Marketing & Project Management","Engineering"]);
  for (const text of ["Engineering is not required","not Engineering","Quality, someone","Engineering · arbitrary sentence"])
    assert.deepEqual(parseDepartments(text),[]);
});

test("semantic matches need two ECNs and two items, and publishing advice without departments cannot alter routing",t=>{
  const {agent,store,target,correct,guide,input,publish}=setup(t);
  const before=store.readRows();
  correct(1,{original:"Quality",text:"Engineering · person@example.test"});
  assert.equal(agent.overview().rules.length,0);
  correct(2,{text:"Review technical print",departments:engineering});
  const {rules,selected,departments}=withLanguage("en",()=>agent.overview("3"));
  assert.ok(departments.includes("Engineering"));
  assert.equal(selected.intent.id,"csd-create");
  assert.equal(rules.length,1);
  assert.equal(rules[0].semantic.materials,2);
  assert.equal(rules[0].semantic.examples,2);
  assert.equal(rules[0].semantic.label,selected.intent.label);
  assert.equal(rules[0].scope.intent,selected.intent.id);
  assert.equal(rules[0].status,"candidate");
  assert.deepEqual(rules[0].departments,engineering);
  assert.equal(rules[0].text,"Engineering");
  assert.deepEqual(guide(3),[]);
  assert.throws(()=>publish({departments:quality}),{status:422});
  for (const bad of [["Marketing"],[...quality,...quality],"Engineering",null,["person@example.test"]]) {
    assert.throws(()=>publish({departments:bad}),{status:400});
    assert.throws(()=>correct(1,{departments:bad}),{status:400});
  }
  assert.throws(()=>correct(1,{kind:"sap",departments:engineering}),{status:400});
  agent.publish(input({text:"Advisory only"}));
  assert.equal(guide(3)[0].departments,undefined);
  assert.equal(guide(3)[0].text,"Advisory only");
  agent.revoke(input());
  assert.deepEqual(guide(3),[]);
  publish();
  assert.deepEqual(guide(5)[0].departments,engineering);
  assert.equal(guide(5)[0].version,3);
  assert.doesNotMatch(JSON.stringify(guide(5)),/person@example/);
  for (const changes of [{site:""},{site:"Other"},{ecnType:"New"},{description:"Create CSD and change material."},
    {description:"Update CSD."},{description:"Create CSD. Do not contact Engineering."}])
    assert.deepEqual(agent.guidance({...target(3),...changes}),[]);
  for (const changes of [{status:"Approved"},{discussions:[{comments:[{text:"Another action is required."}]}]},
    {fields:[{title:"Comment/Updates",value:"Also change the BOM."}]},
    {approvals:[{department:"Quality",contacts:[{email:"existing@example.test"}]}]}]) {
    const [advisory]=agent.guidance({...target(3),...changes});
    assert.equal(advisory.departments,undefined);
  }
  assert.deepEqual(store.readRows(),before);
});

test("only verified sends count toward routing accuracy, including unchanged decisions, without inventing a missing suggestion",t=>{
  const {agent,store,send,correct}=setup(t);
  send(1,engineering,engineering);
  send(2,engineering,engineering);
  assert.equal(agent.overview().rules.length,0);
  send(3,engineering,quality);
  send(4,engineering,[]);
  assert.equal(store.shared.get(LEARNING_KEY),null);
  const {rules,corrections,stats}=agent.overview();
  assert.equal(rules[0].status,"candidate");
  assert.equal(rules[0].sources.length,4);
  assert.ok(corrections.every(c=>c.automatic));
  assert.deepEqual(stats.approvals,{compared:3,matched:2,corrected:1,unknown:1});
  assert.equal(stats.byKind.find(s=>s.kind==="approval").compared,3);
  assert.deepEqual(stats.errors.filter(e=>e.added),[{department:"Engineering",added:1,removed:0}]);
  assert.deepEqual(stats.errors.filter(e=>e.removed),[{department:"Quality",added:0,removed:1}]);
  correct(5,{kind:"sap",text:"Review the material.",original:"Review the part."});
  const after=agent.overview().stats;
  assert.equal(after.corrected,2);
  assert.deepEqual(after.approvals,stats.approvals);
  assert.equal(after.byKind.find(s=>s.kind==="sap").corrected,1);
});

test("publication tolerates new agreement but suspends on contradictory decisions or replacement of reviewed evidence",t=>{
  const {agent,send,guide,input,publish,store,deps}=setup(t);
  const first=send(1),stamped=agent.stamp();
  send(2,engineering,[]);
  assert.notEqual(agent.stamp(),stamped);
  const draft=input({text:"Check the drawing.",departments:engineering});
  send(3,engineering,engineering);
  assert.throws(()=>agent.publish(draft),{status:409});
  publish();
  send(4,engineering,engineering);
  assert.equal(agent.overview().rules[0].status,"published");
  assert.deepEqual(createLearning(deps).guidance(store.row("5"))[0].departments,engineering);
  const extra=send(5,quality,engineering);
  assert.equal(agent.overview().rules[0].status,"conflict");
  assert.deepEqual(guide(1),[]);
  assert.throws(()=>publish(),{status:409});
  extra.departments=engineering;
  assert.equal(agent.overview().rules[0].status,"published");
  // Same row and department with a new receipt still needs fresh review.
  first.at="2026-12-11T00:00:00Z";
  assert.equal(agent.overview().rules[0].status,"candidate");
  assert.deepEqual(guide(1),[]);
  agent.revoke(input());
  assert.equal(agent.overview().history[0].sources.length,3);
});

test("a manual correction or exception overrides an automatic example and withdrawal is a durable opt-out",t=>{
  const {agent,send,correct,deps,store,guide,publish}=setup(t);
  send(1);send(2);
  publish();
  correct(1,{caseOnly:true,text:"Quality only"});
  assert.deepEqual(guide(3),[]);
  const getSource=()=>agent.overview().corrections.find(c=>c.rowId==="1");
  assert.ok(getSource().caseOnly && !getSource().automatic);
  agent.withdraw({id:getSource().id,revision:agent.overview().revision});
  assert.equal(getSource(),undefined);
  const old=agent.overview();
  const remaining=old.corrections[0];
  assert.equal(remaining.automatic,true);
  agent.withdraw({id:remaining.id,revision:old.revision});
  assert.equal(agent.overview().corrections.length,0);
  store.shared.update(LEARNING_KEY,state=>({...state,history:[]}));
  assert.equal(createLearning(deps).overview().corrections.length,0);
  correct(1);
  assert.equal(agent.overview().corrections.length,1);
  assert.throws(()=>agent.withdraw({id:remaining.id,revision:agent.overview().revision}),{status:409});
});

test("non-approval suggestions preserve customer and intent boundaries, include no personalized templates, and respect rejection",t=>{
  const {agent,correct,guide,input,publish}=setup(t,{changes:rows=>{rows[4].customer="Other";}});
  const example={kind:"notification",text:"Send the new drawing to the customer."};
  correct(1,example);
  correct(2,example);
  assert.equal(agent.overview().rules[0].scope.customer,"Test");
  agent.reject(input());
  assert.deepEqual(guide(3),[]);
  assert.throws(()=>publish(),{status:400});
  agent.publish(input({text:example.text}));
  assert.equal(guide(3)[0].text,example.text);
  assert.deepEqual(guide(5),[]);
  correct(2,{...example,text:"CC someone@example.test."});
  assert.deepEqual(guide(3),[]);
  assert.throws(()=>agent.publish(input({text:example.text})),{status:409});
});

test("different items are mandatory for cross-item reuse, changed source evidence and duplicate numbers fail closed",t=>{
  const {agent,send,guide,publish,sheet,save}=setup(t,{changes:rows=>{rows[1].itemNumber=rows[0].itemNumber;}});
  send(1);send(2);
  assert.deepEqual(agent.overview().rules,[]);
  send(3);
  publish();
  const target=guide(4);
  assert.equal(target[0].text,"Confirm the drawing.");
  sheet.rows[0].attachments=[{id:"41",name:"new.pdf"}];save();
  assert.equal(agent.overview().rules[0].status,"stale");
  assert.deepEqual(guide(4),[]);
  sheet.rows[0].attachments=[];save();
  assert.deepEqual(guide(4),target);
  sheet.rows[2].ecnNumber=sheet.rows[0].ecnNumber;save();
  assert.deepEqual(guide(4),[]);
});
