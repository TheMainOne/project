import { t } from "../i18n.js";
import { FIELDS } from "../smartsheet.js";
import { commentEntries } from "../comments.js";
import { attachmentIdentity } from "./attachments.js";
import { selectKnowledge, digest } from "./knowledge.js";
import { REVIEW_VERSION } from "./openai.js";

const fallback = { ecnNumber:"ECN Number",status:"Status",ecnType:"ECN Type",priority:"Priority",site:"Site Location",
  itemNumber:"Item Number",itemDescription:"Item Description",description:"Description of Change",implementation:"Effective When",requestedBy:"Requested By" };
const priority = new Set([FIELDS.description,FIELDS.itemDescription,FIELDS.itemNumber,FIELDS.site,FIELDS.status,FIELDS.ecnNumber].map(k => "field:" + k));
function rowFields(row) {
  if (row.fields?.length) return row.fields.map(f => ({id:"field:" + f.columnId, kind:"field",label:f.title,text:String(f.value || "")}));
  const fields = Object.entries(fallback).map(([key,label]) => ({id:"field:" + key, kind:"field",label,text:String(row[key] || "")}));
  for (const [index, approval] of (row.approvals || []).entries()) {
    if (approval.available) fields.push({ id:"field:approval-" + index, kind:"field",label:approval.department,
      text:[...(approval.contacts || []).map(c => c.name || c.email),approval.status].filter(Boolean).join(" · ") });
  }
  return fields;
}
export function snapshot(row, knowledge, model) {
  const fields = rowFields(row).filter(f => f.text.trim()).sort((a,b) => Number(priority.has(b.id))-Number(priority.has(a.id)) || a.id.localeCompare(b.id));
  const comments = commentEntries(row).map(c => ({id:"comment:" + c.id,kind:"comment",label:[c.author?.name || c.author?.email,c.createdAt].filter(Boolean).join(" · ") || "Комментарий",
    text:c.text || "", discussionId:c.discussionId, modifiedAt:c.modifiedAt || ""})).sort((a,b) => String(b.modifiedAt).localeCompare(String(a.modifiedAt)) || a.id.localeCompare(b.id));
  const files = [...(row.attachments || [])].sort((a,b) => a.id.localeCompare(b.id));
  const basis = digest([REVIEW_VERSION,row.id,fields,comments,row.commentsLoaded === true,row.attachmentsLoaded === true,files.map(attachmentIdentity),knowledge.version,model]);
  return { fields,comments,files,basis };
}
export function reviewContext(row, snap, knowledge, selected, includeAttachmentMetadata = false, specialist = false) {
  const sources = [], notes = [];
  function add(items, budget) {
    let count = 0, shortened = 0;
    for (const item of items) {
      if (budget <= 0) break;
      const text = item.text.slice(0, Math.min(6000,budget));
      if (text.length < item.text.length) shortened++;
      sources.push({ ...item, ...(item.kind==="comment" && item.label==="Комментарий" ? {label:t("Комментарий","Comment")} : {}), text });
      budget -= Math.max(text.length, 50); count++;
    }
    return { count, shortened };
  }
  const fields = add(snap.fields, 32000);
  const comments = add(snap.comments.slice(0,60), 36000);
  if (fields.count < snap.fields.length || fields.shortened)
    notes.push(t("Передано полей: " + fields.count + " из " + snap.fields.length + ". Длинные значения могли быть сокращены.","Included "+fields.count+" of "+snap.fields.length+" fields. Long values may be truncated."));
  if (!row.commentsLoaded) notes.push(t("Полный снимок обсуждений ещё не загружен.","The full discussion history has not loaded yet."));
  if (comments.count < snap.comments.length || comments.shortened)
    notes.push(t("Передано последних комментариев: " + comments.count + " из " + snap.comments.length + ". Длинные сообщения могли быть сокращены.","Included "+comments.count+" of "+snap.comments.length+" comments, starting with the most recent. Long messages may be truncated."));
  if (!row.attachmentsLoaded) notes.push(t("Полный список вложений ещё не загружен.","The full list of attachments has not loaded yet."));
  if (!specialist && selected.length < snap.files.length) notes.push(t("Выбрано вложений: " + selected.length + " из " + snap.files.length + ".","Selected "+selected.length+" of "+snap.files.length+" attachments."));
  if (includeAttachmentMetadata && snap.files.length) {
    const inventory = snap.files.slice(0,40).map(file => {
      const name = String(file.name || t("Вложение","Attachment")).slice(0,255);
      const format = String(file.mimeType || file.attachmentType || "").slice(0,100);
      return {id:"attachment:" + file.id, kind:"attachment_metadata", label:name,
        text:[name,format,Number.isFinite(file.sizeInKb) ? file.sizeInKb + t(" КБ"," KB") : ""].filter(Boolean).join(" · ")};
    });
    const included = add(inventory,6000);
    notes.push(t("Фоновый разбор получил метаданные вложений (" + included.count + " из " + snap.files.length + "). Содержимое файлов не читалось.","The background review received metadata for "+included.count+" of "+snap.files.length+" attachments. File contents were not read."));
  }
  const query = [row.description,row.itemDescription,row.ecnType,row.site,row.itemNumber,...selected.map(s => s.name),
    ...snap.comments.slice(0,4).map(c => c.text.slice(0,700))].filter(Boolean).join(" ");
  const archiveDocuments = new Set(knowledge.documents.filter(doc => doc.archive).map(doc => doc.id));
  const rules = archiveDocuments.size ? [
    ...selectKnowledge({sections:knowledge.sections.filter(s => !archiveDocuments.has(s.document))},query),
    ...selectKnowledge({sections:knowledge.sections.filter(s => archiveDocuments.has(s.document))},query,2),
  ] : selectKnowledge(knowledge, query);
  if (!specialist && !rules.length) notes.push(knowledge.version ? t("По тексту заявки подходящих фрагментов справочника не найдено.","No knowledge base passages match the request text.") : t("База знаний ещё не опубликована.","The knowledge base has not been published yet."));
  for (const section of rules) {
    const doc = knowledge.documents.find(d => d.id === section.document);
    const isExample = doc.kind === "handbook" && /(?:^| › )(?:пример(?:\s|$)|учебный\s)/iu.test(section.heading);
    sources.push({id:section.id,kind:isExample ? "precedent" : doc.kind,label:doc.title + " · " + doc.revision + " · " + section.heading,text:section.text});
  }
  for (const item of selected) sources.push({ id:"file:" + item.id,kind:"file",label:item.name,text:t("Файл приложен к запросу.","File included in the request.") });
  return { sources,coverage:notes };
}

