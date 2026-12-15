import { cliText, cliError, initializeCliLanguage } from "./cli-language.js";
import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { digest, officialKnowledgeVersion } from "../src/ai/knowledge.js";
import { knowledgeSettings, projectDirectory } from "../src/config.js";
import { archiveDocument } from "../src/archive/analysis.js";
import { connectKnowledge, hashBytes } from "../src/knowledge/mongo-store.js";
import { archiveTables, keys, memoryTables, queryView, readLegacy, rowsOf } from "../src/knowledge/records.js";
import { compileSources, readSources, sourceDocuments } from "./knowledge.js";

const sha = /^[a-f0-9]{64}$/;
const checked = (condition,message) => { if (!condition) throw new Error(message); };
const same = (a,b) => digest(a) === digest(b);
function sourceIndex(sources) {
  if (!sources) return null;
  return {manifest:hashBytes(sources.manifest),files:[...sources.files].map(([file,data])=>({file,hash:hashBytes(data)}))};
}
function recordId(table, row) { return JSON.stringify(keys[table].map(key=>row[key])); }
function rowsPointer(tables,rows) {
  return digest(Object.fromEntries(Object.entries(tables).map(([table,columns])=>[
    table,rows[table].map(row=>digest([table,columns.map(c=>row[c])])),
  ])));
}
function editionIndex(rows) {
  return Object.fromEntries(rows.archive_library.map(r=>{
    checked(sha.test(r.base) && digest(JSON.parse(r.content))===r.version,cliText("Повреждена архивная публикация.","A published archive edition is corrupted."));
    return [r.base,r.version];
  }));
}

export function localKnowledge(directory,database) {
  const official=officialKnowledgeVersion(directory), versions=new Map(), assets=new Map();
  const sources=existsSync(join(directory,"sources","manifest.json")) ? readSources(directory) : null;
  if (sources) {
    assets.set(hashBytes(sources.manifest),sources.manifest);
    for (const data of sources.files.values()) assets.set(hashBytes(data),data);
  }
  const versionsDir=join(directory,"versions");
  for (const name of (existsSync(versionsDir) ? readdirSync(versionsDir) : []).sort()) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const version=name.slice(0,-5), data=JSON.parse(readFileSync(join(versionsDir,name),"utf8"));
    checked(digest(data)===version && data.format===1 && Array.isArray(data.documents) && Array.isArray(data.sections),cliText("Повреждена версия ","Corrupt version · ")+version);
    versions.set(version,data);
    for (const {file,sourceHash} of data.documents) {
      const extension=extname(file).toLowerCase();
      checked(sha.test(sourceHash) && [".md",".docx",".csv"].includes(extension),cliText("Некорректная ссылка на оригинал.","Invalid reference to a source file."));
      const path=join(directory,"originals",sourceHash+extension);
      if (existsSync(path)) {
        checked(dirname(realpathSync(path))===realpathSync(join(directory,"originals")),cliText("Некорректный путь к оригиналу.","Invalid source file path."));
        const bytes=readFileSync(path);
        checked(hashBytes(bytes)===sourceHash,cliText("Контрольная сумма оригинала не совпала.","Source file checksum mismatch."));
        assets.set(sourceHash,bytes);
      }
      checked(assets.has(sourceHash),cliText("Отсутствует оригинал ","Missing source file · ")+sourceHash+extension);
    }
  }
  checked(!official || versions.has(official),cliText("Отсутствует опубликованная версия базы знаний.","The published knowledge base version is missing."));
  const memory=readLegacy(database,memoryTables), archive=readLegacy(join(directory,"archive.sqlite"),archiveTables);
  const index=sourceIndex(sources);
  const capture={official,versions:[...versions.keys()],sources:index ? digest(index) : "",
    memory:rowsPointer(memoryTables,memory),archive:rowsPointer(archiveTables,archive),editions:digest(editionIndex(archive))};
  return {versions,assets,index,memory,archive,capture};
}

