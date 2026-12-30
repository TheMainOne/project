import test from "node:test";
import assert from "node:assert/strict";
import {withLanguage} from "../src/i18n.js";
import {followupChoices,planFollowupDate} from "../src/communication/followup-dates.js";

const owner="brad.smith@example.test",cc="alex.jones@example.test";
const original="@"+owner+" Please review this ECN for purchasing impact.";
const base={sourceAt:"2026-12-22T02:00:00Z",date:"2026-12-28",original,recipients:[owner]};
const entry=(body,day="12/21/26")=>day+" - "+body;
const options=(value,overrides={})=>followupChoices({...base,value,...overrides});
const hints=(value,overrides)=>options(value,overrides).filter(c=>c.recommended);

test("a cited older question can suggest an exact shared excerpt but never bypasses a manual match",()=>{
  const quote="Did the customer sign off on the packaging spec?";
  const value=entry("Hi @"+owner+" "+quote,"10/19/26");
  const evidence=[{id:"U102.3",day:"2026-10-19",quote}];
  const input={...base,original:"@"+owner+" "+quote+" Thank you!",evidence,value};
  assert.equal(hints(value,input).length,1);
  assert.equal(planFollowupDate(input).status,"missing");
  for (const wrong of [{day:"2026-10-10"},{id:"C2345"},{quote:"Did the customer"}])
    assert.equal(hints(value,{...input,evidence:[{...evidence[0],...wrong}]}).length,0);
});

test("a semantic log hint identifies a purchasing request without auto-linking or reordering options",()=>{
  const first=entry("@"+owner+" Planning review");
  const second=entry("Sent to "+owner+" for procurement review.");
  const value=[first,second].join("\n");
  const [other,match]=withLanguage("en",()=>options(value));
  assert.equal(other.label,first);
  assert.equal(other.recommended,undefined);
  assert.equal(match.label,second);
  assert.equal(match.recommended,true);
  assert.match(match.reason,/Purchasing review/);
  assert.match(withLanguage("ru",()=>hints(value)[0].reason),/Совпадают адреса/);
  assert.deepEqual(planFollowupDate({...base,value}),{status:"ambiguous",value});
  const result=planFollowupDate({...base,value,linked:match.id});
  assert.equal(result.status,"append");
  assert.equal(result.value,first+"\n"+second.replace(" - "," & 12/28/26 - "));
  assert.equal(hints(result.value)[0].id,match.id);
  assert.equal(planFollowupDate({...base,value:result.value,linked:match.id}).status,"already");
  assert.equal(planFollowupDate({...base,value:second.replace("procurement","planning"),linked:match.id}).status,"ambiguous");
});

test("an explicit matching first name is a manual-only clue with a recipient warning",()=>{
  for (const name of ["Brad","Brad Smith"]) {
    const value=entry("Sent to "+name+" for purchasing review.");
    const [choice]=withLanguage("en",()=>options(value));
    assert.equal(choice.recommended,true);
    assert.match(choice.reason,/Check the recipient/);
    assert.deepEqual(planFollowupDate({...base,value}),{status:"missing",value});
    const result=planFollowupDate({...base,value,linked:choice.id});
    assert.equal(result.status,"append");
    assert.equal(options(result.value)[0].id,choice.id);
    assert.equal(planFollowupDate({...base,value:result.value,linked:choice.id}).status,"already");
  }
  for (const subject of ["Brady","Brad Jones","Brad and Chris","Alex","Brad, Alex","Brad & Alex","Brad @"+cc])
    assert.deepEqual(options(entry("Sent to "+subject+" for purchasing review.")),[]);
  assert.deepEqual(options(entry("Sent to Brad for purchasing review.","12/22/26")),[]);
  assert.deepEqual(options(entry("Sent to Brad for planning review.")),[]);
  assert.deepEqual(options(entry("Sent to Brad for purchasing review. Do not send again.")),[]);
  assert.deepEqual(options(entry("Brad completed his purchasing review.")),[]);
  assert.deepEqual(options(entry("Sent to Brad for purchasing review."),{original:"@"+cc+" "+original}),[]);
  assert.deepEqual(options(entry("Sent to Brad for purchasing review.")+"\n"+
    entry("Sent to @brad.jones@example.test for purchasing review.")),[]);
});

