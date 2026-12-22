import { archiveDay } from "../archive/reader.js";
import { commentEntries } from "../comments.js";
import { outcome } from "../implementation/analysis.js";
import { extractActions } from "../implementation/extract.js";

// Separate assignments, document changes, signatures and delivery. These
// historical observations must never complete a task on a different ECN.
export const actionLabels=Object.freeze({
  planning:["Проверка Planning","Planning review"],
  purchasing:["Проверка Purchasing","Purchasing review"],
  pricing:["Проверка Pricing","Pricing review"],
  purchasingPlanning:["Уточнить отдел Purchasing/Planning","Clarify Purchasing/Planning review"],
  spec:["Подготовить или обновить спецификацию","Prepare or revise specification"],
  specApproval:["Согласовать спецификацию","Specification sign-off"],
  packagingSpec:["Подготовить или обновить спецификацию упаковки","Prepare or revise packaging specification"],
  packagingSpecApproval:["Согласовать спецификацию упаковки","Packaging specification sign-off"],
  packagingSpecRelease:["Выпустить спецификацию упаковки","Release packaging specification"],
  packagingSpecArchive:["Архивировать спецификацию упаковки","Archive packaging specification"],
  customerNotificationDraft:["Подготовить уведомление клиента","Prepare customer notification"],
  customerNotificationApproval:["Согласовать уведомление клиента","Customer notification sign-off"],
  customerNotification:["Уведомить клиента","Send customer notification"],
  customerSignoff:["Получить согласие клиента","Obtain customer approval"],
  drawings:["Работа с чертежами","Drawing work"],
  coverLetter:["Подготовить сопроводительное письмо ECN","Prepare ECN cover letter"],
  pricingUpdate:["Обновить цены или завершить их действие","Load, revise or end pricing"],
  pricingWorksheet:["Заполнить таблицу цен","Complete the pricing worksheet"],
  customerOrders:["Перенести или отменить заказы клиентов","Move or cancel customer orders"],
  productionRate:["Получить норму выработки","Obtain production rate"],
  costRoll:["Пересчитать себестоимость","Roll costs"],
  sap:["Обновить SAP","Update SAP"],
});

const reviewNames=new Map([
  ["planning","planning"],["purchasing","purchasing"],["pricing","pricing"],
  ["purchasing/planning","purchasingPlanning"],["planning/purchasing","purchasingPlanning"],
]);
const signatures=new Map([
  ["customer notification","customerNotificationApproval"],
  ["packaging spec","packagingSpecApproval"],
  ["spec","specApproval"],
]);
const positive=state=>["completed","requested","pending"].includes(state);
const clean=text=>String(text??"").normalize("NFKC")
  .replace(/(?:https?:\/\/|www\.)\S+|@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}\b|@[\p{L}\d_.-]+/giu," ")
  .replace(/\s+/g," ").trim();
