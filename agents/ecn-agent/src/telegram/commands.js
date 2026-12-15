import { t } from "../i18n.js";
import { APPROVALS } from "../smartsheet.js";

const weekdays=[
  /воскресень|sunday/i,/понедельник|monday/i,/вторник|tuesday/i,/сред[уыа]|wednesday/i,
  /четверг|thursday/i,/пятниц|friday/i,/суббот|saturday/i,
];
const dayWords=new Map(Object.entries({один:1,одного:1,два:2,две:2,три:3,четыре:4,пять:5,семь:7,one:1,two:2,three:3,four:4,five:5,seven:7}));

function receivedReply(text) {
  const stated=/(?:^|[,.;—]\s*)(?:(?:я\s+)?(?:уже\s+)?получил[аи]?\s+ответ|ответ\s+(?:уже\s+)?(?:получен|приш[её]л)|(?:i\s+)?(?:already\s+)?(?:got|received)\s+(?:a|the)\s+(?:reply|response|answer)|(?:reply|response|answer)\s+received)(?:\s|$|[,.!])/iu;
  if (!stated.test(text)) return null;
  const channel=[["teams",/teams|тимс/],["email",/почт|e-?mail/],["phone",/телефон|звонк|phone|call/],["meeting",/встреч|meeting/]].find(([,rx])=>rx.test(text))?.[0];
  return channel ? {channel} : {};
}

