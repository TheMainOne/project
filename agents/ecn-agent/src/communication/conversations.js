import { t } from "../i18n.js";

const address=/@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b/gi;
const email=value=>String(value || "").trim().toLowerCase();
const excerpt=text=>String(text || "").normalize("NFKC")
  .replace(/(?:https?:\/\/|www\.)\S+/gi," ").replace(address," ").replace(/@[\p{L}\d_.-]+/gu," ")
  .replace(/\s+/gu," ").trim().replace(/^[,:–—-]\s*/,"");
const normalize=text=>excerpt(text).toLowerCase().replaceAll("ё","е").replaceAll("’","'")
  .replace(/\bpurchase(?=\s+reviews?\b)/g,"purchasing");

// Topic hints are deliberately independent of outcome. "Pricing review" in a
// question, for example, does not establish that a review has taken place.
const subjects=[
  ["purchasing",/\bpurchasing\b(?! (?:info|group|data|record))|\b(?:purchase orders?|p\.?o\.?s?)\b|закуп\p{L}*|заказ\p{L}* (?:поставщик|на покупк)/u],
  ["planning",/\bplanning\b(?! (?:to|on|parameter|strategy|calendar))|\b(?:production|work|planned) orders?\b|планировани\p{L}*|производственн\p{L}* заказ/u],
  ["pricing",/\b(?:pricing|prices?)\b|ценообразовани\p{L}*|(?:^| )цен(?:ы|а|у|е|ам|ами)(?:$|[ ,.])/u],
  ["customerNotification",/\bcustomer (?:notification|letter|notice)|\b(?:notify|notified) (?:the )?customer|\bcustomer (?:was |has been )?notified|уведом\p{L}* (?:для )?(?:заказчик|клиент)|(?:заказчик|клиент)\p{L}* (?:не )?уведом/u],
  ["drawings",/\b(?:drawings?|prints?)\b|чертеж/u],
  ["sap",/\bsap\b/],
  ["costRoll",/\bcost[ -]?roll\b|пересчет себестоимости/u],
  ["packagingSpec",/\bpackaging spec(?:ification)?s?\b|спецификаци\p{L}* (?:на )?упаковк/u],
];
export function conversationActions(text) {
  const line=normalize(text).replace(/\b(?:am|are|is|was|were|i'm|we're) planning\b/g,"");
  const result=subjects.filter(([,pattern])=>pattern.test(line)).map(([action])=>action);
  if (/\b(?:planning\s*\/\s*purchasing|purchasing\s*\/\s*planning)\b/.test(line))
    return ["purchasingPlanning",...result.filter(a=>a!=="purchasing" && a!=="planning")];
  return result;
}

const direct=/\b(?:please|kindly|can you|could you|would you|will you|need you to|requesting|reminder)\b|^(?:review|check|update|notify|send|provide|confirm|run|perform|revise|create|archive)\b|пожалуйста|прошу|просьба|можете|проверь|подтверди|обнови|направьте|отправьте|уведомите|пришлите/u;
const dispatched=/^(?:(?:i|we) )?(?:sent|forwarded|assigned|submitted|emailed)\b.*\b(?:for|to)\b|^(?:отправ|направ)(?:ил[аи]?|лен[аоы]?) /u;
const task=/\b(?:review|check|update|notify|send|provide|confirm|run|perform|revise|create|archive|extend|upload|release|verify|advise|share|clarify|respond|reply|approve)\b|провер|подтверд|обнов|направ|отправ|уведом|пришл|соглас|предостав|уточн|ответ/u;
const approval=/\b(?:pre[- ]?approv\w*|approv(?:al|e)s?|(?:close|reopen) (?:this |the )?ecn)\b|предсоглас|на согласование|согласуй|согласовать|закрыть ecn/u;
const ambiguous=/\b(?:cc|bcc|copy|copied|if|unless|whether|ask|remind|forward|route|delegate|draft|send for|send to)\b|если|в копии|попроси|перешли|черновик/u;
const quoted=/(?:^|\n)\s*(?:>|from:|от:|on .+ wrote:)|-{2,}\s*(?:original message|forwarded message)/i;

