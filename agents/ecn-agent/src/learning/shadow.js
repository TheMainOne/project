import { digest } from "../ai/knowledge.js";
import { rowContentHash } from "../core/task-store.js";
import { isSimpleCsd } from "../csd-approvals.js";
import { canonicalDepartments, departments } from "./intent.js";

// Each forecast has its own insert-only key in the existing operations
// projection. No contacts, comment bodies or attachment contents are copied.
export const SHADOW_PREFIX="approvalShadow/v1/";
const key=(id,number)=>SHADOW_PREFIX+digest([String(id),String(number)]);
const empty=reason=>({source:"none",suggested:[],reason});

export function prediction(row,data) {
  const {memory,plan,groups,learnedRoute}=data;
  if (groups.some(g=>g.current) || memory?.record?.kind==="case") return empty("existing");
  if (memory?.status==="review" || learnedRoute?.conflicts) return empty("manual");
  let source,values;
  if (memory?.status==="rule") {
    source="learned";
    values=memory.record.contacts.filter(p=>p.email).map(p=>p.department);
  } else if (learnedRoute) {
    source="learned";
    values=learnedRoute.departments;
  } else {
    if (!plan || data.busy || plan.error || plan.review?.status==="PENDING") return empty("unavailable");
    if (plan.review && !["RULE_APPLIED","PASS"].includes(plan.review.status)) return empty("manual");
    const method=plan.review?.method;
    source=method==="coordinator" ? "rule" : method==="matrix" ? "matrix" :
      method==="csd" || isSimpleCsd(row) ? "csd" : "ai";
    values=plan.choices?.map(p=>p.department);
  }
  const suggested=canonicalDepartments(values);
  return suggested?.length ? {suggested,source,reason:null} : empty("manual");
}

function summarize(rows) {
  const totals={pending:0,matched:0,changed:0,excluded:0,compared:0};
  const errors=new Map(departments.map(name=>[name,{name,missed:0,extra:0}]));
  const months=new Map();
  for (const r of rows) {
    totals[r.status]++;
    if (!["changed","matched"].includes(r.status)) continue;
    totals.compared++;
    for (const d of r.missed) errors.get(d).missed++;
    for (const d of r.extra) errors.get(d).extra++;
    const month=r.confirmedAt.slice(0,7);
    if (!months.has(month)) months.set(month,{month,compared:0,matched:0,changed:0});
    const bin=months.get(month);
    bin.compared++; bin[r.status]++;
  }
  return {totals,departments:[...errors.values()].filter(d=>d.missed||d.extra)
    .sort((a,b)=>b.missed+b.extra-a.missed-a.extra),
    months:[...months.values()].sort((a,b)=>a.month.localeCompare(b.month)),
    rows:rows.sort((a,b)=>(b.confirmedAt || b.at || "").localeCompare(a.confirmedAt || a.at || ""))};
}

export function createShadow({db,store,enabled,eligible,mode,now=Date.now}) {
  db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
  const read=db.prepare("SELECT value FROM meta WHERE key=?");
  const save=db.prepare("INSERT OR IGNORE INTO meta(key,value) VALUES (?,?)");
  const scan=db.prepare("SELECT key,value FROM meta WHERE key GLOB ?");
  const receipts=db.prepare("SELECT row_id,body FROM approval_dispatch");
  // Source versions additionally distinguish an ECN changed and then reverted.
  const fingerprint=row=>digest([rowContentHash(row),store.tasks?.currentVersion?.(row.id)]);
  const seen=row=>!!read.get(key(row.id,row.ecnNumber));
  function observe(row,data) {
    if (!enabled() || !eligible(row) || data.attempt || seen(row)) return;
    const pick=prediction(row,data);
    // A missing plan may become ready later, including after a provider retry.
    if (pick.reason==="unavailable") return;
    const forecast={rowId:row.id,number:row.ecnNumber,site:row.site || "",type:row.ecnType || "",
      at:new Date(now()).toISOString(),fingerprint:fingerprint(row),...pick};
    save.run(key(row.id,row.ecnNumber),JSON.stringify(forecast));
  }

  // Only bind an already saved prediction. The user's chosen contacts and the
  // send-time proposal must never become a retrospective prediction.
  function bind(row,data) {
    const saved=read.get(key(row.id,row.ecnNumber));
    if (!saved) return {reason:prediction(row,data).reason || "noPrediction"};
    const forecast=JSON.parse(saved.value);
    return {proof:digest(forecast),reason:forecast.reason || (forecast.fingerprint===fingerprint(row) ? null : "changed")};
  }

  function overview() {
    if (!enabled()) return {enabled:false,mode:mode(),...summarize([])};
    const combined=new Map();
    for (const {key:id,value} of scan.all(SHADOW_PREFIX+"*")) combined.set(id,{forecast:JSON.parse(value)});
    function get(id,number) {
      const k=key(id,number);
      if (!combined.has(k)) combined.set(k,{});
      return combined.get(k);
    }
    for (const r of store.readRows()) {
      if (eligible(r) || combined.has(key(r.id,r.ecnNumber))) get(r.id,r.ecnNumber).live=r;
    }
    for (const {row_id,body} of receipts.all()) {
      const attempt=JSON.parse(body);
      get(row_id,attempt.number).receipt={rowId:row_id,...attempt};
    }
    const rows=[];
    for (const {forecast,live,receipt} of combined.values()) {
      const sent=receipt?.state==="sent", link=receipt?.learning?.shadow;
      const facts=receipt?.learning?.row || live;
      const base=forecast || receipt || {rowId:live.id,number:live.ecnNumber};
      const row={rowId:base.rowId,number:base.number,site:forecast?.site || facts?.site || "",
        type:forecast?.type || facts?.ecnType || "",description:String(facts?.description || "").slice(0,500),
        at:forecast?.at || null,confirmedAt:sent ? link?.verifiedAt || receipt.at : null,
        suggested:forecast?.suggested || [],source:forecast?.source || "none",
        actual:sent ? canonicalDepartments(receipt.learning?.departments) || [] : [],
        missed:[],extra:[],status:"excluded",reason:null};
      if (receipt && !sent) row.reason="unconfirmed";
      else if (sent) {
        if (!link) row.reason="notTracked";
        else if (link.reason) row.reason=link.reason;
        else if (!forecast || !row.suggested.length || !row.actual.length || !link.verifiedAt ||
          link.proof!==digest(forecast) || forecast.at>receipt.at) row.reason="noPrediction";
        else {
          row.missed=row.actual.filter(d=>!row.suggested.includes(d));
          row.extra=row.suggested.filter(d=>!row.actual.includes(d));
          row.status=row.missed.length || row.extra.length ? "changed" : "matched";
        }
      } else if (!eligible(live)) row.reason="leftReview";
      else if (!forecast) row.reason="noPrediction";
      else if (forecast.reason) row.reason=forecast.reason;
      else if (forecast.fingerprint!==fingerprint(live)) row.reason="changed";
      else row.status="pending";
      rows.push(row);
    }
    return {enabled:true,mode:mode(),...summarize(rows)};
  }
  return {seen,observe,bind,overview};
}
