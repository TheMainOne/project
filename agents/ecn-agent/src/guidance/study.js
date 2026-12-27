import { contactKey } from "../archive/analysis.js";
import { canonicalDepartments } from "../learning/intent.js";
import { classify, clean, dimensions, topicById } from "../rules/topics.js";
import { digest } from "../ai/knowledge.js";
import { recordedWork, buildActionMatrix } from "./history.js";
import { reconstructCase } from "./timeline.js";
import { detectImpacts } from "./impact.js";
import { matrixGuidance } from "./matrix.js";

export const revision = 2;
export const positive = x => ["requested","pending","completed"].includes(x?.state);
const excerpt = text => String(text || "").replace(/@?[\w.+-]+@[\w.-]+\.[a-z]+/gi,"[…]")
  .replace(/\s+/g," ").trim().slice(0,240);
const safeLink = url => /^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=\d+$/.test(url) ? url : "";
const field = (r,name) => clean(r.fields?.find(f=>clean(f.title)===name)?.value);

// Attributes available at intake only. Do not predict an approval from the
// people assigned, final status, implementation log or completed reviews.
export function profile(row,decision,{compareReleaseOnly=false}={}) {
  // A verified release belongs with accepted-lot precedents. Keep the
  // text-only classifier conservative for backtests and unresolved requests.
  let {id,mixed}=compareReleaseOnly || decision?.acceptance?.status==="verified" ?
    {id:"inspection-release",mixed:false} : classify(row);
  const {site,customer,family,item}=dimensions(row);
  const words=clean(row.description);
  if (/^(?:please )?(?:reactivat(?:e|ion of)|re-activate|reinstate)\b(?! (?:the )?(?:drawing|print|document|specification|csd|mfd)\b)/.test(words)
      && id!=="reactivate") {
    id="reactivate";
    mixed=true;
  }
  const features=[
    ["pgs",/\b(?:pgs|(?:pack(?:age|aging|ing)?|pkg) spec(?:ification)?s?)\b/],
    ["art",/\b(?:art ?work|logo|rebrand\w*|branding)\b/],
    ["csd",/\b(?:csds?|customer drawings?)\b/],
    ["mfd",/\b(?:mfd|manufacturing drawings?)\b/],
    ["bom",/\b(?:boms?|bill of materials?)\b/],
    ["routing",/\broutings?\b/],["tubing",/\btubing\b/],
    ["supplier",/\b(?:vendors?|suppliers?|source change|sourcing)\b/],
    ["adhesive",/\b(?:adhesives?|glue)\b/],
    ["alternate",/\b(?:alternat\w+|substitut\w+)\b/],
    ["quality",/\b(?:inspection|qa block|q[- ]block|post to insp)\b/],
    ["reactivate",/\b(?:re-?activat\w*|reinstate\w*)\b/],
    ["discontinue",/\b(?:discontinu\w*|obsolet\w*|phase out)\b/],
    ["custom",/\b(?:custom|oem|private label)\b/],
    ["catalog",/\bcatalog(?:ue)?\b/],
    ["label",/\b(?:labels?|labell?ing)\b/],
    ["pack",/\b(?:packag\w*|carton\w*|pallet\w*|case pack|box(?:es)?)\b/],
    ["cg",/\b(?:cgs|custom glass shop)\b/],
  ].filter(([,re])=>re.test(words)).map(([tag])=>tag);
  const type=clean(row.ecnType), mode=topicById(id)?.mode;
  const key = type+"|"+id+"|"+Number(mixed);
  return {key,id,mixed,type,features,site,family,manual:mode==="manual",
    customer:customer && !/^(?:n\/?a|none|dwk|all|multiple|various|see\b)/.test(customer) ? digest(customer) : "",
    item:/^(?=.*\d)[a-z0-9._/-]{3,80}$/.test(item) ? digest(item) : "",
    effective:field(row,"effective when") || clean(row.implementation)};
}

function compactAction({action,state,departments,evidence}) {
  const positiveEvidence=evidence.filter(positive);
  const best=positiveEvidence.find(e=>e.source==="discussion" && e.state==="completed") ||
    positiveEvidence.find(e=>e.source==="discussion") || positiveEvidence[0] || evidence[0];
  return [action,{state,departments,source:best?.source,quote:excerpt(best?.quote),
    written:evidence.some(e=>positive(e) && ["note","discussion"].includes(e.source))}];
}

