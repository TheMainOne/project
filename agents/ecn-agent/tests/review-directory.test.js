import test from "node:test";
import assert from "node:assert/strict";
import { contactKey } from "../src/archive/analysis.js";
import { buildGuidanceStudy, profile } from "../src/guidance/study.js";
import { reviewDirectory } from "../src/review-contacts.js";
import { FIELDS, normalizeSheet } from "../src/smartsheet.js";

const email="buyer@example.test", alternate="buyer2@example.test", planner="plan@example.test";
const row={id:"41",ecnNumber:"20261223-05",ecnType:"Change",site:"0071",
  description:"Remove from Incoming Inspection after three lots were accepted."};
const options=[{name:"Buyer",email},{name:"Alternate",email:alternate}];
const columns=[{title:"Purchasing",type:"MULTI_CONTACT_LIST",restricted:true,contactOptions:options},
  {title:"Planning",type:"CONTACT_LIST",contactOptions:[{email:planner}]}];
const precedent=(number,who=email)=>({...profile(row),number,reviewContacts:{purchasing:contactKey(who)}});
const directory=changes=>reviewDirectory({row,action:"purchasing",columns,...changes});
const suggestions=changes=>directory(changes).contacts.filter(p=>p.suggested).map(p=>p.email);

test("separate Planning and Purchasing directories survive normalization without leaking the options into row fields",()=>{
  const sheet=normalizeSheet({id:1,columns:[...Object.values(FIELDS).map(id=>({id})),
    ...columns.map((c,index)=>({...c,id:index+1,validation:c.restricted})),
    {id:3,title:"Purchasing/Planning",type:"CONTACT_LIST",contactOptions:options}],rows:[{id:4,cells:[]}]});
  assert.deepEqual(sheet.columns.at(-3).contactOptions,options);
  assert.equal(sheet.columns.at(-3).restricted,true);
  assert.equal(sheet.columns.at(-2).contactOptions[0].email,planner);
  assert.equal(sheet.columns.at(-1).contactOptions,undefined);
  assert.ok(sheet.rows[0].fields.every(f=>!f.contactOptions));
});

test("suggest only a scoped assignment or two distinct, unanimous, same-site reviews in the live directory",()=>{
  const first=precedent("1"), second=precedent("2");
  assert.deepEqual(suggestions({cases:[first,second]}),[email]);
  for (const extra of [first,precedent(row.ecnNumber),{...second,site:"1501"},{...second,key:"other"},
    precedent("2",alternate),{...second,reviewContacts:undefined,contacts:[contactKey(email)]}])
    assert.deepEqual(suggestions({cases:[first,extra]}),[]);
  assert.deepEqual(suggestions({owner:alternate,cases:[first,second]}),[alternate]);
  assert.deepEqual(suggestions({owner:planner,cases:[first,second]}),[]);
  assert.deepEqual(suggestions({cases:[precedent("1",planner),precedent("2",planner)]}),[]);
});

test("only completed individual reviews count, and ambiguous names are never expanded",()=>{
  const previous=(number,contact,flag="Purchasing has reviewed")=>({...row,ecnNumber:number,
    fields:[{title:"Purchasing",value:contact},{title:flag,value:"true"}]});
  const first=previous("1",email);
  assert.deepEqual(suggestions({rows:[first,previous("2","Buyer")]}),[email]);
  assert.deepEqual(suggestions({rows:[first,previous("2",email,"Purchasing/Planning has reviewed")]}),[]);
  const ambiguous=[{...columns[0],contactOptions:options.map(p=>({...p,name:"Buyer"}))}];
  assert.deepEqual(suggestions({rows:[first,previous("2","Buyer")],columns:ambiguous}),[]);
  const fallback=directory({columns:[],rows:[first,previous("2",email)]});
  assert.deepEqual(fallback.contacts.map(c=>[c.email,c.suggested]),[[email,false]]);
});

test("the archive study stores only a matched key for an individually completed review",()=>{
  const archived={...row,number:row.ecnNumber,closed:true,notes:[],discussions:[],fields:[
    {title:"Purchasing",value:"Buyer",reviewEmail:email},{title:"Planning",value:planner}],
    decisions:[{stage:"Implementation Review",department:"Purchasing",decision:"Reviewed"}]};
  const result=buildGuidanceStudy({rows:new Map([["41",archived]])},{version:7,sections:[]});
  assert.deepEqual(result.cases[0].reviewContacts,{purchasing:contactKey(email)});
  assert.ok(!JSON.stringify(result).includes("@example.test"));
});
