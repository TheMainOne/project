import test from "node:test";
import assert from "node:assert/strict";
import { digest } from "../src/ai/knowledge.js";
import { indexStudy, outcome, proposalsFor, revision } from "../src/implementation/analysis.js";
import { createImplementationService } from "../src/implementation/service.js";

// Same shape as a previously published archive study. All examples are synthetic.
const item=(source,state="completed",action="planning")=>({source,state,action,at:"",quote:"Synthetic "+source});
const field=item("field");
const message=item("discussion");
const note=item("note","requested");
const description=item("description","requested");
const waiver=item("note","notRequired");
const repeat=(n,...events)=>Array.from({length:n},()=>events);
function studyFor(samples) {
  const cases=samples.map((events,i)=>{
    const states={};
    for (const {action} of events) states[action]=outcome(events.filter(e=>e.action===action));
    return {number:"20261201-"+String(i+1).padStart(2,"0"),description:"Test material",topic:"mro",
      site:"",mixed:false,states,evidence:events};
  });
  return {format:1,official:"test",sheetId:"123",archiveSheetId:"456",version:1,revision,cases};
}
const proposed=samples=>proposalsFor(indexStudy(studyFor(samples)),[])[0];
function fixture(samples) {
  const study=studyFor(samples), commits=[];
  const head={official:study.official,implementationStudy:digest(study)};
  let review=null;
  const source={
    async implementationSnapshot(){return {head,study,review};},
    async commitImplementation(expected,change){
      assert.equal(expected,head);
      review=change;
      head.implementationReview=digest(review);
      commits.push(change);
    },
  };
  const service=createImplementationService({store:{readRows:()=>[]},config:{jarvisEnabled:true,
    jarvisArchiveEnabled:true,knowledgeSource:source,sheetId:study.sheetId,archiveSheetId:study.archiveSheetId}});
  return {study,service,commits};
}

test("learning priority counts distinct ECNs and retains missing evidence in the denominator",()=>{
  const p=proposed([...repeat(5,message,note),...repeat(2,field),...repeat(2,description),[]]);
  assert.equal(p.reliability.level,"strong");
  assert.equal(p.reliability.written,5);
  assert.equal(p.completed,7);
  assert.equal(p.support,9);
  assert.equal(p.total,10);
  assert.equal(p.unknown,1);
  assert.deepEqual(proposed(repeat(9,message)).reliability.gaps,["sample"]);
  assert.deepEqual(proposed(repeat(12,field)).reliability.gaps,["written"]);
  assert.deepEqual(proposed(repeat(12,note)).reliability.gaps,["completed"]);
  assert.deepEqual(proposed([...repeat(8,message),[],[]]).reliability.gaps,["support"]);
  assert.deepEqual(proposed([...repeat(9,message),[item("discussion","unclear")]]).reliability.gaps,["unclear"]);
  assert.equal(proposed([...repeat(30,message),[waiver]]).reliability.level,"exceptions");
  assert.equal(proposed(repeat(2,message)).reliability.level,"manual");
  assert.equal(proposed(repeat(15,item("field","completed","purchasingPlanning"))).reliability.level,"manual");
});

test("source drill-downs count only supporting statements for the selected action, once per ECN",async()=>{
  const {service,commits}=fixture([
    [message,message,note,field], [note], [description], [field,item("discussion","unclear")],
    [field,item("discussion","completed","purchasing")], [waiver], [message,waiver], [],
    [item("discussion","pending")], [item("note","unclear")],
  ]);
  const {proposals,token}=await service.overview();
  const p=proposals.find(p=>p.action==="planning");
  const query={token,key:p.key};
  assert.deepEqual(p.reliability,{level:"exceptions",exceptions:2,gaps:["support","completed","unclear"],
    written:3,discussion:2,note:2,fieldOnly:2,descriptionOnly:1});
  for (const [filter,ids] of Object.entries({written:[1,2,9],discussion:[1,9],note:[1,2],
    descriptionOnly:[3],fieldOnly:[4,5],exceptions:[6,7],notRequired:[6],conflicts:[7],unknown:[8],unclear:[10]})) {
    const result=await service.inspect({...query,filter});
    assert.deepEqual(result.examples.map(r=>Number(r.number.slice(-2))),ids,filter);
    assert.equal(result.total,ids.length);
  }
  assert.equal((await service.inspect({...query,filter:"exceptions",query:"20261201-07"})).total,1);
  await assert.rejects(service.inspect({...query,filter:"unsupported"}),{status:400});
  assert.equal(commits.length,0);
});

test("legacy signatures survive ranking and only a confirmed individual decision changes guidance",async()=>{
  const {study,service,commits}=fixture(repeat(10,message,item("field","completed","purchasing")));
  const before=digest(study);
  const data=await service.overview();
  assert.deepEqual(data.proposals.map(p=>[p.action,p.reliability.level,p.status]),
    [["planning","strong","pending"],["purchasing","limited","pending"]]);
  const {key}=data.proposals[0];
  const query={token:data.token,key,action:"approve",reason:"Confirmed by coordinator"};
  const signature=digest([revision,study.official,key,study.cases.map(r=>[
    r.number,r.description,r.site,r.states.planning,r.evidence.filter(e=>e.action==="planning")])]);
  assert.equal(indexStudy(study).get(key).signature,signature);
  assert.equal(proposalsFor(indexStudy(study),[{key,status:"approved",signature,reason:"Historical decision"}])
    .find(p=>p.key===key).status,"approved");
  await assert.rejects(service.decide({...query,reason:" "}),{status:400});
  assert.equal(commits.length,0);
  await service.decide(query);
  const approved=await service.overview();
  assert.deepEqual(approved.proposals.map(p=>[p.action,p.status]),[["purchasing","pending"],["planning","approved"]]);
  await assert.rejects(service.decide(query),{status:409});
  await service.decide({...query,token:approved.token,action:"revoke",reason:"Review exception"});
  assert.equal((await service.checklistRules()).proposals.find(p=>p.key===key).status,"revoked");
  assert.deepEqual(commits.map(c=>c.events.at(-1).status),["approved","revoked"]);
  assert.equal(digest(study),before);
});
