import test from "node:test";
import assert from "node:assert/strict";
import {inspectionAcceptance} from "../src/routing/inspection-evidence.js";

function fixture() {
  const material="9143954003";
  const report="Стр. 1: отчёт по материалу 9143954003, партия 11/45, отмечено ACCEPT; визуальных расхождений и повреждений груза не отмечено. Стр. 2: чертёж MFD-9143954003; указание о согласовании изменений чертежа клиентом относится к существующему документу, изменение которого не запрошено.";
  const log="Снимок журнала: материал 9143954003, партии 10/45, 11/45 и 03/46 имеют статус Accept. Партия 11/45 указана в двух строках и считается один раз.";
  const row={itemNumber:material,attachmentsLoaded:true,commentsLoaded:true,attachments:[{id:"1"},{id:"2"},{id:"3"}]};
  const observations=[report,report,log].map((text,i)=>({id:"file:"+(i+1),text,readable:true}));
  const lots=[[1,"11/45"],[2,"11/45"],[3,"10/45"],[3,"11/45"],[3,"03/46"]]
    .map(([file,lot])=>({fileId:"file:"+file,material,lot,status:"accepted"}));
  const inspectionEvidence={scope:"release_only",concerns:[],lots};
  const intake={observations,inspectionEvidence,unread:[]};
  return {observations,inspectionEvidence,intake,check:()=>inspectionAcceptance(row,{intake})};
}

test("negated damage findings in duplicate reports do not override a three-lot Accept log",()=>{
  const {check}=fixture();
  const result=check();
  assert.equal(result.status,"verified");
  assert.deepEqual(result.lots.sort(),["03/46","10/45","11/45"]);
  assert.deepEqual(result.sources,["file:1","file:2","file:3"]);
});

test("absence of defects may be expressed before or after a list of findings",()=>{
  for (const text of [
    "Визуальных несоответствий и повреждений не обнаружено.",
    "Не выявлено дефектов или повреждений упаковки.",
    "Повреждений груза, отклонений и дефектов не зафиксировано.",
    "No visual discrepancies or shipping damage were noted.",
    "Damage and defects were not observed.",
  ]) {
    const f=fixture();
    f.observations[0].text+=" "+text;
    assert.equal(f.check().status,"verified",text);
  }
});

test("negation never waives another finding, conflicting disposition or additional work",()=>{
  for (const text of [
    "Дефектов не отмечено, но выявлены повреждения груза.",
    "Обнаружены повреждения упаковки, дефектов изделия не обнаружено.",
    "Не выявлено дефектов, повреждения груза обнаружены.",
    "Повреждений не отмечено; партия отклонена.",
    "Повреждения не исключены.",
    "No damage reported, but a defect was found.",
    "No damage. Lot 03/46 rejected.",
    "No defects, damage to the outer carton observed.",
    "Defect in sample; no packaging damage.",
    "Please also update PO text.",
  ]) {
    const f=fixture();
    f.observations[0].text+=" "+text;
    assert.equal(f.check().status,"conflict",text);
  }
});

test("a clean observation cannot override structured risks or supply absent structured lots",()=>{
  for (const change of [
    r=>{r.scope="other";}, r=>{r.concerns.push("Additional work");},
    r=>{r.lots[0].status="rejected";},r=>{r.lots[0].status="unknown";},
    r=>{r.lots[0].material="other";},
  ]) {
    const f=fixture();
    change(f.inspectionEvidence);
    assert.equal(f.check().status,"conflict");
  }
  const f=fixture();
  f.inspectionEvidence.lots.pop();
  assert.equal(f.check().status,"pending");
});

test("prose-only cached reviews require an explicit status on a matching log list",()=>{
  const f=fixture();
  delete f.intake.inspectionEvidence;
  assert.equal(f.check().status,"verified");
  f.observations[2].text="Журнал материала 9143954003 со статусом Accept: партии 10/45, 11/45, повторно 11/45 и 03/46.";
  assert.equal(f.check().status,"verified");
  f.observations[2].text=f.observations[2].text.replace("Accept","Completed");
  assert.equal(f.check().status,"pending");
});