const normalize=value=>String(value??"").trim().toLowerCase().replace(/\s+/g," ").replace(/\s*\/\s*/g,"/");
const updates=/^comments?\/updates?$/;
const datePrefix=/^\s*(?:(\d{4}-\d{2}-\d{2})|(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2}))\b\s*[-–—:]?\s*/;
const waiver=/\b(?:not (?:needed|required|necessary|applicable)|no longer (?:need\w*|requir\w*)|no (?:need|updates? to|changes? to)|do(?:es)? not (?:require|need|send|notify|update|create|approve)|skip|waived|cancelled|canceled|n\/a)\b|не (?:нуж|надо|требу|отправля|направля)|отменен/u;
const uncertain=/\?|\b(?:whether|unless|if|maybe|might|possibly|should we|do we|is it|(?:has|did) the customer|have the customers? (?:signed|approved)|let me know when|confirm (?:if|that|whether)|previous ecn|prior ecn)\b|если|нужно ли|требуется ли/u;
const pending=/\b(?:waiting|await\w*|pending|missing|not yet|not (?:been )?(?:notified|sent|approved|signed)|no customer notifications? (?:has |have |was |were )?(?:been )?sent|still need|outstanding|declined|rejected|on hold|in progress)\b|ожида|ждем|в работе/u;
const prospective=/\b(?:please|kindly|requested|assigned|asking|to have|to get|to be|needs?|required|will|should|must|going to|can be|reminder)\b|нужно|прошу|требуется|надо|необходимо/u;
const approval=/\b(?:approv(?:e[ds]?|als?|ing)|sign(?:ed|ing|atures?)?(?:[ -]off)?|signoffs?)\b|согласова|утвержд|подпис/u;
const approved=/\b(?:approved|signed|approvals? (?:complete[d]?|received))\b|(?:согласован|утвержден|подписан)(?:ы|о|а)?(?!\p{L})/u;
const specification=/\b(?:spec(?:ification)?s?|pgs)\b|спецификац/u;
const packaging=/\b(?:(?:pack(?:ag(?:e|ing|ign|ng)|ing|out)?|pkg|pck)[.\s-]*spec(?:ification)?s?|pgs)\b|спецификац\p{L}* (?:на )?упаковк/u;
const notification=/\b(?:(?:customer|change) (?:notifications?|letters?|notices?)|ecn letters?|customers? (?:will |to |has |have |was |were |not |yet |be |been )*notified|notif(?:y|ied) (?:the |our )?customers?|(?:notifications?|notices?|letters?) (?:to|for) (?:the )?customers?)\b|уведом\p{L}* (?:для )?(?:клиент|заказчик)|(?:клиент|заказчик)\p{L}* (?:не )?уведом/u;
const external=/\b(?:customers? (?:has |have |to |must |will |not |yet |been |returned |needs? to )*(?:sign\w*|approv\w*)|(?:sign\w*|approv\w*) (?:off |on )?(?:from|by) (?:the )?customers?|customer sign[ -]off)\b|(?:согласова|подпис)\p{L}* (?:с |у )?(?:заказчик|клиент)|(?:заказчик|клиент)\p{L}* (?:подписал|согласовал)/u;
const externalDone=/\b(?:customers? (?:has |have |returned )*(?:signed|approved)|(?:signed|approved) (?:off |on )?by (?:the )?customers?|(?:received|obtained) (?:the )?customer (?:approval|signature|sign[ -]off)|customer (?:approval|signature|sign[ -]off) (?:was |has been )?(?:received|obtained))\b|(?:заказчик|клиент)\p{L}* (?:подписал|согласовал)|(?:согласован|подписан)\p{L}* (?:с )?(?:заказчик|клиент)/u;
const quoteStart=/^\s*(?:>|from:|от:|-{2,}\s*(?:original message|forwarded message))/i;
function ownText(value) {
  const lines=String(value??"").split(/\r?\n/);
  const quoted=lines.findIndex(line=>quoteStart.test(line));
  return (quoted===-1 ? lines : lines.slice(0,quoted)).join("\n");
}

function structured(row,add) {
  function signature(stage,department,decision,date="") {
    const action=signatures.get(normalize(stage));
    const value=normalize(decision);
    if (!action || !department || !value) return;
    const state=/^(approved|signed|complete[d]?)$/.test(value) ? "completed" :
      /^(submitted|requested|sent)$/.test(value) ? "requested" :
      /^(pending|declined|rejected)$/.test(value) ? "pending" :
      /^(n\/a|not required|not applicable|cancelled|canceled)$/.test(value) ? "notRequired" : null;
    if (state) add(action,{state,department,at:date,source:"field",quote:department+" · "+stage+" · "+decision});
  }
  for (const {stage,department,decision,date} of row.decisions || [])
    signature(stage,department,decision,date);
  for (const {title,value} of row.fields || []) {
    const key=normalize(title), result=normalize(value);
    const review=reviewNames.get(key);
    // The reviewer contact columns and the boolean "has Reviewed" columns
    // carry different information. Don't persist contact names or email.
    if (review && /@|\p{L}+[ ,.-]+\p{L}+/u.test(result) && !/^(not required|not applicable|unassigned|no one|not assigned|not needed|not yet assigned)$/.test(result))
      add(review,{state:"requested",source:"field",quote:title,at:""});
    if (key==="effective when" && result==="after customer approval")
      add("customerSignoff",{state:"requested",source:"field",quote:title+" · "+value,at:""});
    const match=/^(.+?)\s*[-–—]\s*(customer notification|packaging spec|spec) approvals?$/i.exec(clean(title));
    if (match) signature(match[2],match[1],value);
  }
}

