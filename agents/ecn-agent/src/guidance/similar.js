import { clean } from "../rules/topics.js";
import { t } from "../i18n.js";
import { positive } from "./study.js";

const tokens=text=>new Set((clean(text).match(/\p{L}{3,}/gu)||[]).filter(x=>
  !/^(?:for|have|from|this|the|that|been|please|and|with|see|are|need|attached|items?|material|will|update|change|number|new|following|file|data|ecn|request|part|per|has|dwk|sap)$/.test(x)));
const sameFeatures=(a,b)=>a.features.join(".")===b.features.join(".");

export function cohort(info,number,description,matrix,cases) {
  const available=cases.filter(c=>(!info.type || c.type===info.type) && clean(number)!==clean(c.number) &&
    !(info.site && c.site && info.site!==c.site));
  if (info.features.includes("adhesive") && !matrix.matches.length)
    return {rows:available.filter(c=>c.features.includes("adhesive")),strong:false,
      basis:t("упоминание клея, проверь применение","adhesive mentioned, check application")};
  if (info.id==="reactivate" && info.type!=="change")
    return {rows:cases.filter(c=>c.id==="reactivate" && clean(number)!==clean(c.number) &&
      !(info.site && c.site && info.site!==c.site)),strong:false,
      basis:t("возобновление выпуска, разные типы ECN","reactivation across ECN types")};
  const byTopic=available.filter(c=>c.key===info.key);
  const comparable=byTopic.filter(c=>sameFeatures(c,info));
  const lines=matrix.matches.map(m=>m.line);
  const inMatrix=c=>c.lines.some(n=>lines.includes(n));
  const exact=matrix.matches.filter(m=>m.confidence==="exact").map(m=>m.line);
  const topicKnown=!info.id.startsWith("other-");
  const specific=topicKnown && !info.manual && !!info.type;
  const words=tokens(description);
  function overlap(c) {
    const other=tokens(c.description);
    const count=[...words].filter(w=>other.has(w)).length;
    return count>=2 && count/Math.sqrt(words.size*other.size)>=0.55;
  }
  const choices=[];
  if (topicKnown) {
    if (info.item) choices.push([comparable.filter(c=>c.item===info.item),t("тот же материал","same item")]);
    if (info.site) choices.push([comparable.filter(c=>c.site===info.site),t("та же площадка","same site")]);
    if (info.customer) choices.push([comparable.filter(c=>c.customer===info.customer),t("тот же заказчик","same customer")]);
    if (exact.length) choices.push([comparable.filter(c=>exact.every(n=>c.exact.includes(n))),t("та же строка матрицы","same matrix row")]);
    if (info.mixed || comparable.length>20) choices.push([comparable.filter(overlap),t("похожее описание работ","similar work description")]);
    if (info.family) choices.push([comparable.filter(c=>c.family===info.family),t("та же группа изделий","same product family")]);
    choices.push([comparable,t("тот же состав работ","same work profile")]);
  }
  const close=choices.find(([list])=>list.length>=6);
  if (close) return {rows:close[0],basis:close[1],strong:specific};
  // Broader comparisons remain visible as examples only. Never pool the
  // miscellaneous bucket or assign a route on the basis of a shared keyword.
  let rows=topicKnown ? comparable : [];
  let basis=t("тот же состав работ","same work profile");
  if (rows.length<3 && lines.length) {
    const scoped=available.filter(c=>inMatrix(c) && (c.key===info.key || exact.some(n=>c.exact.includes(n))));
    if (scoped.length>rows.length) {rows=scoped;basis=t("похожие случаи по матрице","related matrix cases");}
  }
  if (rows.length<3) {
    const similar=available.filter(overlap);
    if (similar.length>rows.length) {rows=similar;basis=t("сходство описаний","similar descriptions");}
  }
  if (rows.length<3 && topicKnown && byTopic.length>rows.length) {
    rows=byTopic;basis=t("та же тема, разный состав работ","same topic, different scope");
  }
  return {rows,basis,strong:false};
}

export function rankedRoutes(rows) {
  const votes=new Map();
  const eligible=rows.filter(c=>c.route.length);
  for (const c of eligible) {
    const key=c.route.join("|");
    if (!votes.has(key)) votes.set(key,{departments:c.route,count:0,total:eligible.length,rows:[]});
    const v=votes.get(key);
    v.count++;
    v.rows.push(c);
  }
  return [...votes.values()].sort((a,b)=>b.count-a.count);
}

export function actionStats(rows,id) {
  const support=rows.filter(c=>positive(c.actions[id]));
  const count=support.length,total=rows.length;
  const countState=state=>rows.filter(c=>c.actions[id]?.state===state).length;
  const completed=countState("completed"),waived=countState("notRequired"),conflicts=countState("conflict");
  const signatures=new Map();
  for (const c of support) {
    const names=c.actions[id].departments.join(", ");
    if (names) signatures.set(names,(signatures.get(names)||0)+1);
  }
  const groups=[...signatures].sort((a,b)=>b[1]-a[1]);
  return {id,support,count,total,completed,waived,conflicts,groups,exception:rows.find(c=>c.actions[id]?.state==="notRequired"),
    likely:total>=6 && count/total>=0.8 && completed/total>=0.7 && !conflicts && !waived &&
      !["purchasingPlanning","coverLetter"].includes(id)};
}

// Some tasks have their own consistent follow-up irrespective of incidental
// nouns in the description. Keep a separate denominator for that step.
const comparableSteps={
  "cgs-new":["purchasing"],mro:["purchasing"],stockroom:["purchasing"],
  "inspection-release":["purchasing"],source:["purchasing"],"where-used":["purchasing"],
  rate:["planning"],routing:["planning"],"pack-spec":["packagingSpec","packagingSpecApproval","packagingSpecRelease"],
  "private-label":["packagingSpec","packagingSpecApproval"],
};

export function stepStats(info,number,cases,sample) {
  const ids=comparableSteps[info.id];
  if (!ids) return {};
  const pool=cases.filter(c=>c.id===info.id && c.type===info.type && clean(c.number)!==clean(number) &&
    !(info.site && c.site && info.site!==c.site));
  if (pool.length<6) return {};
  return Object.fromEntries(ids.map(id=>{
    const full=actionStats(pool,id),local=actionStats(sample.rows,id);
    if (sample.strong && local.total>=8) return [id,local];
    if (local.waived || local.conflicts || (local.total>=3 && local.count/local.total<.5)) full.likely=false;
    return [id,{...full,byTopic:true}];
  }));
}
