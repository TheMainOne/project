import { digest } from "../ai/knowledge.js";
import { t } from "../i18n.js";
import { APPROVALS, FIELDS } from "../smartsheet.js";
import { addDepartment, contactQuestion, emptyRoute, evidence, stages } from "./evidence.js";

// The coordinator approves departments, not addresses. Only these request
// types have a local matcher. Archive statistics alone cannot enable one.
const types = new Map([["inspection-release","Change"],["inspection-flag","Change"],["cgs-new","New"]]);
const allowed = new Set(APPROVALS.map(([department])=>department));
const clean = value => String(value ?? "").normalize("NFKC").toLowerCase().replaceAll("ё","е").trim().replace(/\s+/gu," ");

export function validateCoordinatorRules(pack) {
  const ids = new Set();
  if (pack?.format !== 1 || !/^[0-9a-f]{64}$/.test(pack.official) || !/^\d+$/.test(pack.sheetId) ||
      !Number.isSafeInteger(pack.version) || pack.version < 1 || !Number.isFinite(Date.parse(pack.confirmedAt)) ||
      !Array.isArray(pack.rules)) throw new Error("Invalid coordinator rule version");
  for (const rule of pack.rules) {
    if (!types.has(rule.id) || ids.has(rule.id) ||
        !Array.isArray(rule.departments) || !rule.departments.length ||
        new Set(rule.departments).size !== rule.departments.length || rule.departments.some(d=>!allowed.has(d)) ||
        ![rule.title,rule.reason].every(copy=>[copy?.ru,copy?.en].every(s=>typeof s==="string" && s.trim())) ||
        !Array.isArray(rule.examples) || !rule.examples.length || rule.examples.some(n=>!/^\d{8}-\d{2}$/.test(n)))
      throw new Error("Invalid coordinator approval rule");
    ids.add(rule.id);
  }
  return {...pack,hash:digest(pack)};
}

export function activeCoordinatorRules(config,official) {
  if (!config.jarvisEnabled || config.jarvisLearningEnabled===false) return null;
  const pack=config.knowledgeSource?.coordinatorRules?.();
  return pack && pack.official===official && pack.sheetId===String(config.sheetId) ? pack : null;
}

// A completed inspection does not prove that a lot was accepted. Require
// positive acceptance and an explicit release in the same, single-purpose ECN.
const accepted = /^(?:the |first |the first )?(?:three|3) (?:manufacturing |production )?(?:lots|batches) (?:have been |are |were )?(?:accepted|approved)$/;
const release = /^(?:please )?(?:remove|clear|unset|disable|lift) (?:(?:this |the )?(?:item |material )?from )?(?:the )?(?:flag (?:for|from) )?(?:incoming inspection|inspection flag|post to insp\.? stock)(?: flag)?$/;
const historicRelease = /^(?:(?:does not (?:need|have|require)|no longer needs) to be flagged (?:for inspection|to inspect stock)|(?:does not require|no longer requires) (?:(?:the |a )?(?:inspection )?flag(?: for inspection| to inspect stock)?|inspection))$/;
const receipt = /^can be receiv(?:ed|ing)(?: in)? without (?:a )?(?:the )?q[ -]?block$/;
const acceptedRu = /^(?:(?:первые )?(?:три|3) (?:производственные )?партии (?:успешно )?приняты|приняты (?:первые )?(?:три|3) партии)$/u;
const releaseRu = /^(?:прошу |пожалуйста )?(?:снять|снимите|убрать|уберите|удалить) (?:флаг |признак )?(?:входно(?:го|й) контрол[ья]|incoming inspection)$/u;
const completed=/^(?:(?:we (?:have )?|have )(?:already )?completed (?:the )?inspections? (?:of|on|for) (?:the )?(?:first )?(?:three|3) (?:lots|batches)|(?:the )?inspections? (?:of|on|for) (?:three|3) (?:lots|batches) (?:have been |are |were )?completed|проверки (?:трех|3) партий завершены)$/u;
function releaseScope(text) {
  const parts=text.replace(/post to insp\. stock/g,"post to insp stock")
    .replace(/(?:^|[\s,.!;])(?:thank you|thanks|спасибо)[!. ]*$/u,"").trim()
    .replace(/после приемки (?:первых )?(?:трех|3) партий/gu,", три партии приняты")
    .split(/\s*(?:[,.!;:–—]+| - |\b(?:and|after|because|as|since)\b| и | после )\s*/u).filter(Boolean);
  const action=p=>release.test(p)||releaseRu.test(p)||historicRelease.test(p);
  const confirmed=p=>accepted.test(p)||acceptedRu.test(p);
  if (!(inspection.test(text) || /\b(?:flagged|flag|q[ -]block)\b/.test(text)) ||
      !parts.some(action) || !parts.every(p=>confirmed(p)||action(p)||completed.test(p)||
        receipt.test(p)||/^(?:three )?inspection reports (?:are )?attached$/.test(p))) return null;
  return parts.some(confirmed) ? "accepted" : "verify";
}

