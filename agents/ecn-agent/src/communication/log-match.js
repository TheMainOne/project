import {t} from "../i18n.js";
import {conversationActions} from "./conversations.js";

// These signals can explain a suggested link. They never prove a delivery,
// identify a new recipient or authorize a write to the sheet.
const topics={
  purchasing:["проверка Purchasing","Purchasing review"],
  planning:["проверка Planning","Planning review"],
  pricing:["проверка цен","pricing review"],
  customerNotification:["уведомление клиента","customer notification"],
  drawings:["чертежи","drawings"],
  sap:["изменение в SAP","SAP change"],
  costRoll:["пересчёт себестоимости","cost roll"],
  packagingSpec:["спецификация упаковки","packaging specification"],
  bom:["состав BOM","bill of materials"],
  inspection:["входной контроль","incoming inspection"],
};
const phases=[
  ["sign",/\b(?:sign(?:ed|ature)?s?|sign[- ]?off|approv(?:e|als?))\b|подпис|подпись|согласов/u],
  ["change",/\b(?:revise|update|change|modify|amend|correct)\b|обнов|измен|исправ/u],
  ["create",/\b(?:create|prepare|draft|generate|write)\b|подготов|созда/u],
  ["remove",/\b(?:remove|delete|discontinue)\b|убра|удал|снят/u],
  ["attach",/\b(?:attach|upload|post)\b|прикреп|прилож|загруз/u],
  ["send",/\b(?:notify|send|mail|distribute|release)\b|уведомить|отправить|разосла/u],
  ["review",/\b(?:review|verify|check|evaluate|impact)\b|проверк|проверить|проверь/u],
];
const unsuitable=/\b(?:not|never|no|don['’]t|stop|skip|hold|cancel\w*|declin\w*|reject\w*|closed?|resolv\w*|waiv\w*|completed?|done|approved|reviewed|updated|attached|already|instead|unless|ignore|fyi|withdrawn)\b|(?:^|\s)(?:не\s|нет(?:$|\s)|отмен|заверш|выполн|согласован|утвержден|отказ|отклон|приостанов)/u;
const signatures=words=>[...new Set(words)].sort().join("/");

function intent(body) {
  const line=body.toLowerCase().replaceAll("ё","е").replace(/\s+/gu," ").trim()
    .replace(/\b(?:procurement|purchase(?= (?:review|impact|check)))\b/g,"purchasing")
    .replace(/\b(?:pack|pkg|packaging) (?:specs?|specifications?)\b/g,"packaging spec")
    .replace(/\bw\.?o\.?s?\b/g,"work orders")
    .replace(/\bcsds?\b/g,"drawing");
  if (unsuitable.test(line)) return null;
  const actions=conversationActions(line);
  if (/\b(?:bom|bill of materials)\b/.test(line)) actions.push("bom");
  if (/\bincoming inspection\b|входн\p{L}* контрол/u.test(line)) actions.push("inspection");
  const topic=signatures(actions);
  // Similar words within a compound request cannot establish which part
  // corresponds to which assignee.
  if (!Object.hasOwn(topics,topic)) return null;
  const steps=phases.filter(([,pattern])=>pattern.test(line)).map(([key])=>key);
  if (!steps.length && ["purchasing","planning"].includes(topic) &&
    /\b(?:are there|do we have|any|confirm)\b.*\b(?:open|pending|outstanding)\b/.test(line)) steps.push("review");
  const phase=signatures(steps);
  if (!phase) return null;
  const refs=JSON.stringify([...new Set(line.match(/\b(?:rev(?:ision)?[ .-]*[a-z]\b|[a-z]*\d[\da-z]*(?:[./-][a-z\d]+)*)\b/g))].sort());
  return {topic,phase,refs};
}

// A name in a log is only a clue for the coordinator. Restrict it to a
// directed request and a single explicit @address from the discussion.
const nameParts=address=>address.split("@")[0].split(/[._-]/);
function directedName(body,email) {
  const [first,last]=nameParts(email);
  if (!/^[a-z]{3,}$/.test(first) || /^(?:admin|team|support|sales|planning|purchasing|quality|info)$/.test(first) ||
      body.includes("@")) return false;
  if (/\b(?:and|or|cc|copy|with|also|via)\b|[&;,\n]/i.test(body.trim())) return false;
  const match=/^(?:sent|forwarded|routed|assigned|submitted) to ([a-z]+)(?: ([a-z]+))? (?:for|to|regarding) /i.exec(body.trim().replace(/\s+/g," "));
  return match?.[1].toLowerCase()===first && (!match[2] || match[2].toLowerCase()===last);
}

export function logMatcher({original,recipients,sourceDay,email,value,evidence=[]}) {
  const clean=text=>text.replace(email," ");
  const request=sourceDay && intent(clean(original));
  // A repeated question can refer to an older entry. Only surface a model
  // citation when a substantial excerpt is present in both primary texts.
  const words=text=>clean(text).toLowerCase().replace(/\s+/gu," ").trim();
  const cited=evidence.filter(e=>/^U\d+\.\d+$/.test(e.id) && e.day && e.day<=sourceDay)
    .map(e=>({day:e.day,quote:words(e.quote)}))
    .filter(e=>e.quote.length>=24 && e.quote.split(" ").length>=5 && words(original).includes(e.quote));
  const [address]=recipients;
  const uniqueName=recipients.length===1 && ![...value.matchAll(email)].some(m=>{
    const other=m[1].toLowerCase();
    return other!==address && nameParts(other)[0]===nameParts(address)[0];
  });
  return ({body,days},byName)=>{
    if (!byName && !unsuitable.test(words(body)) && !unsuitable.test(words(original)) &&
        cited.some(e=>days.includes(e.day) && words(body).includes(e.quote))) return {sharedQuote:true};
    if (!request || !days.includes(sourceDay)) return null;
    if (byName && (!uniqueName || !directedName(body,address))) return null;
    const logged=intent(clean(body));
    if (!logged || logged.topic!==request.topic || logged.phase!==request.phase || logged.refs!==request.refs) return null;
    return {byName,topic:request.topic};
  };
}

export function logReason({byName,topic,sharedQuote}) {
  if (sharedQuote) return t("В разборе ИИ есть цитата из этой записи. Адресат и формулировка совпадают. Проверь даты перед привязкой.",
    "The AI analysis cites this entry. The recipient and request wording match. Check the dates before linking.");
  const label=t(...topics[topic]);
  return byName
    ? t("Совпадают имя, дата и задача («"+label+"»). В записи нет адреса. Проверь получателя перед привязкой.",
      "The name, date and task ("+label+") match. This entry has no email address. Check the recipient before linking.")
    : t("Совпадают адреса, дата и задача («"+label+"»). Проверь текст перед привязкой.",
      "The email addresses, date and task ("+label+") match. Review the text before linking.");
}