function union(table,target,source) {
  const rows=new Map(target.map(row=>[recordId(table,row),row]));
  for (const row of source) {
    const id=recordId(table,row), existing=rows.get(id);
    if (!existing || same(existing,row)) rows.set(id,row);
    else if (table==="archive_cases" && existing.revision!==row.revision) {
      rows.set(id,row.revision>existing.revision ? row : existing);
    } else if (table==="approval_memory_uses") {
      rows.set(id,row.shown_at<existing.shown_at ? row : existing);
    } else throw new Error(cliText("Расходятся записи ","Conflicting records in ")+table+" "+id+cliText(". Действующая версия MongoDB сохранена. Сверь обе исходные записи.",". The current MongoDB version was preserved. Compare both source records."));
  }
  return [...rows.values()];
}
function canonical(tables,rows) {
  const view=queryView(tables,rows);
  try { return rowsOf(view,tables); } finally { view.close(); }
}
function mergeMemory(target,source) {
  return canonical(memoryTables,Object.fromEntries(Object.keys(memoryTables).map(table=>[table,union(table,target[table],source[table])])));
}
function mergeRuns(target,source) {
  const body=({seq,...rest})=>digest(rest), known=new Set(target.map(body)), merged=[...target];
  let last=target.reduce((max,r)=>Math.max(max,r.seq),0);
  for (const row of source) {
    const key=body(row);
    if (!known.has(key)) { last=Math.max(last+1,row.seq); merged.push({...row,seq:last}); known.add(key); }
  }
  return merged;
}
function mergeArchive(target,source) {
  if (!Object.values(source).some(rows=>rows.length) || same(target,source)) return target;
  if (!Object.values(target).some(rows=>rows.length)) return source;
  const history=union("archive_history",target.archive_history,source.archive_history);
  const cases=union("archive_cases",target.archive_cases,source.archive_cases);
  const result=canonical(archiveTables,{archive_cases:cases,archive_history:history,archive_library:[],
    archive_runs:mergeRuns(target.archive_runs,source.archive_runs)});
  const libraries=new Map();
  for (const row of result.archive_cases.filter(r=>r.state==="published")) {
    const parts=libraries.get(row.base) || {documents:[],sections:[]};
    const {document,section}=archiveDocument(JSON.parse(row.data),row.revision);
    parts.documents.push(document); parts.sections.push(section); libraries.set(row.base,parts);
  }
  result.archive_library=[...libraries.keys()].sort().map(base=>({base,version:digest(libraries.get(base)),content:JSON.stringify(libraries.get(base))}));
  return result;
}

async function saveLocal(store,data) {
  for (const bytes of data.assets.values()) await store.putBytes(bytes);
  for (const [version,body] of data.versions) await store.putVersion(version,body);
  if (data.index) await store.putJson(data.index);
  await store.putRows(memoryTables,data.memory);
  await store.putRows(archiveTables,data.archive);
  await store.putEditions(data.archive);
  await store.putJson(data.capture);
}
async function verifyLocal(store,data) {
  const c=data.capture;
  for (const [id,expected] of data.assets) checked((await store.bytes(id)).equals(expected),cliText("Содержимое оригинала отличается.","Source file contents differ."));
  for (const [id,expected] of data.versions) {
    const {version,...body}=await store.official(id);
    checked(version===id && same(body,expected),cliText("Опубликованный индекс отличается.","The published index differs."));
  }
  if (c.sources) checked(same(await store.json(c.sources),data.index),cliText("Манифест исходников отличается.","The source manifest differs."));
  checked(same(await store.readRows(c.memory,memoryTables),data.memory),cliText("История согласующих отличается.","The approver history differs."));
  checked(same(await store.readRows(c.archive,archiveTables),data.archive),cliText("Архивные записи отличаются.","The archive records differ."));
  checked(same(await store.json(c.editions),editionIndex(data.archive)),cliText("Редакции архива отличаются.","The archive editions differ."));
  for (const row of data.archive.archive_library) checked(digest(await store.json(row.version))===row.version,cliText("Повреждена редакция архива.","An archive edition is corrupted."));
  checked(same(await store.json(digest(c)),c),cliText("Состав переноса отличается.","The migration contents differ."));
}
async function verifyHead(store,head) {
  if (head.official) {
    const data=await store.official(head.official);
    for (const doc of data.documents) await store.bytes(doc.sourceHash);
  }
  if (head.sources) await sharedSources(store,head.sources);
  await store.readRows(head.memory,memoryTables);
  const rows=await store.readRows(head.archive,archiveTables);
  checked(same(await store.json(head.editions),editionIndex(rows)),cliText("Список активных прецедентов отличается.","The list of active precedents differs."));
  for (const {version} of rows.archive_library) await store.json(version);
}

