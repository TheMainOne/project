import { hash, mentions, requestTime } from "../ai/followup-analysis.js";
import { t } from "../i18n.js";
import { completedTaskReply, conversationActions } from "./conversations.js";
import { promiseFromReply } from "./promise.js";

const unique=values=>[...new Set(values)].sort();
const clean=text=>text.replace(/\s+/gu," ").trim();
const tag=/@([\w.%+-]+@[\w.-]+\.[a-z]{2,})/gi;
const asks=/^[\s,:–—-]*(?:(?:(?:can|could|would|will) you )?(?:(?:please|kindly) )?(?:review|check|update|revise|send|provide|notify|confirm|create|share|verify|advise|release|approve)\b|(?:пожалуйста[ ,]+)?(?:проверь|подтверд|обнови|направьте|отправьте|пришли))/iu;
const negative=/\b(?:no|not|never|don['’]t|already|instead|cancel\w*|ignore|disregard|stop|completed|done|withdrawn|hold)\b|(?:^|\s)(?:не\s|отмен|не надо|не нужно|уже\s|выполнено)/iu;
const indirect=/\b(?:cc|bcc|copy|copied|fyi|for your information|unless|if|ask|tell|forward|do both|only one)\b|в копии|если|(?:^|\n)\s*(?:>|from:|от:)/iu;
const checkReply=()=>t("В ветке есть ответ или изменение. Сначала проверь обсуждение.","A reply or change needs review in this thread.");
const checkNames=()=>t("Уточни, от кого ещё нужен ответ. Проверь адресатов и подтверди выбор.","Check who still owes a reply and confirm the recipients.");

// The AI selects the relevant topic, never the outbound prose. Require one
// recognizable task in the original clause before using a specific template.
export function reminderTemplate(task) {
  const actions=conversationActions(task);
  if (actions.length!==1) return "";
  if (actions[0]==="drawings" && /\bcustomer\b.*\bsign(?:ed)?[ -]off\b/i.test(task)) return "drawingSignoff";
  return actions[0];
}

// Only a distinct, directly addressed clause can authorize an automatic split.
// A list of names or a trailing mention requires the coordinator's decision.
function splitRequest(text) {
  const tags=[...text.matchAll(tag)];
  const parts=new Map();
  if (tags.length<=1 || indirect.test(text) || negative.test(text.replace(tag," "))) return parts;
  for (const [i,m] of tags.entries()) {
    const recipient=m[1].toLowerCase();
    const before=text.slice(0,m.index);
    const part=text.slice(m.index,tags[i+1]?.index);
    if (parts.has(recipient) || (i ? !/[.!?;\n]\s*$/u.test(before) : !/^\s*(?:(?:hi|hello|hey|привет)[ ,]+)?$/iu.test(before)) ||
        !asks.test(part.slice(m[0].length))) return new Map();
    parts.set(recipient,clean(part));
  }
  return parts;
}

function ownerOf(topic,parts) {
  const quote=clean(topic.requestQuote || topic.anchor?.quote || "");
  if (!quote) return null;
  const hits=[...parts].filter(([,clause])=>clause.includes(quote));
  return hits.length===1 ? hits[0][0] : null;
}

function inspectReply(task,reply,source,now) {
  const created=Date.parse(reply.createdAt);
  const actions=conversationActions(task);
  if (!reply.text || reply.own || created<=requestTime(source) || requestTime(reply)>now ||
      mentions(reply.text).some(email=>email!==source.author) ||
      conversationActions(reply.text).some(a=>!actions.includes(a))) return {status:"review"};
  if (completedTaskReply(task,reply.text)) return {status:"completed"};
  const promise=promiseFromReply(reply);
  return promise ? {status:"promised",promiseDay:promise.day} : {status:"review"};
}

export function weeklyAssignments({source,group,reviewed,comments,preference,now,assignedOwners={}}) {
  const all=unique(mentions(source.text));
  const multi=all.length>1;
  const open=group.filter(topic=>topic.status==="open");
  const replies=comments.filter(c=>c.thread===source.thread && c.id!==source.id && !(c.own && c.reminder) &&
    requestTime(c)>=Date.parse(source.createdAt));
  const scope=hash([source,replies,group.map(x=>[x.decisionVersion||0,x.status,x.recipients,x.requestQuote])]);
  const parts=splitRequest(source.text);
  const nominated=unique(open.flatMap(topic=>topic.recipients)).filter(r=>all.includes(r));
  const owners=new Map(group.map(topic=>[topic,ownerOf(topic,parts)]));
  const separated=multi && parts.size===all.length && group.length===all.length &&
    new Set(owners.values()).size===all.length && group.every(topic=>{
      const person=owners.get(topic);
      return person && (topic.status!=="open" || (topic.recipients.length===1 && topic.recipients[0]===person));
    });
  let warning="";
  if (!all.length || all.includes(source.author) ||
      group.some(x=>x.original!==source.text || x.discussionId!==source.thread || x.ambiguous) ||
      open.some(x=>!x.recipients.length || x.recipients.some(r=>!all.includes(r))) ||
      (!multi && open.some(x=>!x.autoAddressed))) {
    warning=t("Нужен однозначный @адрес исполнителя в исходной просьбе.","An explicit, unambiguous @mention is required in the original request.");
  }
  if (replies.some(c=>!all.includes(c.author) || c.own)) warning=checkReply();
  const external=new Set(group.flatMap(topic=>topic.evidence.map(e=>e.id)));
  if (comments.some(c=>c.thread!==source.thread && external.has(c.id) && all.includes(c.author) &&
      Date.parse(c.createdAt)>requestTime(source) && promiseFromReply(c)))
    warning=t("Обещание найдено в другом обсуждении. Уточни, к какой задаче оно относится.",
      "A commitment appears in another thread. Check which task it covers.");
  const assignments=all.map(recipient=>{
    const task=parts.get(recipient) || source.text;
    const own=replies.filter(c=>c.author===recipient);
    const topics=multi ? group.filter(x=>separated ? owners.get(x)===recipient : x.recipients.includes(recipient)) : group;
    const assignment={recipient,task:clean(task.replace(tag," ")).replace(/^[,–—: -]*/,""),status:"open"};
    if (own.length) {
      const last=own.at(-1);
      const outcomes=own.map(reply=>inspectReply(task,reply,source,now));
      Object.assign(assignment,outcomes.at(-1),{evidence:clean(last.text).slice(0,250)});
      const conflict=outcomes.slice(0,-1).some((item,i)=>item.status!=="promised" || !item.promiseDay ||
        requestTime(own[i])>=Date.parse(own[i+1].createdAt));
      // A promise by the sole named assignee is useful even with observers.
      // The recipient list still requires explicit confirmation below.
      const addressedPromise=assignment.status==="promised" && group.length===1 && nominated.length===1;
      if (conflict || (multi && !separated && !addressedPromise) || topics.length!==1 || topics[0].ambiguous ||
          (assignment.status==="promised" && (topics[0].status!=="open" || !nominated.includes(recipient)))) {
        assignment.status="review";
      }
      if (assignment.status==="promised" && !assignment.promiseDay)
        warning=t("Исполнитель обещал ответить, но срок неоднозначен. Уточни дату в обсуждении.","The assignee made a commitment without a clear deadline. Check the date in the conversation.");
      if (assignment.status==="review") warning=checkReply();
    }
    if (topics.some(topic=>topic.status!=="open") && assignment.status!=="completed") {
      if (separated && topics.every(topic=>topic.status==="resolved" && topic.answer)) assignment.status="completed";
      else {assignment.status="review";warning=checkReply();}
    }
    return assignment;
  });
  // Never restart an uncertain/resolved question just because an old promise
  // was found. A new completion, correction or external reply takes precedence.
  if (!separated && group.some(x=>x.status!=="open")) warning=checkReply();
  if (reviewed.some((topic,i)=>topic.status!==group[i].status && !(multi && topic.reviewSource==="assignment") &&
      !assignments.some(a=>group[i].recipients.includes(a.recipient) &&
        (a.status==="completed" || (a.status==="promised" && topic.status==="uncertain" && topic.evidence.some(e=>
          replies.some(c=>c.author===a.recipient && c.id===e.id))))))) warning=checkReply();

  const remaining=assignments.filter(a=>a.status!=="completed").map(a=>a.recipient);
  const suggestedRecipients=multi && !separated && negative.test(source.text.replace(tag," "))
    ? [] : nominated.filter(r=>remaining.includes(r));
  const decision=preference?.audience;
  const confirmedRecipients=decision?.scope===scope && decision.recipients?.length &&
    decision.recipients.every(r=>remaining.includes(r)) ? decision.recipients : null;
  const targets=confirmedRecipients || suggestedRecipients;
  for (const a of assignments.filter(a=>targets.includes(a.recipient))) {
    const conflict=conversationActions(a.task).some(action=>{
      const owner=assignedOwners[action]?.owner?.trim().toLowerCase();
      return owner && owner!==a.recipient;
    });
    if (conflict) {
      a.status="review";
      warning=t("Адресат отличается от исполнителя в плане ECN. Проверь назначение.",
        "The recipient differs from the owner in the ECN plan. Review the assignment.");
    }
  }
  let selection={};
  if (multi && remaining.length && (!warning || confirmedRecipients) && (!separated || decision)) {
    selection={recipientOptions:remaining,suggestedRecipients,confirmedRecipients};
    if (!confirmedRecipients) warning=checkNames();
    for (const assignment of assignments) {
      if (!targets.includes(assignment.recipient) && remaining.includes(assignment.recipient) &&
          (assignment.status==="open" || confirmedRecipients))
        assignment.status=confirmedRecipients ? "cc" : "review";
    }
  }
  const finished=assignments.length>0 && !warning && remaining.length===0;
  return {assignments,scope,selection,targets,warning,finished};
}
