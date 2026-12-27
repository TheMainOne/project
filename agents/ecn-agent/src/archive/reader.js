import { APPROVALS, cellText, contactsFrom, createSmartsheetGet, idString, SmartsheetError } from "../smartsheet.js";
import { AiError } from "../ai/attachments.js";

const key = value => String(value ?? "").trim().toLowerCase().replace(/\s+/g, " ");
const invalid = () => new SmartsheetError("archive_changed", "Архив изменился или вернул неполные данные. Повтори разбор.");
const complete = /^(?:complete[d]?|closed|complete[d]?\s*(?:and|&|[-/])\s*closed)$/i;

export function archiveDay(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return "";
  const date = new Date(value + "T00:00:00Z");
  return Number.isFinite(date.getTime()) && date.toISOString().startsWith(value) ? value : "";
}

function archiveSchema(columns, numberId, extraFields = []) {
  if (!Array.isArray(columns)) throw invalid();
  const titles = new Map();
  for (const c of columns) {
    const title = key(c.title), id = idString(c.id);
    titles.set(title, titles.has(title) ? null : id);
  }
  function column(title, optional = false) {
    const id = titles.get(key(title));
    if (id === null || (!id && !optional)) throw new SmartsheetError("archive_schema", "Проверь колонку архива «" + title + "».");
    return id;
  }
  if (!columns.some(c => String(c.id) === numberId)) throw invalid();
  const fields = {number:numberId, status:column("Status"), completed:column("ECN COMPLETED DATE"),
    site:column("Site Location"), ecnType:column("ECN Type"), description:column("Description of Change or New or Discontinued Item"),
    itemNumber:column("Item Number"), itemDescription:column("Item Description"), customer:column("Customer", true)};
  const notes = ["Comment/Updates", "Comments / Updates"].map(title => column(title, true)).filter(Boolean);
  const groups = APPROVALS.map(([department]) => {
    const contact = ["Finance","Materials"].includes(department) ? department + " Approval Contact" : department + " Contact";
    const approval = department === "Production Auto-Pack" ? department + " approval" : department + " Contact approval";
    return {department, stage:"Pre-Approval", decision:column(approval), contact:column(contact), date:column(department + " Approval Date")};
  });
  for (const [department, title, stage] of [
    ["VP Quality","VP Quality - Customer Notification Approval","Customer Notification"],
    ["Marketing","Marketing - Customer Notification Approval","Customer Notification"],
    ...["Marketing","Engineering","Quality","Production Autopack","Production"].map(d => [d,d + " - Packaging Spec Approvals","Packaging Spec"]),
    ...["Purchasing/Planning","Purchasing","Planning","Pricing"].map(d => [d,d + " has Reviewed","Implementation Review"]),
  ]) {
    const decision = column(title, true);
    if (decision) groups.push({department,stage,decision});
  }
  const extra = extraFields.map(title=>({title,id:column(title,true)})).filter(f=>f.id);
  const ids = [...new Set([...Object.values(fields), ...notes, ...extra.map(f=>f.id), ...groups.flatMap(g => [g.decision,g.contact,g.date])].filter(Boolean))];
  return {fields, notes, groups, ids, extra};
}

