import { createWriteQueue } from "../comment-service.js";
import { workflowFor } from "../guidance/workflow.js";
import { APPROVALS, FIELDS, idString } from "../smartsheet.js";

const reserved = new Set([...Object.values(FIELDS), ...APPROVALS.flatMap(([, contact, decision]) => [contact, decision])]);
const editors = new Set(["OWNER", "ADMIN", "EDITOR", "EDITOR_SHARE"]);
const inactive = new Set(["declined", "hold", "cancelled", "closed", "unknown"]);
const unsafe = () => ({ status: "unsafe" });
const text = value => typeof value === "string" && value.length <= 4000 &&
  !/^\s*=|[\0-\x08\x0b\x0c\x0e-\x1f]/.test(value);

function writable(item, access) {
  if (item.lockedForUser || item.readOnly || (access && !editors.has(access))) return false;
  return !item.locked || access === "ADMIN" || access === "OWNER" ||
    (!access && item.lockedForUser === false);
}

function sameTarget(a, b) {
  return b.status === "ok" && a.rowId === b.rowId && a.number === b.number &&
    a.columnId === b.columnId && a.rowStatus === b.rowStatus;
}

// Only additions are allowed. Never replace or remove an existing log entry.
function isInsertion(before, after) {
  if (!text(before) || !text(after) || after.length <= before.length) return false;
  let i = 0;
  while (i < before.length && before[i] === after[i]) i++;
  return after.endsWith(before.slice(i));
}

export function createFollowupCell({ config, reader, fetchImpl = fetch, runExclusive = createWriteQueue() }) {
  async function read(rowId) {
    try {
      const id = idString(rowId);
      if (!Number.isSafeInteger(Number(id))) return unsafe();
      const { row, raw } = await reader.readActionContext(id, false);
      if (idString(raw.sheetId) !== idString(config.sheetId) || idString(raw.id) !== id ||
          row.id !== id || !row.ecnNumber.trim() || !Number.isFinite(Date.parse(raw.modifiedAt)) ||
          inactive.has(workflowFor(row).stage) || !writable(raw, raw.accessLevel)) return unsafe();

      // The sheet may also have a separate "Comments / Updates" column.
      const matches = raw.columns.filter(c => /^comment\s*\/\s*updates$/i.test(c.title.trim()));
      if (matches.length !== 1) return unsafe();
      const [column] = matches;
      const columnId = idString(column.id);
      if (!Number.isSafeInteger(Number(columnId)) || reserved.has(columnId) ||
          raw.columns.filter(c => idString(c.id) === columnId).length !== 1 ||
          column.type !== "TEXT_NUMBER" || column.formula || column.systemColumnType ||
          !writable(column, raw.accessLevel)) return unsafe();

      const cells = raw.cells.filter(c => idString(c.columnId) === columnId);
      if (cells.length !== 1) return unsafe();
      const [cell] = cells;
      const value = cell.value ?? "";
      if (!text(value) || cell.formula || cell.image || cell.hyperlink || cell.linkInFromCell ||
          cell.linksOutToCells?.length || !writable(cell, raw.accessLevel) ||
          (cell.objectValue != null && cell.objectValue !== value) ||
          (cell.displayValue != null && cell.displayValue !== value)) return unsafe();
      return { status: "ok", value, rowId: id, columnId, modifiedAt: raw.modifiedAt,
        number: row.ecnNumber, rowStatus: row.status };
    } catch {
      return unsafe();
    }
  }

  async function update(snapshot, newValue, guard = () => {}) {
    if (!config.token || snapshot?.status !== "ok" || !isInsertion(snapshot.value, newValue)) return unsafe();
    return runExclusive(async () => {
      const live = await read(snapshot.rowId);
      if (live.status !== "ok") return unsafe();
      if (!sameTarget(snapshot, live)) return { status: "changed" };
      if (live.value === newValue) return { status: "saved" };
      if (live.value !== snapshot.value || live.modifiedAt !== snapshot.modifiedAt) return { status: "changed" };
      try {
        if (await guard(live) === false) return { status: "changed" };
      } catch {
        return { status: "changed" };
      }
      try {
        const response = await fetchImpl(new URL("https://api.smartsheet.com/2.0/sheets/" + idString(config.sheetId) + "/rows"), {
          method: "PUT", redirect: "error", signal: AbortSignal.timeout(25000),
          headers: { Authorization: "Bearer " + config.token, Accept: "application/json",
            "Content-Type": "application/json", "smartsheet-integration-source": "SCRIPT,DWK,ECNFollowup" },
          body: JSON.stringify([{ id: Number(live.rowId),
            cells: [{ columnId: Number(live.columnId), value: newValue, strict: true }] }]),
        });
        await response.body?.cancel();
        if ([400, 401, 403, 404, 405, 409, 422, 429].includes(response.status)) return { status: "rejected" };
      } catch {
        // A lost acknowledgement can still mean success. Never repeat the PUT.
      }
      const actual = await read(live.rowId);
      return { status: sameTarget(live, actual) && actual.value === newValue ? "saved" : "uncertain" };
    });
  }
  return { read, update };
}