function requestFor(comment,owners,ownEmail) {
  const {text,line,author}=comment;
  const sent=dispatched.test(line);
  if ((!sent && !direct.test(line)) || !task.test(line) || approval.test(line) ||
      /\b(?:fyi|not needed|not required|do not|don't|never|no need|wasn't|not sent)\b|не нужно|не требуется|не отправ|не надо/u.test(line)) return;
  const contacts=[...text.matchAll(address)];
  const actions=conversationActions(line);
  if (!actions.length) actions.push("other");
  const owner=email(owners?.[actions[0]]);
  // An owner may clarify an explicit dispatch, never an unaddressed suggestion.
  if (!contacts.length && (!sent || !owner || actions.length!==1 ||
    !/^(?:(?:i|we) )?(?:sent|forwarded|submitted|emailed) for (?:a )?(?:planning|purchasing|pricing) review[.!]?$/.test(line))) return;
  const first=contacts[0];
  const prefix=text.slice(0,first?.index || 0).trim().toLowerCase();
  if (first && !sent && (!first[0].startsWith("@") ||
      !/^(?:hi|hello|hey|dear|добрый день|здравствуйте|привет)?[,!:\s]*$/u.test(prefix))) return;
  const recipient=first ? email(first[0].replace(/^@/,"")) : owner;
  if (!/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/.test(recipient) || recipient===author || recipient===ownEmail) return;
  const unclear=contacts.length>1 || actions.length>1 || actions.includes("purchasingPlanning") ||
    (reviewActions.has(actions[0]) && (!/\b(?:review|check|verify|confirm)\b|провер|подтверд/u.test(line) ||
      /\b(?:create|remove|delete|update|change|close|cancel|place|adjust)\b|обнови|измени|закры|отмени/u.test(line))) ||
    !!(owner && owner!==recipient) || ambiguous.test(line) ||
    /(?:[;?!]|\.\s+|\band\b| и )\s*(?:please|could you|can you|would you|kindly|пожалуйста|прошу|проверь)/u.test(line) ||
    (sent && first && !/(?:\bto|\bby|направ\p{L}*|отправ\p{L}*)$/u.test(prefix));
  return {actions,recipient:unclear ? "" : recipient,unclear};
}

