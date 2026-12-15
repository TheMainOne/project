import { t } from "../i18n.js";
import { specialistFacts } from "../ai/context.js";
import { selectKnowledge } from "../ai/knowledge.js";

const illustrative=/(?:^| › )(?:примеры?(?!\p{L})|учебн\p{L}*|examples?\b|training\b|worked example\b)/iu;
const exception=/\b(?:exceptions?|except|unless|override[sd]?|instead|do not change|must (?:be retained|remain)|retain (?:the )?existing)\b|исключени|за исключением|не изменя|сохранить прежн/iu;
const approvalMatrix=/^DWKID-7206 · строка \d+ ·/u;
const MAX_RULE_CHARS=72000;

export function sapCatalog(row,snap,kb,files=[]) {
  const {facts,coverage}=specialistFacts(row,snap,files);
  const documents=new Map(kb.documents.filter(d=>["handbook","procedure"].includes(d.kind)).map(d=>[d.id,d]));
  const eligible=kb.sections.filter(s=>documents.has(s.document) && !illustrative.test(documents.get(s.document).title) &&
    !illustrative.test(s.heading) && !approvalMatrix.test(s.heading));
  const query=[row.description,row.itemDescription,row.site,row.itemNumber,row.ecnType,
    ...facts.filter(f=>f.kind!=="field").map(f=>f.text.slice(0,1500))].join(" ");
  const ranked=selectKnowledge({sections:eligible},query,eligible.length);
  const first=ranked.slice(0,16), related=new Set(first.map(s=>s.document));
  // A local exception can live in a different document or language from its general rule.
  const conditions=new Set(eligible.filter(s=>exception.test(s.heading+" "+s.text)));
  const relatedConditions=[...conditions].filter(s=>related.has(s.document));
  const ordered=[...new Set([...first,...relatedConditions,...conditions,...ranked,...eligible])];
  const rules=[],requiredExceptions=[];
  let remaining=MAX_RULE_CHARS,incomplete=false,omitted=false;
  for (const section of ordered) {
    const text=section.heading+"\n"+section.text;
    if (text.length>remaining) {
      omitted=true;
      if (conditions.has(section) || first.includes(section)) incomplete=true;
      continue;
    }
    const doc=documents.get(section.document);
    rules.push({id:section.id,label:[doc.title,doc.revision,section.heading].join(" · "),text});
    remaining-=text.length;
    if (conditions.has(section)) requiredExceptions.push(section.id);
  }
  if (omitted) coverage.push(t("В запрос вошла часть опубликованных процедур. Сначала отобраны правила по ECN и исключения из связанных документов.","The review covers part of the published procedures. It prioritizes relevant ECN rules and exceptions from related documents."));
  return {facts,rules,requiredExceptions,coverage,incomplete};
}
