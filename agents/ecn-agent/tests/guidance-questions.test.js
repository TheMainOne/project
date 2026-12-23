import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { clarify } from "../src/guidance/questions.js";
import { detectImpacts, impactRules } from "../src/guidance/impact.js";
import { matrixGuidance } from "../src/guidance/matrix.js";

const intake={description:"Replace packaging material.",ecnType:"Change",itemNumber:"12000",status:"Initial Review"};
const matrix=(line,name,pre)=>({document:"matrix",id:"kb:matrix:"+line,
  heading:"DWKID-7206 · строка "+line+" · "+name,
  text:"Pre-Approval: "+pre+"\nImplementation Review: Materials - Supply Chain\nCompletion Notification: Customer Service"});
const sections=[matrix(20,"Source change catalog","Materials"),matrix(21,"Source change custom","Materials, Quality"),
  matrix(30,"Catalog packaging change","Engineering"),matrix(31,"Custom packaging change","Engineering, Quality"),
  ...[30,36,39].map(id=>({id:"kb:handbook:"+id}))];
const ids=result=>result.questions.map(q=>q.id);
const effects=result=>Object.fromEntries(result.effects.map(e=>[e.id,e.status]));
const lines=result=>matrixGuidance(result.row,sections).matches.map(r=>r.line);
const row=description=>({...intake,description});

test("unanswered questions leave requests unchanged, approved answers steer the matrix and plan",()=>{
  const raw=Object.freeze({...intake,customer:"Named customer",fields:[{title:"Customer Dependent?",value:"Yes"}]});
  const initial=clarify(raw);
  assert.deepEqual(initial.row,raw);
  assert.deepEqual(ids(initial),["productType","supplier","dimensions","pgs","drawing","depletion","customerRequirements"]);
  assert.deepEqual(initial.impacts,[]);
  assert.deepEqual(initial.effects,[]);
  assert.ok(initial.questions.every(q=>!q.value && q.why && q.options.length===2));
  assert.deepEqual(lines(initial),[30,31]);
  const answers={productType:"custom",supplier:"yes",dimensions:"yes",pgs:"yes",depletion:"yes",drawing:"no",customerRequirements:"yes"};
  const result=clarify(raw,answers);
  assert.deepEqual(lines(result),[21,31]);
  assert.deepEqual(lines(clarify(raw,{productType:"catalog",supplier:"no"})),[30]);
  assert.equal(result.row.description,raw.description);
  assert.deepEqual(result.row.fields,raw.fields);
  assert.equal(result.row.approvals,undefined);
  assert.deepEqual(ids(result),ids(initial));
  assert.ok(result.questions.every(q=>q.value===answers[q.id]));
  assert.ok(result.impacts.every(i=>i.source==="answer" && i.quote && !i.conditional));
  assert.deepEqual(result.impacts.map(i=>i.id).sort(),["depletion","packagingSpec","vendor"]);
  assert.deepEqual(effects(result),{purchasing:"check",verifySap:"required",packagingSpec:"required",drawings:"notRequired",
    stock:"required",customerImpact:"required",customerNotificationDraft:"check",customerSignoff:"check"});
  const rules=impactRules([...detectImpacts(raw),...result.impacts],result.row,sections);
  for (const id of ["planning","purchasing","pir","sourceList","packagingSpecApproval"]) assert.ok(rules.some(r=>r.id===id),id);
});

test("explicit instructions, effective dates, prior decisions and narrow requests avoid redundant questions",()=>{
  const explicit={...intake,description:"Change catalog packaging. Supplier stays the same. No changes to the dimensions. No PGS revision. "+
    "Please update the drawings. Customer notification is not required.",fields:[{title:"Effective When",value:"Immediately"}]};
  assert.deepEqual(ids(clarify(explicit)),[]);
  const done={...intake,implementation:"After depletion of stock",discussions:[{comments:[
    {text:"Drawings updated."},{text:"Packaging specification revised."}]}]};
  const questions=ids(clarify(done));
  for (const skip of ["drawing","pgs","depletion"]) assert.ok(!questions.includes(skip),skip);
  for (const description of ["Do not change packaging.","Using the attached print please create a CSD of this item.",
    "Please flag this item for incoming inspection.",
    "Three manufacturing lots have been accepted, does not require the flag to inspect stock, and can be received in without the Q block."])
    assert.deepEqual(ids(clarify(row(description))),[],description);
  assert.deepEqual(ids(clarify({...intake,ecnType:"New",description:"Create a new CGS item number."})),[]);
});

