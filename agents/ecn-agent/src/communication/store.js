import { t } from "../i18n.js";
import { CommentRequestError } from "../comment-service.js";
import { channels, defaultStyle } from "./topics.js";

const changed=()=>{throw new CommentRequestError(409,t("Вопрос или отметка ответа изменились. Обнови список.","The question or its response status changed. Refresh the list."));};
const invalid=()=>{throw new CommentRequestError(400,t("Проверь канал, текст и версию вопроса.","Check the channel, text and question version."));};
const keyPattern=/^[a-f0-9]{64}$/;

export function communicationStore(db,transaction) {
  db.exec(`CREATE TABLE IF NOT EXISTS communication_answers (
    seq INTEGER PRIMARY KEY, row_id TEXT NOT NULL, owner TEXT NOT NULL, topic_key TEXT NOT NULL, body TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS communication_topic ON communication_answers(row_id,owner,topic_key,seq);
    CREATE TABLE IF NOT EXISTS communication_styles(owner TEXT PRIMARY KEY,body TEXT NOT NULL)`);
  const latest=db.prepare("SELECT seq,body FROM communication_answers WHERE row_id=? AND owner=? AND topic_key=? ORDER BY seq DESC LIMIT 1");
  const rows=db.prepare(`SELECT seq,body FROM communication_answers WHERE seq IN
    (SELECT MAX(seq) FROM communication_answers WHERE row_id=? AND owner=? GROUP BY topic_key) ORDER BY seq`);
  const add=db.prepare("INSERT INTO communication_answers(row_id,owner,topic_key,body) VALUES(?,?,?,?)");
  const decode=record=>record && {...JSON.parse(record.body),version:record.seq};
  function append(rowId,owner,data) {
    const {lastInsertRowid}=add.run(rowId,owner,data.key,JSON.stringify(data));
    return {...data,version:Number(lastInsertRowid)};
  }
  function answer(owner,input,findTopic,at) {
    const {rowId,key,basis,channel,note=""}=input;
    if (!keyPattern.test(key) || !keyPattern.test(basis) || !Object.hasOwn(channels,channel) || typeof note!=="string" || note.length>1500) invalid();
    return transaction(()=>{
      const previous=decode(latest.get(rowId,owner,key));
      if (previous?.active && previous.basis===basis && previous.channel===channel && previous.note===note.trim()) return previous;
      const topic=findTopic();
      if (!topic || topic.ambiguous || topic.basis!==basis || !["open","uncertain"].includes(topic.status)) changed();
      return append(rowId,owner,{active:true,key,basis,sourceId:topic.sourceId,discussionId:topic.discussionId,
        subject:topic.subject,anchor:topic.anchor,channel,note:note.trim(),at});
    });
  }
  function reopen(owner,{rowId,key,version},at) {
    if (!keyPattern.test(key) || !Number.isSafeInteger(version) || version<1) invalid();
    return transaction(()=>{
      const current=decode(latest.get(rowId,owner,key));
      if (current && !current.active && current.previous===version) return current;
      if (!current?.active || current.version!==version) changed();
      return append(rowId,owner,{...current,active:false,previous:version,at});
    });
  }
  const readStyle=db.prepare("SELECT body FROM communication_styles WHERE owner=?");
  return {decisions:(row,owner)=>rows.all(row,owner).map(decode),answer,reopen,
    style(owner){const entry=readStyle.get(owner);return entry ? JSON.parse(entry.body) : {...defaultStyle};},
    saveStyle(owner,input){
      if (!["direct","courteous"].includes(input?.tone) || ![input.greeting,input.closing].every(s=>typeof s==="string" && s.length<=160 && !/[\u0000-\u0008\u000b-\u001f]/u.test(s))) invalid();
      const style={tone:input.tone,greeting:input.greeting.trim(),closing:input.closing.trim()};
      db.prepare("INSERT INTO communication_styles VALUES (?,?) ON CONFLICT(owner) DO UPDATE SET body=excluded.body").run(owner,JSON.stringify(style));
      return style;
    }};
}