function documentActions(text,emit) {
  const signedByCustomer=external.test(text) || /\bto (?:the |our )?customers? for (?:a )?(?:sign[ -]off|signature|approval)\b/.test(text);
  if (signedByCustomer) emit("customerSignoff",externalDone.test(text));
  if (specification.test(text) && !/\b(?:in|out of|to) spec\b/.test(text)) {
    const pack=packaging.test(text), key=pack ? "packagingSpec" : "spec";
    if (!signedByCustomer && approval.test(text)) emit(key+"Approval",approved.test(text));
    if (pack && /\breleas(?:e[ds]?|ing)\b|выпуст|выпущ/u.test(text))
      emit("packagingSpecRelease",/\breleased\b|выпущ/u.test(text));
    if (pack && /\barchiv(?:e[ds]?|ing)\b|архивир/u.test(text))
      emit("packagingSpecArchive",/\barchived\b|архивирован/u.test(text));
    // A reference to an updated specification in an approval request alone
    // does not establish an update task. Look for an operation on the spec.
    const scoped=text.replace(/\b(?:for|the|an?) (?:updated|revised|new) (?=(?:pack\w* )?spec)/g,"");
    const update=/\b(?:create|update|revise|prepare|provide|amend|modify|correct|reinstate|change)\b|изменить|обновить|подготовить|создать/u.test(scoped);
    const change=/\b(?:created|updated|revised|prepared|provided|amended|modified|corrected|reinstated|changed)\b|обновлен|подготовлен|создан/u.test(scoped);
    if (update && !/\b(?:change notification|change request)\b/.test(scoped))
      emit(key,false);
    else if (change && (!/\b(?:approv\w*|sign\w*|releas\w*|archiv\w*)\b/.test(scoped) ||
        /\b(?:created|updated|revised|changed) and (?:approved|signed|released)\b/.test(scoped)))
      emit(key,true);
  }
  // An internal handoff of a draft for approval, or an approved PDF back to
  // Marketing, says nothing about delivery. Campaigns can first send to
  // internal contacts and only schedule delivery to the actual customers.
  const campaign=/\b(?:letters?|notifications?)\b.{0,55}\b(?:sfdc|salesforce) campaign\b/.test(text);
  if (notification.test(text) || campaign || /\b(?:notifications?|letters?|notices?)\b.{0,45}\bto (?:the |our )?customers?\b/.test(text)) {
    const sign=approval.test(text) && !signedByCustomer && !/\bsign[ -]off sheet\b/.test(text);
    if (sign) emit("customerNotificationApproval",approved.test(text));
    const draft=/\b(?:provid|prepar|creat|writ|updat|revis|amend|upload|draft)\w*\b|\battach\w* (?:the |a |an )?(?:customer |change |ecn )?(?:notifications?|letters?)\b|подготов|состав|созда/u.test(text);
    if (!campaign && draft && !/\b(?:spec\w*|pgs)\b.{0,35}\b(?:and )?notify\b/.test(text) &&
        (!sign || /\b(?:provide|prepare|create|update|revise|amend|attach|upload)\b/.test(text)))
      emit("customerNotificationDraft",/\b(?:provided|prepared|created|written|updated|revised|amended|attached|uploaded|drafted)\b|подготовлен/u.test(text));
    const recipient=/\b(?:to (?:the |our |all )?(?:affected )?(?:customers?|clients?|external contacts?)|notify|notified|sent out)\b|отправ\p{L}* (?:клиент|заказчик)|(?:клиент|заказчик)\p{L}* уведомлен/u.test(text);
    const internal=/\b(?:internal contacts?|for (?:their |your )?(?:approvals?|review|signatures?)|draft|(?:sent|emailed|delivered|mailed) to )\b|на согласование/u.test(text);
    const send=/\b(?:send|mail|notify|notified|deliver\w*|gone out|going out|to be sent|will be sent)\b|(?:notification\w*|letters?|notices?)\b.{0,40}\b(?:sent|emailed|mailed|issued)\b|\bsent (?:the |a )?(?:customer |change )?(?:letters?|notifications?|notices?)\b|отправ|уведомить|уведомлен(?:ы|а|о)?(?:$|[. ])/u.test(text);
    const scheduled=(campaign && /\bwill (?:email|send|mail|deliver)\b/.test(text)) ||
      /\b(?:scheduled|planned for|to go out)\b/.test(text);
    if (scheduled || (send && (recipient || (!internal && !signedByCustomer && !sign))) ||
        (!sign && !draft && !signedByCustomer && !internal && (prospective.test(text) || waiver.test(text) ||
          /\b(?:no customer notification|sent for customer notification|customer notification (?:needed|necessary))\b/.test(text))))
      emit("customerNotification",!scheduled && !/\bto send\b/.test(text) &&
        /\b(?:notified|delivered|gone out)\b|(?:notification\w*|letters?|notices?)\b.{0,40}\b(?:sent|emailed|mailed|issued)\b|\bsent (?:the |a )?(?:customer notification|(?:letter|notification|notice) to (?:the )?customer)\b|отправлен|уведомлен(?:ы|а|о)?(?:$|[. ])/u.test(text));
  }
  if (/\bcover letters?\b/.test(text) && /\b(?:provid\w*|creat\w*|prepar\w*|attach\w*|upload\w*|draft\w*|need\w*)\b/.test(text))
    emit("coverLetter",/\b(?:provided|created|prepared|attached|uploaded|drafted)\b/.test(text));
}

