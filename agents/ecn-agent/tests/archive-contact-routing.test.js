import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { digest } from "../src/ai/knowledge.js";
import { createApprovals, destination } from "../src/approvals.js";
import { createArchiveReader } from "../src/archive/reader.js";
import { createArchiveService } from "../src/archive/service.js";
import { ECN_ARCHIVE_NUMBER_COLUMN_ID, ECN_ARCHIVE_SHEET_ID, jarvisSettings } from "../src/config.js";
import { APPROVALS, FIELDS, normalizeSheet } from "../src/smartsheet.js";
import { rawSheet, SHEET_ID } from "./fixtures.js";
import { archiveResponse, csdRequest, syntheticArchive, updateArchiveCell } from "./support/archive-fixture.js";

const rowId = "1000", engineer = "engineer@example.test", replacement = "replacement@example.test";
const engineeringId = Number(APPROVALS.find(([name]) => name === "Engineering")[1]);

function contacts(detail, selected) {
  return detail.groups.map(({ department }) => ({ department, email: department === "Engineering" ? selected : "" }));
}

async function setup(t, { review = false, memory = false, description = csdRequest, analyze } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "ecn-archive-routing-"));
  const config = {
    ...jarvisSettings({ JARVIS_ENABLED: "true", JARVIS_ARCHIVE_ENABLED: "true",
      JARVIS_APPROVAL_REVIEW_ENABLED: String(review), JARVIS_APPROVAL_MEMORY_ENABLED: String(memory) }),
    databasePath: join(dir, "test.sqlite"), knowledgeDirectory: dir, token: "synthetic", sheetId: SHEET_ID,
    archiveSheetId: ECN_ARCHIVE_SHEET_ID, archiveNumberColumnId: ECN_ARCHIVE_NUMBER_COLUMN_ID,
  };
  const kb = { format: 1, documents: [], sections: [] }, version = digest(kb);
  mkdirSync(join(dir, "versions"));
  writeFileSync(join(dir, "versions", version + ".json"), JSON.stringify(kb));
  writeFileSync(join(dir, "active.json"), JSON.stringify({ version }));

  const sheet = syntheticArchive();
  updateArchiveCell(sheet, 8102, "Quality Contact approval", "");
  updateArchiveCell(sheet, 8102, "Engineering Contact approval", "Approved");
  for (const id of [8101, 8102]) {
    updateArchiveCell(sheet, id, "Engineering Contact", engineer);
    updateArchiveCell(sheet, id, "Description of Change or New or Discontinued Item", description);
  }
  const contactColumn = sheet.columns.find(c => c.title === "Engineering Contact");
  Object.assign(sheet.rows[0].cells.find(c => c.columnId === contactColumn.id),
    { displayValue: "Example Engineer", objectValue: { email: engineer } });
  const archive = createArchiveService(config, createArchiveReader(config,
    async (url, options) => archiveResponse(sheet, url, options.method)));
  const selection = id => ({ id, revision: archive.detail(id).revision });

  const live = rawSheet(), cells = live.rows[0].cells;
  live.columns.push({ id: 401, title: "ECN Type", type: "PICKLIST" });
  cells.push({ columnId: 401, value: "Change" });
  cells.find(c => String(c.columnId) === FIELDS.description).value = description;
  live.columns.find(c => String(c.id) === FIELDS.status).options = ["Initial Review", destination];
  for (const [, id] of APPROVALS) Object.assign(live.columns.find(c => String(c.id) === id), {
    type: "CONTACT_LIST", validation: true, contactOptions: [{ email: engineer }, { email: replacement }],
  });
  const snapshot = () => {
    const state = normalizeSheet(live);
    Object.assign(state.rows[0], { commentsLoaded: true, attachmentsLoaded: true, attachments: [], discussions: [] });
    return state;
  };
  const store = {
    row: () => snapshot().rows[0], readRows: () => snapshot().rows, getMeta: () => snapshot(), addEvent() {},
  };
  const writes = [];
  async function read() {
    const state = snapshot();
    return { row: state.rows[0], columns: state.columns, raw: { ...live.rows[0], columns: live.columns } };
  }
  const api = { read, async put(id, changes) {
    writes.push({ id, changes });
    for (const change of changes) {
      const cell = cells.find(c => c.columnId === change.columnId);
      if (cell) Object.assign(cell, change);
      else cells.push(change);
    }
  } };
  const app = createApprovals({ config, store, api, analyze, runExclusive: run => run(), refresh: async () => {},
    reader: { readActionContext: read, readRowDiscussions: async () => [] } });
  t.after(async () => { await app.close(); await archive.close(); rmSync(dir, { recursive: true, force: true }); });
  await archive.scan({ site: "0071" });
  return {
    app, config, writes, cells,
    publish: () => archive.publish({ items: ["8101", "8102"].map(selection) }),
    revoke: () => archive.decide("revoke", selection("8101")),
  };
}

