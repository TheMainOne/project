import { requestStructured } from "../ai/openai.js";
import { AiError } from "../ai/attachments.js";
import { localDay } from "../approval-monitor/clock.js";
import { promiseFromReply } from "../communication/promise.js";
import { t } from "../i18n.js";
import { roleInstructions } from "./ai-prompts.js";
import { safeAiDraft } from "./ai-safety.js";

const str={type:"string"};
const choice=(...values)=>({...str,enum:values});
const array=items=>({type:"array",items});
const object=properties=>({type:"object",properties,required:Object.keys(properties),additionalProperties:false});
const schema=object({decisions:array(object({
  sourceId:str,
  outcome:choice("open","resolved","withdrawn","informational","duplicate","uncertain","management"),
  primaryId:str,
  recipient:str,
  roles:array(object({email:str,role:choice("assignee","cc","answered","uncertain")})),
  topic:choice("drawings","drawingSignoff","packagingSpec","purchasing","planning","purchasingPlanning",
    "pricing","sap","stock","customerNotification","costRoll","other"),
  reason:str,
  evidence:array(object({id:str,quote:str})),
  promiseDay:str,
  draft:str,
}))});

const email=value=>typeof value==="string" ? value.trim().toLowerCase() : "";
const address=/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/i;
const mentions=text=>[...text.matchAll(/(?<![\w.%+@-])@([\w.%+-]+@[\w.-]+\.[a-z]{2,})(?![\w@+-]|\.\w)/gi)].map(m=>email(m[1]));
const text=(value,max)=>typeof value==="string" && !!value.trim() && value.length<=max;
const unsafe=/[\0-\x08\x0b\x0c\x0e-\x1f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/u;
function invalid() {
  throw new AiError(422,t("Не удалось подтвердить выводы ИИ по исходным записям ECN.",
    "The AI assessment could not be verified against the ECN records."));
}

// Apply identical structural checks to provider output and restored cache entries.
function checkShape(value,type) {
  if (type.type==="object") {
    if (!value || typeof value!=="object" || Array.isArray(value) ||
        Object.keys(value).length!==type.required.length) invalid();
    for (const key of type.required) {
      if (!Object.hasOwn(value,key)) invalid();
      checkShape(value[key],type.properties[key]);
    }
  } else if (type.type==="array") {
    if (!Array.isArray(value)) invalid();
    for (const entry of value) checkShape(entry,type.items);
  } else if (typeof value!=="string" || (type.enum && !type.enum.includes(value))) invalid();
}

function indexPacket(packet) {
  if (!Array.isArray(packet?.records) || !Array.isArray(packet.requests) || !packet.requests.length ||
      !address.test(email(packet.coordinator)) || !Array.isArray(packet.formerCoordinators) ||
      packet.formerCoordinators.some(e=>!address.test(email(e)) || email(e)===email(packet.coordinator))) invalid();
  const owners=new Set([packet.coordinator,...packet.formerCoordinators].map(email));
  const records=new Map(), requests=new Map();
  for (const record of packet.records) {
    if (!text(record?.id,200) || records.has(record.id) || typeof record.text!=="string") invalid();
    records.set(record.id,record);
  }
  for (const request of packet.requests) {
    const source=records.get(request?.sourceId);
    if (source?.kind!=="comment" || source.reminder || requests.has(source.id) || source.discussionId!==request.discussionId ||
        !localDay(source.at) || !text(source.discussionId,200) || !source.text.trim() || !owners.has(email(source.author)) ||
        !Array.isArray(request.recipients) || !["mine","susan"].includes(request.initiator) ||
        (request.initiator==="mine")!==(email(source.author)===email(packet.coordinator))) invalid();
    if (request.initiator==="susan" && packet.formerThrough) {
      const day=localDay(source.modifiedAt || source.at);
      if (!day || localDay(packet.formerThrough)!==packet.formerThrough || day>packet.formerThrough ||
          localDay(source.at)>packet.formerThrough) invalid();
    }
    requests.set(source.id,request);
  }
  return {records,requests,owners,domain:email(packet.coordinator).split("@")[1]};
}

function later(record,source) {
  const start=source.modifiedAt || source.at;
  if (source.id===record.id || record.reminder || !localDay(record.at) || !localDay(start)) return false;
  if (record.at.length===10 || start.length===10) return localDay(record.at)>localDay(start);
  return Date.parse(record.at)>Date.parse(start);
}

// A provider may flatten line breaks or spacing. Only recover a unique span
// from the cited record. Cache validation always requires a literal match.
const spaces=/[\t\n\r\p{Z}]+/gu;
function excerpt(source,quote,indexes) {
  if (source.includes(quote)) return quote;
  if (!indexes || source.length>240000) invalid();
  // Index each record at most once per response. Offsets are in UTF-16
  // units, just like indexOf and the evidence positions in the saved packet.
  if (!indexes.has(source)) {
    const offsets=new Uint32Array(source.length+1);
    let removed=0;
    const flat=source.replace(spaces,(run,pos)=>{
      const next=pos-removed+1;
      removed+=run.length-1;
      offsets[next]=removed;
      return " ";
    });
    for (let i=1;i<=flat.length;i++) offsets[i] ||= offsets[i-1];
    indexes.set(source,{flat,offsets});
  }
  const {flat,offsets}=indexes.get(source);
  const needle=quote.replace(spaces," ");
  const start=flat.indexOf(needle), end=start+needle.length;
  const splitsWord=i=>/[\p{L}\p{M}\p{N}_]$/u.test(flat.slice(0,i)) && /^[\p{L}\p{M}\p{N}_]/u.test(flat.slice(i));
  if (start<0 || flat.indexOf(needle,start+1)>=0 || splitsWord(start) || splitsWord(end)) invalid();
  const original=source.slice(start+offsets[start],end+offsets[end]);
  if (original.length>500) invalid();
  return original;
}

function validateDecision(role,d,ctx,indexes) {
  const {owners,requests,records,domain}=ctx;
  const request=requests.get(d.sourceId), source=records.get(d.sourceId);
  if (!request || !text(d.reason,600) || unsafe.test(d.reason) || !d.evidence.length || d.evidence.length>20) invalid();
  const evidence=d.evidence.map(({id,quote})=>{
    const record=records.get(id);
    if (!record || !text(quote,500) || !/[\p{L}\p{N}]/u.test(quote)) invalid();
    return {id,quote:excerpt(record.text,quote.trim(),indexes)};
  });
  const origin=evidence.filter(e=>e.id===source.id);
  if (!origin.length) invalid();
  const subsequent=evidence.filter(e=>later(records.get(e.id),source));
  const addressed=new Set(mentions(source.text)), seen=new Set();
  const roles=d.roles.map(person=>{
    const target=email(person.email);
    if (!addressed.has(target) || seen.has(target) || (owners.has(target) && person.role==="assignee")) invalid();
    seen.add(target);
    if (person.role==="answered" && !subsequent.some(e=>{
      const record=records.get(e.id);
      return (record.kind==="comment" && email(record.author)===target) ||
        (record.kind==="field" && e.quote.toLowerCase().includes(target));
    })) invalid();
    return {email:target,role:person.role};
  }).sort((a,b)=>a.email.localeCompare(b.email));
  const recipient=email(d.recipient);
  if (d.outcome==="open") {
    const assignees=roles.filter(r=>r.role==="assignee");
    const citedRequest=origin.some(e=>/[\p{L}]{2,}/u.test(e.quote.replace(/@?[\w.%+-]+@[\w.-]+\.[a-z]{2,}/gi," ")));
    if (!address.test(recipient) || owners.has(recipient) || recipient.split("@")[1]!==domain ||
        !request.recipients.map(email).includes(recipient) || !origin.some(e=>mentions(e.quote).includes(recipient)) ||
        !citedRequest || seen.size!==addressed.size || assignees.length!==1 || assignees[0].email!==recipient ||
        roles.some(r=>r.role==="uncertain") || unsafe.test(source.text)) invalid();
    if (d.promiseDay && (localDay(d.promiseDay)!==d.promiseDay || !subsequent.some(e=>{
      const record=records.get(e.id);
      return record.kind==="comment" && email(record.author)===recipient &&
        promiseFromReply({...record,createdAt:record.at})?.day===d.promiseDay;
    }))) invalid();
    if (role==="investigate") {
      if (d.draft) invalid();
    } else if (!safeAiDraft(d.draft,recipient,source.text)) invalid();
  } else if (d.recipient || d.draft || d.promiseDay) invalid();
  if (d.outcome==="resolved" && !subsequent.some(e=>["comment","field","approval"].includes(records.get(e.id).kind))) invalid();
  if (d.outcome==="withdrawn" && !subsequent.some(e=>{
    const record=records.get(e.id);
    return record.kind==="field" || (record.kind==="comment" && owners.has(email(record.author)));
  })) invalid();
  if (d.outcome==="duplicate") {
    if (!requests.has(d.primaryId) || !subsequent.some(e=>e.id===d.primaryId)) invalid();
  } else if (d.primaryId) invalid();
  return {...d,reason:d.reason.trim(),recipient,roles,evidence};
}

export function validateRole({role,packet,result,isolate=false}) {
  if (!["investigate","draft","review","arbitrate"].includes(role)) invalid();
  const ctx=indexPacket(packet);
  checkShape(result,schema);
  if (result.decisions.length!==ctx.requests.size) invalid();
  const done=new Map(), indexes=isolate ? new Map() : null;
  for (const d of result.decisions) {
    if (done.has(d.sourceId) || !ctx.requests.has(d.sourceId)) invalid();
    try {done.set(d.sourceId,validateDecision(role,d,ctx,indexes));}
    catch (error) {
      // A single bad quote in a response with many independent requests must
      // not cause the whole ECN to be purchased again. Discard that decision
      // entirely. Require arbitration and never count this as a positive vote.
      if (!isolate || ctx.requests.size===1 || !(error instanceof AiError)) throw error;
      const source=ctx.records.get(d.sourceId);
      done.set(d.sourceId,{sourceId:d.sourceId,outcome:"uncertain",recipient:"",draft:"",primaryId:"",
        topic:"other",roles:[],promiseDay:"",evidence:[{id:source.id,quote:source.text.trim().slice(0,200)}],
        reason:t("ИИ не подтвердил источник. Нужна независимая сверка.",
          "Unverified evidence. An independent check is required.")});
    }
  }
  for (const d of done.values()) if (d.primaryId && done.get(d.primaryId)?.outcome==="duplicate") invalid();
  return {decisions:packet.requests.map(r=>done.get(r.sourceId))};
}

// A fresh request per role. The reviewer sees the proposed messages without
// the investigator's labels or reasons and must cite the original records.
function priorAssessments(role,previous) {
  if (role==="investigate") return {};
  if (role==="review") return {proposals:(previous?.draft?.decisions || []).map(({sourceId,draft})=>({sourceId,draft}))};
  if (role==="draft") return {investigate:previous?.investigate};
  return {investigate:previous?.investigate,draft:previous?.draft,review:previous?.review};
}

export async function runRole({role,packet,previous,config,model,signal,fetchImpl}) {
  const instructions=roleInstructions(role);
  indexPacket(packet);
  const payload={packet,previous:priorAssessments(role,previous)};
  const result=await requestStructured({
    key:config.openaiKey,model:model || config.openaiModel,endpoint:config.openaiResponsesUrl,
    instructions,content:[{type:"input_text",text:JSON.stringify(payload)}],
    name:"ecn_followup_"+role,schema,maxTokens:Math.min(16000,3000+packet.requests.length*1000),
    signal:signal || AbortSignal.timeout(90000),fetchImpl,
  });
  return validateRole({role,packet,result,isolate:true});
}