function extraActions(row,add) {
  const number=row.number || row.ecnNumber;
  function read(value,source,at="") {
    for (const raw of String(value??"").split(/\r?\n/)) {
      if (number && (raw.match(/\b\d{8}-\d{2,}\b/g) || []).some(n=>n!==number)) continue;
      const date=datePrefix.exec(raw);
      if (date && source==="note") {
        const [,iso,m,d,y]=date;
        at=archiveDay(iso || [y.padStart(4,"20"),m.padStart(2,"0"),d.padStart(2,"0")].join("-"));
      }
      const statement=clean(raw.slice(date?.[0].length || 0));
      for (const quote of statement.split(/(?<=[.!?])\s+|;\s*|\s+(?:but|however|whereas|но|однако)\s+|\s+[-–—]\s+(?=sent to|please|waiting|assigned)|(?:,\s*|\s+and\s+)(?=(?:please )?(?:do not |don't |no |notify |(?:send|prepare|draft|provide|update) (?:the |a )?customer notification))/i)) {
        const text=normalize(quote).replaceAll("’","'").replace(/n't\b/g," not").replaceAll("ё","е");
        function emit(action,done) {
          const state=uncertain.test(text) || /\bcan (?:the )?(?:customer|sales) orders? be\b/.test(text) ? "unclear" :
            waiver.test(text) && !(action==="customerOrders" && /\bcancel\w*/.test(text)) ||
            /\bno (?:customer notifications?|packaging spec|specification)\b(?: (?:update|approval))?(?: (?:is |are )?(?:needed|required|necessary))?(?:[.!]|$)/.test(text) ? "notRequired" :
            pending.test(text) ? "pending" : /\b(?:no|not|never)\b|(?:^| )не /u.test(text) ? "unclear" :
            done && !prospective.test(text) && !/^sent to .*?\bto (?:review|have|create|update)\b/.test(text) ? "completed" : "requested";
          if (source==="description" && ["completed","pending"].includes(state)) return;
          add(action,{state,quote,source,at});
        }
        documentActions(text,emit);
        if (/\bpricing (?:file )?(?:worksheet|sheet|template)\b/.test(text) &&
            /\b(?:fill(?:ed)? (?:it )?(?:in|out)|complet\w*|provid\w*|return\w*)\b/.test(text))
          emit("pricingWorksheet",/\b(?:filled (?:in|out)|completed|returned)\b/.test(text));
        if (/\bpricing\b/.test(text) && /\b(?:load|end|reinstate|add|updat|remov|chang|discontinu)\w*\b/.test(text))
          emit("pricingUpdate",/\b(?:loaded|ended|reinstated|added|updated|removed|changed|discontinued)\b/.test(text));
        if (/\b(?:customer|sales) orders?\b/.test(text) && /\b(?:mov|cancel|transfer|chang)\w*\b/.test(text))
          emit("customerOrders",/\b(?:moved|cancelled|canceled|transferred|changed)\b/.test(text));
        if (/\bproduction rates?\b/.test(text) && /\b(?:provid\w*|confirm\w*|need\w*|request\w*|obtain\w*)\b/.test(text))
          emit("productionRate",/\b(?:provided|confirmed|obtained)\b/.test(text));
      }
    }
  }
  read(row.description,"description",row.createdAt);
  for (const note of row.notes || []) read(note,"note");
  for (const field of row.fields || []) if (updates.test(normalize(field.title))) read(field.value,"note");
  for (const comment of commentEntries(row)) read(comment.text,"discussion",comment.createdAt);
}

// A positive vote concerns this ECN only. A blank or unchecked field makes
// no assertion. A waiver contradicting an assignment stays visible for review.
export function actionEvidence(row) {
  row={...row, description:ownText(row.description),notes:(row.notes || []).map(ownText),
    fields:(row.fields || []).map(f=>updates.test(normalize(f.title)) ? {...f,value:ownText(f.value)} : f),
    discussions:(row.discussions || []).map(thread=>({...thread,
      comments:thread.comments.map(c=>({...c,text:ownText(c.text)}))}))};
  const groups=new Map(), seen=new Set();
  function add(action,event) {
    const quote=clean(event.quote).slice(0,200);
    const key=[action,event.state,event.source,event.at,quote.toLowerCase()].join("|");
    if (seen.has(key)) return;
    seen.add(key);
    if (!groups.has(action)) groups.set(action,[]);
    groups.get(action).push({...event,quote});
  }
  structured(row,add);
  // The extractor separates clauses. Keep "if needed, update the drawing"
  // conditional even when the comma separated the condition from the verb.
  const tentative=clean(row.description).split(/(?<=[.!?])\s+|;/)
    .filter(s=>uncertain.test(normalize(s)) || /\b(?:may need|consider|potentially)\b/i.test(s));
  for (const {action,...event} of extractActions(row)) {
    // The implementation extractor historically combines approvals with
    // notification delivery and specification preparation. Split these below.
    if (action==="customerNotification" || action==="packagingSpec") continue;
    if (event.source==="description" && tentative.some(s=>s.includes(event.quote))) event.state="unclear";
    if (reviewNames.has(action) && event.source!=="field" && /\b(?:pricing (?:file|worksheet)|planning (?:to|on)|purchasing info)\b/i.test(event.quote)) continue;
    if (["planning","purchasing"].includes(action) && /\b(?:purchasing planning|planning purchasing) review\b/i.test(event.quote)) {
      add("purchasingPlanning",event);
      continue;
    }
    add(action,event);
  }
  extraActions(row,add);
  return [...groups].map(([action,evidence])=>{
    evidence.sort((a,b)=>(a.at || "~").localeCompare(b.at || "~"));
    const departments=[...new Set(evidence.filter(e=>e.department && positive(e.state)).map(e=>e.department))].sort();
    let state=outcome(evidence);
    if (state==="completed" && departments.some(d=>!evidence.some(e=>e.department===d && e.state==="completed"))) state="pending";
    // One recorded signature does not certify a whole route. Packaging
    // signatures vary by plant. Keep individual fields as evidence until a
    // collective sign-off is recorded. Notification WI requires both roles.
    if (state==="completed" && departments.length && !evidence.some(e=>e.source!=="field" && e.state==="completed")) {
      if (action==="customerNotificationApproval" && !["Marketing","VP Quality"].every(d=>departments.includes(d))) state="pending";
      if (action==="packagingSpecApproval" && departments.length===1) state="pending";
    }
    return {action,state,departments,evidence};
  });
}