const reviewActions=new Set(["planning","purchasing","pricing"]);
const blocked=/\b(?:blocked|blocking|on hold|hold off|stop|cannot proceed|can['’]t proceed|do not proceed|waiting for|waiting on|awaiting|rejected|declined|missing|unable to|need more|need clarification|still (?:have|open)|there are open)\b|блокир|приостанов|нельзя|невозможно|не могу|не можем|жду |ждем |ожида|отклон|нужн\p{L}* уточнен|есть открытые/u;
const pending=/\b(?:will|i'll|we'll|going to|plan to|tomorrow|next week|pending|not yet|not (?:done|reviewed|finished|completed|updated|sent)|in progress|working on|still reviewing)\b|проверю|проверим|сделаю|обновлю|завтра|в работе|пока не|еще не|не (?:заверш|провер|готов|отправ|обнов)/u;
const reopen=/\b(?:re[- ]?open\w*|correction|disregard|ignore (?:my|the) (?:last|previous)|review again|recheck|revisit)\b|повторн|еще раз|поправка|отзываю|возобнов/u;

// Allow complete clauses only. A positive fragment embedded in a question,
// promise, condition or conflicting result must not close a request.
const reviewed=/^(?:(?:i|we) (?:have )?)?reviewed(?: (?:it|this|the ecn))?$|^review (?:is |has been )?(?:complete|completed|done)$|^(?:(?:я|мы) )?(?:проверил[аи]?|проверено|проверка завершена)$/u;
const impact=/^(?:no (?:impact|issues|concerns|objections|changes|action required)|(?:we are |we're |i am |i'm )?(?:good|ok|okay|clear) to proceed|(?:you )?can proceed|(?:замечаний|влияния|возражений|изменений|проблем) нет|нет (?:замечаний|проблем|возражений)|можно продолжать)$/u;
const noOrders=/^(?:(?:there are|we have|i have) )?no open (?:orders?|purchase orders?|pos?|work orders?|production orders?)$|^(?:нет открытых (?:производственных )?заказов|открытых (?:производственных )?заказов нет)$/u;
const delivery={
  customerNotification:/^(?:customers? (?:was |has been |were |have been )?notified|(?:the )?(?:customer )?(?:notification|letter|notice) (?:was |has been )?sent|(?:i |we )?notified (?:the )?customer|(?:клиент|заказчик) уведомлен|уведомление отправлено)$/u,
  sap:/^(?:sap (?:has been |was |is )?(?:updated|extended|changed)|updated (?:in )?sap|sap обновлен[ао]?|обновлено в sap)$/u,
  drawings:/^(?:(?:the )?(?:drawings?|prints?) (?:were |was |have been |has been )?(?:updated|revised|sent|uploaded|provided|archived|released|created)|чертеж[и]? (?:обновлен|отправлен|загружен|создан)ы?)$/u,
  costRoll:/^(?:cost[ -]?roll (?:is |was )?(?:done|completed?|executed)|пересчет себестоимости выполнен)$/u,
  packagingSpec:/^(?:packaging spec(?:ification)?s? (?:was |were )?(?:approved|updated)|спецификация (?:на )?упаковки (?:утверждена|обновлена))$/u,
};

// Delivery patterns only prove one step. "Drawing updated" cannot also
// establish release, customer sign-off or delivery of the same drawing.
const workSteps=new RegExp(task.source+
  String.raw`|\b(?:change|issue|deliver|execute|process|post|publish|sign[ -]?off|sign|attach)\b|измени|расшир|созда|загруз|выпуст|подпи|выполн|утверд`,"gu");
function confirmsWork(action,request,words) {
  if (!delivery[action]?.test(words) || (request.match(workSteps)?.length || 0)>1) return false;
  if (action==="customerNotification") return /\b(?:notify|send|issue|deliver)\b|уведомите|отправ/u.test(request);
  if (action==="costRoll") return /\b(?:run|perform|execute|process)\b|выполн/u.test(request);
  if (/\bextend\b|расшир/u.test(request)) return /\bextended\b|расширен/u.test(words);
  if (/\b(?:update|revise|change)\b|обнови|измени/u.test(request)) return /\b(?:updated|revised|changed)\b|обновлен/u.test(words);
  if (/\b(?:send|provide|upload|share)\b|отправ|пришл/u.test(request)) return /\b(?:sent|uploaded|provided)\b|отправлен|загружен/u.test(words);
  if (/\barchive\b/.test(request)) return /\barchived\b/.test(words);
  if (/\brelease\b/.test(request)) return /\breleased\b/.test(words);
  return /\bcreate\b|созда/u.test(request) && /\bcreated\b|создан/u.test(words);
}

function outcome({action,request},line) {
  if (line.includes("?") || /\b(?:if|unless|whether|maybe|might|possibly|not blocked|no longer blocked)\b|если|возможно|нет блокир/u.test(line)) return "unclear";
  if (blocked.test(line) || /\b(?:there (?:are|is)|we have|i have) (?:an? |[1-9]\d* |one |some )?open (?:(?:work|production|purchase) )?(?:orders?|pos?)\b|(?:остал(?:ись|ся)|есть) (?:\d+ )?открыт/u.test(line)) return "blocked";
  if (pending.test(line)) return "pending";
  if (reopen.test(line)) return "unclear";
  const words=line.replace(/^(?:hi|hello|добрый день|здравствуйте)[,!. ]+/u,"")
    .replace(/[,!. ]*(?:thank you|thanks|спасибо)[.! ]*$/u,"").replace(/[.!]+$/,"").trim();
  if (!reviewActions.has(action)) return confirmsWork(action,normalize(request),words) ? "completed" : "unclear";
  const parts=words.replace(/\b(?:planning|purchasing|pricing)\b\s*/g,"").replace(/(?:отдел\p{L}* )?(?:закупок|планирования|ценообразования)\s*/gu,"")
    .split(/\s*(?:[,;.!]+|\band\b| и )\s*/u).filter(Boolean);
  const clearOrders=phrase=>action!=="pricing" && noOrders.test(phrase);
  return parts.some(p=>reviewed.test(p) || clearOrders(p)) &&
    parts.every(p=>reviewed.test(p) || clearOrders(p) || impact.test(p)) ? "completed" : "unclear";
}

// Share the strict verb + deliverable checks with weekly multi-assignee requests.
export function completedTaskReply(request,text) {
  const actions=conversationActions(request),replyActions=conversationActions(text);
  if (actions.length!==1 || replyActions.some(action=>action!==actions[0]) || quoted.test(text)) return false;
  const line=normalize(text).replace(/^(?:i|we) (?:have )?(updated|revised|sent|uploaded|provided|archived|released|created|reviewed) (?:the )?(drawings?|prints?|packaging spec(?:ification)?s?|sap)[.!]*$/u,"$2 $1");
  return outcome({action:actions[0],request},line)==="completed";
}

function explanation(state) {
  switch (state) {
    case "completed":return t("Адресат подтвердил выполнение шага в этой ветке.","The recipient confirmed this step in the same thread.");
    case "blocked":return t("Адресат сообщил о препятствии. Проверь, что мешает продолжить.","The recipient reported a blocker. Check what is needed to proceed.");
    case "pending":return t("Адресат ответил, но выполнение ещё не подтверждено.","The recipient replied but has not confirmed completion.");
    case "open":return t("В этой ветке пока нет ответа адресата.","The recipient has not replied in this thread yet.");
    default:return t("Проверь ветку вручную. Запрос и результат нельзя связать однозначно.","Check this thread manually. The request and outcome cannot be matched unambiguously.");
  }
}

function stamp(value) {
  if (typeof value!=="string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/i.test(value)) return NaN;
  const date=new Date(value.slice(0,10));
  if (!Number.isFinite(+date) || date.toISOString().slice(0,10)!==value.slice(0,10)) return NaN;
  return Date.parse(value);
}
const iso=ms=>new Date(ms).toISOString();

function readComment(c,discussionId,number,floor,now) {
  if (!c?.id || (c.discussionId!=null && String(c.discussionId)!==discussionId)) return;
  const created=stamp(c.createdAt), edited=stamp(c.modifiedAt || c.createdAt);
  if (!(floor<=created && created<=edited && edited<=now)) return;
  const text=String(c.text || "").normalize("NFKC").trim();
  if (!text || quoted.test(text) ||
    (text.match(/\b\d{8}-\d{2,}\b/g) || []).some(n=>n!==number)) return;
  return {id:String(c.id),author:email(c.author?.email),created,edited,text,line:normalize(text)};
}

function followThread(comments,discussionId,assignedOwners,ownEmail) {
  const requests=[];
  const authors=new Map(comments.map(c=>[c.id,c.author]));
  for (const comment of comments) {
    const {line,author,created,edited,id}=comment;
    const request=requestFor(comment,assignedOwners,ownEmail);
    if (request) {
      for (const action of request.actions) {
        const {recipient,unclear}=request;
        const index=requests.findIndex(r=>recipient && r.action===action && r.recipient===recipient);
        if (index>=0) {
          if (/\breminder\b|напомина/u.test(line) && requests[index].state!=="completed") continue;
          requests.splice(index,1);
        }
        requests.push({action,discussionId,sourceId:id,recipient,request:excerpt(comment.text).slice(0,200),
          since:iso(edited),state:unclear ? "unclear" : "open",replyId:"",author:"",reply:"",at:""});
      }
      continue;
    }
    if (!author || !line) continue;
    const actions=conversationActions(line);
    const matches=requests.filter(r=>r.recipient && (r.recipient===author ||
      (authors.get(r.sourceId)===author && reopen.test(line))) && (!actions.length || actions.includes(r.action)));
    for (const r of matches) {
      // A new edit cannot turn a pre-existing comment into a reply to a newer
      // request. An edit crossing a later reply also needs a manual check.
      const ambiguous=created<=Date.parse(r.since) || created<=Date.parse(r.at) ||
        matches.length>1 || actions.length>1 || approval.test(line) || author!==r.recipient ||
        [...comment.text.matchAll(address)].some(m=>email(m[0].replace(/^@/,""))!==authors.get(r.sourceId));
      const state=ambiguous ? "unclear" : outcome(r,line);
      if (r.state==="completed" && state==="unclear" && !ambiguous &&
        /^(?:thanks|thank you|спасибо|ok|ок|great|noted)[.! ]*$/u.test(line)) continue;
      Object.assign(r,{state,replyId:id,author,reply:excerpt(comment.text).slice(0,200),at:iso(edited)});
    }
  }
  return requests.map(r=>({...r,reason:explanation(r.state)}));
}

// Analyze only real comments attached to this row. Never use a status cell,
// a copied note, another thread, or an approver's name as a proxy for a reply.
export function analyzeConversations(row,{now=Date.now(),ownEmail="",assignedOwners={},reminders}={}) {
  const ceiling=new Date(now).valueOf(), floor=row.createdAt ? Date.parse(row.createdAt) : -Infinity;
  const threads=row.discussions || [];
  const ids=new Set(), duplicates=new Set();
  for (const thread of threads) {
    for (const key of ["d"+thread.id,...(thread.comments || []).map(c=>"c"+c.id)]) {
      if (ids.has(key)) duplicates.add(key);
      ids.add(key);
    }
  }
  return threads.flatMap(thread=>{
    if (!thread.id || duplicates.has("d"+thread.id) || (thread.parentType && thread.parentType!=="ROW") ||
      (thread.parentId!=null && row.id!=null && String(thread.parentId)!==String(row.id))) return [];
    const discussionId=String(thread.id);
    const messages=(thread.comments || []).filter(c=>!duplicates.has("c"+c.id) && !reminders?.has(c.id))
      .map(c=>readComment(c,discussionId,row.ecnNumber || row.number,floor,ceiling)).filter(Boolean)
      .sort((a,b)=>a.created-b.created || a.id.localeCompare(b.id));
    return followThread(messages,discussionId,assignedOwners,email(ownEmail));
  }).sort((a,b)=>a.since.localeCompare(b.since) || a.sourceId.localeCompare(b.sourceId));
}
