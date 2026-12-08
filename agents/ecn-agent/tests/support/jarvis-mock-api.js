// Preloaded only in the isolated server tests. Every network request in the child ends here.
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import assert from "node:assert/strict";
import { bom, bomPlan, costException, costPlan, extension, plant, replacement } from "./sap-fixture.js";
import { openRequests } from "./communication-fixture.js";
import { archiveResponse } from "./archive-fixture.js";

const filename = process.env.JARVIS_TEST_FIXTURE;
if (!filename) throw new Error("Missing synthetic sheet fixture");
if(process.env.JARVIS_TEST_CLOCK){
  const systemNow=Date.now,shift=Date.parse(process.env.JARVIS_TEST_CLOCK)-systemNow();
  Date.now=()=>systemNow()+shift;
}
const state = JSON.parse(readFileSync(filename,"utf8"));
const save = () => writeFileSync(filename,JSON.stringify(state));
const page = data => Response.json({pageNumber:data.length ? 1 : 0,totalPages:data.length ? 1 : 0,totalCount:data.length,data});
const sheetPath = "/2.0/sheets/" + state.raw.id;
async function waitForTestWrite() {
  const flag=process.env.JARVIS_TEST_WRITE_HOLD;
  if(!flag || !existsSync(flag))return;
  writeFileSync(process.env.JARVIS_TEST_WRITE_STARTED,"started");
  while(existsSync(flag))await delay(20);
}

globalThis.fetch = async (address,options={}) => {
  const url = new URL(address);
  if(url.origin==="https://api.telegram.org"){
    const inbox=process.env.JARVIS_TEST_TELEGRAM_IN,out=process.env.JARVIS_TEST_TELEGRAM_OUT;
    assert.ok(inbox && out);
    assert.equal(options.method,"POST");
    const data=JSON.parse(options.body);
    const ok=result=>Response.json({ok:true,result});
    if(url.pathname.endsWith("/getUpdates")){
      await delay(50,undefined,{signal:options.signal});
      return ok(JSON.parse(readFileSync(inbox,"utf8")).filter(u=>u.update_id>=data.offset));
    }
    if(url.pathname.endsWith("/answerCallbackQuery"))return ok(true);
    assert.ok(url.pathname.endsWith("/sendMessage"));
    const messages=JSON.parse(readFileSync(out,"utf8"));
    const result={message_id:messages.length+1,chat:{id:Number(data.chat_id)},from:{id:12345,is_bot:true}};
    messages.push({...result,...data});
    writeFileSync(out+".new",JSON.stringify(messages));renameSync(out+".new",out);
    return ok(result);
  }
  if (url.href === "https://provider.example.test/v1/responses") {
    const body = JSON.parse(options.body);
    assert.equal(body.store,false);
    if (body.text.format.name==="ecn_followup_topics") {
      const {comments}=JSON.parse(body.input[0].content[0].text);
      assert.ok(comments.some(c=>c.id==="C31" && c.own));
      assert.ok(body.text.format.schema.properties.topics.items.required.includes("requestQuote"));
      (state.communicationCalls ??=[]).push(body.model);save();
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(openRequests())}]}]});
    }
    if (body.text.format.name.startsWith("ecn_sap_")) {
      const input=JSON.parse(body.input[0].content[0].text);
      const role=body.text.format.name,except=input.rules.some(s=>s.id===costException.id);
      if (!except) assert.ok(input.rules.some(source=>source.id===bom.id));
      assert.ok(input.facts.some(source=>source.text===(except ? extension : replacement)));
      if (["ecn_sap_analyst","ecn_sap_independent"].includes(role)) assert.equal(input.feedback,undefined);
      const result=except ? costPlan(extension,role!=="ecn_sap_analyst") : bomPlan();
      if (!input.facts.some(source=>source.text===plant)) result.steps[0].plant=null;
      (state.sapCalls ??=[]).push({role,model:body.model});save();
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]}]});
    }
    if (["ecn_approval_analyst","ecn_approval_independent"].includes(body.text.format.name)) {
      const {facts,rules}=JSON.parse(body.input[0].content[0].text);
      const field=facts.find(f=>f.text==="Test-only description.");
      const result={matrix:[{rule:rules[0].id,fact:field.id,factQuote:field.text,location:"",reason:"Synthetic route"}],assignments:[],questions:[]};
      (state.routingCalls ??=[]).push(body.text.format.name);save();
      return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]}]});
    }
    assert.equal(body.text.format.name,"ecn_review");
    const {sources} = JSON.parse(body.input[0].content[0].text);
    const result = {summary:{text:"Synthetic review result",sources:[sources[0].id]},changes:[],approvers:[],
      questions:[],nextSteps:[],draftComment:"Synthetic draft"};
    state.analyses++;save();
    return Response.json({status:"completed",output:[{type:"message",content:[{type:"output_text",text:JSON.stringify(result)}]}]});
  }
  assert.equal(url.origin,"https://api.smartsheet.com");
  assert.equal(options.headers.Authorization,"Bearer synthetic-sheet-token");
  if (state.archive && url.pathname.startsWith("/2.0/sheets/"+state.archive.id)) {
    state.archiveCalls.push(url.pathname);save();
    return archiveResponse(state.archive,url,options.method || "GET");
  }
  const path = url.pathname, row = state.raw.rows[0];
  if (options.method === "POST" && path === sheetPath+"/rows/"+row.id+"/discussions") {
    await waitForTestWrite();
    const {comment} = JSON.parse(options.body);
    const id = 6001 + state.threads.length;
    const thread = {id,parentType:"ROW",parentId:row.id,comments:[{id:id+1000,discussionId:id,text:comment.text}]};
    state.threads.push(thread);state.writes.push({type:"comment",text:comment.text});save();
    return Response.json({resultCode:0,message:"SUCCESS",result:thread});
  }
  if (options.method === "PUT" && path === sheetPath+"/rows") {
    await waitForTestWrite();
    const [update] = JSON.parse(options.body);
    assert.equal(update.id,row.id);
    for (const cell of update.cells) {
      const old = row.cells.find(c=>c.columnId===cell.columnId);
      if (old) Object.assign(old,cell); else row.cells.push(cell);
    }
    state.writes.push({type:"approval",cells:update.cells});save();
    return Response.json({resultCode:0});
  }
  assert.equal(options.method || "GET","GET");
  if (path === sheetPath) return Response.json(state.raw);
  if (path === sheetPath+"/rows/"+row.id) return Response.json({...row,sheetId:state.raw.id,columns:state.raw.columns});
  if (path === sheetPath+"/rows/"+row.id+"/discussions" || path === sheetPath+"/discussions") return page(state.threads);
  if (path === sheetPath+"/attachments") return page([]);
  throw new Error("Unexpected synthetic endpoint " + path);
};
