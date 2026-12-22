import { test } from "node:test";
import assert from "node:assert/strict";
import { withLanguage } from "../src/i18n.js";
import { guidanceReport, reportCss } from "../src/guidance/report.js";

const matrix=[30,31].map((line,index)=>({id:"kb:matrix:"+index,document:"matrix",
  heading:"DWKID-7206 · строка "+line+" · Box <script>",
  text:"Pre-Approval: Engineering\nImplementation Review: Materials - Supply Chain\nCompletion Notification: Marketing-Product Mgrs"}));
const study={at:"2026-12-22T10:00:00Z",version:10,totals:{
  rows:7,closed:5,eligible:3,incomplete:1,duplicates:1,excluded:2,withSite:2,matchedMatrix:2,exactMatrix:1,
  routes:2,withActions:2,totalComments:8,
},cases:[
  {number:"A",id:"pack-spec",link:"https://app.smartsheet.com/sheets/ABC?rowId=1",lines:[30],exact:[30],
    route:["Engineering"],actions:{
      planning:{state:"requested",departments:[],quote:"Send for planning review."},
      packagingSpecApproval:{state:"completed",departments:["Engineering","Quality"],quote:"<img onerror=bad()>"},
    }},
  {number:"B",id:"pack-spec",link:"javascript:alert(1)",lines:[30,31],exact:[],
    route:["Quality"],actions:{planning:{state:"completed",departments:[],quote:"Done"}}},
  {number:"C",id:"other-change",mixed:true,lines:[],exact:[],route:[],
    actions:{planning:{state:"notRequired",departments:[],quote:"Waived"}}},
]};
const render=lang=>withLanguage(lang,()=>guidanceReport(study,matrix));

test("archive report separates exact and candidate matches and preserves all action denominators",()=>{
  const html=render("en");
  assert.match(html,/Planning review<\/strong>.*2 \/ 3 · 67% · Done 1/);
  assert.match(html,/Requested or pending · 1 .*Waived · 1/);
  assert.match(html,/Departments at completion · Engineering, Quality × 1/);
  assert.match(html,/Matrix DWKID-7206 · 2/);
  const section=html.slice(html.indexOf('<section id="matrix">'),html.indexOf('<section id="topics">'));
  assert.match(section,/Exact 1 · Possible 1/);
  assert.match(section,/Exact 0 · Possible 1/);
  const exact=section.slice(0,section.indexOf("<details><summary>Possible"));
  assert.match(exact,/100%<\/b> · Engineering/);
  assert.doesNotMatch(exact,/100%<\/b> · Quality/);
  assert.match(html,/Topics · 2/);
  assert.match(html,/Unclassified<\/dt><dd>1/);
  assert.doesNotMatch(html,/NaN/);
});

test("report is bilingual static HTML with escaped data and only direct Smartsheet references",()=>{
  const html=render("ru");
  assert.match(html,/<html lang="ru">/);
  assert.match(html,/Маршруты и действия/);
  assert.match(html,/href="\/guidance-report.css"/);
  assert.match(html,/href="https:\/\/app\.smartsheet\.com\/sheets\/ABC\?rowId=1"/);
  assert.match(html,/&#60;img onerror=bad\(\)&#62;/);
  assert.match(html,/Box &#60;script&#62;/);
  assert.doesNotMatch(html,/javascript:|<script|<img|<style| style=/i);
  assert.doesNotMatch(reportCss,/url\(|@import/);
});

test("recurring action highlights exclude mixed cases without removing them from topic totals",()=>{
  const cases=Array.from({length:9},(_,i)=>({...study.cases[1],number:String(i),mixed:i===8}));
  const html=withLanguage("en",()=>guidanceReport({...study,cases},matrix));
  const planning=html.split('id="step-planning"')[1].split('id="step-purchasing"')[0];
  assert.match(planning,/9 \/ 9 · 100%/);
  assert.match(planning,/Frequent in single-scope ECNs/);
  assert.match(planning,/8 \/ 8 · 100%/);
});
