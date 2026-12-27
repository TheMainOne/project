import { t } from "../i18n.js";
import { clean } from "../rules/topics.js";
import { observedActions } from "./history.js";
import { detectImpacts } from "./impact.js";
import { actionStats } from "./similar.js";

// These are comparison dimensions, never mandates. A change of supplier can
// matter to Purchasing while a changeover after depletion matters to Planning.
// Separate outcomes (draft/signature/dispatch etc.) share a pool, never a vote.
const scope={
  purchasing:["purchased","inHouse","vendor","poText","adhesive","component","newItem","mro","cgs","inspection","inspectionRelease","discontinue","reactivate"],
  planning:["depletion","routing","rate","component","inHouse","packaging","discontinue","reactivate","newItem"],
  drawing:["drawing","formFitFunction","component","artwork","adhesive"],
  pgs:["packaging","packagingSpec","artwork","component","customerApproval"],
  spec:["specification","shelfLife","formFitFunction","adhesive","component"],
  customer:["customerApproval","customerNotification","formFitFunction","packaging","artwork","discontinue","reactivate","vendor"],
  bom:["component","packaging","adhesive","whereUsed"],
  costRoll:["component","rate","routing","cost","price"],
};
function dimensions(id) {
  if (id.startsWith("customer")) return "customer";
  if (id.startsWith("packagingSpec")) return "pgs";
  if (id.startsWith("spec")) return "spec";
  if (id.startsWith("drawing")) return "drawing";
  if (["pir","sourceList"].includes(id)) return "purchasing";
  return Object.hasOwn(scope,id) ? id : "full";
}

const same=(a,b)=>a.length===b.length && a.every(x=>b.includes(x));
// A review named in the archived description is not an independent predictor
// of that review. Only intake facts select rows, before consulting outcomes.
const inputs=ids=>ids.filter(id=>id!=="planning" && id!=="purchasing");
const opposite=(a,b,x,y)=>a.includes(x) && b.includes(y) || a.includes(y) && b.includes(x);
const minimum=6;

function comparison(group,candidates,info,active,exact,conditional) {
  const keys=scope[group] || [];
  const factors=active.filter(i=>keys.includes(i.id));
  const related=factors.map(i=>i.id);
  const featureIds=group==="drawing" ? ["csd","mfd"] : group==="pgs" ? ["pgs","art"] : [];
  const relevant=candidates.filter(({c,full,changes})=>full || (
    !info.mixed && related.length && same(related,changes.filter(id=>keys.includes(id))) &&
    featureIds.every(id=>info.features.includes(id)===c.features.includes(id))));
  if (!relevant.length) return null;

  // Widen only on sample size. Never seek a subgroup with better outcomes.
  // Keep even cases with unknown outcomes in the denominator.
  const strict=relevant.filter(({c})=>(!info.site || c.site===info.site) && same(exact,c.exact));
  const full=strict.filter(x=>x.full);
  let pool=full.length>=minimum || (full.length && strict.length<minimum) ? full : strict;
  if (!pool.length) pool=relevant;
  const matches=["type","topic"];
  const labels=[t("тип и тема ECN","ECN type and topic")];
  const sameSite=pool.every(({c})=>c.site===info.site);
  const sameMatrix=pool.every(({c})=>same(exact,c.exact));
  if (info.site && sameSite) {matches.push("site"); labels.push(t("площадка ","site ")+info.site);}
  if (exact.length && sameMatrix) {matches.push("matrix"); labels.push("DWKID-7206 §"+exact.join(", "));}
  const all=pool.every(x=>x.full);
  const scopeFactors=all ? active : factors;
  if (all) {matches.push("scope");labels.push(t("состав работ","work scope"));}
  labels.push(...scopeFactors.map(i=>i.label));
  const narrow=group==="customer" ? ["customer","item","family"] : ["item","customer","family"];
  for (const key of narrow) {
    if (!info[key]) continue;
    const rows=pool.filter(({c})=>c[key]===info[key]);
    if (rows.length<minimum && rows.length!==pool.length) continue;
    pool=rows;
    matches.push(key);
    labels.push(key==="item" ? t("материал","item") : key==="family" ?
      t("группа изделий","product family") : t("заказчик","customer"));
  }
  // Manual/conditional changes, incomplete site or matrix matches and mixed
  // requests without a matching full combination can only be examples.
  const strong=pool.length>=minimum && !info.manual && !conditional && sameSite && sameMatrix &&
    (!info.mixed || all && active.length>0) &&
    (!group.startsWith("customer") || !info.customer || matches.includes("customer")) &&
    pool.every(({c})=>!c.possible?.length);
  const rows=pool.map(x=>x.c);
  return {rows,strong,matches,factors:scopeFactors.map(i=>i.id),basis:labels.join(" · ")};
}

export function learnedSteps({row,info,matrix,cases,impacts=[]}) {
  if (!cases.length || !info.type || info.id.startsWith("other-")) return {};
  const detected=detectImpacts(row,info.id==="inspection-release");
  const facts=[...new Map([...detected,...impacts].map(i=>[i.id,i])).values()];
  const active=facts.filter(i=>!i.conditional && !["planning","purchasing"].includes(i.id));
  const changes=active.map(i=>i.id);
  const exact=matrix.matches.filter(m=>m.confidence==="exact").map(m=>m.line);
  const number=clean(row.ecnNumber || row.number);
  const candidates=[];
  for (const c of cases) {
    if (c.type!==info.type || c.id!==info.id || c.mixed!==info.mixed || !c.number || clean(c.number)===number ||
        !Array.isArray(c.exact) || !Array.isArray(c.features) || !Array.isArray(c.impacts) || !c.actions ||
        info.site && c.site && c.site!==info.site || exact.length && c.exact.length && !same(exact,c.exact) ||
        opposite(info.features,c.features,"custom","catalog") || opposite(changes,c.impacts,"inHouse","purchased")) continue;
    const prior=inputs(c.impacts);
    candidates.push({c,changes:prior,full:same(prior,changes) && same(info.features,c.features)});
  }
  if (!candidates.length) return {};
  const pools=new Map(),byStep={};
  for (const id of observedActions) {
    const group=dimensions(id);
    if (!pools.has(group)) pools.set(group,comparison(group,candidates,info,active,exact,facts.some(i=>i.conditional)));
    const pool=pools.get(group);
    if (!pool) continue;
    const {rows,...basis}=pool;
    const stats=actionStats(rows,id,{observedOnly:true});
    const {total,count,completed,conflicts,waived}=stats;
    const unknown=total-count-waived-conflicts;
    stats.likely &&= basis.strong;
    stats.learning={version:5,...basis,completed,waived,conflicts,unknown,coverage:(total-unknown)/total};
    byStep[id]=stats;
  }
  return byStep;
}
