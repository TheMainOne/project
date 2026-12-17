import { APPROVALS } from "../smartsheet.js";
import { t } from "../i18n.js";

export const departments=Object.freeze(APPROVALS.map(([name])=>name));

// Only canonical department IDs may affect a routing suggestion. An empty
// array explicitly declines structured reuse, distinct from a legacy note.
export function canonicalDepartments(values) {
  if (!Array.isArray(values) || values.length>departments.length) return null;
  const known=departments.filter(name=>values.includes(name));
  return known.length===values.length ? known : null;
}

const clean=value=>String(value ?? "").normalize("NFKC").toLowerCase().replaceAll("ё","е").trim().replace(/\s+/gu," ");
const names=new Map(departments.map(name=>[clean(name),name]));
names.set("инженерный отдел","Engineering");
names.set("отдел качества","Quality");

// Older saved decisions have only the text of the edited contact list. Do
// not infer departments from prose (e.g. "Engineering is not required").
export function parseDepartments(value) {
  if (!value) return [];
  const parts=String(value).split(/[,;\n]/).map(line=>{
    const name=clean(line).replace(/\s+·\s+[^@\s]+@[^@\s]+$/u,"")
      .replace(/^(?:only|только) /u,"").replace(/ (?:only|только)[.!]?$/u,"").replace(/[.!]$/u,"");
    return names.get(name);
  });
  return canonicalDepartments(parts) || [];
}

const intents={
  "csd-create":["Создание клиентского чертежа (CSD)","Create a customer specification drawing (CSD)"],
  "csd-update":["Изменение клиентского чертежа (CSD)","Revise a customer specification drawing (CSD)"],
  "packaging-material":["Замена упаковочного материала","Change packaging material"],
  "label-artwork":["Изменение макета этикетки","Revise label artwork"],
  "bom-update":["Изменение состава изделия (BOM)","Update the bill of materials (BOM)"],
};
export function intentLabel(id) {
  return intents[id] ? t(...intents[id]) : id;
}

// Deliberately closed vocabulary. Match the *entire* request as an action,
// an object and optional context. Anything left over (negation, a second
// action, a cost or supplier constraint, unknown details) stays case-specific.
const printEn=/(?:using|per|as per|from|based on|according to) (?:the )?(?:attached |enclosed |provided |bom )?(?:print|drawing|blueprint|sketch)/;
const printRu=/по (?:приложенному |прикрепленному |вложенному )?(?:чертежу|эскизу|рисунку|образцу)/u;
const source=printEn.source+"|"+printRu.source;
const leadSource=new RegExp("^(?:"+source+")[,:]? ","u");
const tailSource=new RegExp("[, ]+(?:"+source+")$","u");
const polite=/^(?:please|kindly|просьба|прошу|пожалуйста)[,:]? /u;
const itemEn=/(?:for|of) (?:(?:the|this|an) )?(?:existing )?(?:item|product|part|material|flask|vial|bottle|sku|jar|tube)(?: #?@item)?$/;
const itemRu=/(?:для|на) (?:(?:существующего|существующей|этого|этой) )?(?:позиции|позицию|изделия|изделие|материала|материал|колбы|колбу|флакона|флакон|бутылки|бутылку|пробирки|пробирку)(?: №?@item)?$/u;
const subject=new RegExp(" (?:"+itemEn.source+"|"+itemRu.source+"|(?:for|of|для|на) [#№]?@item$)","u");
const create=/^(?:create|prepare|generate|make|draft|issue|создать|создайте|подготовить|подготовьте|сделать|сделайте|разработать|разработайте|сформировать|сформируйте) /u;
const update=/^(?:revise|update|modify|change|replace|изменить|измените|обновить|обновите|заменить|замените|исправить|исправьте) /u;
const csd=/^(?:csd|customer(?:[ -](?:specification|specific|spec))? drawing(?: \(csd\))?|клиентский чертеж|чертеж (?:для клиента|клиента|заказчика|для заказчика))(?: \(csd\))?$/u;

export function learningIntent({description,material,type}) {
  if (clean(type)!=="change" || !material || !/^[\p{L}\p{N}._-]{1,80}$/u.test(material) ||
      !description || description.length>=500 || description.includes("@")) return null;
  let text=clean(description).replace(/^print request\s*#?\s*\d+[.:;,\s-]+/,"").replace(/[.!]+$/,"").trim();
  // Treat a number as the subject only if it is actually this row's item.
  if (/\d/u.test(material)) text=text.replace(/[\p{L}\p{N}._-]+/gu,token=>token===clean(material) ? "@item" : token);
  text=text.replace(polite,"").replace(leadSource,"").replace(polite,"")
    .replace(tailSource,"").replace(subject,"").replace(tailSource,"");
  const creating=create.test(text);
  if (!creating && !update.test(text)) return null;
  const object=text.replace(creating ? create : update,"").replace(/^(?:a|an|the) /,"");
  if (csd.test(creating ? object.replace(/^(?:new|новый) /u,"") : object)) return creating ? "csd-create" : "csd-update";
  if (!creating) {
    if (/^(?:(?:packaging|packing) material|упаковочный материал|материал упаковки)$/u.test(object)) return "packaging-material";
    if (/^(?:label artwork|artwork (?:of|for) the label|макет этикетки|дизайн этикетки)$/u.test(object)) return "label-artwork";
    if (/^(?:bom|bill of materials(?: \(bom\))?|состав изделия|спецификацию состава изделия)$/u.test(object)) return "bom-update";
  }
  return null;
}

export function targetAllowsRoute(row,route) {
  // Unreviewed notes might add an exception outside the description.
  return row.status==="Initial Review" && !row.discussions?.some(d=>d.comments?.length) &&
    !row.fields?.some(f=>/^comments?\s*\/\s*updates$/i.test(f.title?.trim()) && clean(f.value)) &&
    !row.approvals?.some(a=>!route.includes(a.department) && a.contacts?.length);
}
