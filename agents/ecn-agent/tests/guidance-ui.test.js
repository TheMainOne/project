import {test} from "node:test";
import assert from "node:assert/strict";
import {setImmediate as settle} from "node:timers/promises";
import {guidancePanel} from "../public/guidance.js";

// The agent has no browser dependencies. This small DOM double deliberately
// accepts text nodes only, so archived prose cannot silently become markup.
class Element {
  dataset={};
  children=[];
  attributes=new Map();
  events={};
  constructor(tag) { this.tag=tag; }
  set textContent(text) { this.text=String(text); }
  get textContent() { return [this.text,...this.children.map(c=>c.textContent)].join(" "); }
  set innerHTML(_) { throw new Error("Expected plain text"); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children=nodes; }
  setAttribute(name,value) { this.attributes.set(name,value); }
  removeAttribute(name) { this.attributes.delete(name); }
  addEventListener(type,fn) { this.events[type]=fn; }
  all(tag) { return [...(this.tag===tag ? [this] : []),...this.children.flatMap(c=>c.all(tag))]; }
}

function mock(ctx,load) {
  const old=globalThis.document;
  globalThis.document={createElement:tag=>new Element(tag)};
  ctx.after(()=>{ if (old===undefined) delete globalThis.document; else globalThis.document=old; });
  return ctx.mock.method(globalThis,"fetch",async (url,options)=>({ok:true,json:()=>load(url,options)}));
}
const rowId="11001", number="20261221-01";
function fixture() {
  return {
    rowId,number,topic:"Packaging",scope:"Catalog",warnings:["Check line 30."],
    route:{confidence:"matrix",manual:true,departments:["Engineering"],
      contacts:[{department:"Engineering",name:"Lee",email:"lee@example.com",reason:"Named delegate"}],
      matrix:[{line:30,title:"Packaging change",quote:"change the packaging",pre:["Engineering"],implementation:["Materials"],
        completion:["Project Management"],confidence:"possible"}],
      alternatives:[{departments:["Quality"],count:3,total:4}]},
    actions:[{id:"planning",label:"Planning review",status:"likely",count:7,total:10,reason:"7 archived reviews",
      examples:[{number:"A",link:"https://app.smartsheet.com/sheets/ABC?rowId=1",excerpt:"<img onerror=malicious()>"},
        {number:"B",link:"javascript:alert(1)"},{number:"C",link:"https://app.smartsheet.com.evil.invalid/"}]},
      {id:"customerNotificationApproval",label:"Letter signature",status:"completed",departments:["VP Quality"]}],
  };
}

test("ECN guidance distinguishes three matrix stages, contact provenance, action evidence and safe links",async ctx=>{
  const fetch=mock(ctx,()=>fixture());
  const panel=guidancePanel(rowId,number,{approvals:true});
  await settle();
  const [{arguments:[path,options]}]=fetch.mock.calls;
  assert.equal(path,"/api/guidance/11001?lang=ru");
  assert.equal(options.method ?? "GET","GET");
  assert.deepEqual(panel.all("dd").map(c=>c.textContent.trim()),["Engineering","Materials","Project Management"]);
  for (const s of ["Возможный вариант","change the packaging","Named delegate","Check line 30.","3 из 4","7 из 10","Planning review","VP Quality",
    "Выполнено или не требуется","<img onerror=malicious()>"]) assert.ok(panel.textContent.includes(s),s);
  assert.deepEqual(panel.all("a").map(a=>a.href),["/approvals?row=11001","https://app.smartsheet.com/sheets/ABC?rowId=1"]);
  assert.ok(panel.all("a").every(a=>a.rel==="noopener noreferrer"));
  assert.deepEqual(panel.all("button"),[]);
});

test("guidance rejects a mismatched ECN, retains the retry and refreshes on change",async ctx=>{
  let data={...fixture(),number:"OLD"};
  const fetch=mock(ctx,()=>data);
  const panel=guidancePanel(rowId,number,{version:"1"});
  await settle();
  assert.doesNotMatch(panel.textContent,/Lee/);
  data=fixture();
  const retry=panel.all("button")[0];
  assert.equal(retry.type,"button");
  await retry.events.click();
  assert.match(panel.textContent,/Lee/);
  panel.open=false;
  assert.equal(guidancePanel(rowId,number,{version:"1",previous:panel}),panel);
  assert.equal(fetch.mock.callCount(),2);
  const updated=guidancePanel(rowId,number,{version:"2",previous:panel});
  await settle();
  assert.notEqual(updated,panel);
  assert.equal(updated.open,false);
  assert.equal(fetch.mock.callCount(),3);
});

test("a late response from another ECN cannot replace the current guidance",async ctx=>{
  const first=Promise.withResolvers();
  mock(ctx,url=>url.includes("11001") ? first.promise : {...fixture(),rowId:"11002",topic:"New topic"});
  const before=guidancePanel(rowId,number,{version:"1"});
  const current=guidancePanel("11002",number,{version:"1",previous:before});
  await settle();
  assert.match(current.textContent,/New topic/);
  first.resolve({...fixture(),topic:"Old topic"});
  await settle();
  assert.match(before.textContent,/Old topic/);
  assert.doesNotMatch(current.textContent,/Old topic/);
});
