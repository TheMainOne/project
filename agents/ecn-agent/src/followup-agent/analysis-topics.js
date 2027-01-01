import { completedTaskReply, conversationActions } from "../communication/conversations.js";
import { weeklyMessage } from "../communication/notification-history.js";
import { promiseFromReply } from "../communication/promise.js";

// Treat discussion content as evidence only. A name or a bare email is a clue for
// the operator, never permission to turn it into an @mention.
const address = /@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi;
const recipient = /^(?:hi|hello|hey|dear|привет|здравствуйте|добрый день)?[\s,:!-]*@([\w.%+-]+@[\w.-]+\.[a-z]{2,})(?=[\s,!:;]|$)/iu;
const request = /\b(?:please|kindly|(?:can|could|would|will) you|need you to)\b|пожалуйста|прошу|просьба|можете/iu;
const verb = /\b(?:check|confirm|provide|update|review|send|share|verify|release|advise|revise|create|perform|upload|attach|notify|run|extend|archive|complete)\b|проверь|обнови|проверить|подтверд|проверим|пришли|пришлите|направьте|отправьте|уточни|согласуйте/iu;
const ignored = /\b(?:fyi|for your information|ignore|disregard|no need|not (?:required|needed)|do not|don['’]t|no longer|cancel(?:led|ed)?|never mind|please note|please be advised)\b|не нужно|не надо|отменяю|для информации/iu;
const unsafe = /\b(?:if|unless|whether|or|except|before|after|until|cc|bcc|copied|delegate|forward|ask|tell|approve|approval|escalate|customer email|hold|not|only|instead|obsolete|wait|stop|reassign\w*|supersed\w*|cancel\w*|close|reopen|replaced?)\b|если|в копии|перешли|отмен|приостанов|изменил|замен|устарел|не (?:прове|подтв|отправ|обнов)/iu;
const quoted = /(?:^|\n)\s*(?:>|from:|от:|on .+ wrote:)|-{2,}\s*(?:original message|forwarded message)/i;
const ping = /\b(?:follow(?:ing)?[ -]?up|reminder|checking (?:in|back)|any (?:news|updates?|progress|status)|share (?:an update|the status) on|(?:my|the) request above)\b|напомина|есть новости/iu;
const imperative = /^(?:check|confirm|provide|update|review|send|share|verify|release|advise|revise|upload|attach)\b|^(?:проверь|подтверд|пришли|обнови)/iu;
const inventory = /\b(?:inventory|stock|on[- ]hand)\b|остат[ко]/iu;
const directed = /^(?:(?:please|kindly|(?:can|could|would|will) you|need you to|is|are|has|have|when|what|any|did)\b|пожалуйста|прошу|просьба|можете|когда|есть ли)/iu;
const clean = value => value.toLowerCase().replace(/\s+/gu," ").trim();
const content = text => clean(text.replace(address," ")).replace(/^(?:(?:hi|hello|hey|dear|привет|здравствуйте|добрый день)[\s,:!-]+)?[\s,:!-]*/u,"");

export function topicsIn(text) {
  const result=conversationActions(text);
  if (inventory.test(content(text))) result.push("stock");
  if (result.includes("drawings") && /\bcustomer\b.*\bsign(?:ed)?[ -]?off\b/i.test(text))
    result[result.indexOf("drawings")]="drawingSignoff";
  return result;
}

export function draftFor(email,topic) {
  if (!email) return "";
  if (topic==="stock") return "@"+email+" Could you please share an update on the remaining inventory?";
  if (topic==="other") return "@"+email+" Could you please share an update on the request above?";
  return weeklyMessage([email],[topic]);
}

// The requested due date is a floor, not evidence of a reply. A missing
// or ambiguous date must not silently default to seven days.
export function requestedDay(source) {
  const timing=/(?:\b(?:by|before|until|due(?: on)?)|(?:^|\s)(?:до|к))\s+(.+)$/iu.exec(source.line);
  if (!timing) return undefined;
  return promiseFromReply({...source,text:"I will check by "+timing[1].replace(/\?$/,"")})?.day || null;
}

export function describe(text) {
  const line=content(text);
  const addresses=[...text.matchAll(address)].map(m=>m[0].replace(/^@/,"").toLowerCase());
  const direct=recipient.exec(text)?.[1]?.toLowerCase();
  const target=addresses.length===1 && direct===addresses[0] && text.split("@").length===3 ? direct : "";
  const topics=topicsIn(text);
  const question=topics.length && line.includes("?") && /\b(?:has|have|is|are|did|when|what|any)\b|когда|есть ли/iu.test(line);
  const asks=Boolean(!ignored.test(line) && !quoted.test(text) &&
    (verb.test(line) && (request.test(line) || (addresses.length && imperative.test(line))) || question));
  const reminder=ping.test(line) || !!(target && topics.length===1 && clean(draftFor(target,topics[0]))===clean(text));
  const compound=topics.length===1 && /\band\b|&| и |[;\n]/iu.test(line);
  return {line,target,addresses,topics,asks,reminder,
    unclearRequest:compound || (!directed.test(line) && !imperative.test(line)),
    unsafe:unsafe.test(line) || quoted.test(text) || /https?:|[\u200b-\u200f\u202a-\u202e\u2066-\u2069]/iu.test(text)};
}

// A promise has its own clock, and never counts as a completion. A reply
// covering several deliverables must bind each clause to exactly one of them.
export function readReply(source,message,owners) {
  if (message.addresses.some(email=>!owners.has(email)) || quoted.test(message.text)) return null;
  const all=source.topics;
  const multi=all.length>1;
  const clauses=multi ? message.text.split(/\s*(?:[;!\n]|\.(?=\s)|,\s*(?=(?:i|we)\b))\s*/iu).filter(Boolean) : [message.text];
  const result=new Map();
  for (const text of clauses) {
    const [topic,...extra]=topicsIn(text);
    const key=topic || (!multi && all[0]);
    if (!key || extra.length || !all.includes(key) || result.has(key)) return null;
    const commitment=promiseFromReply({...message,text});
    if (commitment?.day) result.set(key,commitment.day);
    else {
      const parts=multi ? source.line.split(/\s*(?:\band\b|[;,\n]|\.\s+| и )\s*/iu).filter(part=>topicsIn(part).includes(key)) : [source.line];
      if (parts.length!==1 || topicsIn(parts[0]).length!==1 || !completedTaskReply(parts[0],text)) return null;
      result.set(key,"completed");
    }
  }
  return result.size ? result : null;
}