export async function migrateKnowledge(store,data,{verify=false}={}) {
  const head=await store.head(), c=data.capture, signature=digest(c);
  checked(!head || head.format===1,cliText("Неизвестный формат общей базы.","Unknown shared database format."));
  const imports=head?.imports ? await store.json(head.imports) : [];
  const imported=imports.includes(signature);
  if (verify) checked(imported,cliText("Эта копия ещё не перенесена или её содержимое изменилось. Выполни npm run kb:migrate.","This copy has not been migrated or its contents have changed. Run npm run kb:migrate."));
  if (!imported) {
    checked(c.versions.length || c.sources || [...Object.values(data.memory),...Object.values(data.archive)].some(rows=>rows.length),cliText("На этом компьютере нет базы знаний для переноса.","No knowledge base to migrate on this computer."));
    const memory=head ? mergeMemory(await store.readRows(head.memory,memoryTables),data.memory) : data.memory;
    const previous=head ? await store.readRows(head.archive,archiveTables) : null;
    const archive=previous ? mergeArchive(previous,data.archive) : data.archive;
    await saveLocal(store,data);
    await verifyLocal(store,data);
    const next={official:head?.official || c.official,sources:head?.sources || c.sources,
      memory:await store.putRows(memoryTables,memory,head?.memory),archive:await store.putRows(archiveTables,archive,head?.archive),
      editions:await store.putEditions(archive),imports:await store.putJson([...imports,signature].sort())};
    if (previous?.archive_runs.length && !same(previous,archive)) {
      // A cached scan from one laptop does not certify rows imported from the other.
      next.archiveMergedThrough=archive.archive_runs.at(-1)?.seq || 0;
    }
    await verifyHead(store,next);
    await store.commit(head,next);
  } else await verifyLocal(store,data);
  const active=await store.requiredHead();
  checked((await store.json(active.imports)).includes(signature),cliText("Не удалось подтвердить запись переноса.","Could not verify the migration record."));
  await verifyHead(store,active);
  return {versions:c.versions.length,documents:data.versions.get(c.official)?.documents.length || 0,
    sections:data.versions.get(c.official)?.sections.length || 0,archiveCases:data.archive.archive_cases.length,
    corrections:data.memory.approval_memory.length,active:active.official,localActive:c.official,alreadyImported:imported};
}

async function sharedSources(store,pointer) {
  checked(pointer,cliText("В MongoDB отсутствуют исходники для публикации.","MongoDB has no source files to publish."));
  const index=await store.json(pointer),manifest=await store.bytes(index.manifest),files=new Map();
  const expected=new Set(sourceDocuments(manifest).map(doc=>doc.file));
  for (const {file,hash} of index.files) {
    checked(expected.delete(file),cliText("Состав исходников отличается от манифеста.","Source files do not match the manifest."));
    files.set(file,await store.bytes(hash));
  }
  checked(!expected.size,cliText("Отсутствует исходник из манифеста.","A source listed in the manifest is missing."));
  return {manifest,files};
}

function saveBaseline(directory,official,sources) {
  const marker=join(directory,".mongo-base.json"),tmp=marker+"."+randomUUID()+".tmp";
  try { writeFileSync(tmp,JSON.stringify({official,sources}),{flag:"wx"}); renameSync(tmp,marker); }
  finally { rmSync(tmp,{force:true}); }
}

export async function checkoutSources(store,directory) {
  const head=await store.requiredHead(), sources=await sharedSources(store,head.sources);
  const target=join(directory,"sources");
  mkdirSync(target,{recursive:true});
  const files=new Map([["manifest.json",sources.manifest],...sources.files]);
  // An interrupted checkout can resume. Both content comparison and exclusive
  // creation protect a working copy if another editor is using the directory.
  for (const name of readdirSync(target)) {
    const path=join(target,name);
    checked(files.has(name) && dirname(realpathSync(path))===realpathSync(target) && readFileSync(path).equals(files.get(name)),
      cliText("В папке sources есть локальные изменения. Для выгрузки укажи новую папку.","The sources folder has local changes. Choose a new folder for checkout."));
  }
  for (const [name,bytes] of files) {
    const path=join(target,name);
    try { writeFileSync(path,bytes,{flag:"wx"}); }
    catch (err) {
      if (err.code!=="EEXIST" || dirname(realpathSync(path))!==realpathSync(target) || !readFileSync(path).equals(bytes)) throw err;
    }
  }
  saveBaseline(directory,head.official,head.sources);
  return {official:head.official,files:sources.files.size,directory};
}