test("an open PO question suggests purchasing, an open work order suggests planning",()=>{
  const value=entry("Sent to Alex for purchasing review.")+"\n"+entry("Sent to Alex for planning review.");
  const person="alex@example.test";
  const match=question=>hints(value,{original:"@"+person+" "+question,recipients:[person]});
  assert.match(match("Do we have open POs?")[0].label,/purchasing/);
  assert.match(match("Any pending work orders?")[0].label,/planning/);
  assert.deepEqual(match("Any open POs and WOs?"),[]);
  assert.deepEqual(match("Any comments?"),[]);
});

test("conflicting tasks, identifiers, duplicates, vague or canceled checks have no recommended choice",()=>{
  const related=entry("@"+owner+" Purchase review.");
  for (const text of ["review completed by purchasing", "no purchasing review needed", "purchasing review canceled",
      "do not send purchasing review", "purchasing review on hold","review planning and purchasing",
      "update the purchasing group","purchase review for PO 445", "any update?","review"]){
    assert.deepEqual(hints(entry("@"+owner+" "+text)),[],text);
  }
  assert.deepEqual(hints(related+"\n"+related),[]);
  assert.deepEqual(hints(related+"\n"+entry("@"+owner+" Please check procurement.")),[]);
  assert.deepEqual(hints(related+"\n"+entry("Sent to Brad for purchase review.")),[]);
  assert.deepEqual(hints(related,{sourceAt:"2026-12-19T01:00:00Z"}),[]);
  assert.deepEqual(hints(related,{original:"@"+owner+" Cancel the purchasing review."}),[]);
  const print={original:"@"+owner+" Please update the drawing for W00321, rev B."};
  assert.equal(hints(entry("@"+owner+" Revise print W00321 rev B."),print).length,1);
  for(const task of ["revise print W00322 rev B","revise print W00321 rev A","sign print W00321 rev B",
    "review drawing W00321 rev B","revise packaging spec W00321 rev B"])
    assert.deepEqual(hints(entry("@"+owner+" "+task),print),[]);
});

test("only a manually confirmed subset can offer a matching address subset, and linking remains separate",()=>{
  const recipients=[owner,cc];
  const input={original:original+" CC @"+cc,recipients};
  const partial=entry("@"+owner+" Purchase review.");
  const full=entry("@"+owner+" @"+cc+" Please review stock.");
  const value=[full,partial,entry("@"+cc+" Purchase review."),entry("@other@example.test Purchase review.")].join("\n");
  const fullOnly=options(value,input);
  assert.deepEqual(fullOnly.map(x=>x.label),[full]);
  for (const bad of [[],["other@example.test"],[owner,"other@example.test"],[cc,cc],recipients])
    assert.deepEqual(options(value,{...input,confirmedRecipients:bad}),fullOnly);
  const verified={...input,confirmedRecipients:[owner]};
  const [first,second]=options(value,verified);
  assert.equal(options(value,verified).length,2);
  assert.equal(first.id,fullOnly[0].id);
  assert.equal(second.label,partial);
  assert.equal(second.recommended,true);
  assert.equal(planFollowupDate({...base,...verified,value}).status,"ambiguous");
  const linked=second.id;
  const result=planFollowupDate({...base,...verified,value,linked});
  assert.equal(result.status,"append");
  assert.equal(result.value,value.replace(partial,partial.replace(" - "," & 12/28/26 - ")));
  assert.equal(planFollowupDate({...base,...input,value,linked}).status,"ambiguous");
  assert.equal(planFollowupDate({...base,...input,value,linked,confirmedRecipients:[cc]}).status,"ambiguous");
  assert.equal(planFollowupDate({...base,...verified,value,linked,recipients:[owner]}).status,"unsafe");
});
