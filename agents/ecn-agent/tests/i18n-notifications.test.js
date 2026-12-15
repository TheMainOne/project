import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { parseCommand } from "../src/telegram/commands.js";
import { telegramConversation } from "../src/telegram/conversation.js";
import { createTelegramService } from "../src/telegram/service.js";
import { trackTopics, applyAnswers, channels, emailDraft, defaultStyle } from "../src/communication/topics.js";
import { createApprovalMonitor } from "../src/approval-monitor/service.js";
import { createFollowups } from "../src/followups.js";

const english=work=>withLanguage("en",work);
const russian=work=>withLanguage("ru",work);

test("Telegram replies, button labels and notifications follow the active language without changing action bindings",async()=>{
  const task={id:"id",rowId:"1000",sourceVersion:"rev",eventId:12,status:"WAITING_FOR_USER",customer:"private"};
  const chat=telegramConversation({
    jarvis:{getTask:()=>task,actions:{list:()=>[]}},
    feed:{tasks:()=>[task],rowFollowups:()=>({requests:[{key:"q",basis:"b"}]})},
    ledger:{},config:{port:4310,jarvisCommunicationEnabled:true},
  });
  const handle=text=>chat.handle({request:{intent:parseCommand(text)}});
  const [en,ru]=await Promise.all([english(()=>handle("подробности #12")),russian(()=>handle("details #12"))]);
  assert.match(en.view.text,/Task #12 · awaiting a decision/);
  assert.match(ru.view.text,/Задача #12 · ожидает решения/);
  assert.doesNotMatch(JSON.stringify(en.view),/[а-яё]|private/i);
  assert.deepEqual(en.view.buttons.flat().map(b=>b.binding),ru.view.buttons.flat().map(b=>b.binding));
  const prompt=await english(()=>handle("I got a reply by phone #12"));
  assert.match(prompt.view.text,/question 1 for task #12.*Phone/);
  assert.equal(prompt.view.buttons[0][0].binding.channel,"phone");
  assert.equal(prompt.view.buttons[0][0].text,"Record reply");
  const alert=()=>chat.notification({kind:"approvers",taskId:task.id,sourceVersion:"rev"});
  assert.match(english(alert).text,/Approver recommendations/);
  assert.match(russian(alert).text,/по согласующим/);
  assert.equal(english(alert).buttons[0][0].text,"Approvals");
  assert.match((await english(()=>handle("/help"))).view.text,/Draft a comment/);
});

test("a pending Telegram diagnostic is localized when read, including after a language switch",async t=>{
  const config={databasePath:":memory:",telegram:{enabled:true,botId:"100",pairs:["1:1"]}};
  const service=createTelegramService({config,fetchImpl:async()=>Response.json({ok:false,error_code:409},{status:409})});
  t.after(()=>service.close());
  await russian(()=>service.pollOnce());
  assert.match(russian(service.status).error,/другом получателе/);
  assert.match(english(service.status).error,/Another client/);
});

test("changing reply labels never changes topic identifiers, evidence, external notes or English drafts",()=>{
  const question="Can you share the drawing?";
  const source={discussionId:"7",sourceId:"1",requestQuote:question,status:"open",question,
    original:question,recipients:["user@example.test"]};
  const topic=trackTopics([source],[{id:"C1",modifiedAt:"2026-12-07T14:00:00Z"}])[0];
  const answer={...topic,version:2,active:true,channel:"meeting",note:"Согласовано"};
  const resolved=()=>applyAnswers([topic],[answer],"basis")[0];
  const en=english(resolved),ru=russian(resolved);
  assert.equal(en.basis,ru.basis);
  assert.equal(en.answer.note,answer.note);
  assert.match(en.reason,/confirmed receipt.*Meeting/);
  assert.match(ru.reason,/подтвердил.*Встреча/);
  assert.equal(english(()=>channels.other),"Other");
  assert.equal(russian(()=>channels.other),"Другой канал");
  const draft=()=>emailDraft({ecnNumber:"20261207-01"},topic,"colleague",question,defaultStyle);
  assert.deepEqual(english(draft),russian(draft));
  assert.match(russian(draft).body,/Can you share/);
  const followups=createFollowups({config:{}});
  assert.throws(()=>english(()=>followups.start()),/Set ECN_FOLLOWUP_EMAIL/);
  assert.throws(()=>russian(()=>followups.start()),/Для сверки/);
});

test("approval monitoring localizes instructions and preserves text, dates and reminder confirmation keys",()=>{
  const stamp="2026-12-11T17:00:00Z",email="user@example.test";
  const row={id:"1000",status:"Sent for Approvals",ecnNumber:"20261207-01",description:"Деталь 22",
    fields:[{title:"Comment/Updates",value:"12/07/2026 - Sent for approvals."}],
    approvals:[{department:"Engineering",contacts:[{email}],status:"Submitted"}]};
  const meta={commentsInitialized:true,lastSyncAt:stamp,commentsSyncAt:stamp};
  const monitor=createApprovalMonitor({now:()=>Date.parse(stamp),
    config:{token:"test",jarvisEnabled:true,jarvisApprovalMonitorEnabled:true,jarvisApprovalRemindersEnabled:true},
    store:{readRows:()=>[row],getMeta:key=>meta[key]},approvals:{getAttempt:()=>null},
    monitor:{status:()=>({})},comments:{approvalReminders:()=>[]},
  });
  const item=()=>monitor.overview().items[0];
  assert.ok(english(item).basis);
  assert.deepEqual(english(item),russian(item));
  const text="Не могу согласовать, жду ответ.";
  row.discussions=[{comments:[{id:"7",text,author:{email},createdAt:"2026-12-09T12:00:00Z"}]}];
  assert.match(english(item).blocked,/approver raised an issue/);
  assert.match(russian(item).blocked,/Согласующий/);
  assert.equal(english(item).comments[0].text,text);
  assert.match(english(item).comments[0].reason,/Missing information/);
  assert.equal(english(item).description,row.description);
});
