import { departments } from "./intent.js";

const count=()=>({compared:0,matched:0,corrected:0});
function record(counter,match) {
  counter.compared++;
  if (match) counter.matched++;
  else counter.corrected++;
}
const wording=value=>String(value ?? "").trim().normalize("NFC").replace(/\s+/gu," ");
export const sameDecision=source=>source.kind==="approval" && source.departments?.length && source.suggestionKnown
  ? JSON.stringify(source.departments)===JSON.stringify(source.suggested)
  : Boolean(source.original?.trim()) && wording(source.original)===wording(source.text);

// Only confirmed submissions give a denominator that includes unedited
// choices. A user's manual learning corrections are a self-selected sample
// and must never count as the measured accuracy of the approval assistant.
export function statistics(corrections,observations,kinds) {
  const totals=count(), approvals=count();
  const byKind=kinds.map(kind=>({kind,...count()}));
  const errors=departments.map(department=>({department,added:0,removed:0}));
  for (const source of observations) {
    if (source.suggestionKnown) record(approvals,sameDecision(source));
  }
  for (const source of corrections) {
    if (!(source.suggestionKnown || source.original?.trim())) continue;
    const match=sameDecision(source);
    record(totals,match);
    record(byKind.find(row=>row.kind===source.kind),match);
    if (source.kind!=="approval" || !source.suggestionKnown || !source.departments.length || match) continue;
    for (const item of errors) {
      const sent=source.departments.includes(item.department);
      const proposed=source.suggested.includes(item.department);
      if (sent && !proposed) item.added++;
      if (proposed && !sent) item.removed++;
    }
  }
  return {...totals,byKind,approvals:{...approvals,unknown:observations.length-approvals.compared},
    errors:errors.filter(e=>e.added+e.removed).sort((a,b)=>b.added+b.removed-a.added-a.removed)};
}
