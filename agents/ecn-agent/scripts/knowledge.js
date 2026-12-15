import { cliText, cliError, initializeCliLanguage } from "./cli-language.js";
import { readFileSync, writeFileSync, mkdirSync, renameSync, rmSync, existsSync, statSync, realpathSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createHash, randomUUID } from "node:crypto";
import { wordBlocks } from "./word-blocks.js";
import { matrixBlocks } from "./approval-matrix.js";
import { digest } from "../src/ai/knowledge.js";

function markdownBlocks(text) {
  return text.replace(/^\uFEFF/, "").split(/\r?\n/).flatMap(line => {
    const value = line.trim();
    if (!value || /^\[[^\]]+\]:\s+\S+/.test(value) || /^\|[\s:|-]+\|$/.test(value)) return [];
    const match = /^(#{1,6})\s+(.+)/.exec(value);
    return [{ level: match?.[1].length || 0, text: match ? match[2] : value.replace(/\[([^\]]+)\]\[[^\]]+\]/g, "$1") }];
  });
}

export function sourceDocuments(manifest) {
  const { documents } = JSON.parse(manifest.toString("utf8").replace(/^\uFEFF/, ""));
  if (!Array.isArray(documents) || !documents.length) throw new Error(cliText("В manifest.json нужно указать хотя бы один источник.","Specify at least one source in manifest.json."));
  const ids = new Set();
  for (const doc of documents) {
    const { id, title, revision, kind, file } = doc;
    if (!/^[a-z][a-z0-9-]{0,39}$/.test(id) || ids.has(id) || ![title,revision,file].every(v => typeof v === "string" && v.trim()) ||
        /[/\\:\0]/.test(file) || !/\.(docx|md|csv)$/i.test(file) || !["handbook","procedure","guidance","precedent"].includes(kind)) throw new Error(cliText("Проверь источник в manifest.json: ","Check this source in manifest.json · ") + id);
    ids.add(id);
  }
  return documents;
}

export function readSources(directory) {
  const source = realpathSync(join(directory, "sources"));
  function read(file) {
    const path = join(source,file);
    if (dirname(realpathSync(path)) !== source) throw new Error(cliText("Источник должен находиться в папке sources.","The source file must be in the sources folder."));
    if (statSync(path).size > 20_000_000) throw new Error(cliText("Исходный файл превышает 20 МБ: ","Source file exceeds 20 MB · ") + file);
    return readFileSync(path);
  }
  const manifest=read("manifest.json"), files=new Map();
  for (const {file} of sourceDocuments(manifest)) if (!files.has(file)) files.set(file,read(file));
  return {manifest,files};
}

export function compileSources({manifest,files}) {
  const records=[],sections=[];
  for (const {id,title,revision,kind,file} of sourceDocuments(manifest)) {
    const sourceBytes=files.get(file);
    const sourceHash = createHash("sha256").update(sourceBytes).digest("hex");
    let blocks;
    if (/\.docx$/i.test(file)) blocks = wordBlocks(sourceBytes);
    else if (/\.csv$/i.test(file)) blocks = matrixBlocks(sourceBytes.toString("utf8"), revision);
    else blocks = markdownBlocks(sourceBytes.toString("utf8"));
    const headings = [], text = [];
    let counter = 0;
    const flush = () => {
      if (!text.length) return;
      const heading = headings.filter(Boolean).join(" › ") || title;
      sections.push({ id: "kb:" + id + ":" + ++counter, document: id, heading, text: text.splice(0).join("\n") });
    };
    let length = 0;
    for (const block of blocks) {
      if (block.level) {
        flush(); length = 0; headings.length = block.level; headings[block.level-1] = block.text;
      } else {
        for (let offset = 0; offset < block.text.length; offset += 2200) {
          const part = block.text.slice(offset, offset + 2200);
          if (length + part.length + 1 > 2600) { flush(); length = 0; }
          text.push(part); length += part.length + 1;
        }
      }
    }
    flush();
    if (!counter) throw new Error(cliText("В источнике нет текста для публикации: ","No text to publish in this source · ") + file);
    records.push({ id, title, revision, kind, file, sourceHash });
  }
  return { format: 1, documents: records, sections };
}

export function publish(directory) {
  const sources=readSources(directory), data=compileSources(sources);
  const originals=join(directory,"originals");
  mkdirSync(originals,{recursive:true});
  for (const {file,sourceHash} of data.documents) {
    const original=join(originals,sourceHash+file.slice(file.lastIndexOf(".")).toLowerCase());
    if (existsSync(original)) continue;
    const temp=original+"."+randomUUID()+".tmp";
    try { writeFileSync(temp,sources.files.get(file),{flag:"wx"}); renameSync(temp,original); }
    finally { rmSync(temp,{force:true}); }
  }
  const version = digest(data);
  const versions = join(directory, "versions");
  mkdirSync(versions, { recursive: true });
  const target = join(versions, version + ".json");
  // Only a complete index can become active, including on a simultaneous publication.
  function replace(path, value) {
    const temp = path + "." + randomUUID() + ".tmp";
    try { writeFileSync(temp, JSON.stringify(value), { flag: "wx" }); renameSync(temp, path); }
    finally { rmSync(temp, { force: true }); }
  }
  if (!existsSync(target) || digest(JSON.parse(readFileSync(target, "utf8"))) !== version) replace(target, data);
  replace(join(directory, "active.json"), { version });
  return { version, documents: data.documents.length, sections: data.sections.length };
}
async function publishCommand() {
  try {
    initializeCliLanguage();
    const directory = fileURLToPath(new URL("../data/knowledge/", import.meta.url));
    const {knowledgeSettings}=await import("../src/config.js");
    const settings=knowledgeSettings();
    let info;
    if (settings) {
      const {publishShared}=await import("./migrate-knowledge.js");
      info=await publishShared(settings,directory,process.argv.slice(2));
    } else info=publish(directory);
    console.log(cliText("База опубликована. Источников: %d, фрагментов: %d. Версия %s","Knowledge base published. Sources · %d, sections · %d. Version %s"), info.documents, info.sections, info.version);
  } catch (error) { console.error(cliText("Публикация не выполнена.","Publication failed."),error.name.startsWith("Mongo") ? cliText("Проверь доступ к MongoDB.","Check access to MongoDB.") : await cliError(error)); process.exitCode = 1; }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) void publishCommand();
