import assert from "node:assert/strict";
import test from "node:test";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {createPanelServer} from "../src/http.js";
import {buildFeed} from "../public/work-feed.js";
import {renderList,rail,searchResults,settings} from "../public/work-layout.js";

test("the primary workspace serves all modules and preserves specialist deep links", async t=>{
 const server=createPanelServer({config:{publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))},
   store:{},monitor:{},approvals:{},jarvis:{}});
 server.listen(0,"127.0.0.1");
 await once(server,"listening");
 t.after(()=>server.close());
 const origin=`http://127.0.0.1:${server.address().port}`;
 const get=async path=>{
   const res=await fetch(origin+path);
   assert.equal(res.status,200,path);
   assert.equal(res.headers.get("cache-control"),"no-store");
   return res.text();
 };
 for (const path of ["/","/jarvis","/approvals","/approvals?row=789","/?row=789&tab=comments"]) {
   const page=await get(path);
   assert.match(page,/src="\/work\.js"/);
   assert.doesNotMatch(page,/prototype7|design\/|Демо-данные/);
 }
 for (const path of ["/sheet","/?row=789&tab=sap","/?row=789&tab=ai"]) assert.match(await get(path),/src="\/app\.js"/);
 for (const path of ["/jarvis?task=123","/jarvis?implementation=789","/jarvis?advanced=1"])
   assert.match(await get(path),/src="\/jarvis\.js"/);
 assert.match(await get("/approvals?classic=1"),/src="\/approvals\.js"/);
 const seen=new Set();
 async function modules(url) {
   if (seen.has(url)) return;
   seen.add(url);
   const text=await get(url);
   for (const [,name] of text.matchAll(/from\s+["']\.\/([a-z\d-]+\.js)["']/gi)) await modules("/"+name);
 }
 for(const [,path] of (await get("/")).matchAll(/(?:src|href)="(\/[^"]+)"/g)) await modules(path);
 assert.ok(seen.has("/work-discussion.js") && seen.has("/work-approvals.js") && seen.has("/work-chat.js"));
});

test("the workspace uses real rows, safe text and feature flags in every view",()=>{
 const label='<img src=x onerror="boom">';
 const r={id:"4001",rowNumber:1,ecnNumber:"20260101-01",status:"Initial Review",description:label,
   gridValues:{42:"Acme"},requestedBy:label,itemNumber:"123",active:true};
 const state={rows:[r],displayName:label,events:[{rowId:r.id,message:label}],sheet:{columns:[{columnId:"42",title:"Customer"}]}};
 const feed=buildFeed(state,{queue:[{id:r.id,number:r.ecnNumber,status:r.status}]});
 const ui={state,feed,recent:[]};
 for(const [page,filter,board] of [["home","attention"],["workspace","all"],["workspace","all",true],["approvals","new"],["tasks","tasks"],["analytics","all"]]){
   const body=renderList({...ui,page,filter,board});
   assert.ok(!body.includes("<img"));
   if (page==="approvals") assert.match(body,/open:4001:approvals/);
   if (page==="workspace") assert.match(body,/Acme/);
 }
 const sidebar=rail({...ui,page:"home"});
 assert.doesNotMatch(sidebar,/<img|data-do="assist"/);
 assert.match(searchResults(state,"acme 123"),/open:4001:overview/);
 assert.doesNotMatch(searchResults(state,"acme other"),/open:4001/);
 assert.doesNotMatch(settings(state),/href="\/jarvis/);
 assert.match(settings({...state,jarvisEnabled:true,controlEnabled:true}),/\/jarvis\/control/);
});
