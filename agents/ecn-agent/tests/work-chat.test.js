import assert from "node:assert/strict";
import test from "node:test";
import { setImmediate as tick } from "node:timers/promises";
import { mountChat } from "../public/work-chat.js";

// Like the approval editor suite, use the repository's optional DOM dependency.
const { JSDOM } = await import("jsdom").catch(error => {
  if (error.code !== "ERR_MODULE_NOT_FOUND" || !error.message.includes("'jsdom'")) throw error;
  return {};
});
const ui = {skip: !JSDOM && "Requires the project root dependencies"};
const endpoint = "/api/jarvis/chat";
const answer = (body, fields = {}) => Response.json({
  id:body.threadId, turns:[{requestId:body.requestId, question:body.question, answer:"Result", ...fields}]
});

function setup(t, reply, {aiEnabled=true}={}) {
  const {window} = new JSDOM('<dialog open class="sheet side"><div id="chat"></div></dialog>', {
    url:"http://127.0.0.1:4310/"
  });
  const container = window.document.getElementById("chat");
  const previous = {};
  for (const key of ["document","localStorage","location"]) {
    previous[key]=Object.getOwnPropertyDescriptor(globalThis,key);
    Object.defineProperty(globalThis,key,{value:window[key],configurable:true});
  }
  const reads=[], posts=[];
  t.mock.method(globalThis, "fetch", async (url, init) => {
    if (init.method !== "POST") {
      reads.push(url);
      const rowId = new URL(url,window.location.origin).searchParams.get("rowId");
      return Response.json({aiEnabled, threads:[], ...(rowId && {context:{rowId, ecnNumber:"20261223-01"}})});
    }
    const body=JSON.parse(init.body);
    posts.push({url,headers:init.headers,body});
    return reply(body,init.signal);
  });
  let panel;
  const find = selector => container.querySelector(selector);
  t.after(()=>{
    panel?.destroy();
    window.close();
    for (const [key, descriptor] of Object.entries(previous)) {
      if (descriptor) Object.defineProperty(globalThis,key,descriptor);
      else delete globalThis[key];
    }
  });
  return {
    reads,posts,find,window,
    async open(id) {
      panel?.destroy();
      panel=mountChat(container,id);
      await tick();
    },
    ask(text) {
      const field=find("textarea");
      if (text!==undefined) {
        field.value=text;
        field.dispatchEvent(new window.Event("input"));
      }
      find("form").requestSubmit();
    }
  };
}

test("workspace chat binds the first explicit question to the ECN and chains subsequent turns",ui,async t=>{
  const s=setup(t,body=>answer(body,{
    answer:'<img src="invalid">',
    drafts:[{label:"QA",text:"Please review",url:"/jarvis/approval-monitor?row=31"}],
    sources:[{label:"ECN",url:"/?row=31"},{label:"bad",url:"//unsafe.test/"}]
  }));
  await s.open("31");
  assert.deepEqual(s.reads,[endpoint+"?rowId=31"]);
  assert.equal(s.find(".wc-top a").getAttribute("href"),"/jarvis/chat?rowId=31");
  s.find(".choice").click();
  assert.equal(s.posts.length,0);
  s.ask();
  s.ask();
  await tick();
  assert.equal(s.posts.length,1);
  const {body,url,headers}=s.posts[0];
  assert.equal(url,endpoint);
  assert.equal(headers["X-ECN-UI"],"1");
  assert.equal(headers["Content-Type"],"application/json");
  assert.equal(body.rowId,"31");
  assert.equal(body.useAi,false);
  assert.equal(body.previousRequestId,null);
  assert.equal(s.find(".wc-top a").getAttribute("href"),"/jarvis/chat?thread="+body.threadId);
  assert.equal(s.find("article img"),null);
  assert.equal(s.find("article .wc-answer").textContent,'<img src="invalid">');
  assert.equal(s.find("article").querySelectorAll("a").length,2);
  assert.equal(s.find('a[href*="unsafe"]'),null);
  s.find("input").click();
  s.ask("Why?");
  await tick();
  const follow=s.posts[1].body;
  assert.equal(follow.useAi,true);
  assert.equal(follow.threadId,body.threadId);
  assert.equal(follow.previousRequestId,body.requestId);
  assert.equal("rowId" in follow,false);
  assert.notEqual(follow.requestId,body.requestId);
});

test("closing chat isolates the draft and retains the pending request ID for an explicit retry",ui,async t=>{
  let signal;
  const s=setup(t,(body,requestSignal)=>{
    if (signal) return answer(body);
    signal=requestSignal;
    return new Promise((resolve,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
  });
  await s.open("41");
  s.ask("Pending question");
  assert.equal(signal.aborted,false);
  await s.open("42");
  assert.equal(signal.aborted,true);
  assert.equal(s.find("textarea").value,"");
  await s.open("41");
  assert.equal(s.find("textarea").value,"Pending question");
  assert.equal(s.posts.length,1);
  s.ask();
  await tick();
  assert.deepEqual(s.posts[1].body,s.posts[0].body);
  assert.equal(s.find("textarea").value,"");
  assert.equal(s.find("article .wc-answer").textContent,"Result");
});

test("global chat respects server AI policy and preserves a failed request for retry",ui,async t=>{
  const s=setup(t,body=>s.posts.length===1 ? Promise.reject(new Error("Offline")) : answer(body),{aiEnabled:false});
  s.window.localStorage.setItem("jarvis.chat.ai","on");
  await s.open();
  assert.deepEqual(s.reads,[endpoint]);
  assert.equal(s.find("label").hidden,true);
  s.ask("Which ECNs are overdue?");
  await tick();
  assert.ok(s.find("[role=status]").textContent);
  assert.equal(s.posts[0].body.useAi,false);
  assert.equal("rowId" in s.posts[0].body,false);
  s.ask();
  await tick();
  assert.deepEqual(s.posts[1].body,s.posts[0].body);
  assert.equal(s.find("[role=status]").textContent,"");
});
