import { AiError } from "../ai/attachments.js";
import { digest } from "../ai/knowledge.js";
import { createArchiveReader } from "../archive/reader.js";
import { t } from "../i18n.js";
import { createSmartsheetGet, idString, normalizeDiscussions, SmartsheetError } from "../smartsheet.js";

function inconsistent() {
  throw new AiError(409,t(
    "Архив изменился или обсуждения получены не полностью. Повтори анализ. Предыдущий результат сохранён.",
    "The archive changed or discussions were incomplete. Run the analysis again. The previous result was kept."));
}

function validatePage(page, result, first) {
  const {data,pageNumber,totalCount,totalPages}=result || {};
  if (!Array.isArray(data) || !Number.isSafeInteger(totalCount) || totalCount<0 ||
      !Number.isSafeInteger(totalPages) || totalPages<0 || totalPages>1000 ||
      (first && (totalCount!==first.totalCount || totalPages!==first.totalPages))) inconsistent();
  if (totalCount===0) {
    if (page!==1 || data.length || !(pageNumber===0 && totalPages===0 || pageNumber===1 && totalPages<=1)) inconsistent();
  } else if (pageNumber!==page || page>totalPages || totalPages>totalCount || !data.length || data.length>totalCount) inconsistent();
  return {totalCount,totalPages,threads:normalizeDiscussions(data)};
}

export function createImplementationReader(config,fetchImpl=fetch) {
  const archive=createArchiveReader(config,fetchImpl);
  const sheet=idString(config.archiveSheetId);
  const endpoint="https://api.smartsheet.com/2.0/sheets/"+sheet+"/discussions";
  const get=createSmartsheetGet({token:config.token,fetchImpl});

  // One sheet-wide list includes the bodies of both initial messages and replies.
  // Fetch bounded batches and preserve page order regardless of network timing.
  async function discussions(rows,signal,onProgress,includeExcluded) {
    async function page(n,first) {
      const url=new URL(endpoint);
      url.search=new URLSearchParams({include:"comments",pageSize:"500",page:String(n)});
      signal.throwIfAborted();
      // HTTP 429/5xx retries belong to createSmartsheetGet. A broken transport
      // while receiving a large page is safe to retry once on this GET only.
      let result;
      try { result=await get(url,signal); }
      catch (error) {
        signal.throwIfAborted();
        if (error?.name!=="TimeoutError" && !["ECONNRESET","ETIMEDOUT","UND_ERR_SOCKET",
          "UND_ERR_CONNECT_TIMEOUT"].includes(error?.cause?.code)) throw error;
        result=await get(url,signal);
      }
      return validatePage(n,result,first);
    }
    const threadIds=new Set(), commentIds=new Set();
    const counts={threads:0,comments:0,rowsWithComments:0,totalThreads:0,totalComments:0};
    const first=await page(1);
    function append({threads}) {
      for (const thread of threads) {
        if (threadIds.has(thread.id)) inconsistent();
        threadIds.add(thread.id);
        for (const comment of thread.comments) {
          if (commentIds.has(comment.id)) inconsistent();
          commentIds.add(comment.id);
        }
        if (thread.parentType==="SHEET") {
          if (thread.parentId!==sheet) inconsistent();
          continue;
        }
        const row=rows.get(thread.parentId);
        if (!row) inconsistent();
        if (!row.closed || !row.number || !row.description) {
          if (includeExcluded) row.discussions.push(thread);
          continue;
        }
        row.discussions.push(thread);
        counts.threads++;
        counts.comments+=thread.comments.length;
      }
      if (threadIds.size>first.totalCount) inconsistent();
      onProgress?.({phase:"discussions",current:threadIds.size,total:first.totalCount});
    }
    append(first);
    for (let start=2;start<=first.totalPages;start+=3) {
      const batch=Array.from({length:Math.min(3,first.totalPages-start+1)},(_,i)=>page(start+i,first));
      for (const part of await Promise.all(batch)) append(part);
    }
    if (threadIds.size!==first.totalCount) inconsistent();
    // A late reply can move a thread between pages even if counts stay equal.
    if (first.totalPages>1 && digest((await page(1,first)).threads)!==digest(first.threads)) inconsistent();
    counts.totalThreads=threadIds.size;
    counts.totalComments=commentIds.size;
    for (const row of rows.values()) if (row.closed && row.number && row.description &&
        row.discussions.some(d=>d.comments.length)) counts.rowsWithComments++;
    return counts;
  }

  return {
    version:(signal=AbortSignal.timeout(90000))=>archive.version(signal),
    async snapshot(expected,signal=AbortSignal.timeout(15*60000),onProgress,{includeExcluded=false}={}) {
      const stop=new AbortController();
      const deadline=AbortSignal.any([signal,stop.signal]);
      try {
        deadline.throwIfAborted();
        onProgress?.({phase:"rows",current:0,total:0});
        const rows=await archive.snapshot(expected,deadline,["Purchasing/Planning","Purchasing","Planning","Pricing",
          "Customer Dependent?","Customer Depenant?","Effective When","ECN START DATE","Priority"]);
        onProgress?.({phase:"rows",current:rows.size,total:rows.size});
        for (const row of rows.values()) row.discussions=[];
        const counts=await discussions(rows,deadline,onProgress,includeExcluded);
        deadline.throwIfAborted();
        if (await archive.version(deadline)!==expected) inconsistent();
        return {rows,counts};
      } catch (error) {
        stop.abort();
        signal.throwIfAborted();
        if (error instanceof AiError) throw error;
        if (error instanceof SmartsheetError && !/^(http_|rate_limited)/.test(error.code)) inconsistent();
        if (["http_429","rate_limited"].includes(error?.code))
          throw new AiError(429,t("Smartsheet ограничил чтение архива. Повтори позже.","Smartsheet limited archive requests. Try again later."));
        if (["http_401","http_403","http_404"].includes(error?.code))
          throw new AiError(Number(error.code.slice(5)),t("Проверь доступ к обсуждениям ECN Archive.","Check access to ECN Archive discussions."));
        throw new AiError(502,t("Не удалось прочитать обсуждения ECN Archive. Повтори анализ.","Could not read ECN Archive discussions. Run the analysis again."));
      }
    },
  };
}
