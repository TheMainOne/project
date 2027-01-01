import {hash,mentions,updateEntries} from "../ai/followup-analysis.js";
import {localDay} from "../approval-monitor/clock.js";
import {t} from "../i18n.js";

const version=1;
const normalized=s=>String(s || "").trim().toLowerCase();
export const aiKey=rowId=>"jarvisFollowupAI/v1/"+rowId;

// Include the complete discussion, not just the branch where the question
// originated. Do not export access URLs, internal IDs for other rows, or files.
export function buildPacket(row,candidates,options,config) {
  const records=[];
  function add(kind,id,text,extra={}) {
    records.push({kind,id,text,at:null,author:"",discussionId:"",...extra});
  }
  for (const d of row.discussions) for (const c of d.comments) {
    add("comment",c.id,c.text,{at:c.createdAt,modifiedAt:c.modifiedAt || c.createdAt,
      discussionId:d.id,author:normalized(c.author?.email),reminder:options.reminderIds.has(c.id)});
  }
  records.sort((a,b)=>Date.parse(a.at)-Date.parse(b.at) || a.id.localeCompare(b.id));
  for (const f of row.fields || []) {
    if (!f.value?.trim()) continue;
    if (/^(?:comments?\s*\/\s*updates?|updates?\s*\/\s*comments?|comments?|updates?)$/i.test(f.title.trim())) {
      for (const entry of updateEntries(f)) {
        // A log date is a calendar day, not a timestamp. Never infer a later
        // answer from a same-day entry, or from the last date of a reminder chain.
        add("field",entry.id,entry.text,{label:entry.label,at:localDay(entry.date)});
      }
    } else if (/\b(?:effective|implementation|disposition|completion|drawing|assigned|deadline|due date|customer notification)\b/i.test(f.title)) {
      add("field","F"+f.columnId,f.value,{label:f.title});
    }
  }
  for (const [i,a] of (row.approvals||[]).entries()) {
    if (a.available!==false && (a.status || a.contacts?.length)) {
      add("approval","A"+i,[a.department,a.status,...(a.contacts||[]).map(c=>c.email || c.name)].filter(Boolean).join(" · "));
    }
  }
  for (const file of row.attachments || []) add("attachment","T"+file.id,file.name || "",{
    at:file.createdAt || null,author:normalized(file.author?.email),commentId:file.parentType==="COMMENT" ? file.parentId : ""});
  const packet={ecn:row.ecnNumber,status:row.status,site:row.site,item:row.itemNumber,
    itemDescription:row.itemDescription,description:row.description,coordinator:options.email,
    formerCoordinators:options.susanEmails,formerThrough:options.susanUntil,records,
    requests:candidates.map(c=>({sourceId:c.sourceId,discussionId:c.discussionId,initiator:c.initiator,
      topic:c.topic,recipients:[...new Set(mentions(c.original))]}))};
  const model=config.jarvisCommunicationModel || config.openaiModel;
  const reviewer=config.followupAgent.reviewerModel || model;
  const basis=hash([version,model,reviewer,config.openaiResponsesUrl,row.id,packet]);
  const problem=Buffer.byteLength(JSON.stringify(packet))>240000 || packet.requests.length>20 ?
    t("Слишком большая переписка для полной проверки. Автоотправка остановлена для этой ECN.",
      "This ECN exceeds the full review size limit. Delivery is on hold.") : "";
  return {packet,basis,model,reviewer,problem};
}

// Keep excerpt positions in the per-ECN cache. Rebuild citations only from the
// original snapshot matching the content key. A digest never grants permission.
export function pack(packet,result) {
  const records=new Map(packet.records.map(r=>[r.id,r]));
  return {decisions:result.decisions.map(({evidence,...rest})=>({...rest,
    evidence:evidence.map(({id,quote})=>[id,records.get(id).text.indexOf(quote),quote.length])}))};
}

export function unpack(packet,saved) {
  const records=new Map(packet.records.map(r=>[r.id,r]));
  return {decisions:saved.decisions.map(({evidence,...rest})=>({...rest,
    evidence:evidence.map(([id,start,n])=>{
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(n) || start<0 || n<1 ||
          start+n>records.get(id).text.length) throw new Error("Invalid evidence reference");
      return {id,quote:records.get(id).text.slice(start,start+n)};
    })}))};
}
