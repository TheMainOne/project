import { archiveDay } from "../archive/reader.js";
import { APPROVALS } from "../smartsheet.js";
import { commentEntries } from "../comments.js";
import { actionEvidence, actionLabels } from "./actions.js";

export const timelineLabels=Object.freeze({...actionLabels,
  request:["Запрос изменения","Change request"],
  preApproval:["Предварительное согласование","Pre-Approval"],
  clarification:["Уточнение","Clarification"],
  closure:["Закрытие ECN","ECN closure"],
  bom:["Состав BOM","Bill of materials"],whereUsed:["Где используется","Where-used"],
  pir:["Инфо-запись закупки","Purchasing info record"],sourceList:["Список источников","Source list"],
  drawingApproval:["Согласование чертежа","Drawing sign-off"],routing:["Технологический маршрут","Routing"],
  verifySap:["Проверка SAP","Verify SAP"],stock:["Запасы и заказы","Stock and orders"],
});
export const timelineStates=Object.freeze({
  requested:["Запрошено","Requested"],pending:["Ожидается","Pending"],
  completed:["Выполнено","Completed"],declined:["Отклонено","Declined"],
  cancelled:["Отменено","Cancelled"],notRequired:["Не требуется","Not required"],
  unclear:["Уточнить","Unclear"],conflict:["Противоречие","Conflict"],
});
export const timelineSources=Object.freeze({
  field:["Поле","Field"],note:["Заметка","Note"],discussion:["Комментарий","Comment"],
  description:["Описание","Description"],
});
const departments=new Set([...APPROVALS.map(([d])=>d),"Marketing","VP Quality","VP Marketing",
  "Production Autopack","Purchasing","Planning","Purchasing/Planning"]);
const reviews=new Set(["planning","purchasing","pricing","purchasingPlanning"]);
const clean=text=>String(text??"").normalize("NFKC").replace(/\s+/g," ").trim();
function stageOf(id) {
  if (reviews.has(id)) return "review";
  if (id.startsWith("customerNotification") || id==="customerSignoff") return "notification";
  if (id==="request" || id==="preApproval") return "preApproval";
  if (id==="closure") return "closure";
  return "implementation";
}

// Retain only recognizable business terms from a source, never the author,
// recipients, a full comment body or free-form names in the middle of a note.
const terms=/\b(?:approval[s]?|pre[- ]?approval|ECN|MRO|CGS|catalog|custom|component[s]?|item[s]?|material[s]?|product[s]?|pricing worksheet|customer|orders?|supplier|vendor|production rate|after depletion|stock|inventory|cost roll|pricing|planning|purchasing|review(?:ed)?|SAP|source list|PIR|BOM|where[- ]used|routing|PGS|CSD|MFD|PO|print|drawing[s]?|packaging|spec(?:ification)?s?|notification[s]?|letter|signature|inspection|discontinue|reactivate|replace|change[d]?|reopen(?:ed)?|update[d]?|revise[d]?|create[d]?|release[d]?|archive[d]?|submit(?:ted)?|approved|signed|sent|rejected|declined|not required|pending|completed?|closed|clarify|confirm)\b|(?<!\p{L})(?:закрыто|закрыта|проверка|проверено|отправлено|согласовано|чертеж|чертёж|спецификация|упаковка|упаковки|уведомление|клиента|заказчика|уточнить|подтвердить|не требуется|планирование|закупки|изменение|обновить)(?!\p{L})/giu;
function keywords(value) {
  const text=clean(value).replace(/(?:https?:\/\/|www\.)\S+|\S*@\S+/gi," ");
  return [...new Set(text.match(terms))].slice(0,5).join(" … ").slice(0,90);
}

const datePrefix=/^\s*(\d{4}-\d\d-\d\d|\d{1,2}\/\d{1,2}\/(?:\d{4}|\d\d))\b\s*[-–—:]?\s*/;
function date(value) {
  const raw=clean(value);
  const us=/^(\d{1,2})\/(\d{1,2})\/(\d{4}|\d\d)$/.exec(raw);
  if (us) return archiveDay([us[3].padStart(4,"20"),us[1].padStart(2,"0"),us[2].padStart(2,"0")].join("-"));
  if (archiveDay(raw)) return raw;
  if (!archiveDay(raw.slice(0,10)) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(raw)) return "";
  return Number.isFinite(Date.parse(raw)) ? new Date(raw).toISOString() : "";
}
function decisionStatus(value) {
  const key=clean(value).toLowerCase();
  if (key==="approved") return "completed";
  if (/^(?:declined|rejected)$/.test(key)) return "declined";
  if (/^(?:submitted|sent|requested)$/.test(key)) return "requested";
  if (/^(?:pending|awaiting approval)$/.test(key)) return "pending";
  if (/^(?:not required|n\/a)$/.test(key)) return "notRequired";
  return "";
}

