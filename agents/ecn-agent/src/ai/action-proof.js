import {t} from "../i18n.js";

// Check the two citations independently. Archive frequencies, contact names
// and assignments at another stage cannot establish an action requirement.
const normalize=value=>String(value??"").normalize("NFKC").replace(/\s+/g," ").trim().toLowerCase();
const signature=/\b(?:approv\w*|sign(?:ature|ing|ed|[ -]?off)?s?)\b|соглас|подпис|утверд/u;
const edit=/\b(?:creat|prepar|draft|updat|revis|chang|modif|amend|issu|writ|maintain)\w*\b|подготов|созда|измен|обнов|разработ|корректир|состав/u;
const waiver=/\b(?:not (?:required|necessary|applicable|needed)|waived?|do(?:es)? not (?:require|need|send|update)|no .{1,55} (?:required|needed)|exempt)\b|не (?:нуж|требу|примен|отправ|обнов)|освобожд/u;
const review=/\b(?:review|check|verify|validation)\w*\b|проверк|проверить|сверить|направ|отправ/u;
const scope={
  planning:s=>/\bplanning\b|планирован/u.test(s) && review.test(s),
  purchasing:s=>/\bpurchas(?:ing|e)\b|закуп/u.test(s) && review.test(s),
  drawings:s=>/\b(?:drawings?|csd|prints?)\b|черт[её]ж/u.test(s),
  packagingSpec:s=>/\b(?:p[kg]s|pack(?:aging)?[ -]spec\w*)\b|спецификац\S* упаков|упаков\S* спецификац/u.test(s),
  spec:s=>!scope.packagingSpec(s) && (/\bspec(?:ification)?s?\b|спецификац/u.test(s)),
  customerNotification:s=>/\bcustomer\w* (?:change )?(?:noti\w*|letters?)\b|\b(?:notify|to) (?:the )?customers?\b|уведом\S* (?:для )?клиент|письм\S* клиент/u.test(s),
  bom:s=>/\b(?:bom|bill of materials)\b|состав (?:изделия|материала)/u.test(s),
  costRoll:s=>/\bcost[ -]?roll|\broll\w* (?:the )?cost|пересч[иеё]\S* себестоим/u.test(s),
  sap:s=>/\bsap\b/.test(s) && edit.test(s)
};
function applicable(id,quote) {
  if (["planning","purchasing"].includes(id) && /(?:purchasing|planning)\s*(?:\/|or|или)\s*(?:purchasing|planning)/u.test(quote)) return false;
  const base=id==="drawingApproval" ? "drawings" : id.replace(/(?:Approval|Draft)$/,"");
  if (!Object.hasOwn(scope,base) || !scope[base](quote)) return false;
  if (id.endsWith("Approval")) return signature.test(quote);
  if (id==="customerNotification") return /\b(?:notify|dispatch|distribute)\b|\bsend\b.{0,60}\bto (?:the )?customers?\b|уведомить|отправ\S*.{0,48}клиент/u.test(quote);
  if (["packagingSpec","spec","drawings","customerNotificationDraft"].includes(id)) return edit.test(quote);
  return true;
}

// A real clause about a different type of change is still the wrong rule.
// Check common explicit conditions in either language without expanding
// them into blanket rules for an entire product line or department.
const triggers=[
  /\bcgs\b/u, /\bclean[ -]?pack\b/u, /\bincoming inspection\b|входн\S* контрол/u,
  /\b(?:vendor|supplier)\b|поставщик/u, /\b(?:carton|packaging|pgs)\b|упаков|короб/u,
  /\b(?:drawing|drawings|csd)\b|черт[её]ж/u,
  /\b(?:discontinu\w*|obsolet\w*|phase[- ]out)\b|сняти\S* с производств/u,
];
function conditionMatches(clause,evidence) {
  const condition=clause.match(/(?:\b(?:when|if|for)\s|(?:^| )при )([^,.;]+)/u)?.[1];
  if (!condition) return true;
  const subjects=triggers.filter(re=>re.test(condition));
  return !subjects.length || subjects.some(re=>re.test(evidence));
}

function excerpt(text,quote) {
  if (typeof quote!=="string" || quote.length>600) return "";
  const value=normalize(quote);
  return value.length>=6 && normalize(text).includes(value) ? quote.trim() : "";
}

// Return only verified excerpts for display. A file observation is the
// model's reading of the file, not independent validation of the original.
export function checkAction(action,byId,observations=[],unread=[]) {
  if (!["required","notRequired"].includes(action.status)) return action;
  const {factId,ruleId,factQuote,ruleQuote,id}=action;
  const fact=byId.get(factId),rule=byId.get(ruleId);
  const file=fact?.kind==="file";
  const content=file ? (!unread.some(f=>f.id===factId) &&
    observations.find(f=>f.id===factId && f.readable)?.text) :
    ["field","comment"].includes(fact?.kind) && fact.text;
  const policy=typeof ruleId==="string" && ["procedure","handbook"].includes(rule?.kind) &&
    !/^(?:coordinator|history):/.test(ruleId) && (!ruleId.startsWith("review:") || ruleId.endsWith(":"+id));
  const citation=policy && excerpt(rule.text,ruleQuote);
  const evidence=content && excerpt(content,factQuote);
  const clause=normalize(citation);
  const cited=action.sources?.includes(factId) && action.sources.includes(ruleId);
  // Prevent quoting only the positive fragment of a negative instruction.
  const full=normalize(rule?.text),at=full.indexOf(clause);
  const prefix=full.slice(Math.max(0,at-64),at).split(/[.;!?]/).at(-1);
  const suffix=full.slice(at+clause.length,at+clause.length+48).split(/[.;!?]/)[0];
  const negative=waiver.test(clause);
  const matrixRoles=/(?:pre[- ]?approval|implementation review|completion notification|предварительное согласование)\s*[:·]/u;
  const ambiguous=/\?|\b(?:might|maybe|possibly|optional|may|if needed|if applicable|as appropriate|whether)\b|при необходимости|возможно|нужно ли/u;
  if (cited && citation && evidence && applicable(id,clause) && !ambiguous.test(clause) &&
      !matrixRoles.test(prefix+clause) && conditionMatches(clause,normalize(evidence)) &&
      !(action.status==="required" && waiver.test(normalize(evidence))) &&
      negative===(action.status==="notRequired") &&
      (negative || !waiver.test(prefix+clause+suffix))) {
    return {...action,aiEvidence:{fact:evidence,rule:citation,source:fact.label+" · "+rule.label,file}};
  }
  const warning=t("Не удалось сверить факт ECN и правило для этого шага. Проверь применимость вручную.",
    "The ECN fact and the rule for this step could not be verified. Check applicability manually.");
  return {id,status:"check",text:warning,sources:action.sources || [],aiEvidence:{warning}};
}
