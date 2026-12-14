import test from "node:test";
import assert from "node:assert/strict";
import { archiveDocument } from "../src/archive/analysis.js";
import { withArchiveContacts } from "../src/archive/contacts.js";
import { csdRoute } from "../src/routing/evidence.js";
import { jarvisSettings } from "../src/config.js";
import { csdRequest } from "./support/archive-fixture.js";

const first = "first@example.test", second = "second@example.test";
const groups = [{department:"Engineering",current:"",restricted:false,options:[
  {name:"A",email:first},{name:"B",email:second},
]}];
const row = {id:"901",ecnNumber:"20261201-01",itemNumber:"123",site:"0071",
  ecnType:"Change",description:csdRequest,fields:[{title:"Customer",value:"Test"}]};
const csd = csdRoute(row,groups,[]);
function sample(i, contact=first, overrides={}, decision={}) {
  const date = "2026-01-"+String(i).padStart(2,"0");
  const source = {id:String(i),number:"20260101-"+i,site:"0071 CleanPack",itemNumber:"123",customer:"Test",
    ecnType:"Change",description:csdRequest,completed:date,link:"https://app.smartsheet.com/sheets/test?rowId="+i,
    decisions:[{department:"Engineering",stage:"Pre-Approval",decision:"Approved",date,contact,...decision}],
    ...overrides};
  return archiveDocument({row:source,statement:"Recorded",references:[],referenceId:"local:csd",referenceMethod:"exact"},1).document;
}
function result(documents, active=row, plan=csd, directory=groups) {
  return withArchiveContacts(plan,active,directory,{documents,sections:[]}).choices[0];
}

test("the archive counts all distinct approved cases, even beyond the five displayed precedents",()=>{
  const docs = Array.from({length:14},(_,i)=>sample(i+1,i<2 ? second : first));
  const plan = withArchiveContacts(csd,row,groups,{documents:[...docs,docs[4]],sections:[]});
  const [choice] = plan.choices;
  assert.equal(choice.email,first);
  assert.equal(choice.archiveEvidence.total,14);
  assert.deepEqual(choice.archiveEvidence.candidates.map(c=>c.count),[12,2]);
  assert.equal(choice.archiveEvidence.examples.length,8);
  assert.equal(choice.archiveEvidence.examples[0].date,"2026-01-14");
  assert.deepEqual(plan.questions,[]);
  assert.equal(plan.choices.length,1);
  assert.equal(csd.choices[0].email,"");
  assert.equal(csd.questions.length,1);
  assert.doesNotMatch(JSON.stringify(docs),/@example/);
  assert.doesNotMatch(JSON.stringify(choice),/contactKey|customerKey/);
});

test("wrong scope and decisions, current ECN, old publications and related mixed requests cannot vote",()=>{
  const invalid=[
    sample(2,first,{site:"1501"}),sample(3,first,{customer:"Elsewhere"}),sample(4,first,{ecnType:"New"}),
    sample(5,first,{number:row.ecnNumber}),sample(6,first,{id:row.id}),sample(7,first,{notes:["Change BOM"]}),
    sample(8,first,{description:csdRequest+" Also change the material."}),
    sample(9,first,{}, {decision:"Submitted"}),sample(10,first,{}, {decision:"Declined"}),
    sample(11,first,{}, {decision:""}),sample(12,first,{}, {stage:"Packaging Spec"}),
    sample(13,first,{}, {stage:"Implementation Review"}),sample(14,first,{}, {department:"Quality"}),
    {archive:sample(15).archive},
  ];
  assert.equal(result(invalid).archiveEvidence,undefined);
  const evidence=result([...invalid,sample(1),sample(1)]);
  assert.equal(evidence.archiveEvidence.total,1);
  assert.equal(evidence.email,"");
  const both=[sample(1),sample(2)];
  assert.equal(result(both,{...row,site:""}).email,first);
  assert.equal(result(both,{...row,site:"",fields:[]}).email,"");
  assert.equal(result(both,{...row,site:"",itemNumber:"777"}).email,"");
  const notes=["12/02/26 - Sent for approvals.\n12/04/2026 - Approved."];
  assert.equal(result([sample(1,first,{notes}),sample(2)]).email,first);
});

