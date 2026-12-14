import test from 'node:test';
import assert from 'node:assert/strict';
import { APPROVALS, createSmartsheetReader, FIELDS } from '../src/smartsheet.js';
import { rawSheet, SHEET_ID } from './fixtures.js';

const [, contactId, decisionId] = APPROVALS.find(([name]) => name === 'Engineering');
const engineer = {name: 'Example Engineer', email: 'engineer@example.invalid'};
const page = data => ({pageNumber: 1, pageSize: 100, totalPages: 1, totalCount: data.length, data});

function fixture() {
  const sheet = rawSheet();
  const source = sheet.rows[0];
  source.cells.find(cell => cell.columnId === Number(FIELDS.status)).value = 'Sent for Approvals';
  source.cells.push(
    {columnId: Number(contactId), objectValue: engineer},
    {columnId: Number(decisionId), value: 'Submitted'},
  );
  const row = {...source, sheetId: sheet.id, columns: sheet.columns};
  const thread = {
    id: 5001, comments: [
      {id: 9001, discussionId: 5001, text: 'Review requested', createdAt: source.createdAt, createdBy: engineer},
    ],
  };
  const calls = [];
  const reader = createSmartsheetReader({
    sheetId: SHEET_ID, token: 'synthetic-token',
    fetchImpl: async (url, options) => {
      assert.equal(options.method, 'GET');
      const base = '/2.0/sheets/' + SHEET_ID;
      assert.ok(url.pathname.startsWith(base));
      const path = url.pathname.slice(base.length);
      calls.push(path);
      switch (path) {
        case '': return Response.json(sheet);
        case '/discussions': return Response.json(page([{...thread, parentId: 1000, parentType: 'ROW'}]));
        case '/attachments':
          return Response.json(page([{id: 7100, parentId: 9001, parentType: 'COMMENT', attachmentType: 'FILE'}]));
        case '/rows/1000/discussions':
          assert.equal(url.searchParams.get('include'), 'comments');
          return Response.json(page([thread]));
        case '/rows/1000':
          assert.ok(url.searchParams.get('include').split(',').includes('objectValue'));
          return Response.json(row);
        default: assert.fail('Unexpected Smartsheet path ' + path);
      }
    },
  });
  return {reader, row, thread, calls};
}

test('readApprovalRow matches the snapshot for approvals and comments without loading sheet attachments', async () => {
  const {reader, calls} = fixture();
  const [snapshot] = (await reader.read()).rows;
  assert.equal(snapshot.attachments[0].id, '7100');
  calls.length = 0;

  const live = await reader.readApprovalRow(snapshot.id);
  assert.deepEqual(calls.sort(), ['/rows/1000', '/rows/1000/discussions']);
  assert.deepEqual(live, {...snapshot, commentsLoaded: true, attachmentsLoaded: false, attachments: []});
  assert.deepEqual(live.approvals.find(a => a.department === 'Engineering'), {
    department: 'Engineering', available: true, contacts: [engineer], status: 'Submitted',
  });
  assert.equal(live.discussions[0].comments[0].author.email, engineer.email);
});

test('readApprovalRow sees new decisions and replies even when the row timestamp stays unchanged', async () => {
  const {reader, row, thread} = fixture();
  const [snapshot] = (await reader.read()).rows;
  row.cells.find(cell => cell.columnId === Number(decisionId)).value = 'Approved';
  thread.comments.push({id: 9002, text: 'Reviewed', createdAt: row.modifiedAt, createdBy: engineer});
  const live = await reader.readApprovalRow(snapshot.id);
  assert.equal(live.modifiedAt, snapshot.modifiedAt);
  assert.equal(live.approvals.find(a => a.department === 'Engineering').status, 'Approved');
  assert.equal(live.discussions[0].comments[1].text, 'Reviewed');
});

for (const field of ['id', 'sheetId']) {
  test('readApprovalRow rejects a row with a different ' + field, async () => {
    const {reader, row} = fixture();
    row[field] += 1;
    await assert.rejects(reader.readApprovalRow('1000'), {code: 'invalid_response'});
  });
}

test('readApprovalRow rejects discussions linked to a different row', async () => {
  const {reader, thread} = fixture();
  thread.parentId = 1001;
  await assert.rejects(reader.readApprovalRow('1000'), {code: 'discussion_changed'});
});