export function parseCommand(raw) {
  const input=String(raw || "").trim().slice(0,4096);
  const draft=/^(?:подготовь комментарий|черновик комментария|draft (?:a )?comment)(?:\s|:|$)/i.test(input);
  const colon=draft ? input.indexOf(":") : -1;
  const text=colon<0 ? input : input.slice(0,colon);
  const match=text.match(/(?:^|\s)#(\d+)(?![\d-])/);
  const numbers=[...text.matchAll(/\b\d{8}-\d{2,}\b/g)].map(m=>m[0]);
  const refs=[...new Set([...text.matchAll(/(?:^|\s)#(\d+)(?![\d-])/g)].map(m=>m[1]))];
  if(refs.length>1 || new Set(numbers).size>1 || (refs.length && numbers.length))return {op:"clarify"};
  const ref=match ? {alias:match[1]} : numbers.length ? {number:numbers[0]} : {};
  const body=text.replace(/(?:^|\s)#\d+|\b\d{8}-\d{2,}\b/g," ").trim().toLowerCase();
  if(draft)return {op:"draft",...(colon<0 ? {} : {text:input.slice(colon+1).trim()}),...ref};
  if(/^\/(?:start|help)(?:\s|$)|^помощь$|^help$/i.test(body))return {op:"help"};
  if(/отмени\S* напомин|не напоминай|скрыть|dismiss|stop remind/.test(body))return {op:"dismiss",...ref};
  const received=receivedReply(body);
  if(/(?:не отправляй|отклон|reject|don.t send|do not send)/.test(body)){
    return {op:"cancelPrompt",...(/комментар|comment/.test(body) ? {type:"comment.send"} : {}),...(received ? {received:true,...received} : {}),...ref};
  }
  if(received)return {op:"answerReceived",...received,...ref};
  if(/(?:подготов|состав|prepare|draft).*(?:follow.?up|фоллоу|напоминание для)/.test(body))return {op:"followupDraft",...ref};
  if(/напомн|отлож|remind|snooze/.test(body)) {
    const weekday=weekdays.findIndex(rx=>rx.test(body));
    const days=body.match(/(\d+|[\p{L}]+)\s+(?:день|дня|дней|days?)(?:\s|$|[.!?])/u);
    let after=days ? Number(days[1]) || dayWords.get(days[1]) : undefined;
    if(/послезавтра|day after tomorrow/.test(body))after=2;
    else if(/завтра|tomorrow/.test(body))after=1;
    else if(/через неделю|in a week|next week/.test(body))after=7;
    if(weekday>=0)return {op:"snooze",weekday,...ref};
    if(Number.isInteger(after) && after>=1 && after<=365)return {op:"snooze",days:after,...ref};
    return {op:"when",...ref};
  }
  if(/follow.?up|ожида\S*\s+ответ|жд[её]\S*\s+ответ|waiting\s+(?:for\s+)?(?:an?\s+)?(?:answer|response|reply)/.test(body)){
    return {op:"followups",...(/недел|week|(?:7|сем[ьи]|seven)\s+(?:дн|day)/.test(body) ? {filter:"followups-week"} : {}),...ref};
  }
  if(/источник|основани|почему|sources?|why/.test(body))return {op:"sources",...ref};
  const only=body.match(/(?:только|only)\s+([^.!?;\n]+)/)?.[1].trim();
  if(only){
    const department=APPROVALS.findIndex(([name])=>name.toLowerCase()===only);
    if(department>=0)return {op:"editApproval",only:department,...ref};
    if(APPROVALS.some(([name])=>only.includes(name.toLowerCase())))return {op:"editApproval",...ref};
  }
  if(/редакт|измени|замени|убери|edit\b|replace\b|change (?:the )?approver/.test(body))return {op:"edit",...ref};
  if(/подтверд|approve\b|confirm\b|согласован|согласующ|получател|approval/.test(body))return {op:"actions",...ref};
  if(/сегодн|today|мое\S* решени|моего решения|my attention|my decision/.test(body))return {op:"list",filter:"today"};
  if(/^\/?(?:tasks|list|queue)\b|очеред|список|покажи (?:все )?задач/.test(body))return {op:"list"};
  if(/подроб|детал|осталось|разбор|details?|remaining|left to do|what.s left|review\b/.test(body) || (Object.keys(ref).length && !body.replace(/^ecn/i,"").trim()))return {op:"details",...ref};
  return {op:"help"};
}

export function decodeUpdate(update,settings) {
  const cb=update.callback_query, msg=cb?.message || update.message, from=cb?.from || msg?.from;
  if(!from || from.is_bot || !Number.isSafeInteger(from.id) || !Number.isSafeInteger(msg?.chat?.id))return null;
  const peer=String(from.id)+":"+String(msg.chat.id);
  if(!settings.pairs.includes(peer))return null;
  if(cb) {
    if(String(msg.from?.id)!==settings.botId || !msg.from?.is_bot || !Number.isSafeInteger(msg.message_id) ||
      !/^[\w-]{22}$/.test(cb.data || "") || typeof cb.id!=="string")return null;
    return {peer,ack:cb.id,request:{button:cb.data,messageId:msg.message_id}};
  }
  if(typeof msg.text!=="string")return null;
  const reply=msg.reply_to_message;
  const sentAt=Number.isSafeInteger(msg.date) && msg.date>0 ? msg.date*1000 : null;
  return {peer,request:{intent:parseCommand(msg.text),sentAt,replyTo:reply && String(reply.from?.id)===settings.botId ? reply.message_id : null}};
}

function localParts(at,zone) {
  return Object.fromEntries(new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",
    hour:"2-digit",minute:"2-digit",second:"2-digit",hourCycle:"h23"}).formatToParts(at).filter(p=>p.type!=="literal").map(p=>[p.type,Number(p.value)]));
}
export function localDate(at,zone) {
  const p=localParts(at,zone);
  return [p.year,String(p.month).padStart(2,"0"),String(p.day).padStart(2,"0")].join("-");
}
export function reminderTime(at,{days,weekday},zone) {
  const p=localParts(at,zone);
  const midnight=Date.UTC(p.year,p.month-1,p.day);
  const count=Number.isInteger(weekday) ? (weekday-new Date(midnight).getUTCDay()+7)%7 || 7 : days;
  if(!Number.isInteger(count) || count<1 || count>365)throw new Error(t("Некорректный интервал напоминания.","Invalid reminder interval"));
  const wall=midnight+count*86400000+9*3600000;
  let instant=wall;
  // Resolve 09:00 in the work timezone across both daylight-saving transitions.
  for(let i=0;i<3;i++){
    const l=localParts(instant,zone);
    const delta=wall-Date.UTC(l.year,l.month-1,l.day,l.hour,l.minute,l.second);
    instant+=delta;
    if(!delta)break;
  }
  return instant;
}