for (const review of [false, true]) {
  test(`CSD uses only published contacts and invalidates an open confirmation on revocation (review=${review})`, async t => {
    const f = await setup(t, { review });
    const draft = f.app.openDetail(rowId);
    assert.equal(draft.plan.choices[0].email, "");
    assert.equal(draft.archiveSetup, true);
    await f.publish();
    const state = f.app.openDetail(rowId);
    assert.notEqual(state.basis, draft.basis);
    assert.deepEqual(state.plan.choices.map(c => [c.department, c.email]), [["Engineering", engineer]]);
    assert.equal(state.plan.choices[0].archiveEvidence.total, 2);
    assert.equal(state.archiveSetup, undefined);
    if (review) assert.deepEqual(state.plan.questions, []);
    await f.app.generate(rowId, true, { input: { basis: state.basis } });
    assert.equal(f.app.detail(rowId).basis, state.basis);
    f.revoke();
    const updated = f.app.detail(rowId);
    assert.notEqual(updated.basis, state.basis);
    assert.equal(updated.plan.choices[0].email, "");
    assert.equal(updated.plan.choices[0].archiveEvidence.total, 1);
    assert.throws(() => f.app.generate(rowId, true, { input: { basis: state.basis } }), { status: 409 });
    await assert.rejects(f.app.confirm(rowId, { basis: state.basis, contacts: contacts(state, engineer) }), { status: 409 });
    assert.equal(f.app.getAttempt(rowId), null);
    assert.deepEqual(f.writes, []);
  });
}

test("publishing and withdrawing assignments updates the cached general route without another AI request", async t => {
  let calls = 0;
  const f = await setup(t, {
    description:"Replace supplier for tubing",
    async analyze({kb}) {
      calls++;
      assert.ok(kb.documents.every(doc => !doc.archive));
      return {choices:[{department:"Engineering",email:"",reason:"fixture",source:"procedure"}], note:""};
    },
  });
  f.config.openaiKey="synthetic";
  await f.app.generate(rowId,true);
  const before = f.app.detail(rowId);
  assert.equal(before.plan.choices[0].email,"");
  await f.publish();
  await f.app.generate(rowId,true);
  const next = f.app.detail(rowId);
  assert.notEqual(next.basis,before.basis);
  assert.equal(next.plan.choices[0].email,engineer);
  f.revoke();
  assert.equal(f.app.detail(rowId).plan.choices[0].email,"");
  assert.equal(calls,1);
  assert.deepEqual(f.writes,[]);
});

test("revocation during the final preflight prevents a write and leaves no dispatch receipt", async t => {
  const f = await setup(t, { review: true });
  await f.publish();
  const state = f.app.detail(rowId);
  const input = { basis: state.basis, contacts: contacts(state, engineer) };
  await assert.rejects(f.app.confirm(rowId, input, { beforeWrite: f.revoke }), { status: 409 });
  assert.equal(f.app.detail(rowId).plan.choices[0].archiveEvidence.total, 1);
  assert.equal(f.app.getAttempt(rowId), null);
  assert.deepEqual(f.writes, []);
});

test("disabling archive suggestions preserves the CSD route and existing Smartsheet contacts win", async t => {
  const f = await setup(t);
  await f.publish();
  const suggested = f.app.detail(rowId);
  assert.equal(suggested.plan.choices[0].email, engineer);
  f.config.jarvisArchiveContactsEnabled = false;
  const disabled = f.app.openDetail(rowId);
  assert.notEqual(disabled.basis, suggested.basis);
  assert.deepEqual(disabled.plan.choices.map(c => [c.department, c.email]), [["Engineering", ""]]);
  assert.equal(disabled.plan.choices[0].archiveEvidence, undefined);
  f.config.jarvisArchiveContactsEnabled = true;
  f.cells.push({ columnId: engineeringId, value: replacement });
  const current = f.app.detail(rowId);
  assert.equal(current.plan.choices[0].email, replacement);
  assert.equal(current.plan.choices[0].archiveEvidence.total, 2);
  assert.deepEqual(f.writes, []);
});

test("a coordinator correction overrides the archive and only the confirmed replacement is sent", async t => {
  const f = await setup(t, { review: true, memory: true });
  await f.publish();
  const state = f.app.openDetail(rowId);
  const saved = await f.app.editMemory(rowId, { action: "save", revision: state.memory.revision,
    reason: "New owner of this drawing", contacts: contacts(state, replacement) });
  assert.equal(saved.memory.status, "case");
  assert.deepEqual(saved.memory.record.proposal, [{ department: "Engineering", email: engineer }]);
  assert.deepEqual(saved.memory.record.contacts, contacts(state, replacement));
  await f.app.generate(rowId, true, { input: { basis: saved.basis } });
  assert.equal(f.app.detail(rowId).basis, saved.basis);
  assert.deepEqual(f.writes, []);
  const result = await f.app.confirm(rowId, { basis: saved.basis, contacts: saved.memory.record.contacts });
  assert.equal(result.state, "sent");
  assert.deepEqual(f.writes, [{ id: rowId, changes: [
    { columnId: Number(FIELDS.status), value: destination, strict: true },
    { columnId: engineeringId, value: replacement, strict: true },
  ] }]);
});
