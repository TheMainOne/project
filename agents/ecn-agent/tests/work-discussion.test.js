import test from "node:test";
import assert from "node:assert/strict";
import { setImmediate as settle } from "node:timers/promises";
import { mountDiscussion } from "../public/work-discussion.js";

// Model only the controls used by the two tabs. API text must never reach innerHTML.
class Element {
  children = [];
  events = {};
  dataset = {};
  isConnected = true;
  scrollHeight = 120;
  scrollTop = 0;
  clientHeight = 60;
  constructor(tag) { this.tag = tag; }
  set textContent(value) { this.text = value; this.children = []; }
  get textContent() { return [this.text,...this.children.map(child=>child.textContent)].join(""); }
  set innerHTML(svg) { assert.match(svg,/^<svg /); }
  addEventListener(name, callback) { this.events[name] = callback; }
  setAttribute() {}
  contains() { return false; }
  focus() {}
  append(...nodes) { this.children.push(...nodes); }
  prepend(...nodes) { this.children.unshift(...nodes); }
  replaceChildren(...nodes) { this.children = nodes; }
  querySelectorAll(selector) {
    const matches = this.tag === selector || this.className?.split(" ").includes(selector.slice(1));
    return [...(matches ? [this] : []), ...this.children.flatMap(el => el.querySelectorAll(selector))];
  }
  get(selector) { return this.querySelectorAll(selector)[0]; }
  submit() { this.get("form").events.submit({preventDefault(){}}); }
}

function example(ctx,id,reply) {
  const container = new Element("div");
  const row = {
    id, commentsLoaded:true, attachmentsLoaded:true, unreadCommentCount:1,
    unreadCommentIds:["32"], commentsRevision:"a".repeat(64),
    discussions:[{id:"20",comments:[
      {id:"32",createdAt:"2026-08-11",text:"<b>plain</b>"},
      {id:"30",createdAt:"2026-08-09",text:"older"}
    ]}],
    attachments:[{id:"45",name:"test.txt",parentType:"COMMENT",parentId:"32",attachmentType:"FILE"}],
  };
  const state = { tokenConfigured:true,commentsWritable:true };
  const original = globalThis.document;
  globalThis.document = {createElement:tag=>new Element(tag),createDocumentFragment:()=>new Element("fragment"),
    addEventListener(){},removeEventListener(){}};
  const requests = [];
  ctx.mock.method(globalThis,"fetch",async (path,options)=>{
    requests.push({path,...options});
    if (path.endsWith("/seen")) return {ok:true};
    const value = reply();
    return value instanceof Response ? value : {ok:true,json:()=>({operation:value})};
  });
  let panel;
  const show = tab=>{
    panel?.destroy();
    panel = mountDiscussion(container,row,{tab,state});
    return panel;
  };
  ctx.after(()=>{
    panel?.destroy();
    if (original === undefined) delete globalThis.document;
    else globalThis.document = original;
  });
  return {container,row,state,requests,show};
}

test("workspace shows the latest comment last, only marks the visible revision, and opens files by row",async ctx=>{
  const {container,show,row,state,requests} = example(ctx,"101");
  show("files");
  assert.equal(requests.length,0);
  const url = "/api/rows/101/attachments/45/open";
  assert.equal(container.get(".wd-file").href,url);
  const panel = show("comments");
  assert.deepEqual(container.querySelectorAll(".wd-text").map(el=>el.textContent),["older","<b>plain</b>"]);
  assert.equal(container.get(".wd-inline-file").href,url);
  assert.equal(container.get(".wd-history").scrollTop,120);
  panel.update(row,state);
  await settle();
  assert.equal(requests.length,1);
  assert.equal(requests[0].path,"/api/rows/101/comments/seen");
  assert.deepEqual(JSON.parse(requests[0].body),{revision:row.commentsRevision});
});

test("workspace keeps replies across tabs and verifies an uncertain submission without re-posting",async ctx=>{
  let status = "uncertain";
  const {container,show,requests} = example(ctx,"102",()=>({status,commentId:"44"}));
  show("comments");
  container.get(".wd-reply").events.click();
  container.get("textarea").value = "draft text";
  container.get("textarea").events.input();
  const picker = container.get("input");
  picker.files = [new File(["sample"],"reply.txt",{type:"text/plain"})];
  picker.events.change();
  show("files");
  show("comments");
  assert.equal(container.get("textarea").value,"draft text");
  container.submit();
  container.submit();
  await settle();
  const sent = requests.filter(r=>r.path.endsWith("/comments"));
  assert.equal(sent.length,1);
  const {body,method} = sent[0];
  assert.equal(method,"POST");
  assert.equal(body.get("text"),"draft text");
  assert.equal(body.get("discussionId"),"20");
  assert.equal(body.get("file").name,"reply.txt");
  assert.equal(container.get("textarea").disabled,true);
  status = "sent";
  container.submit();
  await settle();
  assert.equal(requests.at(-1).path,"/api/rows/102/comment-operations/"+body.get("operationId")+"/verify");
  assert.equal(requests.filter(r=>r.path.endsWith("/comments")).length,1);
  assert.equal(container.get("textarea").value,"");
  assert.equal(container.get("textarea").disabled,false);
});

test("a missing delivery record keeps the original ID for the user's retry",async ctx=>{
  const answers = [{status:"uncertain"},Response.json({error:"not recorded"},{status:404}),{status:"sent"}];
  const {container,show,requests} = example(ctx,"103",()=>answers.shift());
  show("comments");
  container.get("textarea").value = "keep the same ID";
  container.get("textarea").events.input();
  container.submit();
  await settle();
  container.submit();
  await settle();
  assert.equal(container.get(".wd-status").dataset.status,"not_found");
  assert.equal(container.get("textarea").disabled,true);
  assert.equal(requests.filter(r=>r.path.endsWith("/comments")).length,1);
  container.submit();
  await settle();
  const ids = requests.filter(r=>r.path.endsWith("/comments")).map(r=>r.body.get("operationId"));
  assert.ok(ids[0]);
  assert.deepEqual(ids,[ids[0],ids[0]]);
  assert.equal(container.get("textarea").value,"");
});
