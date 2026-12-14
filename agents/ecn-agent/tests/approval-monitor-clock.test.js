import test from "node:test";
import assert from "node:assert/strict";
import { monitorSettings, workingDays } from "../src/approval-monitor/clock.js";

const zone = "America/New_York";

test("approval monitoring defaults and optional working calendar",()=>{
  assert.deepEqual(monitorSettings(), {thresholds:[3,5,10],timeZone:zone,holidays:[]});
  assert.deepEqual(monitorSettings({
    JARVIS_APPROVAL_MONITOR_DAYS:" 1, 4, 12 ",
    JARVIS_APPROVAL_MONITOR_TZ:"Europe/Berlin",
    JARVIS_APPROVAL_MONITOR_HOLIDAYS:"2028-02-29, 2028-12-25, 2028-02-29",
  }),{thresholds:[1,4,12],timeZone:"Europe/Berlin",holidays:["2028-02-29","2028-12-25"]});
  for (const days of ["1,2","1,2,3,4","0,5,10","4,4,7","9,7,6","3,5.5,7","1,2,1e2","1,,5","2,3,99999999999999999"]) {
    assert.throws(()=>monitorSettings({JARVIS_APPROVAL_MONITOR_DAYS:days}), /JARVIS_APPROVAL_MONITOR_DAYS/);
  }
  for (const holidays of ["2026-02-29","2026-04-31","2026-12-25,","25/12/2026","2026-1-1"]) {
    assert.throws(()=>monitorSettings({JARVIS_APPROVAL_MONITOR_HOLIDAYS:holidays}), /JARVIS_APPROVAL_MONITOR_HOLIDAYS/);
  }
  for (const tz of ["Not/AZone","+01:00"]) {
    assert.throws(()=>monitorSettings({JARVIS_APPROVAL_MONITOR_TZ:tz}), /JARVIS_APPROVAL_MONITOR_TZ/);
  }
});

test("count the next business dates once, skipping weekends and configured holidays",()=>{
  const friday = "2026-12-18";
  assert.equal(workingDays(friday,friday,zone),0);
  assert.equal(workingDays(friday,"2026-12-20",zone),0);
  assert.equal(workingDays(friday,"2026-12-21",zone),1);
  assert.equal(workingDays("2026-12-19","2026-12-21",zone),1);
  assert.equal(workingDays(friday,"2026-12-25",zone),5);
  const holidays = [friday,"2026-12-19","2026-12-25","2026-12-25","2027-01-01"];
  assert.equal(workingDays(friday,"2026-12-25",zone,holidays),4);
  assert.equal(workingDays(friday,"2027-01-04",zone,holidays),9);
  assert.equal(workingDays("2028-02-28","2028-03-01",zone),2);
  assert.equal(workingDays("2026-12-22",friday,zone),0);
});

test("the configured local midnight works across both US daylight-saving transitions",()=>{
  const friday = Date.parse("2026-03-06T23:59:00-05:00");
  assert.equal(workingDays(friday,"2026-03-09T03:59:59.999Z",zone),0);
  assert.equal(workingDays(friday,"2026-03-09T04:00:00Z",zone),1);
  assert.equal(workingDays("2026-10-30","2026-11-02T04:59:59Z",zone),0);
  assert.equal(workingDays("2026-10-30",Date.parse("2026-11-02T05:00:00Z"),zone),1);
  assert.equal(workingDays("2026-11-02","2026-11-02T23:00Z","Europe/Berlin"),1);
  assert.equal(workingDays("2026-11-02","2026-11-02T23:00Z",zone),0);
});

test("an unknown start or invalid input never produces a fabricated age",()=>{
  const today = "2026-12-14T19:30:00Z";
  for (const invalid of [undefined,null,"",NaN,Infinity,1e19,"2026-12-11T12:00","2026-02-30T12:00:00Z",
    "2026-12-11T24:00Z","2026-02-29","invalid",false,{}]) {
    assert.equal(workingDays(invalid,today,zone),null);
    assert.equal(workingDays(today,invalid,zone),null);
  }
  assert.equal(workingDays("2026-12-01",today,"Bad/Zone"),null);
  assert.equal(workingDays("2026-12-01",today,zone,["2026-12-32"]),null);
});
