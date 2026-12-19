import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { fileURLToPath } from "node:url";
import { createShadow, prediction, SHADOW_PREFIX } from "../src/learning/shadow.js";
import { isApprovalEligible } from "../src/approvals.js";
import { createProjection } from "../src/operations/projection.js";
import { createPanelServer } from "../src/http.js";
import { normalizeSheet } from "../src/smartsheet.js";
import { rawSheet } from "./fixtures.js";

const plan=(department="Engineering",method="coordinator")=>({groups:[],plan:{
  review:{status:"RULE_APPLIED",method},choices:[{department,email:"private@example.com"}],
}});
function fixture(t,count=1) {
  const commits=[],rows=normalizeSheet(rawSheet({count})).rows;
  const store={readRows:()=>rows,tasks:{currentVersion:()=>version}};
  let version=1,enabled=true;
  function open() {
    const view=createProjection("main",changes=>commits.push(changes));
    t.after(()=>view.dispose());
    const db=view.database;
    db.exec("CREATE TABLE approval_dispatch(row_id TEXT PRIMARY KEY,body TEXT NOT NULL)");
    const shadow=createShadow({db,store,enabled:()=>enabled,eligible:isApprovalEligible,
      mode:()=>"manual",now:()=>Date.parse("2026-06-10T00:00:00Z")});
    for (const changes of commits) view.apply(changes,false);
    function send(row,departments,link,{at="2026-06-30T23:59:59Z",verifiedAt="2026-07-01T00:00:00Z"}={}) {
      const learning={departments,...(link && {shadow:{...link,verifiedAt}})};
      db.prepare("INSERT INTO approval_dispatch VALUES (?,?)").run(row.id,
        JSON.stringify({state:"sent",number:row.ecnNumber,at,learning}));
    }
    return {...shadow,send};
  }
  return {rows,commits,open,disable:()=>{enabled=false;},update:()=>{version++;}};
}

test("shadow captures only the first available route and restores its comparison from the operations projection",t=>{
  const {open,rows:[a,b],commits}=fixture(t,2);
  const first=open();
  first.observe(a,{groups:[],plan:null});
  first.observe(a,{groups:[],plan:{review:{status:"PENDING"}}});
  first.observe(b,{...plan(),attempt:{state:"unconfirmed"}});
  assert.equal(commits.length,0);
  first.observe(a,plan());
  first.observe(a,plan("Quality"));
  assert.equal(commits.length,1);
  const [entry]=commits[0];
  assert.equal(entry.table,"meta");
  assert.ok(entry.row.key.startsWith(SHADOW_PREFIX));
  assert.doesNotMatch(entry.row.value,/private@|Test-only/);
  const second=open();
  assert.equal(second.overview().totals.pending,1);
  second.send(a,["Engineering"],second.bind(a,plan("Quality")));
  second.observe(b,plan("Quality","matrix"));
  second.send(b,["Materials"],second.bind(b,plan("Quality","matrix")),{verifiedAt:"2026-06-30T23:59:59Z"});
  const result=open().overview();
  assert.deepEqual(result.totals,{compared:2,matched:1,changed:1,pending:0,excluded:0});
  assert.deepEqual(result.months,[{month:"2026-06",compared:1,matched:0,changed:1},
    {month:"2026-07",compared:1,matched:1,changed:0}]);
  assert.deepEqual(result.rows.map(r=>r.source),["rule","matrix"]);
  assert.deepEqual(result.departments,[{name:"Quality",missed:0,extra:1},{name:"Materials",missed:1,extra:0}]);
  assert.equal(commits.length,4);
});

test("shadow excludes old, invalid, late or unverified evidence, changed versions and decisions outside the agent",t=>{
  const {open,rows,update}=fixture(t,8);
  const [old,late,invalid,missing,stale,external,untracked,altered]=rows;
  const s=open();
  for(const r of [late,invalid,missing,stale,external,altered]) s.observe(r,plan());
  const send=(r,options)=>s.send(r,["Engineering"],s.bind(r,plan()),options);
  s.send(old,["Engineering"]);
  send(late,{at:"2026-06-01T00:00:00Z"});
  s.send(invalid,["Engineering"],s.bind(late,plan()));
  send(missing,{verifiedAt:null});
  external.status="Sent for Approvals";
  send(untracked);
  altered.description="New scope";
  send(altered);
  update();
  send(stale);
  const result=s.overview();
  assert.equal(result.totals.excluded,8);
  assert.equal(result.totals.compared,0);
  assert.deepEqual(result.months,[]);
  assert.deepEqual(rows.map(row=>result.rows.find(r=>r.rowId===row.id).reason),
    ["notTracked","noPrediction","noPrediction","noPrediction","changed","leftReview","noPrediction","changed"]);
});

test("shadow respects existing assignments, coordinator edits and conflicts",t=>{
  const {rows:[row]}=fixture(t);
  const pick=options=>prediction(row,{...plan(),...options});
  assert.equal(pick({groups:[{current:"a@example.org"}]}).reason,"existing");
  assert.equal(pick({memory:{record:{kind:"case"}}}).reason,"existing");
  assert.equal(pick({memory:{status:"review"}}).reason,"manual");
  assert.equal(pick({learnedRoute:{conflicts:true}}).reason,"manual");
  assert.equal(pick({plan:{review:{status:"NEEDS_HUMAN_REVIEW"}}}).reason,"manual");
  assert.deepEqual(pick({memory:{status:"rule",record:{contacts:[
    {department:"Quality",email:"a@example.org"},{department:"Engineering",email:""}]}}}),
    {suggested:["Quality"],reason:null,source:"learned"});
});

test("shadow page and GET are read-only, same-origin and hide data while learning is disabled",async t=>{
  const {open,rows:[row],disable,commits}=fixture(t);
  const s=open();
  s.observe(row,plan());
  const config={publicDirectory:fileURLToPath(new URL("../public/",import.meta.url))};
  const server=createPanelServer({config,store:{getMeta:()=>null},jarvis:{},approvals:{shadow:s.overview}});
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  t.after(()=>{server.close();server.closeAllConnections();});
  const url="http://127.0.0.1:"+server.address().port;
  const api=url+"/api/jarvis/shadow";
  assert.equal((await fetch(url+"/jarvis/shadow")).status,200);
  assert.equal((await (await fetch(api)).json()).totals.pending,1);
  assert.equal((await fetch(api,{headers:{Origin:"http://other.example"}})).status,403);
  assert.equal((await fetch(api,{method:"POST"})).status,404);
  disable();
  s.observe({...row,id:"new"},plan());
  const disabled=await (await fetch(api)).json();
  assert.equal(disabled.enabled,false);
  assert.deepEqual(disabled.rows,[]);
  assert.equal(commits.length,1);
});
