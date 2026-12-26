import { commentEntries } from "../comments.js";
import { archiveDay } from "../archive/reader.js";

// A combined checkbox does not say which department reviewed the ECN.
const reviewers = new Map([
  ["purchasing","purchasing"],["planning","planning"],["purchasing/planning","purchasingPlanning"],["pricing","pricing"],
]);
export const actions=Object.freeze([...reviewers.values(),"customerNotification","drawings","costRoll","packagingSpec","sap"]);
const updates=/^comments?\s*\/\s*updates?$/i;
const datePrefix=/^\s*(?:(\d{4}-\d{2}-\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))\b\s*[-–—:]?\s*/;
function timestamp(value) {
  if (typeof value!=="string" || !archiveDay(value.slice(0,10))) return "";
  if (value.length===10) return value;
  const time=Date.parse(value);
  return Number.isFinite(time) ? new Date(time).toISOString() : "";
}

function fieldEvent(title,value,at,emit) {
  const name=title.trim().replace(/\s+/g," ");
  const review=/^(purchasing\s*\/\s*planning|planning\s*\/\s*purchasing|purchasing|planning|pricing) has reviewed$/i.exec(name);
  const result=String(value).trim();
  if (review && /^(true|reviewed)$/i.test(result))
    emit(review[1].includes("/") ? "purchasingPlanning" : reviewers.get(review[1].toLowerCase()),"completed","field",at,name);
  if (!/^(approved|submitted|declined|pending)$/i.test(result)) return;
  const quote=name+" · "+result;
  // Signing off the proposed notification does not establish delivery.
  if (/ - customer notification approval$/i.test(name)) emit("customerNotification","unclear","field",at,quote);
  // One department's approval shows a request, not completion by all departments.
  if (/ - packaging spec approvals?$/i.test(name))
    emit("packagingSpec",/^(approved|submitted)$/i.test(result)?"requested":"pending","field",at,quote);
}

