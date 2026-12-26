import {t} from "../i18n.js";
import {clean} from "../rules/topics.js";
import {matrixGuidance} from "../guidance/matrix.js";
import {cohort,rankedRoutes} from "../guidance/similar.js";
import {profile} from "../guidance/study.js";

const phrase=text=>clean(text).replace(/(?:[.! ]+(?:thank you|thanks|спасибо))?[.! ]*$/u,"");

// Use the same scope guard for published archive prose and study examples.
// Sharing a matrix row does not make a release equivalent to adding a flag.
export function inspectionMatch(row,decision,info=profile(row,decision)) {
  if (!info.id.startsWith("inspection-")) return ()=>true;
  const conditional=info.manual || decision?.manual;
  const description=phrase(row.description);
  return c=>(c.key || profile(c).key)===info.key && (!conditional || phrase(c.description)===description);
}

// The compact study contains only unique closed cases. Its route field is
// populated only when every recorded Pre-Approval decision was approved.
// Never infer a vote from a contact, comment or any later stage.
export function intakeHistory(row,official,study,decision) {
  if (!official?.version || study?.official!==official.version || !study.cases?.length) return null;
  const info=profile(row,decision);
  const matrix=matrixGuidance(row,official.sections);
  const exact=matrix.matches.filter(m=>m.confidence==="exact").map(m=>m.line);
  const text=phrase(row.description);
  const number=clean(row.ecnNumber);
  const relevant=inspectionMatch(row,decision,info);
  const candidates=study.cases.filter(c=>{
    if (!c.number || clean(c.number)===number || c.type!==info.type ||
        (info.site && c.site && info.site!==c.site)) return false;
    if (!relevant(c)) return false;
    if (exact.length && c.exact.length && !exact.every(n=>c.exact.includes(n))) return false;
    return true;
  });
  const similar=cohort(info,row.ecnNumber,row.description,matrix,candidates);
  const eligible=similar.rows.length;
  const ranked=similar.rows.filter(c=>c.route.length).map(c=>({
    c,priority:[
      c.key===info.key, c.features.join(".")===info.features.join("."),
      !!info.site && c.site===info.site, phrase(c.description)===text,
      !!info.item && c.item===info.item, exact.length>0 && exact.every(n=>c.exact.includes(n)),
      !!info.customer && c.customer===info.customer, !!info.family && c.family===info.family,
    ],
  })).sort((a,b)=>{
    for (const [i,flag] of a.priority.entries()) if (flag!==b.priority[i]) return flag ? -1 : 1;
    return String(b.c.completed || "").localeCompare(a.c.completed || "") || a.c.number.localeCompare(b.c.number);
  }).map(entry=>entry.c);
  const confirmed=ranked.length;
  const votes=rankedRoutes(ranked).slice(0,3);
  const strong=Boolean(!decision?.manual && similar.strong && !info.mixed && !info.manual &&
    votes[0]?.count>=5 && votes[0].count/confirmed>=.8 && confirmed/eligible>=.8);

  // Count the entire cohort before limiting prompt size. Reserve a place for
  // dissenting examples even when all of the closest matches agree.
  const selected=new Set(votes.map(v=>v.rows[0]));
  for (const c of ranked) {
    if (selected.size>=8) break;
    selected.add(c);
  }
  const routes=votes.map(v=>({departments:v.departments,count:v.count,
    examples:v.rows.filter(c=>selected.has(c)).slice(0,2).map(c=>c.number)}));
  const conditional=info.id.startsWith("inspection-") && (info.manual || decision?.manual);
  const basis=conditional ? t("то же описание, требуется проверка условий","same description, verify the conditions") : similar.basis;
  return {strong,eligible,confirmed,routes,rows:ranked.filter(c=>selected.has(c)),basis};
}
