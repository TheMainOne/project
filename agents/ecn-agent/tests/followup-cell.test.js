import test from "node:test";
import assert from "node:assert/strict";
import { createFollowupCell } from "../src/communication/followup-cell.js";
import { createSmartsheetReader, normalizeSheet, FIELDS } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";

const before = "09/02/26 - @team@example.test Has the customer signed?\r\n09/03/26 - Another task.";
const after = before.replace("09/02/26", "09/02/26 & 09/09/26");

function fixture() {
  const sheet = rawSheet();
  const column = { id: 211, title: " Comment / Updates ", type: "TEXT_NUMBER", locked: true };
  const cell = { columnId: column.id, value: before };
  const raw = { ...sheet.rows[0], accessLevel: "ADMIN", sheetId: sheet.id, columns: sheet.columns };
  raw.columns.push({ ...column, id: 210, title: "Comments / Updates" }, column);
  raw.cells.push({ columnId: 210, value: "Do not touch" }, cell);
  const events = [];
  const puts = [];
  const config = { sheetId: SHEET_ID, token: "test-token" };
  const api = {
    readActionContext(id, files) {
      events.push(["read", id, files]);
      const row = normalizeSheet({ ...sheet, rows: [raw] }).rows[0];
      return { row, raw };
    },
    write(value) {
      cell.value = value;
      raw.modifiedAt = "2026-12-01T12:00:00Z";
      return new Response("{}");
    },
  };
  const writer = createFollowupCell({
    config, reader: api,
    async fetchImpl(url, options) {
      events.push("write");
      puts.push({ url: String(url), ...options });
      return api.write(JSON.parse(options.body)[0].cells[0].value);
    },
    async runExclusive(work) {
      events.push("start");
      try { return await work(); } finally { events.push("end"); }
    },
  });
  return { writer, api, config, raw, column, cell, events, puts };
}

test("updates only Comment/Updates in one queue slot, guarding and verifying with a live read", async () => {
  const { writer, raw, events, puts } = fixture();
  const snapshot = await writer.read("1000");
  assert.deepEqual(snapshot, { status: "ok", value: before, rowId: "1000", columnId: "211",
    modifiedAt: raw.modifiedAt, number: "20261117-01", rowStatus: "Initial Review" });
  const result = await writer.update(snapshot, after, async live => { events.push(["guard", live]); });
  assert.deepEqual(result, { status: "saved" });
  const read = ["read", "1000", false];
  assert.deepEqual(events, [read, "start", read, ["guard", snapshot], "write", read, "end"]);
  assert.equal(puts.length, 1);
  assert.equal(puts[0].url, "https://api.smartsheet.com/2.0/sheets/" + SHEET_ID + "/rows");
  assert.equal(puts[0].method, "PUT");
  assert.equal(puts[0].redirect, "error");
  assert.deepEqual(JSON.parse(puts[0].body), [{ id: 1000, cells: [{ columnId: 211, value: after, strict: true }] }]);
  assert.deepEqual(await writer.update(snapshot, after), { status: "saved" });
  assert.equal(puts.length, 1);
});

test("reader preserves owner permissions and may be called from a guard inside the write queue", { timeout: 2500 }, async () => {
  const { raw, config, api, column, cell } = fixture();
  raw.accessLevel = "OWNER";
  column.lockedForUser = false;
  delete cell.value;
  const calls = [];
  const fetchImpl = async (url, { method, body }) => {
    calls.push([method, url.pathname.split("/").at(-1)]);
    if (method === "PUT") return api.write(JSON.parse(body)[0].cells[0].value);
    if (url.pathname.endsWith("/discussions")) {
      return Response.json({ pageNumber: 1, totalPages: 1, totalCount: 0, data: [] });
    }
    return Response.json(raw);
  };
  const reader = createSmartsheetReader({ ...config, fetchImpl });
  const writer = createFollowupCell({ config, reader, fetchImpl });
  const snapshot = await writer.read(1000);
  assert.equal(snapshot.value, "");
  const guard = async () => (await reader.readActionContext(1000, false)).row.ecnNumber === snapshot.number;
  assert.deepEqual(await writer.update(snapshot, after, guard), { status: "saved" });
  const reads = [["GET", "discussions"], ["GET", "1000"]];
  assert.deepEqual(calls, [...reads, ...reads, ...reads, ["PUT", "rows"], ...reads]);
});

