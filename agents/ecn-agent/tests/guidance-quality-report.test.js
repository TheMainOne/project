import test from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { qualityCss, qualityReport } from "../src/guidance/quality-report.js";

function sample() {
  const cases=[],trials=[];
  function add(archive,trial) {
    const number="20260201-"+String(cases.length+1).padStart(2,"0");
    cases.push({number,type:"change",id:"routing",route:["Engineering"],description:"Update routing.",...archive});
    trials.push({number,prior:15,start:"2026-02-01",dateSource:"field",manual:false,proposed:["Engineering"],
      predicted:[],check:[],absent:[],actual:[],waived:[],unclear:[],...trial});
  }
  add({route:["Operations","Production Auto-Pack","Engineering"]},{
    proposed:["Engineering","Production/Operations"],predicted:["planning","purchasing","drawings","bom"],
    actual:["planning","planning","sap","pricing"],check:["pricing"],waived:["purchasing"],unclear:["drawings"],
  });
  add({route:["Quality"]},{actual:["sap"],absent:["sap"],dateSource:"number"});
  add({type:"new",id:"mro"},{actual:["purchasing"],predicted:["purchasing"],manual:true});
  add({route:[],type:"system",id:"other-system"},{prior:0,start:"",dateSource:"unknown",predicted:["bom"]});
  return {version:12,cases,backtest:{format:1,at:"2026-12-22T12:00:00Z",cases:trials}};
}
const render=(study,params={},lang="en")=>withLanguage(lang,()=>qualityReport(study,new URLSearchParams(params)));
const details=html=>html.slice(html.indexOf('<section id="cases">'));

test("quality metrics separate flags, misses, confirmed extras and unknowns without leaking incomplete routes",()=>{
  const study=sample(), before=structuredClone(study);
  const page=render(study);
  assert.match(page,/ECN backtesting/);
  assert.match(page,/href="\/quality.css"/);
  assert.match(page,/67%<\/b>2 \/ 3 · known outcomes/);
  assert.match(page,/40%<\/b>2 \/ 5 · documented actions/);
  assert.match(page,/60%<\/b>3 \/ 5 · actions identified/);
  assert.match(page,/50%<\/b>1 \/ 2 · comparable routes/);
  assert.match(page,/Excluded · 2/);
  assert.match(page,/Unverified · 3/);
  assert.match(page,/Unverified prediction <a [^>]+>3<\/a>/);
  assert.match(page,/Rules worth reviewing/);
  assert.match(page,/Identify the SAP fields/);
  assert.match(page,/Missing departments<\/dt><dd>Quality/);
  assert.match(page,/Additional departments<\/dt><dd>Engineering/);
  assert.match(page,/topic=routing[^"]+action=sap[^"]+result=missed#cases/);
  assert.match(page,/Date from ECN number · 1 · Unknown date · 1 · No earlier cases · 1/);
  assert.match(page,/\/jarvis\/action-matrix\?case=20260201-01&amp;lang=en/);
  assert.doesNotMatch(page,/NaN|Infinity|undefined/);
  assert.match(qualityCss,/\.counts/);
  assert.deepEqual(study,before);
});

test("drilldowns restrict actions and keep case detail filters independent of aggregate metrics",()=>{
  const study=sample();
  const page=render(study,{topic:"routing",action:"purchasing",result:"extra"});
  assert.match(page,/ECNs evaluated · 2/);
  assert.match(page,/0%<\/b>0 \/ 1 · known outcomes/);
  assert.match(page,/—<\/b>0 \/ 0 · documented actions/);
  assert.match(page,/Case review · 1/);
  assert.match(details(page),/20260201-01/);
  assert.doesNotMatch(details(page),/20260201-0[234]/);
  const wanted={hit:[1,3],flagged:[1],missed:[1,2],extra:[1],unknown:[1,4],manual:[3],match:[1],different:[2],incomplete:[4]};
  for (const [result,expected] of Object.entries(wanted)) {
    const body=details(render(study,{result}));
    for (let n=1;n<=4;n++) assert.equal(body.includes('case=20260201-0'+n),expected.includes(n),result);
  }
  assert.match(render(study,{type:"change",topic:"mro"}),/No matching ECNs/);
  assert.match(render(study,{type:"new"},"ru"),/Проверено ECN · 1/);
  assert.match(render(study,{type:"new"},"ru"),/Ручной выбор маршрута/);
  assert.match(render(study,{q:"-02"}),/Case review · 1/);
});

test("untrusted query parameters and archived values are escaped, long result lists are paged",()=>{
  const study=sample();
  const bad='"><script>bad()</script>';
  study.cases[0].description=bad;
  study.backtest.cases[0].proposed=[bad];
  for (let i=5;i<=20;i++) {
    const number="TEST-"+i;
    study.cases.push({...study.cases[0],number});
    study.backtest.cases.push({...study.backtest.cases[0],number});
  }
  const page=render(study,{action:"constructor",result:"__proto__"});
  assert.doesNotMatch(page,/<script|constructor|__proto__/);
  assert.match(page,/page=2#cases/);
  assert.doesNotMatch(details(page),/case=TEST-20/);
  assert.match(render(study,{page:99}),/case=TEST-20/);
  assert.doesNotMatch(render(study,{q:bad}),/<script/);
  assert.match(render({...study,backtest:null}),/\/jarvis\/implementation/);
});