// A specialist selects its own authoritative rules; row files only supply ECN facts.
export function specialistFacts(row,snap,files) {
  const context = reviewContext(row,snap,{version:"",sections:[],documents:[]},[],false,true);
  const facts = context.sources.filter(s => s.kind==="field" || s.kind==="comment");
  const coverage=context.coverage;
  for (const file of files) {
    const meta = snap.files.find(f => "file:"+f.id===file.id);
    const raw = file.input.file_data;
    const textFile = raw && /^data:text\/(?:plain|csv);base64,/.test(raw);
    const complete = textFile ? Buffer.from(raw.slice(raw.indexOf(",")+1),"base64").toString("utf8") : "";
    const text=complete.slice(0,12000);
    if (complete.length>text.length) coverage.push(t("Файл «"+meta.name+"» передан с начала до символа "+text.length+".","Only the first "+text.length+" characters of “"+meta.name+"” were included."));
    facts.push({id:file.id,kind:textFile ? "file_text" : "file",label:meta.name,text,hash:file.hash});
  }
  const unselected=snap.files.filter(meta=>!files.some(file=>file.id==="file:"+meta.id));
  if (unselected.length) coverage.push(t("Доступны по выбору пользователя, содержимое не прочитано: ","Available for selection but not read — ")+unselected.map(f=>f.name).join(", "));
  return {facts,coverage};
}
