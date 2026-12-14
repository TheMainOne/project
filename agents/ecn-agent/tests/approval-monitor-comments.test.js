import test from "node:test";
import assert from "node:assert/strict";
import { approvalComments } from "../src/approval-monitor/comments.js";

const email = "engineer@example.test";
const ownerEmail = "coordinator@example.test";
const options = {email,ownerEmail,department:"Engineering",since:"2026-12-01T16:00:00Z"};
const at = day => "2026-12-"+String(day).padStart(2,"0")+"T18:00:00Z";
const request = "Hi @"+email+", could you please review ECN 20261201-01 for Engineering? Your approval has been pending for 5 business days. Please let me know if you need any information. Thank you!";
const message = (day,text,from=ownerEmail)=>({createdAt:at(day),text,author:{email:from,name:from.split("@")[0]}});
const analyze = (comments,updates="",overrides={})=>approvalComments({
  ecnNumber:"20261201-01",discussions:[{comments}],fields:[{title:"Comment/Updates",value:updates}],
},{...options,...overrides});

test("approval reminders target a unique contact and respect the department of a shared approver",()=>{
  const repeated = message(7,request);
  const manual = message(4,"@ENGINEER@example.test, please review and approve this ECN.", "backup@example.test");
  const result = analyze([repeated,manual]);
  assert.equal(result.lastReminderAt,at(7));
  assert.equal(result.replyPending,false);
  assert.deepEqual(result.comments[0],{author:"coordinator",text:request,at:at(7),reason:""});
  assert.equal(analyze([manual]).lastReminderAt,at(4));
  assert.equal(analyze([repeated],"",{department:"Quality"}).lastReminderAt,null);
  assert.equal(analyze([repeated],"",{email:"other@example.test"}).lastReminderAt,null);
  assert.equal(analyze([message(5,request.replace("Engineering","Production Auto-Pack"))],"",{department:"Production"}).lastReminderAt,null);
});

test("normal follow-ups, acknowledgements and messages for another person do not block a reminder",()=>{
  const comments=[
    message(3,"@engineer@example.test Did the customer notification go out?"),
    message(4,"@engineer@example.test Can you confirm the date the request was approved?"),
    message(5,"@engineer@example.test.invalid, please approve this ECN."),
    message(6,"@other@example.test Please approve this ECN for Engineering."),
    message(7,"@engineer@example.test please send the new drawing. @other@example.test please approve."),
    message(8,"Thank you!",email),message(9,"",email),
    message(10,"What time is lunch?",email),message(11,"I already approved this ECN.",email),
    message(12,"Still waiting for the drawing.","other@example.test"),
    message(13,"@engineer@example.test Please provide the drawings for approval."),
    message(14,request.replace("20261201-01","20261101-99")),
    message(15,"Please see the attached drawing.",email),
    message(16,"I don't need the revised drawing.",email),
  ];
  const result=analyze(comments);
  assert.equal(result.lastReminderAt,null);
  assert.equal(result.replyPending,false);
  assert.ok(result.comments.every(c=>c.author!=="other" && c.text.trim()));
});

test("only a substantive response from the approver after the latest request requires review",()=>{
  const response=message(5,"@coordinator@example.test Could you clarify which drawing revision I should use?",email);
  const result=analyze([message(3,request),response,message(6,"Thanks!",email)]);
  assert.equal(result.replyPending,true);
  assert.equal(result.comments[0].text,response.text);
  assert.match(result.comments[0].reason,/Возможная причина/);
  assert.equal(analyze([response]).replyPending,true);
  assert.equal(analyze([response,message(6,request)]).replyPending,false);
  assert.equal(analyze([message(8,response.text,"other@example.test")]).replyPending,false);
  assert.equal(analyze([message(8,"I am waiting for updated specifications.",email)]).replyPending,true);
  assert.equal(analyze([message(8,"I need the bill of materials before I can approve.",email)]).replyPending,true);
  assert.equal(analyze([message(8,"Уточните, какую ревизию нужно согласовать?",email)]).replyPending,true);
  assert.equal(analyze([message(8,"I am no longer waiting for the drawing.",email)]).replyPending,false);
});

test("reopened approvals ignore posts from the previous cycle even if their text was edited recently",()=>{
  const early={...message(1,request),createdAt:"2026-12-01T15:59:59Z",modifiedAt:at(12)};
  const undated={...message(2,request),createdAt:null};
  const stale=analyze([early,undated],"11/30/26 - "+request+"\n12/01/26 - "+request);
  assert.deepEqual(stale,{comments:[],lastReminderAt:null,replyPending:false});
  assert.equal(analyze([message(2,request)],"",{since:null}).lastReminderAt,null);
  assert.equal(analyze([message(2,request)],"",{since:"2026-12-40"}).lastReminderAt,null);
  assert.equal(analyze([message(1,request)],"",{since:"2026-12-01"}).lastReminderAt,at(1));
  const nearMidnight={...message(2,request),createdAt:"2026-12-02T00:30:00Z"};
  assert.equal(analyze([nearMidnight],"",{since:"2026-12-02"}).lastReminderAt,null);
  assert.equal(analyze([nearMidnight],"",{since:"2026-12-02",timeZone:"UTC"}).lastReminderAt,nearMidnight.createdAt);
});

test("only explicitly dated field updates provide evidence, never an inferred author or guessed timestamp",()=>{
  const log=[
    "Engineering, please approve this ECN.",
    "11/29/26 - Engineering awaiting the old revision.",
    "12/03/2026 - Engineering is waiting for the revised drawing.",
    "2026-12-04 - "+request,
    "12/05/26 - Quality waiting for a sample.",
    "12/32/26 - Engineering, please approve this ECN.",
  ].join("\n");
  const result=analyze([],log);
  assert.equal(result.lastReminderAt,"2026-12-04");
  assert.equal(result.replyPending,false);
  assert.equal(result.comments.length,2);
  assert.equal(result.comments[1].author,"Comment/Updates");
  assert.match(result.comments[1].reason,/Возможная причина/);
  assert.equal(analyze([],"12/03/26 - Engineering, please approve this ECN.").lastReminderAt,"2026-12-03");
  assert.equal(analyze([],"12/03/26 - Other news\n12/04 - Engineering, please approve this ECN.").lastReminderAt,null);
});