test("the exact material outranks other products, which require three matching examples",()=>{
  const others=[sample(1,second,{itemNumber:"124"}),sample(2,second,{itemNumber:"125"}),sample(3,second,{itemNumber:"126"})];
  assert.equal(result(others.slice(0,2)).email,"");
  assert.equal(result(others).email,second);
  assert.equal(result([...others,sample(4),sample(5)]).email,first);
  assert.equal(result([...others,sample(4)]).email,"");
});

test("abstain for conflicting recent assignments, withdrawn contacts, ties, ambiguous duplicates and live conflicts",()=>{
  const both=[sample(1),sample(2)];
  for (const docs of [
    [sample(1),sample(2,second)], [...both,sample(3),sample(4),sample(5,second)],
    [...both,sample(3,"unlisted@example.test")], [...both,sample(3,"Display Name")],
    [...both,sample(1,second)], [...both,sample(3,first,{}, {contactEmail:""})],
    [sample(1,second),sample(2),sample(3),sample(4)],
  ]) assert.equal(result(docs).email,"");
  assert.equal(result([sample(1,second),sample(2),sample(3),sample(4),sample(5)]).email,first);
  assert.equal(result(both,row,csd,[{...groups[0],current:second}]).email,second);
  const choice=csd.choices[0];
  const prefilled={...csd,questions:[],choices:[{...choice,email:first}]};
  const disputed=withArchiveContacts(prefilled,row,groups,{documents:[sample(1),sample(2,second)],sections:[]});
  assert.equal(disputed.choices[0].email,"");
  assert.deepEqual(disputed.questions,csd.questions);
  assert.equal(result([sample(1),sample(2,"former@example.test")],row,prefilled).email,"");
  assert.equal(result(both,row,{choices:[{...choice,historyConflict:true}]}).email,"");
  assert.equal(result(both,row,{choices:[{...choice,email:second}]}).email,"");
  assert.equal(result(both,row,{...csd,review:{status:"NEEDS_HUMAN_REVIEW"}}).archiveEvidence,undefined);
  assert.equal(result(both,row,{...csd,error:true}).archiveEvidence,undefined);
});

test("an exact non-CSD change or verified matrix row can suggest a person without changing the route",()=>{
  const request={...row,description:"Replace supplier"};
  const choice={department:"Engineering",email:"",rule:"matrix/1",reason:"facts",source:"procedure"};
  const plan={choices:[choice],note:"existing"};
  const docs=[1,2].map(i=>sample(i,first,{description:request.description}));
  assert.equal(result(docs,request,plan).email,first);
  const related={...row,description:"Switch manufacturer of 123"};
  for (const d of docs) d.archive.referenceId="matrix/1";
  assert.equal(result(docs,related,plan).archiveEvidence,undefined);
  const matrix={id:"matrix/1",heading:"DWKID-7206 · строка 4 · Replace supplier",
    text:"Pre-Approval: Engineering\nImplementation Review: Quality\nCompletion Notification: Materials"};
  const kb={documents:docs,sections:[matrix]};
  const reviewed={choices:[{...choice,rule:undefined,evidence:[{rule:{id:"matrix/1"}}]}],
    review:{status:"PASS"},questions:["Кто из Engineering согласует этот ECN?","Other"]};
  const proposal=withArchiveContacts(reviewed,related,groups,kb);
  assert.equal(proposal.choices[0].email,first);
  assert.equal(proposal.choices.length,1);
  assert.deepEqual(proposal.questions,["Other"]);
  assert.equal(proposal.choices[0].reason,"facts");
  docs[0].preApproval.referenceMethod="candidate";
  assert.equal(withArchiveContacts(plan,related,groups,kb).choices[0].email,"");
  assert.deepEqual(withArchiveContacts({choices:[]},related,groups,kb).choices,[]);
  assert.equal(jarvisSettings({}).jarvisArchiveContactsEnabled,true);
  assert.equal(jarvisSettings({JARVIS_ARCHIVE_CONTACTS_ENABLED:"false"}).jarvisArchiveContactsEnabled,false);
});
