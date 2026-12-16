import assert from "node:assert/strict";
import test from "node:test";
import { createApprovals, recommend } from "../src/approvals.js";
import { jarvisSettings } from "../src/config.js";
import { createControl } from "../src/control/service.js";
import { createFollowups } from "../src/followups.js";
import { APPROVALS, normalizeSheet } from "../src/smartsheet.js";
import { openStore } from "../src/store.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

// The optional multi-step approver review and Communication Agent are both off.
// Their classic, single-request counterparts still run under JARVIS.
function fixture(t,onReview) {
  const config={...jarvisSettings({JARVIS_ENABLED:"true"}),sheetId:SHEET_ID,databasePath:":memory:",
    openaiModel:"test",openaiKey:"test",token:"test",autoNumber:true,followupAiAuto:true,
    followupEmail:"owner@example.test",followupDays:2,knowledgeDirectory:{official:()=>({
      version:"fixture",documents:[{id:"test",kind:"procedure",title:"Synthetic procedure",revision:"A"}],
      sections:[{id:"kb:test:1",document:"test",heading:"Synthetic sample",text:"Synthetic sample requires approval."}],
    })}};
  const store=openStore(":memory:",SHEET_ID,{jarvisEnabled:true});
  const raw=rawSheet({count:2});
  for (const [,id] of APPROVALS) Object.assign(raw.columns.find(c=>String(c.id)===id),{
    type:"CONTACT_LIST",validation:true,contactOptions:[{name:"Reviewer",email:"reviewer@example.test"}],
  });
  const sheet=normalizeSheet(raw);
  sheet.commentsLoaded=true;
  for (const row of sheet.rows) row.discussions=[{id:"2"+row.id,comments:[{
    id:"3"+row.id,createdAt:"2025-01-01T12:00:00Z",text:"FYI",author:{email:config.followupEmail},
  }]}];
  store.saveSheet(sheet,store.beginRun());

  const calls=[];
  const approvals=createApprovals({config,store,runExclusive:fn=>fn(),
    ledger:{assignments:()=>sheet.rows.map(row=>({rowId:row.id,number:row.ecnNumber,state:"assigned"}))},
    analyze:input=>recommend({...input,fetchImpl:async()=>{
      calls.push("approval");
      return Response.json({status:"completed",output:[{type:"message",content:[
        {type:"output_text",text:JSON.stringify({note:"Review manually",choices:[]})},
      ]}]});
    }}),
  });
  const followups=createFollowups({config,store,comments:{followupIds:()=>new Set()},
    classify:async({data})=>{
      calls.push("followup");
      if (calls.length===1) onReview?.(change);
      return {topics:[],nonRequests:data.comments.map(c=>c.id),unrelated:[]};
    }});
  const control=createControl({config,store});
  let version=0;
  const change=changes=>control.configure({changes,confirmed:true,version:version++});
  const review=async(manual=false)=>{followups.start(manual);await followups.idle();};
  t.after(async()=>{await followups.close();await approvals.close();store.close();});
  return {change,review,store,calls,approvals};
}

test("numbered approvals and classic follow-ups respect pause and share live JARVIS limits",async t=>{
  const {change,review,store,calls,approvals}=fixture(t);
  store.setPaused(true);
  await approvals.start();
  await review();
  assert.deepEqual(calls,[]);
  store.setPaused(false);
  change({dailyLimit:0});
  await approvals.start();
  await review();
  assert.deepEqual(calls,[]);
  change({dailyLimit:1});
  await approvals.start();
  await review();
  assert.deepEqual(calls,["approval"]);
  change({dailyLimit:5,monthlyLimit:2});
  await review();
  await approvals.start();
  assert.deepEqual(calls,["approval","followup"]);
  assert.deepEqual(store.tasks.budgetUsage(),{daily:2,monthly:2});
});

test("a switch to manual mid-batch stops further background conversation reviews",async t=>{
  const {review,store,calls}=fixture(t,change=>change({communication:"manual"}));
  await review();
  await review();
  assert.deepEqual(calls,["followup"]);
  await review(true);
  assert.deepEqual(calls,["followup","followup"]);
  assert.deepEqual(store.tasks.budgetUsage(),{daily:1,monthly:1});
});
