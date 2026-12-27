import {language,t} from "../i18n.js";
import {AiError,attachmentOption,fileLimits,readSelectedFiles} from "./attachments.js";
import {digest} from "./knowledge.js";
import {modelIdentity} from "./openai.js";
import {intakeContext,publishedMatrix} from "./intake-context.js";
import {extractBatch,decide} from "./intake-decision.js";
import {executionState} from "../guidance/execution.js";

function batches(items) {
  const groups=[];
  let bytes=0,group=[];
  for (const f of items) {
    // No declared size means reserving the full per-file allowance.
    const size=(f.sizeInKb || 0)>0 ? f.sizeInKb*1024 : fileLimits.perFile;
    if (group.length && (group.length===fileLimits.count || bytes+size>fileLimits.total)) {
      groups.push(group);
      group=[];bytes=0;
    }
    bytes+=size;
    group.push(f);
  }
  if (group.length) groups.push(group);
  return groups;
}

export async function runIntake({ctx,config,store,reader,fetchImpl,signal,current,beforeRequest,read,save}) {
  const {row,snap,kb,official}=ctx;
  if (!publishedMatrix(official)) throw new AiError(503,"Нужна опубликованная база знаний с матрицей согласования.");
  const columns=()=>store.getMeta("sheet")?.columns || [];
  const directoryStamp=()=>digest(columns().filter(c=>c.type==="CONTACT_LIST").map(c=>[c.columnId,c.contactOptions]));
  const contacts=directoryStamp();
  const readAnswers=()=>executionState(row,store).answers;
  const answers=readAnswers(),answerStamp=digest(answers);
  let context;
  const requested=store.tasks.manualIntake(row.id)?.version;
  const cacheKey=parts=>digest(requested ? [...parts,"manual",requested] : parts);
  const ensureCurrent=()=>{
    signal.throwIfAborted();
    if (!store.getMeta("workflowSnapshotComplete") || !row.attachmentsLoaded || !row.commentsLoaded ||
        store.numberedIntake(row.id)!==row.ecnNumber || (!requested && !config.jarvisNumberedAnalysis) ||
        store.tasks.manualIntake(row.id)?.version!==requested ||
        current().snap.basis!==snap.basis || contacts!==directoryStamp() || digest(readAnswers())!==answerStamp)
      throw new AiError(409,"Данные ECN, контакты или база знаний изменились. Разбор будет обновлён.");
    if (context?.studyVersion && config.knowledgeSource?.cachedGuidanceStudy) {
      const study=config.knowledgeSource.cachedGuidanceStudy();
      if ((study?.signature || study?.version)!==context.studyVersion)
        throw new AiError(409,"Архив ECN изменился во время разбора. Проверь рекомендации заново.");
    }
  };
  async function recheck() {
    await config.operations?.refresh();
    await config.knowledgeSource?.refresh();
    ensureCurrent();
  }
  ensureCurrent();
  context=await intakeContext(ctx,config,columns(),answers);
  ensureCurrent();
  const key=cacheKey(["numbered/2",snap.basis,contacts,answerStamp,context.studyVersion,language()]);
  const cached=read(key);
  if (cached?.intake) return cached;
  const api={key:config.openaiKey,model:config.openaiModel,endpoint:config.openaiResponsesUrl,signal,fetchImpl};
  const unread=[],items=[],notes=[],files=[],hashes=[];
  const gap=(f,reason)=>unread.push({id:"file:"+f.id,name:f.name,reason});
  for (const item of snap.files) {
    const {reason}=attachmentOption(item,true);
    if (reason) gap(item,reason);
    else items.push(item);
  }
  const groups=batches(items);
  for (const group of groups) {
    const partKey="part/"+cacheKey([snap.basis,modelIdentity(config),language(),group.map(f=>f.id)]);
    const part=groups.length>1 ? read(partKey) : null;
    if (part) {
      notes.push(...part.notes); hashes.push(...part.hashes); unread.push(...part.unread);
      continue;
    }
    const loaded=[],start=unread.length;
    let bytes=0;
    for (const item of group) {
      if (!reader || !config.token) throw new AiError(503,"Нет доступа к файлам Smartsheet.");
      ensureCurrent();
      let file;
      try {
        const load=()=>readSelectedFiles([item],{reader,signal,fetchImpl,ensureCurrent,allowMail:true});
        try { [file]=await load(); }
        catch (error) {
          // A second metadata read obtains a fresh expiring download URL.
          if (!(error instanceof AiError) || error.status!==502) throw error;
          ensureCurrent();
          [file]=await load();
        }
      } catch(error) {
        signal.throwIfAborted();
        if (!(error instanceof AiError) || error.status===409) throw error;
        gap(item,error.message);
        continue;
      }
      bytes+=file.size;
      if (bytes>fileLimits.total) {
        gap(item,t("Фактический размер превышает лимит партии.","Actual size exceeds the batch limit."));
        continue;
      }
      if (file.partial) gap(item,t("Прочитан текст письма. Проверь вложенные файлы или обрезанный текст.","Message text extracted. Check embedded attachments or truncated text."));
      loaded.push(file);
    }
    const digests=loaded.map(f=>[f.id,f.hash]);
    hashes.push(...digests);
    if (groups.length===1) files.push(...loaded);
    else if (loaded.length) {
      await recheck();
      beforeRequest(partKey);
      const batch=await extractBatch(api,loaded,{number:row.ecnNumber,description:row.description,
        ...(context.inspectionRelease ? {inspectionRelease:true,itemNumber:row.itemNumber} : {}),
        files:group.filter(f=>loaded.some(l=>l.id==="file:"+f.id)).map(f=>({id:"file:"+f.id,name:f.name}))});
      await recheck();
      save(partKey,{notes:batch,hashes:digests,unread:unread.slice(start)});
      notes.push(...batch);
    }
  }
  for (const [id] of hashes) {
    const item=snap.files.find(f=>"file:"+f.id===id);
    context.sources.push({id,kind:"file",label:item.name,text:notes.find(n=>n.id===id)?.text || t("Файл приложен к запросу.","File included in request.")});
  }
  await recheck();
  beforeRequest();
  const {analysis,intake}=await decide(api,context,files,notes,unread);
  await recheck();
  const refs=new Set([analysis.summary,...analysis.approvers,...analysis.nextSteps,...analysis.changes,...analysis.questions].flatMap(i=>i.sources));
  const sources=context.sources.filter(s=>s.kind==="file" || refs.has(s.id));
  const result={id:key,language:language(),model:config.openaiModel,basis:snap.basis,knowledgeVersion:kb.version,
    attachmentIds:hashes.map(([id])=>id.slice(5)),createdAt:new Date().toISOString(),analysis,sources,coverage:context.coverage,
    intake:{...intake,hashes,total:snap.files.length,answerStamp,studyVersion:context.studyVersion}};
  save(key,result);
  return result;
}
