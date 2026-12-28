import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { setImmediate as settle } from "node:timers/promises";

// A minimal DOM for the actual follow-ups module, including its polling and POST path.
class Element {
  value="";
  children=[];
  constructor(tag) { this.tag=tag; }
  get childElementCount() { return this.children.length; }
  get textContent() { return [this.text,...this.children.map(c=>c.textContent)].join(""); }
  set textContent(text) { this.text=text;this.children=[]; }
  set innerHTML(_) { assert.fail("Request text must never reach innerHTML"); }
  append(...nodes) { this.children.push(...nodes); }
  replaceChildren(...nodes) { this.children=nodes; }
  setAttribute(key,value) { this[key]=value; }
  addEventListener(key,handler) { this[key]=handler; }
  querySelectorAll(tag) {
    return this.children.flatMap(c=>[...(c.tag===tag ? [c] : []),...c.querySelectorAll(tag)]);
  }
}

test("Weekly follow-ups display original requests, due dates and holds. Opt-in is explicit and scoped to one source.",async t=>{
  const html=await readFile(new URL("../public/followups.html",import.meta.url),"utf8");
  const ids=new Map([...html.matchAll(/<(\w+) [^>]*?id="([^"]+)"/g)].map(([,tag,id])=>[id,new Element(tag)]));
  const get=id=>ids.get(id), list=get("weekly-items");
  let confirmed=false, prompt, poll, conflict=false;
  for (const [key,value] of Object.entries({
    document:{documentElement:{lang:"en"},addEventListener(){},getElementById:get,createElement:tag=>new Element(tag)},
    window:{confirm:text=>{prompt=text;return confirmed;}},location:{search:"?row=12"}
  })) {
    const original=globalThis[key];
    globalThis[key]=value;
    t.after(()=>{ if (original===undefined) delete globalThis[key]; else globalThis[key]=original; });
  }
  const item={rowId:"12",ecn:"20261212-01",sourceId:"331",version:"v1",recipients:["team@example.org"],
    enabled:true,eligible:true,due:"2027-01-04T14:00:00Z",lastSent:null,count:0,status:"Scheduled",
    original:"<img src=x> Is the drawing signed?",draft:"@team@example.org Any updates?"};
  const older={...item,sourceId:"123",original:"Check stock",enabled:false};
  const weekly={mode:"all",paused:false,summary:"Every Monday. Hold if Comment/Updates does not match.",entries:[item,older]};
  const state={items:[],audit:[],waiting:[],weekly};
  const sent=[];
  t.mock.method(globalThis,"setInterval",callback=>{poll=callback;});
  t.mock.method(globalThis,"fetch",async (path,options)=>{
    if (options.method==="POST") {
      assert.equal(options.headers["X-ECN-UI"],"1");
      const data=JSON.parse(options.body);
      assert.equal(path,"choiceId" in data ? "/api/followups/weekly-link" : "/api/followups/weekly");
      sent.push(data);
      if (conflict) return {ok:false,json:async()=>({error:"The request changed."})};
      const entry=weekly.entries.find(i=>i.sourceId===data.sourceId);
      if ("choiceId" in data) entry.linked=data.choiceId;
      else entry.enabled=data.enabled;
      return {ok:true,json:async()=>({status:"updated"})};
    }
    assert.equal(path,"/api/followups?row=12");
    return {ok:true,json:async()=>structuredClone(state)};
  });
  await import("../public/followups.js");
  await settle();
  assert.equal(get("weekly").hidden,false);
  assert.match(get("weekly-summary").textContent,/Monday/);
  assert.match(list.textContent,/Next send/);
  assert.match(list.textContent,/<img src=x>/);
  assert.match(list.querySelectorAll("a")[0].href,/row=12&tab=comments/);
  const buttons=()=>list.querySelectorAll("button");
  await buttons()[1].click();
  assert.match(prompt,/Check stock/);
  assert.match(prompt,/team@example.org/);
  assert.equal(sent.length,0);
  confirmed=true;
  await buttons()[1].click();
  assert.deepEqual(sent,[{rowId:"12",sourceId:"123",version:"v1",enabled:true}]);
  item.eligible=false;item.warning="Comment/Updates has no matching entry.";item.status="On hold";
  weekly.paused=true;
  poll();await settle();
  assert.match(list.textContent,/On hold/);
  assert.doesNotMatch(list.textContent,/Next send/);
  assert.match(list.textContent,/Comment\/Updates has no matching entry/);
  assert.equal(buttons()[0].disabled,false);
  await buttons()[0].click();
  assert.deepEqual(sent[1],{rowId:"12",sourceId:"331",version:"v1",enabled:false});
  const search=get("weekly-search");
  search.value="stock";search.oninput();
  assert.doesNotMatch(list.textContent,/drawing/);
  assert.match(list.textContent,/Check stock/);
  older.enabled=false;
  poll();await settle();
  assert.equal(buttons()[0].disabled,true);
  weekly.paused=false;conflict=true;
  poll();await settle();
  await buttons()[0].click();
  assert.equal(get("message").textContent,"The request changed.");
  assert.equal(buttons()[0].disabled,false);
  weekly.mode="off";
  poll();await settle();
  assert.equal(buttons().length,0);
  assert.equal(list.querySelectorAll("select").length,0);
  weekly.mode="all";conflict=false;confirmed=false;
  older.choices=[{id:"a",label:"10/28/26 - Some other task"},{id:"b",label:"11/02/26 - <img src=x> Check warehouse stock"}];
  older.eligible=false;
  poll();await settle();
  const [select]=list.querySelectorAll("select");
  assert.match(select["aria-label"],/Comment\/Updates/);
  assert.equal(select.children[0].value,"");
  assert.equal(select.children[2].textContent,older.choices[1].label);
  const button=label=>buttons().find(b=>b.textContent===label);
  assert.equal(button("Link entry").disabled,true);
  select.value="b";select.change();
  assert.equal(button("Link entry").disabled,false);
  assert.equal(list.querySelectorAll("blockquote").at(-1).textContent,older.choices[1].label);
  const count=sent.length;
  await button("Link entry").click();
  assert.equal(sent.length,count);
  for (const part of [older.ecn,older.original,older.recipients[0],older.choices[1].label,weekly.summary,"automatically reply"]) assert.ok(prompt.includes(part));
  confirmed=true;
  await button("Link entry").click();
  assert.deepEqual(sent[count],{rowId:"12",sourceId:"123",version:"v1",choiceId:"b"});
  assert.ok(button("Unlink entry"));
  older.choices=[];
  poll();await settle();
  assert.equal(list.querySelectorAll("select").length,0);
  await button("Unlink entry").click();
  assert.deepEqual(sent[count+1],{rowId:"12",sourceId:"123",version:"v1",choiceId:null});
  assert.equal(button("Unlink entry"),undefined);
  delete state.weekly;
  poll();await settle();
  assert.equal(get("weekly").hidden,true);
});

test("My Tasks links to weekly follow-ups exactly once when enabled",async()=>{
  const {renderList}=await import("../public/work-layout.js");
  const page=followupsEnabled=>renderList({page:"tasks",filter:"tasks",state:{followupsEnabled},
    feed:{tasks:[],late:[],replies:[],hold:[]}});
  assert.equal(page(true).match(/href="\/\?view=notifications"/g)?.length,1);
  assert.doesNotMatch(page(false),/href="\/\?view=notifications"/);
});
