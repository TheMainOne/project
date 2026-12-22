import assert from "node:assert/strict";
import test from "node:test";
import { withLanguage } from "../src/i18n.js";
import { matrixCatalog, matrixGuidance } from "../src/guidance/matrix.js";

// The titles are abbreviated fixtures. Each probe uses different wording
// from its section heading, so these exercise the actual matchers.
const examples=[
  ["Change to form, fit or function catalog", "Change the form, fit and function of our catalog product"],
  ["Change to form, fit or function custom", "Change the fit of the product for our custom line"],
  ["Source change catalog", "Change of source for this catalog raw material"],
  ["Source change custom", "Switch the supplier of this custom product"],
  ["Secondary process change catalog", "Revise the secondary process for a catalog item"],
  ["Secondary process change custom", "Custom product secondary operation change"],
  ["Quality improvement", "Improve the product quality"],
  ["Manufacturing process change", "Change the manufacturing process"],
  ["New custom product introduction", "Create a new custom product","New"],
  ["New catalog product introduction", "Create a new catalog product","New"],
  ["Discontinuation and reactivation", "Reactivation of the two Kimble scintillation vials"],
  ["Branding change", "Update the packaging artwork"],
  ["Catalog packaging change", "Change the case pack of this catalog product"],
  ["Custom packaging change", "Update the packaging specification of our custom product"],
  ["Catalog cost of item increase", "Increase the standard cost of our catalog item"],
  ["Custom cost of item increase", "Adjust the unit cost for the custom item"],
  ["Engineering minor document changes", "Correct the minor spelling typo in the packaging specification"],
  ["Routing changes, corrections", "Correct the routing of the catalog item"],
  ["Custom routing changes, corrections", "Custom item routing needs to be updated"],
  ["Catalog routing production rate change", "Increase production rate for the catalog product"],
  ["Custom routing production rate change", "Revise the custom routing production rate"],
  ["QA block", "Add a QA block per request from Quality"],
  ["Incoming inspection flag", "Update the inspection text to show the required checks"],
  ["PO text updates for quality", "Update PO text to require tailgate samples"],
  ["PO text updates for vendor information", "Correct the purchase order text for the vendor number"],
];
const section=(line,title,pre="Engineering")=>({
  document:"matrix",id:"kb:matrix:"+(line-17),
  heading:"DWKID-7206 · строка "+line+" · "+title,
  text:"Pre-Approval: "+pre+"\nImplementation Review: Materials - Supply Chain\nCompletion Notification: Customer Service",
});
const sections=examples.map(([title],i)=>section(i+18,title));
const guide=(description,extra={})=>matrixGuidance({ecnType:"Change",description,...extra},sections);

test("all 25 Rev. 5 rows can be recognized by request data, independently of the outcome",()=>{
  assert.equal(matrixCatalog(sections).length,25);
  for (const [i,[,description,ecnType="Change"]] of examples.entries()) {
    const g=guide(description,{ecnType});
    assert.deepEqual(g.matches.map(m=>[m.line,m.confidence]),[[i+18,"exact"]],description);
    assert.ok(g.matches[0].quote && description.includes(g.matches[0].quote));
    assert.deepEqual(g.departments,["Engineering"]);
    assert.deepEqual(g.matches[0].implementation,["Materials - Supply Chain"]);
    assert.deepEqual(g.matches[0].completion,["Customer Service"]);
    assert.deepEqual(g,guide(description,{ecnType,notes:["discontinue this product"],
      fields:[{title:"Customer Dependent?",value:"yes"}],decisions:[{stage:"Pre-Approval",department:"Pricing"}],
      discussions:[{comments:[{text:"Update custom packaging specification"}]}]}));
  }
});

test("mapped departments preserve the choice of production role and keep the other stages separate",()=>{
  const kb=[section(28,examples[10][0],"Engineering, Marketing-Product Mgrs, Project Management, Materials - Supply Chain, Production/Operations, Pricing Admin.")];
  const g=matrixGuidance({ecnType:"Delete",description:"Discontinue item 1234"},kb);
  assert.deepEqual(g.departments,["Engineering","Marketing & Project Management","Materials","Production/Operations","Pricing"]);
  assert.equal(g.manual,true);
  assert.ok(g.questions.some(q=>q.includes("Production/Operations")));
});

