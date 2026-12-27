import { t } from "../i18n.js";
import { clean } from "../rules/topics.js";
import { observedActions } from "./history.js";
import { detectImpacts } from "./impact.js";
import { actionStats, observedEvent } from "./similar.js";
import { profile } from "./study.js";
import { matrixGuidance } from "./matrix.js";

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
// Broader evidence is only a suggestion. Require twice the usual sample
// and more consistency than for the same work at the same site.
const broadMinimum=2*minimum;

function comparison(group,candidates,info,active,exact,conditional) {
  const keys=scope[group] || [];
  const factors=active.filter(i=>keys.includes(i.id));
  const related=factors.map(i=>i.id);
  const featureIds=group==="drawing" ? ["csd","mfd"] : group==="pgs" ? ["pgs","art"] : [];
  // Purchase order text is sometimes supplied with a new item. Its presence
  // in a precedent is incidental to creation, never a match for a PO-only ECN.
  const comparable=id=>keys.includes(id) &&
    !(id==="poText" && related.includes("newItem") && !related.includes("poText"));
  const relevant=candidates.filter(({c,full,changes})=>full || (
    !info.mixed && related.length && same(related,changes.filter(comparable)) &&
    featureIds.every(id=>info.features.includes(id)===c.features.includes(id))));
  if (!relevant.length) return null;

  // Choose the sample by intake facts and size alone. Missing sites are
  // never local matches, and unknown outcomes remain in every denominator.
  const local=relevant.filter(({c})=>info.site && c.site===info.site);
  const otherSites=relevant.filter(({c})=>c.site && c.site!==info.site);
  const unknownSite=relevant.filter(({c})=>!c.site);
  const independentSites=new Set(otherSites.map(({c})=>c.site)).size;
  const full=local.filter(({c,full})=>full && same(exact,c.exact));
  const tier=full.length>=minimum || full.length===relevant.length ? "exact" :
    local.length>=minimum || local.length===relevant.length ? "local" :
    !local.length && !unknownSite.length && info.site ? "otherSites" : "company";
  // A single different plant is not a company-wide pattern.
  if (tier==="otherSites" && independentSites<2) return null;
  const tiers={exact:full,local,otherSites,unknownSite,company:[...local,...otherSites,...unknownSite]};
  const broad=tier==="company" || tier==="otherSites";
  let pool=tiers[tier];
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
    if (rows.length!==pool.length && (tier!=="exact" || rows.length<minimum)) continue;
    pool=rows;
    matches.push(key);
    labels.push(key==="item" ? t("материал","item") : key==="family" ?
      t("группа изделий","product family") : t("заказчик","customer"));
  }
  tiers[tier]=pool;
  // Preserve same-profile comparisons in legacy archives without any sites.
  // Otherwise require a local anchor or several independent known sites.
  const noSites=!info.site && unknownSite.length===relevant.length;
  const scopeKnown=!broad || noSites && all ||
    !!info.site && pool.length>=broadMinimum && (local.length>0 || independentSites>=2);
  const strong=pool.length>=minimum && !info.manual && !conditional && sameMatrix && scopeKnown &&
    (!info.mixed || (!broad || noSites) && all && active.length>0) &&
    (!group.startsWith("customer") || !info.customer || matches.includes("customer")) &&
    pool.every(({c})=>!c.possible?.length);
  const samples=Object.fromEntries(Object.entries(tiers).map(([key,list])=>[key,list.map(x=>x.c)]));
  return {samples,tier,broad:broad && !noSites,strong,matches,factors:scopeFactors.map(i=>i.id),basis:labels.join(" · ")};
}

function summary({count,total,completed,waived,conflicts}) {
  return {count,total,completed,waived,conflicts,unknown:total-count-waived-conflicts};
}

// Bounded, source-attributed evidence for the model. Do not include raw ECN
// objects, identifiers of contacts, or all archived comments in its input.
export function actionHistory(stats) {
  if (!stats?.learning || !stats.total) return null;
  const {id,learning:{tier,tiers,strong},likely,support,exceptions}=stats;
  const cite=(c,event,counterexample)=>({number:c.number,state:c.actions[id].state,
    source:event.source,quote:event.quote,counterexample});
  const examples=[...support.slice(0,2).map(c=>cite(c,observedEvent(c,id),false)),
    ...exceptions.map(c=>cite(c,observedEvent(c,id) || c.actions[id],true))];
  return {id,tier,tiers,likely,strong,examples};
}

export function stepComparison({row,decision,sections=[],study,clarification,compareReleaseOnly=false}) {
  const intake=clarification?.row || row;
  const matrix=matrixGuidance(intake,sections);
  const info=profile(intake,decision,{compareReleaseOnly});
  const byStep=learnedSteps({row:intake,info,matrix,cases:study?.cases || [],impacts:clarification?.impacts});
  return {matrix,info,byStep};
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
        exact.length && c.exact.length && !same(exact,c.exact) ||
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
    const {samples,broad,...basis}=pool;
    const tiers={};
    let stats;
    for (const [name,rows] of Object.entries(samples)) {
      const sample=actionStats(rows,id,{observedOnly:true});
      tiers[name]=summary(sample);
      if (name===basis.tier) stats=sample;
    }
    const {total,count,completed,conflicts,waived,unknown}=tiers[basis.tier];
    if (broad) {
      // A general trend cannot explain a contradictory or undocumented local
      // case. Retain it for review rather than promoting it to likely.
      if (tiers.local.count!==tiers.local.total) basis.strong=false;
      stats.likely &&= count/total>=.9 && completed/total>=.8;
    }
    stats.likely &&= basis.strong;
    // Keep the public v5 shape compatible with existing reports and clients.
    stats.learning={version:5,algorithmVersion:6,...basis,tiers,completed,waived,conflicts,unknown,coverage:(total-unknown)/total};
    byStep[id]=stats;
  }
  return byStep;
}