test("adhesive scope considers only the current request and customer notification stays separate from consent",()=>{
  const adhesive=row("Supplier needs to change the adhesive. This affects several SKUs.");
  assert.deepEqual(ids(clarify(row(adhesive.description+"\nFrom: example\nChange packaging."))),ids(clarify(adhesive)));
  const pack=clarify(adhesive,{productType:"catalog",packaging:"yes"});
  assert.deepEqual(lines(pack),[30]);
  assert.ok(pack.impacts.some(i=>i.id==="packaging"));
  assert.deepEqual(lines(clarify(adhesive,{productType:"catalog",packaging:"no"})),[]);
  const send=clarify(row("Please send a customer notification."),{customerConsent:"no"});
  assert.deepEqual(effects(send),{customerSignoff:"notRequired"});
  const pm=clarify(row("Discontinue item."),{customerNotice:"no",purchased:"yes",openOrders:"yes"});
  assert.equal(effects(pm).planning,"check");
  assert.ok(pm.impacts.some(i=>i.id==="purchased"));
  for (const id of ["customerNotification","customerNotificationApproval","customerNotificationDraft"])
    assert.equal(effects(pm)[id],"notRequired");
  assert.equal(effects(pm).customerSignoff,undefined);
  const mixed=clarify(row("Discontinue item."),{customerNotice:"no",customerRequirements:"yes"});
  assert.deepEqual(mixed.effects.filter(e=>e.id==="customerNotificationDraft").map(e=>e.status),["notRequired"]);
  assert.equal(effects(mixed).customerSignoff,"check");
});

test("reset, invalid and irrelevant answers have no effects; indirect negatives cannot waive reviews",()=>{
  const blank=clarify(intake);
  assert.deepEqual(clarify(intake,{supplier:"",drawing:"",productType:"",customerConsent:"yes"}),blank);
  assert.deepEqual(clarify(intake,{supplier:["yes"],drawing:true,productType:"yes",depletion:1}),blank);
  assert.deepEqual(clarify(intake,Object.create({supplier:"yes"})),blank);
  const result=clarify(intake,{supplier:"no",depletion:"no",customerRequirements:"no",pgs:"no"});
  assert.deepEqual(effects(result),{packagingSpec:"notRequired"});
  assert.equal(result.row.clarifiedVendor,false);
  assert.ok(!result.impacts.length);
  const vendor=clarify(row("Change packaging. Switch to a new supplier."),{supplier:"no"});
  assert.equal(vendor.row.clarifiedVendor,undefined);
  assert.ok(!ids(vendor).includes("supplier"));
});

test("Russian and English have identical answer semantics, including impact rules",()=>{
  const input=row("Заменить упаковочный материал.");
  const answers={drawing:"yes",pgs:"yes",supplier:"yes",dimensions:"yes",productType:"custom",depletion:"yes"};
  const project=lang=>withLanguage(lang,()=>{
    const result=clarify(input,answers);
    const rules=impactRules(result.impacts,result.row,sections);
    return {result,rules:rules.map(r=>[r.id,r.status,r.departments])};
  });
  const en=project("en"), ru=project("ru");
  assert.deepEqual(ids(en.result),ids(ru.result));
  assert.ok(ids(en.result).includes("supplier"));
  assert.deepEqual(effects(en.result),effects(ru.result));
  assert.deepEqual(en.rules,ru.rules);
  assert.match(en.result.questions[0].label,/catalog/);
  assert.match(ru.result.questions[0].label,/каталожное/);
});
