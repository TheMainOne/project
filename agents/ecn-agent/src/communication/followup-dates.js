import {localDay} from "../approval-monitor/clock.js";
import {hash} from "../ai/followup-analysis.js";
import {logMatcher,logReason} from "./log-match.js";

const maxLength=4000;
const email=/@?([\w.%+-]+@[\w.-]+\.[a-z]{2,})\b/gi;
const dayToken=String.raw`(?:\d{1,2}\/\d{1,2}\/(?:\d{4}|\d{2})|\d{4}-\d{2}-\d{2})`;
const prefix=new RegExp("^([ \\t]*"+dayToken+"(?:[ \\t]*&[ \\t]*"+dayToken+")*)[ \\t]*[-–—:][ \\t]*");
const entryStart=/^[ \t]*(?:\d{1,2}\/\d{1,2}\/\d+|\d{4}-\d{1,2}-\d{1,2})/gm;
const format=day=>day.slice(5,7)+"/"+day.slice(8,10)+"/"+day.slice(2,4);

function parseDay(token) {
  const match=/^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(token);
  if (!match) return localDay(token);
  const [,month,day,year]=match;
  return localDay(year.padStart(4,"20")+"-"+month.padStart(2,"0")+"-"+day.padStart(2,"0"));
}

function records(value) {
  const starts=[...value.matchAll(entryStart)];
  return starts.map(({index},i)=>{
    const entry=value.slice(index,starts[i+1]?.index);
    const header=prefix.exec(entry);
    if (!header) return {entry};
    const days=header[1].trim().split(/\s*&\s*/).map(parseDay);
    const valid=days.every((day,n)=>day && (!n || day>days[n-1]));
    return {entry,days,valid,at:index+header[1].length,body:entry.slice(header[0].length)};
  });
}

// A human can link an older, differently worded entry. Bind both immutable
// texts and the first date, so a new date is harmless but edits break the link.
function options({value,sourceAt,original,recipients,confirmedRecipients,evidence,timeZone="America/New_York"}) {
  if (typeof value!=="string" || value.length>maxLength || typeof original!=="string" ||
      !Array.isArray(recipients) || !recipients.length || recipients.some(r=>typeof r!=="string")) return [];
  const sourceDay=localDay(sourceAt,timeZone);
  const all=recipients.map(r=>r.trim().toLowerCase());
  const sameAddresses=(group,addresses)=>addresses.size===group.length && group.every(r=>addresses.has(r));
  const mentions=new Set([...original.matchAll(email)].filter(m=>m[0].startsWith("@")).map(m=>m[1].toLowerCase()));
  if (!sourceDay || !sameAddresses(all,mentions) || new Set(all).size!==all.length) return [];
  // A coordinator can explicitly distinguish the assignees from people copied
  // on the original question. A subset never changes the automatic match.
  const subset=Array.isArray(confirmedRecipients) && confirmedRecipients.length>0 &&
    confirmedRecipients.length<all.length && new Set(confirmedRecipients).size===confirmedRecipients.length &&
    confirmedRecipients.every(r=>mentions.has(r)) ? confirmedRecipients : null;
  const match=logMatcher({original,recipients:all,sourceDay,email,value,evidence});
  const candidates=[];
  for (const record of records(value)) {
    if (!record.valid || !/[\p{L}\p{N}]/u.test(record.body.replace(email,""))) continue;
    const addresses=new Set([...record.body.matchAll(email)].map(m=>m[1].toLowerCase()));
    if (addresses.size && !sameAddresses(all,addresses) && !(subset && sameAddresses(subset,addresses))) continue;
    const hint=match(record,!addresses.size);
    if (!addresses.size && !hint) continue;
    const id=hash([sourceAt,original,record.days[0],record.body.trim()]);
    candidates.push({...record,id,hint});
  }
  const hints=candidates.filter(c=>c.hint);
  // Preserve the order and IDs of address-verified manual choices. Suppress
  // weaker name-only matches entirely when another plausible record exists.
  return candidates.filter(c=>(!c.hint?.byName || hints.length===1) &&
    candidates.filter(other=>other.id===c.id).length===1).map(c=>({...c,hint:hints.length===1 ? c.hint : null}));
}

export function followupChoices(input) {
  return options(input).map(({entry,id,hint})=>({id,label:entry.trim(),
    ...(hint?{recommended:true,reason:logReason(hint)}:{})}));
}

// The discussion is the authority for both text and date. The updates cell
// may contain unrelated questions for the very same person on the same day.
export function planFollowupDate({value="",original,sourceAt,recipients,confirmedRecipients,date,linked,timeZone="America/New_York"}) {
  const unchanged=status=>({status,value});
  const source=localDay(sourceAt,timeZone);
  if (!source || typeof date!=="string" || !/^20\d\d-\d\d-\d\d$/.test(date) ||
      !localDay(date) || !source.startsWith("20") || source>date ||
      typeof original!=="string" || !Array.isArray(recipients) || !recipients.length ||
      typeof value!=="string" || value.length>maxLength || original.length>maxLength ||
      /^\s*=/.test(value) || /[\0-\x08\x0B\x0C\x0E-\x1F]/.test(original+value)) return unchanged("unsafe");
  const mentions=new Set([...original.matchAll(email)].filter(m=>m[0].startsWith("@")).map(m=>m[1].toLowerCase()));
  const intended=new Set(recipients.map(r=>typeof r==="string" ? r.trim().toLowerCase() : ""));
  if (intended.size!==mentions.size || [...intended].some(r=>!mentions.has(r)) ||
      !/[\p{L}\p{N}]/u.test(original.replace(email,"")) ||
      /[\r\n][ \t]*(?:\d{1,2}\/\d{1,2}\/\d+|\d{4}-\d{1,2}-\d{1,2})/.test(original))
    return unchanged("unsafe");

  // Smartsheet may display recipients without their leading @. Preserve
  // the distinction for any other email mentioned in the question.
  const normalize=text=>text.toLowerCase().replace(email,(raw,address)=>mentions.has(address) ? "@"+address : raw)
    .replace(/\s+/gu," ").trim();
  const target=normalize(original);
  const matches=[];
  let uncertain=normalize(value).includes(target);
  if (linked) {
    const selected=options({value,sourceAt,original,recipients,confirmedRecipients,timeZone}).find(opt=>opt.id===linked);
    if (!selected) return unchanged("ambiguous");
    matches.push(selected);
  } else for (const {entry,body:raw,days,valid,at} of records(value)) {
    if (!days) {
      if (normalize(entry).includes(target)) return unchanged("unsafe");
      continue;
    }
    const body=normalize(raw);
    if (body!==target) {
      if (days.includes(source) && [...body.matchAll(email)].some(m=>mentions.has(m[1]))) uncertain=true;
      continue;
    }
    if (!valid) return unchanged("unsafe");
    if (days.includes(source)) matches.push({days,at});
  }
  if (matches.length>1) return unchanged("ambiguous");
  if (!matches.length) return unchanged(uncertain ? "ambiguous" : "missing");
  const [{days,at}]=matches;
  // Report the latest existing date, before inserting a proposed reminder.
  const latestDate=days.at(-1);
  if (days.includes(date)) return {status:"already",value,latestDate};
  if (latestDate>date) return unchanged("unsafe");
  // Insert at one offset only. Never reserialize the surrounding log.
  const next=value.slice(0,at)+" & "+format(date)+value.slice(at);
  return next.length<=maxLength ? {status:"append",value:next,latestDate} : unchanged("unsafe");
}
