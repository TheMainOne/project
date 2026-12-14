import { createHash } from "node:crypto";
import { AiError } from "../ai/attachments.js";
import { digest } from "../ai/knowledge.js";

export const hashBytes = bytes => createHash("sha256").update(bytes).digest("hex");
export const conflict = () => new AiError(409,"База знаний изменилась на другом компьютере. Обнови данные и повтори операцию.");
export const unavailable = () => new AiError(503,"База знаний MongoDB недоступна. Проверь подключение и настройку ECN_KNOWLEDGE_MONGO_URI.");
const invalid = () => new Error("Нарушена целостность сохранённой базы знаний.");
const chunkSize = 512 * 1024;
const batchSize = 200;
const validHash = id => typeof id === "string" && /^[0-9a-f]{64}$/.test(id);

async function insertImmutable(collection, docs) {
  for (let i=0; i<docs.length; i+=batchSize) {
    const batch = docs.slice(i,i+batchSize).map(({_id,...fields}) => ({
      updateOne:{filter:{_id},update:{$setOnInsert:fields},upsert:true},
    }));
    await collection.bulkWrite(batch,{ordered:true});
  }
}
export function mongoKnowledgeStore(db,prefix="kb_") {
  const assets=db.collection(prefix+"assets"), chunks=db.collection(prefix+"chunks"), records=db.collection(prefix+"records");
  const versions=db.collection(prefix+"versions"), heads=db.collection(prefix+"state");

  async function bytes(id) {
    if (!validHash(id)) throw invalid();
    const doc=await assets.findOne({_id:id});
    if (!doc || !Number.isSafeInteger(doc.length) || doc.length<0) throw invalid();
    let result;
    if (doc.data !== undefined) result=Buffer.from(doc.data);
    else {
      const parts=await chunks.find({asset:id}).sort({part:1}).toArray();
      if (parts.length!==Math.ceil(doc.length/chunkSize) || parts.some((p,i)=>p.part!==i)) throw invalid();
      result=Buffer.concat(parts.map(p=>Buffer.from(p.data)));
    }
    if (result.length!==doc.length || hashBytes(result)!==id) throw invalid();
    return result;
  }
  async function putBytes(data) {
    const buffer=Buffer.from(data), id=hashBytes(buffer);
    if (await assets.findOne({_id:id},{projection:{_id:1}})) return id;
    const doc={_id:id,length:buffer.length};
    if (buffer.length<=chunkSize) doc.data=buffer;
    else {
      const parts=[];
      for (let offset=0; offset<buffer.length; offset+=chunkSize) {
        const part=parts.length;
        parts.push({_id:id+"."+part,asset:id,part,data:buffer.subarray(offset,offset+chunkSize)});
      }
      await insertImmutable(chunks,parts);
    }
    await insertImmutable(assets,[doc]);
    return id;
  }
  const json = async id => JSON.parse((await bytes(id)).toString("utf8"));
  const putJson = value => putBytes(Buffer.from(JSON.stringify(value),"utf8"));

  async function putVersion(version,data) {
    if (!validHash(version) || digest(data)!==version || data.format!==1 || !Array.isArray(data.documents) || !Array.isArray(data.sections)) throw invalid();
    await putJson(data);
    await insertImmutable(versions,[{_id:version,documents:data.documents.length,sections:data.sections.length}]);
  }
  async function official(version) {
    if (!await versions.findOne({_id:version})) throw invalid();
    const data=await json(version);
    return {...data,version};
  }
  async function readRows(pointer,tables) {
    const result=Object.fromEntries(Object.keys(tables).map(name=>[name,[]]));
    if (!pointer) return result;
    const manifest=await json(pointer);
    for (const [table,columns] of Object.entries(tables)) {
      const ids=manifest[table];
      if (!Array.isArray(ids)) throw invalid();
      for (let i=0; i<ids.length; i+=batchSize) {
        const batch=ids.slice(i,i+batchSize);
        const found=await records.find({_id:{$in:batch}}).toArray();
        const byId=new Map(found.map(r=>[r._id,r]));
        for (const id of batch) {
          const record=byId.get(id);
          if (!record || record.table!==table) throw invalid();
          const values=record.blob ? await json(record.blob) : record.values;
          if (!Array.isArray(values) || values.length!==columns.length || digest([table,values])!==id) throw invalid();
          result[table].push(Object.fromEntries(columns.map((column,index)=>[column,values[index]])));
        }
      }
    }
    return result;
  }
  async function putRows(tables,rows,previous) {
    const manifest={}, known=previous ? await json(previous) : {};
    for (const [table,columns] of Object.entries(tables)) {
      const existing=new Set(known[table]), docs=[];
      manifest[table]=[];
      for (const row of rows[table]) {
        const values=columns.map(c=>row[c]), id=digest([table,values]);
        manifest[table].push(id);
        if (existing.has(id)) continue;
        const doc={_id:id,table};
        if (Buffer.byteLength(JSON.stringify(values))>chunkSize) doc.blob=await putJson(values);
        else doc.values=values;
        docs.push(doc);
      }
      await insertImmutable(records,docs);
    }
    return putJson(manifest);
  }
  async function putEditions(rows) {
    const map={};
    for (const {base,version,content} of rows.archive_library) {
      const edition=JSON.parse(content);
      if (!validHash(base) || digest(edition)!==version) throw invalid();
      map[base]=await putJson(edition);
    }
    return putJson(map);
  }
  const head = () => heads.findOne({_id:"current"});
  async function requiredHead() {
    const value=await head();
    if (!value) throw new AiError(503,"База знаний MongoDB ещё не перенесена. Выполни npm run kb:migrate на компьютере с исходными данными.");
    if (value.format!==1) throw invalid();
    return value;
  }
  // Every referenced object was written with majority acknowledgement before
  // this single compare-and-swap makes the edition visible to both laptops.
  async function commit(expected,changes) {
    if (expected===null) {
      try { await heads.insertOne({_id:"current",format:1,...changes}); }
      catch (error) { if (error.code===11000) throw conflict(); throw error; }
    } else {
      const updated=await heads.updateOne({_id:"current",format:1,...expected},{$set:changes});
      if (!updated.matchedCount) throw conflict();
    }
  }
  return {bytes,putBytes,json,putJson,official,putVersion,readRows,putRows,putEditions,head,requiredHead,commit};
}

export async function connectKnowledge(settings,{lazy=false}={}) {
  // Local installations and the isolated offline tests can still use the file reader.
  const { MongoClient } = await import("mongodb");
  let client;
  try {
    client=new MongoClient(settings.uri,{serverSelectionTimeoutMS:8000,connectTimeoutMS:8000,
      promoteBuffers:true,readPreference:"primary",readConcern:{level:"majority"},writeConcern:{w:"majority"}});
    if (!lazy) await client.connect();
    return {store:mongoKnowledgeStore(client.db(settings.database)),close:()=>client.close()};
  } catch { await client?.close(); throw unavailable(); }
}
