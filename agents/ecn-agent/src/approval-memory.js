import { AiError, attachmentIdentity } from "./ai/attachments.js";
import { digest } from "./ai/knowledge.js";
import { commentRevision } from "./comments.js";
import { isSimpleCsd } from "./csd-approvals.js";
import { routingCatalog } from "./routing/evidence.js";
import { localMatrixPlan } from "./routing/workflow.js";
import { APPROVALS, FIELDS } from "./smartsheet.js";

const clean = value => String(value ?? "").normalize("NFKC").trim().replace(/\s+/gu, " ").toLowerCase();
const fail = (status, message) => { throw new AiError(status, message); };
const stale = () => fail(409, "Данные или поправка изменились. Открой актуальное решение.");
const knownColumns = new Set([...Object.values(FIELDS), ...APPROVALS.flatMap(([, contact, status]) => [contact, status])]);
const localAuthor = "Локальный координатор";
const labels = {
  number:"Номер ECN", description:"Описание изменения", siteType:"Площадка и тип ECN", item:"Номер изделия",
  characteristics:"Характеристики изделия", fields:"Дополнительные поля", comments:"Обсуждения",
  attachments:"Вложения", coverage:"Полнота снимка", knowledge:"База знаний",
};

function scopeOf(row) {
  const description = clean(row.description), site = clean(row.site), type = clean(row.ecnType);
  if (!description) return null;
  const conditions = { description, site, type };
  return { key: digest(["pre-approval/exact/1", conditions]), conditions };
}

// Per-case evidence includes item identity. Cross-case reuse may differ in item number,
// but new evidence, material characteristics or procedures must be reviewed.
function evidenceOf(row, knowledgeVersion, filesVersion) {
  const fields = (row.fields || []).filter(field => !knownColumns.has(field.columnId) &&
    !/^(days to complete|duration|ecn (start|completed) date|created( at| by| date)?|modified( at| by| date)?)$/i.test(field.title.trim()) && clean(field.value))
    .map(field => [field.columnId, clean(field.value)]).sort(([a], [b]) => a.localeCompare(b));
  return {
    number: digest(row.ecnNumber),
    description: digest(clean(row.description)),
    siteType: digest([clean(row.site), clean(row.ecnType)]),
    item: digest(String(row.itemNumber || "").trim()),
    characteristics: digest(clean(row.itemDescription)),
    fields: digest([clean(row.priority), clean(row.implementation), fields]),
    comments: commentRevision(row),
    attachments: digest([(row.attachments || []).map(attachmentIdentity).sort(([a], [b]) => a.localeCompare(b)), filesVersion || ""]),
    coverage: digest([row.commentsLoaded === true, row.attachmentsLoaded === true]),
    knowledge: knowledgeVersion || "",
  };
}

function ruleEvidence(facts) {
  const { number, item, ...shared } = facts;
  return shared;
}
function differences(old, current) {
  return Object.keys(current).filter(key => old[key] !== current[key]);
}
function routeKey(contacts) {
  return digest(contacts.filter(c => c.email).map(c => [c.department, c.email]).sort(([a], [b]) => a.localeCompare(b)));
}
function summary(record) {
  if (!record) return null;
  const { kind, key, version, supersedes, category, sensitivity, active, at, author, sources, reason, contacts, conditions, proposal } = record;
  return { kind, key, version, supersedes, category, sensitivity, active, at, author, sources, reason, contacts, conditions, proposal };
}

