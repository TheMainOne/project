import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

export const digest = value => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export const emptyKnowledge = Object.freeze({ version: "", documents: [], sections: [] });

export function officialKnowledgeVersion(directory) {
  if (directory?.official) return directory.official().version;
  let active;
  try { active = readFileSync(join(directory, "active.json"), "utf8"); }
  catch (error) { if (error.code === "ENOENT") return ""; throw error; }
  const { version } = JSON.parse(active);
  if (!/^[0-9a-f]{64}$/.test(version)) throw new Error("Invalid knowledge version");
  return version;
}
export function loadOfficialKnowledge(directory) {
  if (directory?.official) return directory.official();
  const version = officialKnowledgeVersion(directory);
  if (!version) return emptyKnowledge;
  const data = JSON.parse(readFileSync(join(directory, "versions", version + ".json"), "utf8"));
  if (digest(data) !== version || data.format !== 1 || !Array.isArray(data.sections)) throw new Error("Invalid knowledge snapshot");
  return { ...data, version };
}

export const archiveLibraryPath = directory => join(directory, "archive.sqlite");

// One SQLite commit publishes both the coordinator's decision and the searchable edition.
function archiveEdition(directory, base, includeContent) {
  if (directory?.edition) return directory.edition(base,includeContent);
  const path = archiveLibraryPath(directory);
  if (!base || !existsSync(path)) return;
  const db = new DatabaseSync(path, {readOnly:true});
  try {
    db.exec("PRAGMA busy_timeout=5000");
    const fields = includeContent ? "version, content" : "version";
    return db.prepare("SELECT " + fields + " FROM archive_library WHERE base=?").get(base);
  } finally { db.close(); }
}

export function knowledgeVersion(directory) {
  const base = officialKnowledgeVersion(directory);
  const edition = archiveEdition(directory,base,false);
  return edition ? digest([base,edition.version]) : base;
}

export function loadKnowledge(directory, base = loadOfficialKnowledge(directory)) {
  const edition = archiveEdition(directory,base.version,true);
  if (!edition) return base;
  const added = JSON.parse(edition.content);
  if (digest(added) !== edition.version) throw new Error("Invalid archive knowledge edition");
  return {...base,version:digest([base.version,edition.version]),
    documents:[...base.documents,...added.documents],sections:[...base.sections,...added.sections]};
}

const ignored = new Set("for the and from this that with how has are new ecn item change review initial standard update changes requested см для или при как это что если есть изменения для этой материал".split(" "));
const concepts = [
  ["incoming", "inspection", "входной", "контроль", "инспекция"], ["drawing", "drawings", "чертеж", "чертежи", "чертёж"],
  ["labels", "label", "labeling", "этикетка", "этикетки", "маркировка"], ["vendor", "supplier", "source", "поставщик"],
  ["routing", "routings", "маршрут", "выработка"], ["approver", "approvals", "matrix", "согласующих", "матрицы"],
  ["bom", "component", "компонент", "спецификация"], ["discontinue", "discontinuation", "прекращение", "discontinued"],
  ["packaging", "pack", "упаковка"], ["pricing", "price", "cost", "себестоимость", "цена"],
];
function tokens(text) {
  return (text.toLowerCase().replaceAll("ё", "е").match(/[\p{L}\p{N}]+/gu) || []).filter(t => t.length > 1 && !ignored.has(t));
}
export function createKnowledgeSearch(knowledge) {
  const indexed = knowledge.sections.map(section => ({ section, heading: new Set(tokens(section.heading)), body: new Set(tokens(section.text)) }));
  const frequency = new Map();
  for (const entry of indexed) {
    for (const word of new Set([...entry.heading,...entry.body])) frequency.set(word,(frequency.get(word) || 0) + 1);
  }
  return (query, limit = 6) => rankedSections(indexed,frequency,query,limit);
}

function rankedSections(indexed, frequency, query, limit) {
  const direct = new Set(tokens(query));
  if (!direct.size) return [];
  const near = new Set();
  for (const group of concepts) {
    const words = tokens(group.join(" "));
    if (words.some(word => direct.has(word))) for (const word of words) near.add(word);
  }
  const weights = new Map();
  for (const word of new Set([...direct, ...near])) {
    const n = frequency.get(word);
    if (n) weights.set(word, Math.log(1 + indexed.length / n) * (direct.has(word) ? 1 : .38));
  }
  return indexed.map(entry => {
    let score = 0;
    for (const [word, weight] of weights) score += weight * ((entry.heading.has(word) ? 3 : 0) + (entry.body.has(word) ? 1 : 0));
    return { score, section: entry.section };
  }).filter(hit => hit.score > 0).sort((a, b) => b.score - a.score || a.section.id.localeCompare(b.section.id))
    .slice(0, limit).map(hit => hit.section);
}

export function selectKnowledge(knowledge, query, limit = 6) {
  return createKnowledgeSearch(knowledge)(query,limit);
}