test("unconfirmed catalog vs custom suggests only shared functions, explicit conflicting data keeps both variants",()=>{
  const kb=[section(26,examples[8][0],"Quality, Engineering"),section(27,examples[9][0],"Engineering, Customer Service")];
  for (const row of [
    {description:"Introduce a new product",customer:"Our customer"},
    {description:"New custom product",itemDescription:"Catalog item"},
    {description:"New product, catalog # 300",fields:[{title:"Customer Dependent?",value:"yes"}]},
  ]) {
    const g=matrixGuidance({ecnType:"New",...row},kb);
    assert.deepEqual(g.matches.map(m=>[m.line,m.confidence]),[[26,"possible"],[27,"possible"]]);
    assert.deepEqual(g.departments,["Engineering"]);
    assert.equal(g.manual,true);
  }
});

test("missing, duplicated, reordered or unmapped matrix conditions never supply an assumed route",()=>{
  const row={ecnType:"Change",description:"Correct the routing"};
  for(const kb of [[],[sections[17]],[...sections,sections[17]],
    [section(35,"Catalog packaging change"),sections[18]],
    [section(35,examples[17][0],"Unknown role"),sections[18]]]){
    const g=matrixGuidance(row,kb);
    assert.deepEqual(g.departments,[]);
    assert.equal(g.manual,true);
    assert.ok(g.questions.length);
  }
});

test("negations, questions and coordinator exceptions cannot silently authorize the matrix route",()=>{
  for (const [description,ecnType="Change"] of [
    ["Do not discontinue this material."],["No packaging change on this catalog product."],
    ["Should we change the manufacturing process?"],["Remove incoming inspection flag. Three manufacturing lots have been accepted."],
    ["Flag this item for incoming inspection."],["Set up a new CGS part number","New"],
    ["Flag the item for incoming inspection due to cracks."],
  ]) {
    const g=guide(description,{ecnType});
    assert.ok(g.matches.length,description);
    assert.ok(g.matches.every(m=>m.confidence==="possible"),description);
    assert.equal(g.manual,true);
    assert.deepEqual(g.departments,[]);
  }
  const csd=guide("Using the attached print please create a CSD of this item.",{itemNumber:"1008051"});
  assert.deepEqual(csd.matches,[]);
  assert.ok(csd.questions[0].includes("Engineering"));
});

test("Amcor adhesive alone needs clarification, no supplier or packaging change is inferred",()=>{
  const text="Supplier Amcor needs to change the adhesive. This affects several SKUs";
  for (const [lang,word] of [["ru","клей"],["en","adhesive"]]) {
    const g=withLanguage(lang,()=>guide(text));
    assert.deepEqual(g.matches,[]);
    assert.deepEqual(g.departments,[]);
    assert.equal(g.manual,true);
    assert.ok(g.questions.some(q=>q.includes(word)));
  }
});

test("distinguish vendor PO text, source changes, label data, inspection and pure drawing work",()=>{
  assert.deepEqual(guide("Update vendor information of item 50101096 from ULINE to KNF").matches.map(m=>m.line),[20,21]);
  assert.deepEqual(guide("Change PO text for vendor material number").matches.map(m=>m.line),[42]);
  assert.deepEqual(guide("Correct the PO text").matches.map(m=>m.confidence),["possible","possible"]);
  assert.deepEqual(guide("Update WC000614 label and encode lot number in SAP").matches.map(m=>[m.line,m.confidence]),[[29,"possible"]]);
  assert.deepEqual(guide("Reinstate the drawing").matches,[]);
  assert.deepEqual(guide("Delete the drawing",{ecnType:"Delete"}).matches,[]);
  assert.deepEqual(guide("Change the vendor's shipping address").matches,[]);
  assert.deepEqual(guide("Change of supplier contact").matches,[]);
  assert.deepEqual(guide("Packaging specification attached for reference").matches,[]);
  assert.deepEqual(guide("Change the production routing of our custom product").matches.map(m=>m.line),[36]);
  assert.deepEqual(guide("Update the production rate for catalog item").matches.map(m=>m.line),[37]);
  assert.deepEqual(guide("Inspect the next 3 lots for defects").matches.map(m=>[m.line,m.confidence]),[[40,"possible"]]);
});
