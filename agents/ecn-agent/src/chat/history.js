// The store already enforces the sheet identity. Each conversation has its
// own projected record, so an append only republishes the affected thread.
export const CHAT_PREFIX = "jarvisChat/v1/";
const pattern = CHAT_PREFIX + "*";
const maxThreads = 30, maxTurns = 40, maxBytes = 4 * 1024 * 1024;

function conflict() {
  throw Object.assign(new Error("Chat history changed."), {status:409, code:"CHAT_CONFLICT"});
}

function titleFor(question) {
  const chars = Array.from(question.trim().replace(/\s+/gu, " "));
  return chars.length > 96 ? chars.slice(0, 95).join("") + "…" : chars.join("");
}

export function chatHistory({db, transaction, getMeta, putMeta}) {
  const summaries = db.prepare(`SELECT json_extract(value,'$.id') AS id, json_extract(value,'$.title') AS title,
    json_extract(value,'$.updatedAt') AS updatedAt FROM meta WHERE key GLOB ? ORDER BY updatedAt DESC, id`);
  const usage = db.prepare(`SELECT COUNT(*) AS threads, COALESCE(SUM(length(CAST(value AS BLOB))),0) AS bytes
    FROM meta WHERE key GLOB ? AND key<>?`);
  const reused = db.prepare(`SELECT 1 FROM meta, json_each(meta.value, '$.turns') AS turn
    WHERE meta.key GLOB ? AND meta.key<>? AND json_extract(turn.value, '$.requestId')=? LIMIT 1`);
  const erase = db.prepare("DELETE FROM meta WHERE key=?");
  const get = id => getMeta(CHAT_PREFIX + id);
  const list = () => summaries.all(pattern).map(row => ({...row}));

  function append({threadId, previousRequestId, turn}) {
    return transaction(() => {
      const key = CHAT_PREFIX + threadId;
      const previous = get(threadId);
      const duplicate = previous?.turns.find(item => item.requestId === turn.requestId);
      if (duplicate) {
        if (duplicate.question !== turn.question) conflict();
        return previous;
      }
      // Check the exact parent, not just a second laptop's wall clock.
      if ((previous?.turns.at(-1)?.requestId ?? null) !== previousRequestId ||
          reused.get(pattern, key, turn.requestId)) conflict();
      const turns = [...(previous?.turns || []), turn];
      const thread = {
        id:threadId, title:previous?.title ?? titleFor(turn.question), updatedAt:turn.createdAt,
        turns:turns.slice(-maxTurns), truncated:previous?.truncated === true || turns.length > maxTurns,
      };
      const {threads, bytes} = usage.get(pattern, key);
      if (threads >= maxThreads || bytes + Buffer.byteLength(JSON.stringify(thread)) > maxBytes)
        throw Object.assign(new Error("Chat history is full."), {status:429, code:"CHAT_FULL"});
      putMeta(key, thread);
      return thread;
    });
  }

  function remove(threadId, previousRequestId) {
    transaction(() => {
      const current = get(threadId);
      if (!current || current.turns.at(-1).requestId !== previousRequestId) conflict();
      erase.run(CHAT_PREFIX + threadId);
    });
  }

  return {list, get, append, remove};
}