export function buildGuidanceStudy({rows,counts},{version,official,sections,sheetId,archiveSheetId,now=Date.now()}) {
  const totals={rows:rows.size,...counts,closed:0,excluded:0,incomplete:0,duplicates:0,
    eligible:0,routes:0,withActions:0,withSite:0,matchedMatrix:0,exactMatrix:0};
  const numbers=new Map(), cases=[], excluded=[];
  for (const r of rows.values()) {
    const n=clean(r.number);
    numbers.set(n,(numbers.get(n)||0)+1);
  }
  for (const r of rows.values()) {
    // Account for every row, including unsuccessful and duplicated requests.
    const n=clean(r.number);
    if (r.closed) totals.closed++;
    const why=!r.closed ? "excluded" : !n || !clean(r.description) ? "incomplete" :
      numbers.get(n)!==1 ? "duplicates" : "";
    const signals=recordedWork(r);
    const history=reconstructCase(r,signals);
    if (why) {
      totals[why]++;
      excluded.push({rowId:r.id,number:r.number,reason:why,status:r.status,link:safeLink(r.link),history,
        actions:signals.map(a=>[a.action,a.state])});
      continue;
    }
    const info=profile(r);
    const pre=(r.decisions || []).filter(d=>d.stage==="Pre-Approval");
    const route=pre.every(d=>clean(d.decision)==="approved") &&
      canonicalDepartments(pre.map(d=>d.department)) || [];
    const contacts=route.map(dept=>{
      const d=pre.find(p=>p.department===dept);
      return contactKey(d.contactEmail ?? d.contact);
    });
    // Separate completed implementation reviews from Pre-Approval contacts.
    // Keep only keys that can be matched against today's department directory.
    const reviewContacts={};
    for (const action of ["purchasing","planning"]) {
      if (!r.decisions?.some(d=>d.stage==="Implementation Review" &&
          clean(d.department)===action && clean(d.decision)==="reviewed")) continue;
      const reviewer=r.fields?.find(f=>clean(f.title)===action);
      const key=contactKey(reviewer?.reviewEmail ?? reviewer?.value);
      if (key) reviewContacts[action]=key;
    }
    const matches=matrixGuidance(r,sections).matches;
    if (matches.length) totals.matchedMatrix++;
    if (matches.some(m=>m.confidence==="exact")) totals.exactMatrix++;
    if (route.length) totals.routes++;
    if (info.site) totals.withSite++;
    if (signals.some(positive)) totals.withActions++;
    const factors=detectImpacts(r);
    const impacts=[...new Set(factors.filter(f=>!f.conditional).map(f=>f.id))];
    cases.push({...info,number:r.number,description:excerpt(r.description),link:safeLink(r.link),history,impacts,
      possible:[...new Set(factors.filter(f=>f.conditional && !impacts.includes(f.id)).map(f=>f.id))],
      completed:r.completed,route,contacts,actions:Object.fromEntries(signals.map(compactAction)),
      ...(Object.keys(reviewContacts).length ? {reviewContacts} : {}),
      lines:matches.map(m=>m.line),exact:matches.filter(m=>m.confidence==="exact").map(m=>m.line)});
  }
  cases.sort((a,b)=>b.number.localeCompare(a.number));
  totals.eligible=cases.length;
  totals.withImpacts=cases.filter(c=>c.impacts.length).length;
  totals.compound=cases.filter(c=>c.impacts.length>1).length;
  totals.events=cases.reduce((n,c)=>n+c.history.events.length,0);
  const actionMatrix=buildActionMatrix(cases);
  const content={version,revision,official,sheetId:String(sheetId),archiveSheetId:String(archiveSheetId),totals,cases,excluded,actionMatrix};
  return {format:1,at:new Date(now).toISOString(),signature:digest(content),...content};
}

export function compatibleStudy(study,config,official) {
  return study?.format===1 && study.revision===revision && study.official===official &&
    study.sheetId===String(config.sheetId) && study.archiveSheetId===String(config.archiveSheetId) &&
    Array.isArray(study.cases) && !!study.cases.length && study.cases.length===study.totals?.eligible;
}
