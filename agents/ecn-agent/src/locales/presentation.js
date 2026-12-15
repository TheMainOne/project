import pages from "./pages.en.json" with {type:"json"};
import dashboard from "./messages.en.json" with {type:"json"};
import integrations from "./integrations.en.json" with {type:"json"};

const messages={...dashboard,...integrations};

// Only static, application-owned HTML enters this renderer. Never translate
// a DOM tree after ECN fields, comments or input values have been inserted.
export function localizePage(template,lang) {
  if (lang!=="en") return template;
  const translate=value=>Object.hasOwn(pages,value.trim()) ? value.replace(value.trim(),()=>pages[value.trim()]) : value;
  return template.replace('<html lang="ru">','<html lang="en">')
    .replace(/>([^<>]+)</g,(_,text)=>">"+translate(text)+"<")
    .replace(/(aria-label|placeholder|title|alt)="([^"]+)"/g,(_,key,text)=>key+'="'+translate(text)+'"');
}

// Logs and queue states retain their original values. Use the exact message
// first, then known fragments of compound events that include IDs or counts.
const fragments=new RegExp(Object.keys(messages).filter(s=>s.length>2)
  .sort((a,b)=>b.length-a.length).map(s=>s.replace(/[.*+?^$(){}|[\]\\]/g,"\\$&")).join("|"),"gu");
export function messageText(value,lang) {
  if (lang!=="en" || typeof value!=="string" || !/[А-Яа-яЁё]/.test(value)) return value;
  return Object.hasOwn(messages,value) ? messages[value] : value.replace(fragments,s=>messages[s]);
}

// Restrict localization to service output. In particular, reason can also
// hold a coordinator's own correction, and description can be an ECN field.
const serviceKeys=new Set(["error","lastError","previousError","message","numberBlockedReason","firstDeferral"]);
const rawKeys=new Set(["gridValues","fields","columns","discussions","attachments","payload","analysis","quotes","contacts"]);
export function localizeResponse(data,lang) {
  if (lang!=="en") return data;
  const translate=value=>messageText(value,lang);
  function present(record,group) {
    if (!record || typeof record!=="object") return record;
    if (Array.isArray(record)) return record.map(item=>present(item,group));
    const copy={...record};
    for (const [key,value] of Object.entries(record)) {
      if (rawKeys.has(key)) continue;
      if (serviceKeys.has(key) || (key==="reason" && (group==="waiting" || record.type==="ecn.analysis" ||
          (group==="history" && record.at && record.status))) ||
          (key==="note" && (record.error===true || record.status==="BLOCKED" || record.review?.status==="BLOCKED")) ||
          (key==="description" && record.type==="ecn.analysis") || (key==="detail" && record.startedAt) ||
          (key==="author" && value==="Локальный координатор" && record.contacts)) copy[key]=translate(value);
      else if ((key==="problems" || (group==="suggestion" && key==="notes")) && Array.isArray(value)) copy[key]=value.map(translate);
      else if (value && typeof value==="object") copy[key]=present(value,key);
    }
    return copy;
  }
  return present(data);
}
