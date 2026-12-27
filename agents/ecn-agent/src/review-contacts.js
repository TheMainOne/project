import { contactKey } from "./archive/analysis.js";
import { profile } from "./guidance/study.js";
import { t } from "./i18n.js";

const clean=value=>String(value || "").trim().toLowerCase();
const field=(row,name)=>row.fields?.find(f=>clean(f.title)===name)?.value;

// Only the named department's own column can establish a review role.
// A Pre-Approval or a shared Purchasing/Planning contact is not sufficient.
export function reviewDirectory({row,action,columns=[],rows=[],cases=[],owner}) {
  const column=columns.find(c=>clean(c.title)===action && ["CONTACT_LIST","MULTI_CONTACT_LIST"].includes(c.type));
  const restricted=column?.restricted===true;
  const people=new Map(), names=new Map();
  function add(value,name,reason) {
    const email=clean(value);
    if (!contactKey(email)) return;
    if (!people.has(email)) people.set(email,{email,name:name || "",reason,suggested:false});
    if (name) {
      const key=clean(name);
      if (!names.has(key)) names.set(key,email);
      else if (names.get(key)!==email) names.set(key,null);
    }
  }
  for (const person of column?.contactOptions || [])
    add(person.email,person.name,t("Список отдела в Smartsheet","Smartsheet department list"));
  const assigned=clean(owner);
  if (!restricted && assigned) add(assigned,"","");
  const current=profile(row);
  const votes=new Map();
  const vote=(item,number,key)=>{
    if (!number || clean(number)===clean(row.ecnNumber) || !current.type || !current.site ||
        current.mixed || current.id.startsWith("other-") || item.key!==current.key || item.site!==current.site) return;
    const n=clean(number);
    votes.set(n,votes.has(n) && votes.get(n)!==key ? "" : key);
  };
  for (const example of rows) {
    if (!example.ecnNumber || example.ecnNumber===row.ecnNumber ||
        /cancel|delete|declin|reject/i.test(example.status) ||
        !/^(true|1|yes|reviewed)$/i.test(String(field(example,action+" has reviewed")))) continue;
    const value=clean(field(example,action));
    const email=names.get(value) || value;
    if (!restricted) add(email,"",t("Выполненная проверка в ECF","Completed ECF review"));
    vote(profile(example),example.ecnNumber,contactKey(email));
  }
  for (const example of cases) {
    if (example.reviewContacts?.[action]) vote(example,example.number,example.reviewContacts[action]);
  }
  // Do not infer a person from a first name, an ambiguous field or a lone precedent.
  const keys=new Set(votes.values());
  const unanimous=votes.size>=2 && keys.size===1 && !keys.has("");
  for (const person of people.values()) {
    if (assigned && assigned===person.email) {
      person.suggested=true;
      person.reason=t("Назначен в сопровождении этой ECN","Assigned in this ECN's checklist");
    } else if (!assigned && unanimous && keys.has(contactKey(person.email)) &&
        column?.contactOptions?.some(c=>clean(c.email)===person.email)) {
      person.suggested=true;
      person.reason=t("Все сопоставимые проверки на площадке","All comparable reviews at this site")+" · "+votes.size;
    }
  }
  const contacts=[...people.values()].sort((a,b)=>Number(b.suggested)-Number(a.suggested) || a.email.localeCompare(b.email));
  return {contacts,restricted};
}