const question=/\?|\b(?:please (?:clarify|confirm|advise|explain)|(?:need|for) clarification|could you clarify)\b|(?:прошу |пожалуйста[ ,]+)?(?:уточните|уточнить|подтвердите|нужно ли)/iu;
const forwarded=/^\s*(?:>|from:|от:|on .+ wrote:|-{2,}\s*(?:original message|forwarded message))/i;
function messages(row,add) {
  function read(body,source,at="") {
    for (const line of String(body||"").split(/\r?\n/)) {
      if (forwarded.test(line)) break;
      const prefix=datePrefix.exec(line);
      if (prefix && source==="note") at=date(prefix[1]);
      const text=clean(line.slice(prefix?.[0].length || 0));
      if ((text.match(/\b\d{8}-\d{2,}\b/g)||[]).some(n=>n!==(row.number || row.ecnNumber))) continue;
      if (question.test(text)) {
        const stage=/\b(?:notification|customer letter)\b/i.test(text) ? "notification" :
          /\b(?:planning|pricing|purchasing) review\b/i.test(text) ? "review" :
          /\b(?:close|closure)\b/i.test(text) ? "closure" :
          /\b(?:SAP|drawings?|BOM|specifications?)\b/i.test(text) ? "implementation" : "preApproval";
        add("clarification","requested",source,at,text,null,stage);
      } else if (/^(?:(?:this |the )?ECN (?:was |has been )?)?(?:submitted|sent) for (?:pre[- ]?)?approvals?[.!]?$/i.test(text))
        add("preApproval","requested",source,at,text);
      else if (/^(?:(?:(?:this |the )?ECN (?:was |has been |is )?)?completed? (?:and|&) closed|(?:this |the )?ECN (?:was |has been |is )?closed)[.!]?$/i.test(text))
        add("closure","completed",source,at,text);
      else if (/^(?:ECN (?:was |has been )?)?re-?opened(?:$|[.!]| - )/i.test(text))
        add("closure","pending",source,at,text);
    }
  }
  for (const note of row.notes || []) read(note,"note");
  for (const f of row.fields || []) if (/^comments?\s*\/\s*updates?$/i.test(clean(f.title))) read(f.value,"note");
  for (const c of commentEntries(row)) read(c.text,"discussion",date(c.createdAt));
}

// Deduplicate mirrored note/discussion entries and undated checkboxes.
// Do not erase requests on later days or conflate two departments' signatures.
function compact(input) {
  const unique=new Map();
  const weight=e=>(e.at.length>10 ? 4 : 0)+(e.source==="discussion" ? 2 : e.source==="note" ? 1 : 0);
  const dated=new Set(),timed=new Set();
  for (const e of input) {
    const key=[e.action,e.state,e.department,e.action==="clarification" ? e.stage+e.quote : ""].join("|");
    if (e.at) dated.add(key);
    if (e.at.length>10) timed.add(key+"|"+e.at.slice(0,10));
    const moment=key+"|"+e.at;
    if (!unique.has(moment) || weight(e)>weight(unique.get(moment))) unique.set(moment,e);
  }
  const events=[...unique].filter(([key,e])=>!timed.has(key) && (e.at || !dated.has(key.slice(0,-1)))).map(([,e])=>e);
  // Day-only timestamps don't establish the order within that day. Never
  // synthesize midnight, and retain the time of each same-day re-request.
  events.sort((a,b)=>a.at===b.at ? 0 : (a.at || "~")<(b.at || "~") ? -1 : 1);
  const limit=32;
  if (events.length<=limit) return {events,omitted:0};
  const keyEvents=events.filter(e=>["request","preApproval","closure"].includes(e.action) ||
    ["notRequired","declined","cancelled","conflict"].includes(e.state));
  const kept=new Set(events.filter(e=>e.action==="request" || e.action==="closure").slice(-limit));
  for (const e of [...keyEvents,...events.slice().reverse()]) {
    if (kept.size>=limit) break;
    kept.add(e);
  }
  return {events:events.filter(e=>kept.has(e)),omitted:events.length-kept.size};
}

export function reconstructCase(row,signals=actionEvidence(row)) {
  const events=[];
  function add(action,state,source,at,text,department,stage=stageOf(action)) {
    if (!Object.hasOwn(timelineStates,state) || !Object.hasOwn(timelineSources,source)) return;
    events.push({at:date(at),stage,action,state,source,quote:keywords(text),
      ...(departments.has(department) ? {department} : {})});
  }
  const fields=new Map((row.fields || []).map(f=>[clean(f.title).toLowerCase(),f.value]));
  const start=date(fields.get("ecn start date")) || date(row.createdAt);
  if (clean(row.description)) add("request","requested","description",start,row.description);
  for (const d of row.decisions || []) if (d.stage==="Pre-Approval" && departments.has(d.department))
    add("preApproval",decisionStatus(d.decision),"field",d.date,d.decision,d.department);
  for (const a of row.approvals || []) if (departments.has(a.department))
    add("preApproval",decisionStatus(a.status),"field",fields.get(a.department.toLowerCase()+" approval date"),a.status,a.department);
  for (const signal of signals) for (const e of signal.evidence || []) {
    if (e.source==="description" && !["requested","notRequired"].includes(e.state)) continue;
    const at=e.source==="description" ? start : e.at || (e.source==="note" ? datePrefix.exec(e.quote)?.[1] : "");
    add(signal.action,e.state,e.source,at,e.quote,e.department);
  }
  messages(row,add);
  const status=clean(row.status);
  const end=date(row.completed) || date(fields.get("ecn completed date"));
  if (/^(?:declined|rejected)$/i.test(status)) add("closure","declined","field",end,status);
  else if (/^(?:deleted\s*\/\s*)?cancell?ed$/i.test(status))
    add("closure","cancelled","field",end,status);
  else if (row.closed || /^(?:closed|complete[d]?(?: (?:and|&) closed)?)$/i.test(status))
    add("closure","completed","field",end,status);
  return compact(events);
}
