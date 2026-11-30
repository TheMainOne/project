import assert from "node:assert/strict";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { APPROVALS, FIELDS } from "../src/smartsheet.js";
import { createJarvisSandbox } from "./support/jarvis-sandbox.js";

test("normal startup catches an ECN created offline and delivers its saved Telegram reminder after a process restart",{timeout:30000},async t=>{
  const box=await createJarvisSandbox({telegram:true});
  t.after(()=>box.close());
  async function until(read){
    const deadline=Date.now()+7000;
    while(Date.now()<deadline){
      const result=await read();
      if(result)return result;
      await delay(40);
    }
    assert.fail("Synthetic ECN notification did not arrive");
  }
  const tg=box.telegram;
  await box.start({clock:"2026-11-30T17:00:00Z"});
  await until(async()=>(await (await fetch(box.base+"/api/jarvis/tasks")).json()).some(t=>t.status==="COMPLETED"));
  await box.stop();
  box.addRowWhileStopped();
  await box.start({clock:"2026-11-30T18:00:00Z"});
  const alert=await until(()=>tg.messages().find(m=>m.text.includes("новая задача ECN")));
  const key=alert.reply_markup.inline_keyboard.flat().find(b=>b.text==="Напомнить завтра");
  tg.update({callback_query:{id:"snooze-new-ecn",from:{id:77},message:{message_id:alert.message_id,chat:alert.chat,from:alert.from},data:key.callback_data}});
  await until(()=>tg.messages().find(m=>m.text.includes("2026-12-01 в 09:00")));
  await box.start({clock:"2026-12-01T14:01:00Z"});
  const reminder=await until(()=>tg.messages().find(m=>m.text.includes("Запланированное напоминание")));
  assert.equal(reminder.text.match(/#\d+/)[0],alert.text.match(/#\d+/)[0]);
  assert.equal(tg.messages().filter(m=>m.text.includes("новая задача ECN")).length,1);
  assert.equal(tg.messages().filter(m=>m.text.includes("Запланированное напоминание")).length,1);
  assert.deepEqual(box.state().writes,[]);
});

test("Telegram and Command Center edit, reject and confirm the same version with exactly one synthetic Smartsheet write", {timeout:65000}, async t=>{
  const box=await createJarvisSandbox({telegram:true});
  t.after(()=>box.close());
  await box.start();
  const tg=box.telegram;
  async function until(read,label){
    const end=Date.now()+12000;
    while(Date.now()<end){
      const result=await read();
      if(result)return result;
      await delay(40);
    }
    assert.fail(label);
  }
  async function api(path,body,status=200){
    const res=await fetch(box.base+path,body===undefined ? {} : {method:"POST",
      headers:{Origin:box.base,"Content-Type":"application/json","X-ECN-UI":"1"},body:JSON.stringify(body)});
    const data=await res.json();assert.equal(res.status,status,JSON.stringify(data));return data;
  }
  const tasks="/api/jarvis/tasks",actionPath=id=>"/api/jarvis/actions/"+id+"/confirm";
  const current=prior=>until(async()=>(await api(tasks)).find(r=>r.id!==prior && r.status==="COMPLETED"),"expected completed task");
  const send=text=>tg.update({message:{from:{id:77},chat:{id:77},text}});
  function press(msg,label){
    const button=msg.reply_markup.inline_keyboard.flat().find(b=>b.text===label);
    assert.ok(button,label);
    tg.update({callback_query:{id:"click-"+msg.message_id+"-"+label,from:{id:77},message:{
      message_id:msg.message_id,chat:msg.chat,from:msg.from},data:button.callback_data}});
  }
  const waitFor=(predicate,since=0)=>until(()=>tg.messages().slice(since).find(predicate),"expected Telegram response");
  async function ask(task,id){
    const since=tg.messages().length;
    send("confirm #"+task.eventId);
    return waitFor(m=>m.text.includes("&action="+id),since);
  }
  const task=await current();
  assert.equal((await api("/api/jarvis/status")).telegram.enabled,true);
  const actions=tasks+"/"+task.id+"/actions";
  const draft=text=>({type:"comment.send",sourceVersion:task.sourceVersion,payload:{text}});
  const first=await api(actions,draft("Synthetic original · private"));
  const oldButtons=await ask(task,first.id);
  press(oldButtons,"Изменить");
  const edit=await waitFor(m=>m.text.includes("&edit="+first.id));
  assert.ok(edit.text.includes(box.base+"/jarvis?task="+task.id));
  assert.equal((await fetch(box.base+"/jarvis?task="+task.id+"&edit="+first.id)).status,200);
  const replaces={id:first.id,version:first.version};
  const revised=await api(actions,{...draft("Exact edited comment · private"),replaces});
  assert.notEqual(revised.version,first.version);
  await api(actions,{...draft("Obsolete edit"),replaces},409);
  press(oldButtons,"Подтвердить");
  await waitFor(m=>/больше не актуальна|устарела/.test(m.text));
  assert.deepEqual(box.state().writes,[]);
  const newButtons=await ask(task,revised.id);
  tg.holdWrite();press(newButtons,"Подтвердить");
  await until(tg.writeStarted,"Telegram confirmation reached the Smartsheet writer");
  const web=api(actionPath(revised.id),{version:revised.version});
  try {
    await until(async()=>(await api(actions)).find(a=>a.id===revised.id)?.status==="EXECUTING","one executing operation");
  } finally {tg.resumeWrite();}
  assert.equal((await web).status,"COMPLETED");
  press(newButtons,"Подтвердить");
  await waitFor(m=>m.text.includes("подтверждена чтением"));
  assert.deepEqual(box.state().writes,[{type:"comment",text:"Exact edited comment · private"}]);
  const next=await current(task.id);
  const approvals=await api("/api/approvals/"+next.rowId);
  const contacts=approvals.groups.map(g=>({department:g.department,email:g.department==="Engineering"?"reviewer@example.test":""}));
  const route=tasks+"/"+next.id+"/actions";
  const payload={sourceVersion:next.sourceVersion,type:"approval.dispatch",payload:{basis:approvals.basis,contacts}};
  const canceled=await api(route,payload),cancelButtons=await ask(next,canceled.id);
  press(cancelButtons,"Отклонить");
  await until(async()=>(await api(route)).find(a=>a.id===canceled.id)?.status==="CANCELLED","cancellation in shared ledger");
  await api(actionPath(canceled.id),{version:canceled.version},409);
  assert.equal(box.state().writes.length,1);
  const approved=await api(route,payload),approveButtons=await ask(next,approved.id);
  press(approveButtons,"Подтвердить");
  await until(async()=>(await api(route)).find(a=>a.id===approved.id)?.status==="COMPLETED","verified approval");
  const columnId=Number(APPROVALS.find(([dept])=>dept==="Engineering")[1]);
  assert.deepEqual(box.state().writes[1],{type:"approval",cells:[
    {columnId:Number(FIELDS.status),value:"Sent for Approvals",strict:true},{columnId,value:"reviewer@example.test",strict:true}]});
  assert.equal(box.state().writes.length,2);
  assert.doesNotMatch(JSON.stringify(tg.messages()),/reviewer@example|Exact edited comment|Synthetic original|20261117/);
});