test("refuses ambiguous columns, inaccessible rows, special cells, unsafe ids and inactive ECNs", async () => {
  for (const alter of [
    ({ column }) => { column.title = "Comments / Updates"; },
    ({ column }) => { column.type = "PICKLIST"; },
    ({ column }) => { column.systemColumnType = "MODIFIED_DATE"; },
    ({ column }) => { column.formula = "=TODAY()"; },
    ({ column }) => { column.lockedForUser = true; },
    ({ raw, column }) => raw.columns.push({ ...column, id: 212 }),
    ({ raw, cell }) => raw.cells.push({ ...cell }),
    ({ raw }) => { raw.accessLevel = "EDITOR"; },
    ({ raw }) => { raw.accessLevel = "VIEWER"; },
    ({ raw }) => { raw.lockedForUser = true; },
    ({ raw }) => { raw.sheetId++; },
    ({ raw }) => { raw.id++; },
    ({ raw }) => { raw.modifiedAt = null; },
    ({ raw }) => { raw.cells.find(c => String(c.columnId) === FIELDS.ecnNumber).value = ""; },
    ...["Complete and Closed", "ON HOLD", "Declined", "Cancelled", "Unknown"].map(status =>
      ({ raw }) => { raw.cells.find(c => String(c.columnId) === FIELDS.status).value = status; }),
    ({ column, cell }) => { column.id = cell.columnId = "9007199254740993"; },
    ...[{ value: 12 }, { value: "=TODAY()" }, { objectValue: {} }, { formula: "=1" }, { image: {} },
      { hyperlink: {} }, { linkInFromCell: {} }, { linksOutToCells: [{}] }, { displayValue: "different" }]
      .map(fields => ({ cell }) => Object.assign(cell, fields)),
    ({ api }) => { api.readActionContext = () => { throw new Error("test-token"); }; },
  ]) {
    const f = fixture();
    const snapshot = await f.writer.read("1000");
    alter(f);
    assert.deepEqual(await f.writer.read("1000"), { status: "unsafe" }, String(alter));
    assert.deepEqual(await f.writer.update(snapshot, after), { status: "unsafe" });
    assert.equal(f.puts.length, 0);
  }
});

test("refuses changed targets, edits or timing conflicts between reading and writing", async () => {
  for (const alter of [
    ({ raw }) => { raw.modifiedAt = "2026-12-02T12:34:56Z"; },
    ({ cell }) => { cell.value += " New note."; },
    ({ column, cell }) => { column.id = cell.columnId = 999; },
    ({ raw }) => { raw.cells.find(c => String(c.columnId) === FIELDS.ecnNumber).value = "20261117-02"; },
    ({ raw }) => { raw.cells.find(c => String(c.columnId) === FIELDS.status).value = "Approved"; },
  ]) {
    const f = fixture();
    const snapshot = await f.writer.read("1000");
    alter(f);
    assert.deepEqual(await f.writer.update(snapshot, after), { status: "changed" });
    assert.equal(f.puts.length, 0);
  }
});

test("guard cancellation, deletion and oversized or unsafe values never start a PUT", async () => {
  const { writer, puts } = fixture();
  const snapshot = await writer.read("1000");
  for (const guard of [async () => false, () => { throw new Error("cancelled"); }]) {
    assert.deepEqual(await writer.update(snapshot, after, guard), { status: "changed" });
  }
  for (const value of [undefined, 42, "", "new text", before + "\0", "=" + before, before + "x".repeat(4000)]) {
    assert.deepEqual(await writer.update(snapshot, value), { status: "unsafe" });
  }
  assert.equal(puts.length, 0);
});

test("verifies lost acknowledgements and never blindly repeats writes", async () => {
  for (const [status, write] of [
    ["saved", f => { f.cell.value = after; throw new Error("network"); }],
    ["uncertain", () => { throw new Error("test-token"); }],
    ["uncertain", () => new Response("{}")],
    ["uncertain", () => new Response("internal error", { status: 500 })],
    ["uncertain", f => { f.cell.value = after; f.raw.lockedForUser = true; return new Response("{}"); }],
    ["rejected", () => new Response("forbidden", { status: 403 })],
  ]) {
    const f = fixture();
    f.api.write = () => write(f);
    assert.deepEqual(await f.writer.update(await f.writer.read("1000"), after), { status });
    assert.equal(f.puts.length, 1);
  }
});
