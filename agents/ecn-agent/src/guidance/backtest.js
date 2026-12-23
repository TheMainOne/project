import { setImmediate as yieldLoop } from "node:timers/promises";
import { archiveDay } from "../archive/reader.js";
import { digest } from "../ai/knowledge.js";
import { coordinatorDecision } from "../routing/coordinator.js";
import { clean } from "../rules/topics.js";
import { withLanguage } from "../i18n.js";
import { guidanceCard } from "./service.js";
import { observedActions, recordedWork } from "./history.js";

const evaluated=new Set(observedActions);
const intakeFields=new Set(["customer dependent?","customer depenant?","effective when","priority"]);
const value=(row,title)=>row.fields?.find(f=>clean(f.title)===title)?.value;
function startDate(row) {
  const raw=String(value(row,"ecn start date") || "").trim();
  const us=/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(raw);
  const date=archiveDay(us ? [us[3].padStart(4,"20"),us[1].padStart(2,"0"),us[2].padStart(2,"0")].join("-") : raw);
  if (date) return {start:date,dateSource:"field"};
  const number=/^(\d{4})(\d\d)(\d\d)-\d+$/.exec(String(row.number).trim());
  const day=number && archiveDay(number.slice(1).join("-"));
  return day ? {start:day,dateSource:"number"} : {start:"",dateSource:"unknown"};
}

// Build by allowlist. Never pass the archive row itself to a predictor.
// Archive descriptions are mutable, so remove identifiable appended updates.
// Historical versions of arbitrary prose cannot be reconstructed from a snapshot.
export function intake(row) {
  const description=String(row.description || "")
    .split(/^\s*(?:>|from:|от:|on .+ wrote:|[- ]{2,}(?:forwarded|original message)|(?:\d{1,2}\/\d{1,2}\/(?:\d{4}|\d\d)|\d{4}-\d\d-\d\d)\s*[-–—:]|(?:sent for approvals?|completed? and closed|approved by|update)\s*[:.-])/im,1)[0].trim();
  const fields=(row.fields || []).filter(f=>intakeFields.has(clean(f.title))).map(({title,value})=>({title,value}));
  return {id:String(row.id),ecnNumber:String(row.number),ecnType:row.ecnType,description,status:"Initial Review",
    site:row.site,itemNumber:row.itemNumber,itemDescription:row.itemDescription,customer:row.customer,
    implementation:value(row,"effective when"),priority:value(row,"priority"),fields};
}

// A request stated only at intake is not an independent observation.
// Responses, recorded assignments, notes, explicit waivers and reviewed
// checkboxes constitute evidence. A missing field never supplies a negative.
function observed(row) {
  const result={actual:[],waived:[],unclear:[]};
  const fields=(row.fields || []).filter(f=>!intakeFields.has(clean(f.title)));
  const signals=recordedWork({number:row.number,fields,notes:row.notes,decisions:row.decisions,discussions:row.discussions});
  for (const {action,state} of signals) {
    if (!evaluated.has(action)) continue;
    const key=state==="notRequired" ? "waived" : ["completed","pending","requested"].includes(state) ? "actual" : "unclear";
    result[key].push(action);
  }
  return result;
}

// A late edit or reply must not enter the examples for an earlier forecast.
function availableAfter(row) {
  let day=archiveDay(row.completed);
  if (!day) return "";
  function include(value) {
    const at=archiveDay(String(value || "").slice(0,10));
    if (at>day) day=at;
  }
  for (const d of row.decisions || []) include(d.date);
  for (const t of row.discussions || []) for (const c of t.comments || []) {
    include(c.createdAt);
    include(c.modifiedAt);
  }
  return day;
}

function predict(row,examples,kb,coordinator) {
  const decision=coordinatorDecision(row,coordinator);
  const card=guidanceCard(row,{kb,study:{cases:examples},decision,simulation:true});
  const result={proposed:card.route.departments,manual:card.route.manual,predicted:[],check:[],absent:[]};
  for (const stage of card.executionPlan.stages) for (const item of stage.items) {
    if (!evaluated.has(item.id)) continue;
    if (item.status==="notRequired") result.absent.push(item.id);
    else if (["required","likely"].includes(item.status)) result.predicted.push(item.id);
    else result.check.push(item.id);
  }
  return result;
}

// Replay the same rule-based intake guidance as the dashboard, with no AI,
// live store, per-case decisions, user answers or external writes. Keep the
// published guidance pointer and its scored cases in a single atomic update.
export async function withBacktest(study,rows,{kb,coordinator=null,signal,onProgress}={}) {
  const originals=new Map([...rows.values()].map(row=>[clean(row.number),row]));
  const cases=study.cases.map(c=>{
    const raw=originals.get(clean(c.number));
    if (!raw || !raw.closed) throw new Error("Missing backtest source");
    return {c,raw,available:availableAfter(raw)};
  });
  const results=[];
  const progress=()=>onProgress?.({phase:"backtest",current:results.length,total:cases.length});
  progress();
  for (const entry of cases) {
    signal?.throwIfAborted();
    const {c,raw}=entry;
    const {start,dateSource}=startDate(raw);
    const prior=start ? cases.filter(p=>p!==entry && p.available && p.available<start).map(p=>p.c) : [];
    const estimate=withLanguage("en",()=>predict(intake(raw),prior,kb,coordinator));
    results.push({number:c.number,prior:prior.length,start,dateSource,...estimate,...observed(raw)});
    if (results.length%16===0) {
      progress();
      await yieldLoop();
    }
  }
  signal?.throwIfAborted();
  progress();
  const meta={format:1,coordinator:coordinator?.hash || null,cases:results};
  return {...study,signature:digest([study.signature,meta]),backtest:{at:study.at,...meta}};
}