// The downstream review depends on the request to remove the flag, not on
// the Pre-Approval status or on proof that the lots have been accepted.
export function requestsInspectionRelease(row) {
  if (clean(row.ecnType)!=="change") return false;
  const text=clean(row.description).replace(/^["'“”«»]+|["'“”«»]+$/gu,"").trim();
  if (releaseScope(text)) return true;
  // A second, independent task in the description must not hide a release.
  return text.split(/(?<=[.!])\s+|[;\n]+/u).some(part=>{
    if (/\?|\b(?:if|unless|not|don't|never|whether|cancel|example|previous|prior|may|reference)\b|(?:^| )(?:не |если |отмен)/u.test(part)) return false;
    return /^(?:please )?(?:remove|clear|unset|disable|lift|unflag) (?:(?:this |the )?(?:item |material )?(?:\d+ )?from )?(?:the )?(?:flag (?:for|from) )?(?:incoming inspection|inspection flag|post to insp\.? stock)(?: flag)?(?=$|[,.!]| (?:after|as|because|since|for |on |and ))/u.test(part) ||
      /^(?:прошу |пожалуйста,? )?(?:снять|снимите|убрать|уберите|удалить) (?:флаг |признак )?(?:входно(?:го|й) контрол[ья]|incoming inspection)(?:[,.! ]|$)/u.test(part);
  });
}

const inspection = /\bincoming inspection\b|\binspection flag\b|\bpost to insp\.? stock\b|входн(?:ой|ого|ом|ый) контрол/iu;
const defects = [
  /\b(?:defect\w*|failure\w*|failed|damage\w*|reject\w*|complaints?|scar|non[- ]?conform\w*|out of spec\w*)\b/,
  /\b(?:contamin\w*|debris|residue|particles?|particulate|cleanliness|black marks?|black spots?|discolou?r\w*)\b/,
  /\b(?:chips?|chipped|cracks?|cracked|broken|breakage|missing|holes?|mold\w*|malformed|deformed|deformation|short shots?|burn marks?|leaks?|leakage|scratches|wrong|incorrect|uneven|split|partial cases?|fitment)\b/,
  /дефект|брак|претензи|жалоб|поврежд|загрязн|несоответств|трещин|скол/u,
];
const hasDefect=text=>defects.some(pattern=>pattern.test(text));
const moreWork = [
  /\b(?:po text|purchase order|bom|routing|rework|hold|quarantine|qa block|production|packaging change|supplier change|change supplier|notify|allocate|sort|separat\w*)\b/,
  /\b(?:replace|revise|remove|delete|release|discontinue|update|create|modify|change|send|set up|exclude|without approval)\b/,
  /\b(?:do not|don't|must not|instead|except|unless|cancel|skip|but|also|additional work|then)\b/,
  /не (?:надо|нужно|требуется|ставить|устанавливать)|запрет|снять|убрать|удалить|заменить|изменить|уведомить|также|дополнительно|создать|обновить|отправить/u,
];
const flag = /^(?:please )?(?:flag (?:(?:this |the )?(?:item|material) )?for incoming inspection|(?:set|enable|add|apply) (?:the )?(?:incoming inspection flag|flag for incoming inspection)|(?:place|put) (?:this |the )?(?:item |material )?on incoming inspection)(?:[.!]|$| and )/;
const textOnly = /^(?:please )?add (?:the )?(?:following |below )?(?:(?:inspection )?text (?:to|for) (?:the )?incoming inspection(?: flag)?|incoming inspection text)(?:[.:]|$)/;
const flagRu = /^(?:прошу |пожалуйста,? )?(?:поставить|установить|добавить|поставьте|установите|добавьте) (?:флаг|текст|признак) (?:входного контроля|incoming inspection)(?:[.!:]|$| и )/u;
function typicalFlag(text) {
  if (moreWork.some(pattern=>pattern.test(text))) return false;
  const prefix=text.match(flag) || text.match(textOnly) || text.match(flagRu);
  if (!prefix) return false;
  const rest=text.slice(prefix[0].length).trim();
  if (!rest) return true;
  if (/\band (?:add|check|review|set)\b| и проверить/iu.test(rest)) return false;
  if (/(?: and | и )$/.test(prefix[0]))
    return /^(?:(?:please )?(?:add|place|state) (?:the )?(?:below|following|text below) (?:to|in|into) (?:the )?inspection text|(?:add|include) (?:the )?(?:following )?(?:inspection )?text|добавить текст(?: входного контроля)?)(?:[,:.!]|$)/u.test(rest);
  return textOnly.test(text) || flagRu.test(text) || /^(?:add (?:the )?(?:following |below )?inspection text|inspection text)[.:]/.test(rest);
}

const cgs = /\b(?:cgs|custom glass shop)\b/i;
const createCgs = /^(?:(?:please |kindly )?(?:set ?up|create|assign|add|issue|generate) (?:these |a |the )?(?:new )?|new )(?:cgs |custom glass shop )?(?:part numbers?|material numbers?|item numbers?|skus?|items?|materials?|parts?)\b/;
const createCgsRu = /^(?:(?:прошу |пожалуйста,? )?(?:создать|создайте|завести|заведите|присвоить) (?:нов[а-я]+ )?|нов[а-я]+ )(?:cgs )?(?:номер|материал|позици|артикул)/u;
const otherCgsWork = /\b(?:cancel|skip|exclude|instead|without pricing|no pricing|do not|don't|not required|unnecessary|reactivat\w*|discontinu\w*|obsolete|delete|replace|revise|update|change|modify|bom|routing|remove|except|only engineering)\b|не (?:нуж|надо|треб|созда)|без (?:pricing|отдела)|исключ|заменить|изменить|отменить|обновить/iu;
function classify(type,text) {
  if (type==="new" && cgs.test(text) && (createCgs.test(text) || createCgsRu.test(text)))
    return {id:"cgs-new",manual:otherCgsWork.test(text)||inspection.test(text)};
  if (type!=="change") return null;
  const scope=releaseScope(text);
  if (scope) return {id:"inspection-release",manual:scope!=="accepted",scope};
  if (!inspection.test(text)) return /(?:three|3) manufacturing lots have been accepted/.test(text)
    ? {id:"inspection-release",manual:true} : null;
  const remove=/\b(?:remove|clear|disable|unset|lift|unflag)\b|снять|убрать|удалить/iu.test(text);
  return {id:remove ? "inspection-release" : "inspection-flag",manual:remove || !typicalFlag(text)};
}

export function coordinatorDecision(row,pack,acceptance) {
  if (!pack || clean(row.status)!=="initial review" || !clean(row.ecnNumber)) return null;
  const text=clean(row.description).replace(/^["'“”«»]+/u,"").trim();
  const match=classify(clean(row.ecnType),text);
  if (!match) return null;
  const rule=pack.rules.find(r=>r.id===match.id);
  if (!rule) return null;
  // Never overwrite prior assignments or infer the contents of attachments.
  const notes=row.fields?.some(f=>/^comments?\s*\/\s*updates$/i.test(f.title?.trim()) && clean(f.value));
  const blocked=!!notes || !!row.discussions?.some(d=>d.comments?.length) ||
    !!row.approvals?.some(a=>a.contacts?.length && !rule.departments.includes(a.department)) ||
    (rule.id!=="cgs-new" && (hasDefect(text) || !!row.attachments?.some(f=>hasDefect(clean(f.name).replaceAll("_"," ")))));
  const decision={rule,manual:match.manual || blocked,version:pack.version,hash:pack.hash};
  if (match.scope && !blocked && acceptance) {
    if (acceptance.status==="verified") return {...decision,manual:false,acceptance};
    if (match.manual || acceptance.status!=="absent") return {...decision,manual:true,acceptance};
  }
  return decision;
}

export function coordinatorText(decision) {
  if (decision.reviewed && decision.manual) return t(
    "Проверь маршрут вручную. Условия заявки, дополнительные указания или пересекающиеся правила требуют проверки.",
    "Review this route manually. Check additional instructions, overlapping rules and missing context.");
  if (decision.manual) return decision.rule.id==="cgs-new" ?
    t("Сверь состав работ и согласующих CGS вручную. В заявке есть дополнительные условия.",
      "Review the CGS scope and approvers manually. This request includes additional conditions.") :
    t("Проверь Incoming Inspection вручную. Уточни причину контроля, приёмку партий и дополнительные действия. Сверь строку 40 DWKID-7206.",
      "Review Incoming Inspection manually. Check the inspection reason, lot acceptance and any additional actions against DWKID-7206 row 40.");
  const {rule}=decision;
  return t(rule.reason.ru,rule.reason.en);
}

// Display the same source in Learning and Chat. This is read-only guidance,
// never a synthetic correction or an invented Smartsheet approval.
export function coordinatorGuidance(pack,row,result) {
  if (!pack) return [];
  const decision=row && coordinatorDecision(row,pack,result?.intake?.resolution?.acceptance);
  if (row && !decision) return [];
  return (row ? [decision.rule] : pack.rules).map(rule=>({
    id:"coordinator:"+rule.id,kind:"approval",category:"approval",coordinator:true,
    status:"published",version:pack.version,at:pack.confirmedAt,
    title:t(rule.title.ru,rule.title.en),type:types.get(rule.id),
    text:coordinatorText(decision || {rule}),departments:decision?.manual ? [] : rule.departments,
    sources:rule.examples.map(number=>({number})),
  }));
}

export function coordinatorPlan(ctx) {
  const {coordinator:decision,row,groups}=ctx;
  if (!decision) return null;
  const {rule,version}=decision;
  const title=t(rule.title.ru,rule.title.en);
  const label=t("Решение координатора","Coordinator decision")+" · "+title+" · v"+version;
  const note=coordinatorText(decision);
  const route=emptyRoute(),choices=[];
  const review={status:"NEEDS_HUMAN_REVIEW",method:"coordinator",id:rule.id,version};
  if (decision.manual) return {...route,choices,note,review};
  const source={id:"coordinator:"+rule.id,label};
  const fact={id:"field:"+FIELDS.description,label:"Description of Change"};
  const proof=evidence(source,note,fact,row.description,note);
  route.rules.push(proof);
  for (const department of rule.departments) {
    const group=groups.find(g=>g.department===department);
    if (!group) return {...emptyRoute(),choices:[],review,note:t("Сверь справочник подразделений.","Check the department directory.")};
    addDepartment(route,stages[0],department,proof);
    if (!group.current) route.questions.push(contactQuestion(department));
    choices.push({department,email:group.current || "",reason:note,source:label,evidence:[proof]});
  }
  return {...route,choices,note,review:{...review,status:"RULE_APPLIED"}};
}
