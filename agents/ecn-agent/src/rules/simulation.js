import { departments } from "../learning/intent.js";
import { matchesScope, routes } from "./analysis.js";
import { additionalInstructions, currentRules, ruleKey, specificRules } from "./decisions.js";
import { topicById } from "./topics.js";

function compare(row,proposal) {
  const missed=row.route.filter(name=>!proposal.includes(name));
  const extra=proposal.filter(name=>!row.route.includes(name));
  return {missed,extra,matched:!missed.length && !extra.length};
}

// Missed and extra count ECNs, so one changed route can contribute to both.
function totals(cases) {
  return {count:cases.length,matched:cases.filter(c=>c.matched).length,
    missed:cases.filter(c=>c.missed.length).length,extra:cases.filter(c=>c.extra.length).length};
}

// Latest year in the whole archive. Using a topic's last populated year
// would hide gaps for topics with no recent examples. Undated rows never
// influence either the baseline or its test score.
function benchmark(study,cases) {
  let year="";
  for (const topic of study.topics)
    for (const row of topic.cases) if (!row.reason && row.year>year) year=row.year;
  if (!year) return null;
  const older=cases.filter(c=>c.year && c.year<year), latest=cases.filter(c=>c.year===year);
  const [top,next]=routes(older);
  const best=top && top.count!==next?.count ? top.departments : null;
  return {year,older:older.length,latest:latest.length,departments:best,frequency:top?.count || 0,
    matched:best && latest.length ? latest.filter(c=>compare(c,best).matched).length : null};
}

export function simulateRule({topic,scope,study,review},proposal,{sample,filter,page,year}) {
  const {id}=topic, mode=topicById(id).mode;
  const candidate={id,scope,key:ruleKey(id,scope)};
  const others=currentRules(review).filter(e=>e.status==="approved" && e.id===id && e.key!==candidate.key);
  const rules=[...others,candidate];
  function exception(row) {
    if (row.mixed) return "mixed";
    if (mode==="manual") return "manual";
    if (mode==="existing") return "";
    if (additionalInstructions(row.description)) return "additional";
    const specific=specificRules(rules,id,row);
    if (specific.length!==1) return "conflict";
    return specific[0]===candidate ? "" : "narrower";
  }
  const scoped=topic.cases.filter(r=>matchesScope(r,scope));
  const valid=scoped.filter(r=>!r.reason).map(r=>({
    number:r.number,year:r.year,link:r.link,description:r.description,route:r.route,
    exception:exception(r),...compare(r,proposal),
  }));
  const eligible=valid.filter(c=>!c.exception);
  const single=valid.filter(c=>c.exception!=="mixed");
  const cases=sample==="all" ? valid : sample==="single" ? single : eligible;
  const summary={...totals(cases),departments:departments.map(name=>({name,
    missed:cases.filter(c=>c.missed.includes(name)).length,
    extra:cases.filter(c=>c.extra.includes(name)).length,
  })).filter(d=>d.missed || d.extra)};
  const years=[...new Set(cases.map(c=>c.year))].sort().reverse().map(key=>({
    year:key || "unknown",...totals(cases.filter(c=>c.year===key)),
  }));
  // Paging, outcome and year filters apply only to the example list.
  const examples=cases.filter(c=>(!year || (c.year || "unknown")===year) &&
    (filter==="all" || (filter==="differences" && !c.matched) || (filter==="matched" && c.matched) ||
      (filter==="missed" && c.missed.length) || (filter==="extra" && c.extra.length)));
  const size=6;
  return {version:study.version,proposal,sample,valid:valid.length,eligible:eligible.length,
    single:single.length,excluded:scoped.length-valid.length,
    exceptions:Object.fromEntries(["mixed","manual","additional","conflict","narrower"].map(key=>[key,valid.filter(c=>c.exception===key).length])),
    summary,years,benchmark:benchmark(study,cases),page,size,filter,year,total:examples.length,
    examples:examples.slice(page*size,(page+1)*size)};
}
