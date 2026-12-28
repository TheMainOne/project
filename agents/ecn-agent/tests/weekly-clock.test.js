import test from "node:test";
import assert from "node:assert/strict";
import { nextMondayDue } from "../src/communication/weekly-clock.js";

const base = { now: Date.parse("2026-12-28T14:15:00Z"), since: Date.parse("2026-11-03T15:00:00Z") };
const due = overrides => nextMondayDue({ ...base, ...overrides });

test("Monday starts at 09:00 New York and remains due until local midnight", () => {
  for (const when of ["2026-12-28T04:59:59Z", "2026-12-28T09:00:00Z", "2026-12-29T04:59:59Z"]) {
    assert.equal(due({ now: Date.parse(when) }), "2026-12-28T14:00:00.000Z");
  }
  assert.equal(due({ now: Date.parse("2026-12-29T05:00:00Z") }), "2027-01-04T14:00:00.000Z");
});

test("the latest request or reminder sets a full 168-hour lower bound", () => {
  const since = Date.parse("2026-12-21T17:45:10.123Z");
  assert.equal(due({ since }), "2026-12-28T17:45:10.123Z");
  assert.equal(due({ since, lastSent: "2026-12-21T15:15:00-05:00" }), "2026-12-28T20:15:00.000Z");
  assert.equal(due({ since, lastSent: "2026-12-22T05:00:00Z" }), "2027-01-04T14:00:00.000Z");
});

test("handwritten dates require a calendar week and cannot move the precise bound earlier", () => {
  const lastSent = "2026-12-21T17:23:00Z";
  assert.equal(due({ lastSent, latestDate: "2026-12-21" }), "2026-12-28T17:23:00.000Z");
  assert.equal(due({ lastSent, latestDate: "2026-12-22" }), "2027-01-04T14:00:00.000Z");
  assert.equal(due({ latestDate: "2026-12-28" }), "2027-01-04T14:00:00.000Z");
});

test("spring and fall clock changes preserve Monday opening and elapsed-time constraints", () => {
  const since = Date.parse("2026-01-01T00:00:00Z");
  const spring = { now: Date.parse("2026-03-08T17:00:00Z"), since };
  assert.equal(due({ ...spring, latestDate: "2026-03-02" }), "2026-03-09T13:00:00.000Z");
  assert.equal(due({ ...spring, lastSent: "2026-03-02T14:00:00Z" }), "2026-03-09T14:00:00.000Z");
  assert.equal(due({ ...spring, lastSent: "2026-03-03T04:30:00Z" }), "2026-03-16T13:00:00.000Z");
  assert.equal(due({ now: Date.parse("2026-11-02T11:00:00Z"), since, lastSent: "2026-10-26T13:00:00Z" }),
    "2026-11-02T14:00:00.000Z");
});

test("invalid timestamps and malformed dates never schedule a send", () => {
  assert.equal(nextMondayDue(null), null);
  for (const fields of [{ now: NaN }, { since: null }, { now: Infinity }, { since: "2026-11-05" },
    { lastSent: "2026-12-21" }, { lastSent: "" }, { lastSent: 0 }, { lastSent: "2026-02-29T10:00:00Z" },
    { latestDate: "2026-12-22T00:00:00Z" }, { latestDate: "2026-02-30" }, { latestDate: "12/25/26" }]) {
    assert.equal(due(fields), null);
  }
});