function normalize(row, schema) {
  if (!Array.isArray(row?.cells)) throw invalid();
  const id = idString(row.id);
  const cells = new Map(row.cells.map(c => [idString(c.columnId), c]));
  const value = column => cellText(cells.get(column)).trim();
  const date = column => archiveDay(cells.get(column)?.value) || archiveDay(value(column));
  const result = Object.fromEntries(Object.entries(schema.fields).map(([name,col]) => [name, value(col)]));
  result.completed = date(schema.fields.completed);
  result.closed = complete.test(result.status) || (!result.status && Boolean(result.completed));
  const notes = [...new Set(schema.notes.map(value).filter(Boolean))];
  const decisions = [];
  for (const group of schema.groups) {
    const cell = cells.get(group.decision);
    let decision = value(group.decision);
    if (group.stage === "Implementation Review") decision = cell?.value === true ? "Reviewed" : "";
    const contact = value(group.contact), at = date(group.date);
    const contacts = group.contact ? contactsFrom(cells.get(group.contact)) : [];
    if (decision || contact || at || contacts.length) {
      const entry = {stage:group.stage, department:group.department, decision, contact, date:at};
      // Smartsheet often returns a display name in addition to the address.
      // Explicitly mark multi-contact cells as ambiguous, even if only one is shown.
      if (contacts.length > 1) entry.contactEmail = "";
      else if (contacts[0]?.email && contacts[0].email !== contact) entry.contactEmail = contacts[0].email;
      decisions.push(entry);
    }
  }
  let link = "";
  try {
    const url = new URL(row.permalink || row.permaLink);
    if (url.origin === "https://app.smartsheet.com" && !url.username && !url.password) link = url.href;
  } catch {}
  const fields=schema.extra.map(f=>{
    const field={title:f.title,value:value(f.id)};
    if (/^(purchasing|planning)$/i.test(f.title)) {
      const contacts=contactsFrom(cells.get(f.id));
      if (contacts.length===1 && contacts[0].email) field.reviewEmail=contacts[0].email;
      else if (contacts.length>1) field.reviewEmail="";
    }
    return field;
  });
  return {id, ...result, notes, decisions, link,...(fields.length ? {fields} : {})};
}

export function createArchiveReader({archiveSheetId, archiveNumberColumnId, token}, fetchImpl = fetch) {
  const sheetId = idString(archiveSheetId), base = "https://api.smartsheet.com/2.0/sheets/" + sheetId;
  const numberId = idString(archiveNumberColumnId), readJson = createSmartsheetGet({token,fetchImpl});
  async function get(url, signal) {
    if (!token) throw new AiError(503,"Для чтения архива нужен SMARTSHEET_API_TOKEN.");
    try { return await readJson(url, signal); }
    catch (error) {
      if(error?.code==="http_403") throw new AiError(403,"У аккаунта токена нет доступа к ECN Archive.");
      if(error?.code==="http_404") throw new AiError(404,"Smartsheet не нашёл архивную строку или лист. Проверь доступ и повтори разбор.");
      if(error?.code==="http_401") throw new AiError(401,"Smartsheet отклонил токен при чтении ECN Archive.");
      if(["rate_limited","http_429"].includes(error?.code)) throw new AiError(429,"Smartsheet ограничил чтение архива. Повтори разбор позже.");
      if (error instanceof SmartsheetError) throw new AiError(502,"Не удалось прочитать ECN Archive. " + error.message);
      throw new AiError(502,"Связь с ECN Archive прервалась. Повтори разбор.");
    }
  }
  async function version(signal) {
    const v = (await get(new URL(base + "/version"), signal))?.version;
    if (!Number.isSafeInteger(v) || v < 0) throw invalid();
    return v;
  }
  return {
    version,
    async snapshot(expected, signal, extraFields = []) {
      const size = 250, rows = new Map();
      let schema, count;
      for (let page = 1; ; page++) {
        const url = new URL(base);
        url.search = new URLSearchParams({page:String(page),pageSize:String(size),level:"2",include:"rowPermalink,objectValue"});
        if (schema) url.searchParams.set("columnIds",schema.ids.join(","));
        const raw = await get(url, signal);
        if (String(raw?.id) !== sheetId || raw.version !== expected || !Array.isArray(raw.rows) ||
          !Number.isSafeInteger(raw.totalRowCount) || raw.totalRowCount < 0) throw invalid();
        if (!schema) { schema = archiveSchema(raw.columns, numberId, extraFields); count = raw.totalRowCount; }
        if (raw.totalRowCount !== count || raw.rows.length !== Math.min(size, count - rows.size)) throw invalid();
        for (const source of raw.rows) {
          const row = normalize(source, schema);
          if (rows.has(row.id)) throw invalid();
          rows.set(row.id,row);
        }
        if (rows.size === count) break;
      }
      if (await version(signal) !== expected) throw invalid();
      return rows;
    },
    async row(id, signal) {
      const url = new URL(base + "/rows/" + idString(id));
      url.search = new URLSearchParams({level:"2",include:"columns,rowPermalink,objectValue"});
      const raw = await get(url,signal);
      if (String(raw?.sheetId) !== sheetId || String(raw.id) !== id) throw invalid();
      return normalize(raw,archiveSchema(raw.columns,numberId));
    },
  };
}