function clean(text) {
  return text.normalize("NFKC")
    .replace(/https?:\/\/\S+|@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b|@[\p{L}\d_.-]+/giu," ")
    .replace(/\s+/g," ").trim();
}
function normalized(text) {
  return text.toLowerCase().replaceAll("ё","е").replaceAll("’","'").replace(/n't\b/g," not")
    .replace(/(?:отдел\p{L}* )?закуп\p{L}*/gu,"purchasing")
    .replace(/(?:отдел\p{L}* )?планировани\p{L}*/gu,"planning")
    .replace(/(?:отдел\p{L}* )?ценообразовани\p{L}*/gu,"pricing")
    .replace(/провер(?:к\p{L}*|ить)|рассмотрени\p{L}*/gu,"review")
    .replace(/проверил\p{L}*|проверен\p{L}*/gu,"reviewed")
    // Only a review label aliases Purchase to Purchasing. Purchase orders,
    // prices and instructions to review a purchase are not department names.
    .replace(/\bpurchase(?= reviews?\b|\s*(?:\/|&|and |or )\s*planning (?:for )?reviews?\b)/g,"purchasing")
    .replace(/\b(?:planning(?: review)?\s*(?:\/| (?:and\/)?or )\s*purchasing|purchasing(?: review)?\s*(?:\/| (?:and\/)?or )\s*planning)\b/g,"joint")
    .replace(/\b(?:planning purchasing|purchasing planning) (?=reviews?\b)/g,"joint ")
    .replace(/[,:–—-]+/g," ").replace(/\s+/g," ").trim();
}

// Keep shared predicates ("Sent to Planning and Purchasing for review") but
// separate independent clauses so one department cannot close another's work.
function sharesVerb(left,right) {
  const before=normalized(left),after=normalized(right);
  if (/^(?:if|unless|если)\s/u.test(before) && /\b(?:purchasing|planning|joint)\b/.test(after)) return true;
  if (/\bpurchase$/.test(before) && /^planning (?:for )?reviews?\b/.test(after)) return true;
  if (/\b(?:planning|purchasing|pricing)$/.test(before) &&
    /^(?:planning|purchasing|pricing|please|review|kindly)\b/.test(after)) return true;
  if (/^(?:both )?(?:planning|purchasing) reviews?$/.test(before) &&
    /^(?:planning|purchasing) reviews? (?:are |were )?(?:required|needed|completed|pending|not required)\b/.test(after)) return true;
  if (/\b(?:send|sent|forwarded|submitted|request|need|require)\b.*\breviews?$/.test(before) &&
    /^(?:(?:to .{1,50} )?for )?(?:planning|purchasing|pricing) reviews?[.!?]?$/.test(after)) return true;
  return /^(?:approved|updated|completed|archived)\b/.test(after);
}
function* clauses(text) {
  for (const part of text.split(/(?<=[.!?])\s+|;|\s+(?:but|however|whereas|но|однако)\s+/i)) {
    const chunks=part.split(/(,\s*|\s+(?:and|&|и)\s+)/i);
    let line=chunks[0].trim();
    for (let i=2;i<chunks.length;i+=2) {
      const chunk=chunks[i].trim();
      if (!chunk) continue;
      if (line && !sharesVerb(line,chunk)) {
        yield line;
        line="";
      }
      // Preserve the source punctuation in the evidence snippet.
      line=line ? line+chunks[i-1]+chunk : chunk;
    }
    if (line) yield line;
  }
}

const subjects=[
  ["customerNotification",/\b(?:customer (?:notifications?|notices?|letters?)|customers? (?:has |have |was |were |had )?(?:not )?(?:yet )?(?:been )?notified|notif(?:y|ied) (?:the )?customers?|(?:notice|notification|letter)\b.{0,35}\bto (?:the )?customers?)\b|уведом\p{L}* (?:для )?(?:клиент|заказчик)|(?:клиент|заказчик)\p{L}* (?:не )?уведом/u],
  ["drawings",/\b(?:drawings?|prints?)\b|чертеж\p{L}*/u],
  ["costRoll",/\bcost ?roll(?: up|s|ed|ing)?\b|пересчет себестоимости/u],
  ["packagingSpec",/\bpackaging spec(?:ification)?s?\b|спецификаци\p{L}* (?:на )?упаковк/u],
  ["sap",/\bsap\b/],
];

function* signals(text) {
  // Planning as a verb, BOM planning parameters and purchasing info records
  // aren't departmental reviews. Pricing pre-approval is a separate stage.
  const both=/\b(?:send|sent|forwarded|submitted) (?:for|to) both (?:planning and purchasing|purchasing and planning)[.!?]?$/.test(text);
  if (both || /\breview(?:s|ed|ing)?\b/.test(text)) {
    const words=text.replace(/\b(?:am|are|is|was|were|been|i'm|we're) planning\b/g,"")
      .replace(/\b(?:planning|purchasing|pricing) (?:info|information|parameter\w*|data|group|view|field|type|record|strategy|calendar|procedure|conditions?)\b/g,"")
      .split(/[^a-z]+/);
    for (const [key,action] of reviewers) if (words.includes(key==="purchasing/planning" ? "joint" : key)) yield action;
  }
  for (const [action,pattern] of subjects) {
    if (!pattern.test(text)) continue;
    if (action==="sap" && !/\b(?:updat\w*|maintain\w*|extend\w*|extension|creat\w*|change\w*|enter\w*|delet\w*)\b|обнов|созда|измен|внес|расшир/u.test(text)) continue;
    if (action==="packagingSpec" && !/\b(?:approv\w*|review\w*|sign off)\b|согласован|утвер/u.test(text)) continue;
    if (action==="drawings" && /\b(?:attached|per|using|see|from|based on) (?:the )?(?:attached )?(?:drawings?|prints?)\b/.test(text) &&
        !/\b(?:received|approved|waiting|awaiting|review|revise|update)\b.{0,20}\b(?:attached )?(?:drawings?|prints?)\b/.test(text)) continue;
    if (action==="drawings" && /\breview of (?:the )?(?:updated |revised )?(?:drawings?|prints?)\b/.test(text)) continue;
    yield action;
  }
}

const request=/\b(?:sent|forwarded|assign(?:ed)?|submit(?:ted)?|request(?:ed|ing)?|asking|ask(?:ed)?|required|needs?|needed|requires?|please|kindly|reminder|send|to have|to provide|to update|to be|to notify|to perform|to review|must|should|will)\b|направ|отправ|требу|нуж|необходим|надо|просьба|прошу|пожалуйста|запро(?:с|ш)/u;
const future=/\b(?:to be|to have|to get|will|please|kindly|must|should|needs?|requires?|can you|could you|would you|requested)\b|требу|нуж|необходим|просьба|прошу|пожалуйста|будет/u;
const done=/\b(?:done|completed?|finished|performed|closed)\b|выполнен|завершен|закрыт|сделан/u;
function completed(action,text) {
  if (future.test(text)) return false;
  switch (action) {
    case "customerNotification":
      return /\bnotified\b|\b(?:notification|letter|notice)s?\b.{0,30}\b(?:sent|issued|delivered|mailed)\b|\b(?:sent|emailed|mailed|delivered) (?:the |a )?(?:customer )?(?:notifications?|letters?|notices?)\b|уведомлен(?:ы|а|о)?(?:$|[. !])|уведомили|уведомление .{0,25}отправлено/u.test(text) || done.test(text);
    case "drawings":
      return /\b(?:approved|updated|received|provided|revised|archived|released|created|completed|uploaded)\b(?! (?:drawings?|prints?)\b)|утвержден|получен|обновлен(?:ы|а|о)?(?:$|[. !])/u.test(text);
    case "packagingSpec": return /\bapproved\b|утвержден/u.test(text) || done.test(text);
    case "costRoll": return /\b(?:ran|executed|processed)\b/.test(text) || done.test(text);
    case "sap": return /\b(?:updated|maintained|extended|created|changed|entered|deleted)\b|обновлен|внесен|расширен|изменен/u.test(text);
    default: return /\breviewed\b/.test(text) || done.test(text);
  }
}

function stateFor(action,text) {
  if (action==="customerNotification" && /\b(?:approv\w*|review\w*|draft\w*)\b|согласован|утвер/u.test(text)) return "unclear";
  if (/\b(?:if|unless|whether|maybe|might|possibly|do we|is it|confirm (?:that|the)|should we)\b|если|нужно ли|требуется ли/u.test(text) ||
      (text.includes("?") && !/\b(?:could|can|would) you (?:please |kindly )?(?:review|provide|send|update|notify|perform)\b/.test(text))) return "unclear";
  if (/\b(?:not (?:needed|required|necessary|applicable)|no longer (?:need\w*|requir\w*)|no need|do(?:es)? not (?:require|need|send|notify)|skip|waived|cancelled|canceled|n\/a)\b|не (?:нуж|надо|требу|отправля|направля)|отменен/u.test(text) ||
      /\bno (?:(?:planning|joint|purchasing|pricing) reviews?|customer notification|cost roll|packaging spec)\b(?: (?:needed|required|necessary))?(?:[.!]|$)/.test(text)) return "notRequired";
  // A negated result is not a waiver. "Not reviewed" still needs checking.
  const status=text.replace(/\bno (?:issues|concerns|objections|questions)\b/g,"");
  if (/\b(?:no|not|never|pending|await\w*|waiting|missing|outstanding|blocked|declined|rejected|on hold|in progress|still need|to be sent)\b|ожида|жду|ждем|в работе|(?:^| )не /u.test(status)) return "pending";
  if (completed(action,text)) return "completed";
  if (action==="drawings" && !/\b(?:provide|request\w*|revis\w*|send|need\w*|update\w*|attach|create|approval|review\w*|to have|require\w*)\b|предостав|запро|обнов|нуж|присл|требу/u.test(text)) return;
  if (request.test(text) || /^(?:notify|update|create|extend|perform|run|review)\b|^(?:обновить|уведомить|проверить)/u.test(text)) return "requested";
  if (action!=="drawings" && action!=="sap") return "unclear";
}

export function extractActions(row) {
  const events=[], seen=new Set();
  function emit(action,state,source,at,quote) {
    if (!state || (source==="description" && !["requested","notRequired"].includes(state))) return;
    quote=clean(quote).slice(0,200);
    const key=JSON.stringify([action,state,source,at,quote.toLowerCase()]);
    if (seen.has(key)) return;
    seen.add(key);
    events.push({action,state,source,at,quote});
  }
  const number=row.number || row.ecnNumber;
  function read(value,source,at="") {
    for (const line of String(value ?? "").split(/\r?\n/)) {
      if (/^\s*(?:>|from:|от:|-{2,}\s*(?:original message|forwarded message))/i.test(line)) break;
      const date=datePrefix.exec(line);
      if (source==="note" && date) {
        const [,iso,m,d,y]=date;
        at=archiveDay(iso || [y.padStart(4,"20"),m.padStart(2,"0"),d.padStart(2,"0")].join("-"));
      } else if (source==="note" && /^\s*\d{1,2}\/\d{1,2}\b/.test(line)) at="";
      const statement=clean(line.slice(date?.[0].length || 0));
      if (number && (statement.match(/\b\d{8}-\d{2,}\b/g) || []).some(n=>n!==number)) continue;
      for (const quote of clauses(statement)) {
        const text=normalized(quote);
        for (const action of signals(text)) {
          if ((reviewers.has(action) || action==="purchasingPlanning") && /\b(?:previous|prior|other|another|last) ecn\b/.test(text)) continue;
          emit(action,stateFor(action,text),source,at,quote);
        }
      }
    }
  }
  read(row.description,"description",timestamp(row.createdAt));
  for (const note of row.notes || []) read(note,"note");
  for (const comment of commentEntries(row)) read(comment.text,"discussion",timestamp(comment.createdAt));
  for (const {title="",value} of row.fields || []) {
    if (updates.test(title.trim())) read(value,"note");
    else fieldEvent(title,value,"",emit);
  }
  for (const {stage,department,decision,date} of row.decisions || []) {
    const title=stage==="Implementation Review" ? department+" has Reviewed" :
      stage==="Packaging Spec" ? department+" - Packaging Spec Approvals" :
      stage==="Customer Notification" ? department+" - Customer Notification Approval" : null;
    if (title) fieldEvent(title,decision,timestamp(date),emit);
  }
  return events.sort((a,b)=>a.at===b.at ? 0 : (a.at || "~")<(b.at || "~") ? -1 : 1);
}
