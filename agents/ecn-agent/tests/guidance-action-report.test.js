import test from "node:test";
import assert from "node:assert/strict";
import { actionMatrixReport, actionMatrixCss } from "../src/guidance/action-report.js";
import { buildGuidanceStudy } from "../src/guidance/study.js";
import { withLanguage } from "../src/i18n.js";

function sample() {
  const rows=new Map();
  for (let n=1;n<=12;n++) rows.set(n,{
    id:String(n),number:"20261006-"+String(n).padStart(2,"0"),closed:true,ecnType:"Change",
    description:"Replace packaging component."+(n<=6 ? " Switch to a new supplier." : ""),
    notes:n<=6 ? ["10/07/26 - Sent for planning review."] : n===7 ? ["Planning review not required."] : [],
    decisions:[{stage:"Pre-Approval",department:"Engineering",decision:"Approved",contact:"hidden@example.org"}],
    link:"https://app.smartsheet.com/sheets/id?rowId="+n,
  });
  rows.set(13,{id:"13",number:"20261006-13",closed:false,status:"Cancelled"});
  rows.set(14,{id:"14",number:"20261006-15",closed:true,description:"Same number"});
  rows.set(15,{id:"15",number:"20261006-15",closed:true,description:"Other ECN"});
  return buildGuidanceStudy({rows,counts:{totalComments:0}},
    {version:1,official:"v",sections:[],sheetId:"1",archiveSheetId:"2"});
}
const render=(study,params={},lang="en")=>withLanguage(lang,()=>actionMatrixReport(study,new URLSearchParams(params)));

test("action matrix links factors, actions and case history in both languages",()=>{
  const study=sample();
  const before=structuredClone(study);
  const page=render(study);
  assert.match(page,/ECN action matrix/);
  assert.match(page,/href="\/action-matrix.css"/);
  assert.match(page,/name="case"/);
  assert.match(page,/\?impact=component[^"]+#step-planning/);
  assert.match(page,/\?action=purchasing/);
  assert.match(page,/\?action=packagingSpecApproval/);
  assert.match(page,/\?action=customerSignoff/);
  assert.match(actionMatrixCss,/\.events/);
  assert.match(render(study,{},"ru"),/Матрица действий ECN/);
  const byFactor=render(study,{impact:"component"});
  assert.match(byFactor,/Engineering/);
  assert.match(byFactor,/6 \/ 12 · 50%/);
  assert.match(byFactor,/Requested or pending 6/);
  assert.match(byFactor,/Waived 1/);
  assert.match(byFactor,/Missing 5/);
  assert.match(byFactor,/6 \/ 6 · 100%/);
  assert.match(byFactor,/0 \/ 6 · 0%/);
  assert.match(byFactor,/cause still needs verification/);
  assert.match(byFactor,/\?case=20261006-07/);
  assert.doesNotMatch(byFactor,/hidden@example|20261006-13/);
  const byAction=render(study,{action:"planning"});
  assert.match(byAction,/Source of supply change/);
  assert.match(byAction,/Component substitution/);
  assert.match(render(study,{action:"purchasing"}),/No records across this group/);
  assert.deepEqual(study,before);
});

test("history distinguishes dated, undated, excluded and duplicate cases",()=>{
  const study=sample();
  const page=render(study,{case:" 20261006-01 "});
  assert.match(page,/2026-10-07/);
  assert.match(page,/Planning review/);
  assert.match(page,/Date unknown/);
  assert.match(page,/https:\/\/app\.smartsheet\.com\/sheets\/id\?rowId=1"/);
  assert.doesNotMatch(page,/hidden@example|20261006-02/);
  assert.match(render(study,{case:"20261006-07"},"ru"),/Не требуется/);
  assert.match(render(study,{case:"20261006-13"}),/Excluded from statistics/);
  assert.equal(render(study,{case:"20261006-15"}).match(/Duplicate number/g).length,2);
  assert.match(render(study,{case:"20261006"}),/No ECN with this number/);
});

test("action matrix handles escaped search, archive values and disallowed links",()=>{
  const study=sample();
  const bad='"><script>alert(1)</script>';
  const row=study.cases[0];
  row.description=bad;
  row.link="https://example.org/";
  row.history.events[0].quote=bad;
  for (const params of [{case:row.number},{case:bad},{impact:bad},{action:"constructor"}]) {
    const page=render(study,params);
    assert.doesNotMatch(page,/<script|example\.org/);
  }
});