export function createApprovalMemory({ db, validate, getRow, isEligible, activeSource }) {
  db.exec(`CREATE TABLE IF NOT EXISTS approval_memory (
    kind TEXT NOT NULL, entry_key TEXT NOT NULL, version INTEGER NOT NULL, scope TEXT, body TEXT NOT NULL,
    PRIMARY KEY(kind,entry_key,version));
    CREATE INDEX IF NOT EXISTS approval_memory_scope ON approval_memory(kind,scope,entry_key,version);
    CREATE TABLE IF NOT EXISTS approval_memory_uses (
      rule_key TEXT NOT NULL, version INTEGER NOT NULL, row_id TEXT NOT NULL, number TEXT NOT NULL, shown_at TEXT NOT NULL,
      PRIMARY KEY(rule_key,version,row_id,number));`);
  const head = db.prepare("SELECT body FROM approval_memory WHERE kind=? AND entry_key=? ORDER BY version DESC LIMIT 1");
  const latest = (kind, key) => key ? JSON.parse(head.get(kind, key)?.body || "null") : null;
  const trail = db.prepare("SELECT body FROM approval_memory WHERE kind=? AND entry_key=? ORDER BY version DESC");
  const examples = db.prepare(`SELECT a.body FROM approval_memory a WHERE a.kind='case' AND a.scope=?
    AND a.version=(SELECT MAX(b.version) FROM approval_memory b WHERE b.kind=a.kind AND b.entry_key=a.entry_key)
    ORDER BY a.entry_key`);
  const add = db.prepare("INSERT INTO approval_memory VALUES (?,?,?,?,?)");
  const recordUse = db.prepare("INSERT OR IGNORE INTO approval_memory_uses VALUES (?,?,?,?,?)");
  const uses = db.prepare("SELECT row_id AS id,number,shown_at AS shownAt FROM approval_memory_uses WHERE rule_key=? AND version=? ORDER BY number");
  function write(entry, previous) {
    const version = (previous?.version || 0) + 1;
    const record = { ...entry, version, supersedes:previous?.version || null, sensitivity:"private",
      category:entry.kind === "case" ? "episodic" : "business_rule", author: localAuthor, at: new Date().toISOString() };
    add.run(record.kind, record.key, version, record.scope || null, JSON.stringify(record));
  }
  function transaction(work) {
    db.exec("BEGIN IMMEDIATE");
    try { const value = work(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  function routeProblems(record, ctx, base) {
    const problems = [];
    try { validate(ctx.groups, record.contacts); }
    catch (error) { if (!(error instanceof AiError)) throw error; problems.push(error.message); }
    for (const group of ctx.groups) {
      const wasListed = record.listed[group.department];
      if (wasListed && wasListed !== group.current && !group.options.some(p => p.email === wasListed))
        problems.push("Контакт исчез из справочника отдела " + group.department + ".");
    }
    if (record.kind === "rule") {
      if (ctx.groups.some(g => g.current && !record.contacts.some(c => c.department === g.department && c.email === g.current)))
        problems.push("В строке уже указан другой согласующий.");
      let plan = base.plan;
      if ((!plan || plan.error) && ctx.kb.sections.length) {
        const catalog = routingCatalog(ctx.row, ctx.kb);
        plan = localMatrixPlan({...ctx, history:[]}, catalog);
        if (!plan && catalog.rules.length) problems.push("Сверь правило с опубликованной процедурой в разборе по базе знаний.");
      }
      const review = plan?.review;
      if (review && !["PASS", "RULE_APPLIED"].includes(review.status)) {
        problems.push("По процедуре остались вопросы к маршруту.");
      } else if (review || isSimpleCsd(ctx.row) || plan?.choices?.some(c => c.rule && c.field)) {
        const expected = (plan?.choices || []).map(c => c.department).sort();
        const remembered = record.contacts.filter(c => c.email).map(c => c.department).sort();
        if (digest(expected) !== digest(remembered)) problems.push("Подразделения по процедуре и по локальному правилу различаются.");
      }
    }
    return problems;
  }
  function state(ctx, base) {
    const scope = scopeOf(ctx.row), correction = latest("case", ctx.row.id), rule = latest("rule", scope?.key);
    const record = correction?.active ? correction : rule?.active ? rule : null;
    const facts = evidenceOf(ctx.row, ctx.kb.version, base.routing?.filesVersion);
    const problems = [];
    if (record) {
      const changed = record.kind === "case" ? differences(record.facts, facts) :
        record.examples.map(example => differences(example, ruleEvidence(facts))).sort((a, b) => a.length - b.length)[0];
      if (changed.length) problems.push("Изменились данные · " + changed.map(key => labels[key]).join(", ") + ".");
      if (record.kind === "case" && digest(ctx.groups.map(g => g.current)) !== record.assigned)
        problems.push("Изменились согласующие в Smartsheet.");
      problems.push(...routeProblems(record, ctx, base));
    }
    return { scope, correction, rule, record, facts, problems };
  }
  function suggestion(ctx, base, info) {
    const { correction, rule, scope, facts } = info;
    if (!correction?.active || info.problems.length || !scope) return null;
    const shared = ruleEvidence(facts), route = routeKey(correction.contacts);
    const sources = [], exceptions = [], evidence = new Map();
    for (const { body } of examples.all(scope.key)) {
      const example = JSON.parse(body);
      if (!example.active || example.facts.knowledge !== facts.knowledge) continue;
      const row = getRow(example.key);
      if (row && row.ecnNumber !== example.sources[0].number) continue;
      // Completed cases contribute the evidence as it stood at the decision.
      if (row && isEligible(row)) {
        let source;
        try { source = activeSource(row, ctx.kb); }
        catch (error) { if (!(error instanceof AiError) || error.status !== 409) throw error; continue; }
        const current = evidenceOf(row, ctx.kb.version, source.filesVersion);
        if (differences(example.facts, current).length || digest(source.groups.map(g => g.current)) !== example.assigned ||
            routeProblems(example, source).length) continue;
      }
      const source = { id: example.key, number: example.sources[0].number, version: example.version };
      if (routeKey(example.contacts) === route) {
        sources.push(source);
        const sample = ruleEvidence(example.facts);
        evidence.set(digest(sample), sample);
      } else exceptions.push(source);
    }
    if (sources.length < 2 || (rule?.active && routeKey(rule.contacts) === route && rule.examples.some(sample => !differences(sample, shared).length))) return null;
    const notes = routeProblems({ ...correction, kind:"rule" }, ctx, base);
    const preview = { key: scope.key, conditions: scope.conditions, sources, exceptions, notes, previous: summary(rule),
      token: digest([scope.key, [...evidence.keys()], route, sources, exceptions, notes, rule?.version || 0]) };
    return { preview, examples: [...evidence.values()] };
  }
  function view(ctx, base, expanded = false, info = state(ctx, base)) {
    const { record, rule, correction, problems, facts } = info;
    const status = !record ? "empty" : problems.length ? "review" : record.kind;
    const memory = { status, record: summary(record), problems };
    if (expanded) {
      memory.suggestion = suggestion(ctx, base, info)?.preview || null;
      memory.history = trail.all("case", ctx.row.id).map(r => summary(JSON.parse(r.body)));
    }
    memory.revision = digest(["pre-approval-memory/1", base.basis, base.plan?.choices, correction?.version, rule?.key, rule?.version, facts, problems]);
    return { ...base, basis:correction || rule ? memory.revision : base.basis, memory };
  }
  function seen(data) {
    if (data.memory.status !== "rule") return;
    const { key, version } = data.memory.record;
    recordUse.run(key, version, data.id, data.number, new Date().toISOString());
  }
  function change(ctx, base, input) {
    const info = state(ctx, base), { correction, scope } = info;
    if (input?.revision !== view(ctx, base, false, info).memory.revision) stale();
    if (input.action === "save") {
      const emails = validate(ctx.groups, input.contacts);
      if (typeof input.reason !== "string" || !input.reason.trim() || input.reason.trim().length > 1000)
        fail(400, "Укажи причину поправки длиной до 1000 символов.");
      const contacts = ctx.groups.map((g, i) => ({ department: g.department, email: emails[i] }));
      const listed = Object.fromEntries(ctx.groups.map((g, i) => [g.department, g.options.some(p => p.email === emails[i]) ? emails[i] : ""]));
      write({ kind: "case", key: ctx.row.id, scope: scope?.key, active: true, reason: input.reason.trim(), contacts, listed,
        assigned: digest(ctx.groups.map(g => g.current)), facts: info.facts,
        sources: [{ id: ctx.row.id, number: ctx.row.ecnNumber }], decisionBasis: base.basis,
        proposal: (base.plan?.choices || []).map(({ department, email }) => ({ department, email })) }, correction);
    } else if (input.action === "forget") {
      if (!correction?.active) stale();
      write({ ...correction, active: false }, correction);
    } else if (input.action === "publish") {
      const candidate = suggestion(ctx, base, info);
      if (!candidate || input.token !== candidate.preview.token) stale();
      write({ kind: "rule", key: scope.key, scope: scope.key, active: true, conditions: scope.conditions,
        examples: candidate.examples, contacts: correction.contacts, listed: correction.listed, reason: correction.reason,
        sources: candidate.preview.sources, exceptions: candidate.preview.exceptions }, info.rule);
    } else fail(400, "Неизвестная операция с памятью.");
  }
  function register(eligible) {
    const rows = db.prepare("SELECT body FROM approval_memory WHERE kind='rule' ORDER BY entry_key,version DESC").all();
    const current = new Set();
    return rows.map(({ body }) => {
      const record = JSON.parse(body);
      const affected = [];
      if (!current.has(record.key) && record.active) {
        for (const row of eligible) {
          if (scopeOf(row)?.key === record.key && !latest("case", row.id)?.active) affected.push({ id: row.id, number: row.ecnNumber });
        }
      }
      current.add(record.key);
      return { ...summary(record), exceptions: record.exceptions, uses: uses.all(record.key, record.version), affected };
    });
  }
  function revoke(input) {
    const rule = latest("rule", input?.key);
    if (!rule?.active || rule.version !== input?.version) stale();
    write({ ...rule, active: false }, rule);
  }
  const hasDecision = row => latest("case", row.id)?.active || latest("rule", scopeOf(row)?.key)?.active;
  return { view, change, seen, register, revoke, transaction, hasDecision };
}