export async function activateVersion(store,version) {
  checked(sha.test(version),cliText("Укажи полный SHA-256 сохранённой версии.","Enter the full SHA-256 hash of the saved version."));
  const head=await store.requiredHead();
  const data=await store.official(version);
  const files=new Map(),documents=data.documents.map(({sourceHash,...doc})=>{
    checked(!files.has(doc.file) || files.get(doc.file)===sourceHash,cliText("Имена оригиналов версии неоднозначны.","Source filenames are ambiguous in this version."));
    files.set(doc.file,sourceHash); return doc;
  });
  const manifest=Buffer.from(JSON.stringify({documents},null,2),"utf8");
  sourceDocuments(manifest);
  for (const id of files.values()) await store.bytes(id);
  if (head.official!==version) {
    const sources=await store.putJson({manifest:await store.putBytes(manifest),files:[...files].map(([file,hash])=>({file,hash}))});
    await store.commit({official:head.official,sources:head.sources},{official:version,sources});
  }
  return {previous:head.official,active:version,documents:data.documents.length,sections:data.sections.length};
}

export async function publishShared(settings,directory,args=[]) {
  checked(!args.length || (args.length===2 && args[0]==="--from" && args[1]),cliText("Используй kb:publish или kb:publish -- --from <папка>.","Use kb:publish or kb:publish -- --from <folder>."));
  if (args.length) {
    directory=resolve(args[1]);
    checked(existsSync(join(directory,"sources","manifest.json")),cliText("В указанной рабочей папке отсутствует sources/manifest.json.","The selected folder does not contain sources/manifest.json."));
  }
  const connection=await connectKnowledge(settings);
  try {
    const store=connection.store,head=await store.requiredHead();
    const local=existsSync(join(directory,"sources","manifest.json"));
    const sources=local ? readSources(directory) : await sharedSources(store,head.sources);
    const data=compileSources(sources), version=digest(data), index=sourceIndex(sources);
    if (version!==head.official || digest(index)!==head.sources) {
      const marker=join(directory,".mongo-base.json");
      if (local) {
        const baseline=existsSync(marker) ? JSON.parse(readFileSync(marker,"utf8")) : null;
        const base=baseline?.official ?? officialKnowledgeVersion(directory);
        checked(base===head.official && (!baseline || baseline.sources===head.sources),cliText("На другом компьютере изменилась база знаний. Сверь исходники с текущей публикацией в MongoDB.","The knowledge base changed on another computer. Compare your source files with the current publication in MongoDB."));
      }
      for (const bytes of sources.files.values()) await store.putBytes(bytes);
      await store.putBytes(sources.manifest);
      const sourcePointer=await store.putJson(index);
      await store.putVersion(version,data);
      await sharedSources(store,sourcePointer);
      await store.official(version);
      await store.commit({official:head.official,sources:head.sources},{official:version,sources:sourcePointer});
    }
    if (local) saveBaseline(directory,version,digest(index));
    return {version,documents:data.documents.length,sections:data.sections.length};
  } finally { await connection.close(); }
}

if (process.argv[1] && resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  let connection;
  try {
    initializeCliLanguage();
    const [command,arg,...extra]=process.argv.slice(2),verify=command==="--verify";
    checked(!extra.length && (!command || (verify && !arg) || command==="--checkout" || (command==="--activate" && arg)),
      cliText("Проверь параметры kb:migrate, kb:verify, kb:checkout или kb:activate.","Check the arguments for kb:migrate, kb:verify, kb:checkout or kb:activate."));
    const settings=knowledgeSettings();
    checked(settings,cliText("Укажи ECN_KNOWLEDGE_STORAGE=mongo и подключение к MongoDB.","Set ECN_KNOWLEDGE_STORAGE=mongo and configure the MongoDB connection."));
    const dir=join(projectDirectory,"data","knowledge");
    connection=await connectKnowledge(settings);
    let result;
    if (command==="--checkout") result=await checkoutSources(connection.store,arg ? resolve(arg) : dir);
    else if (command==="--activate") result=await activateVersion(connection.store,arg);
    else {
      const data=localKnowledge(dir,join(projectDirectory,"data","ecn.sqlite"));
      if (verify && !data.index && !data.versions.size && [...Object.values(data.memory),...Object.values(data.archive)].every(rows=>!rows.length)) {
        const head=await connection.store.requiredHead();
        await verifyHead(connection.store,head);
        result={active:head.official,verified:"MongoDB"};
      } else result=await migrateKnowledge(connection.store,data,{verify});
    }
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(cliText("Перенос или сверка базы знаний не завершены.","Knowledge base migration or verification failed."),error.name.startsWith("Mongo") ? cliText("Проверь права и подключение к MongoDB.","Check MongoDB permissions and connectivity.") : await cliError(error));
    process.exitCode=1;
  } finally { await connection?.close(); }
}
