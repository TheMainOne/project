import { t as tr } from "../i18n.js";
import { hash, mentions } from "../ai/followup-analysis.js";

export const communicationAgent={id:"communication-agent",taskType:"communication.review"};
export const channels={email:"Email",teams:"Teams",get phone(){return tr("Телефон","Phone");},
  get meeting(){return tr("Встреча","Meeting");}, get other(){return tr("Другой канал","Other");}};
export const defaultStyle={tone:"direct",greeting:"Hi,",closing:"Thanks,"};
const clean=s=>String(s ?? "").replace(/\s+/gu," ").trim();
const addresses=list=>[...list].sort().join(",");

// Use the original wording and revision of the request. AI-written titles and drafts may change on the next scan.
export function trackTopics(topics,comments) {
  const tracked=topics.map(t=>{
    const origin=comments.find(c=>c.id==="C"+t.sourceId);
    const quote=clean(t.requestQuote || t.evidence.find(e=>e.id==="C"+t.sourceId)?.quote || t.original);
    const original=clean(t.original),start=original.indexOf(quote);
    const revision=hash([t.discussionId,t.sourceId,origin?.modifiedAt,original]);
    const separators=/[?!;]+(?:\s*|$)|\.(?=\s|$)/gu;
    const bounds=[0,...[...original.matchAll(separators)].map(m=>m.index+m[0].length),original.length];
    const clause=bounds.slice(1).findIndex((end,i)=>start>=bounds[i] && start+quote.length<=end);
    const key=hash([revision,quote,addresses(t.recipients)]);
    const local=clause<0 ? [] : mentions(original.slice(bounds[clause],bounds[clause+1]));
    const all=[...new Set(mentions(original))],addressed=local.length ? [...new Set(local)] : all.length===1 ? all : [];
    const tracked={...t,key,anchor:{revision,quote,clause,recipients:t.recipients},
      autoAddressed:addressed.length>0 && addresses(addressed)===addresses(t.recipients)};
    if (t.status==="open" && local.length && t.recipients.some(email=>!local.includes(email))) {
      tracked.status="uncertain";tracked.reason=tr("Адресат рекомендации отличается от указанного в этой части просьбы.","The suggested recipient differs from the one named in this part of the request.");
    }
    return tracked;
  });
  for (const t of tracked) {
    const peers=tracked.filter(p=>p.sourceId===t.sourceId && p.anchor.clause===t.anchor.clause);
    if (peers.some(p=>p!==t && p.key===t.key)) {
      t.status="uncertain";t.ambiguous=true;t.reason=tr("Две темы ссылаются на одну и ту же часть просьбы. Уточни, какой вопрос имеется в виду.","Two topics refer to the same part of the request. Check which question needs a response.");
    }
  }
  return tracked;
}

function plausible(t,a) {
  return t.anchor.revision===a.revision && (t.anchor.clause<0 || a.clause<0 || t.anchor.clause===a.clause) &&
    (!t.recipients.length || !a.recipients.length || a.recipients.some(email=>t.recipients.includes(email)));
}

export function applyAnswers(topics,decisions,basis) {
  const used=new Set(), matched=new Map(), needsCheck=new Set();
  const active=decisions.filter(d=>d.active);
  for (const answer of active) {
    const candidates=topics.filter(t=>plausible(t,answer.anchor));
    const exact=candidates.filter(t=>t.key===answer.key || (t.status==="resolved" && t.anchor.quote===answer.anchor.quote));
    const matches=exact.length ? exact : candidates.filter(t=>addresses(t.recipients)===addresses(answer.anchor.recipients) &&
      (t.anchor.quote.includes(answer.anchor.quote) || answer.anchor.quote.includes(t.anchor.quote)));
    if (matches.length===1 && !used.has(matches[0]) && !matches[0].ambiguous) {
      used.add(matches[0]);matched.set(matches[0],answer);
    } else {
      for (const t of (matches.length ? matches : candidates)) needsCheck.add(t);
    }
  }
  return topics.map(t=>{
    const last=decisions.filter(d=>d.sourceId===t.sourceId).reduce((v,d)=>Math.max(v,d.version),0);
    const result={...t,decisionVersion:last,basis:hash([basis,t.key,last])};
    if (needsCheck.has(t)) return {...result,status:"uncertain",reason:tr("В этой части просьбы есть отмеченный ответ. Проверь, к какому вопросу он относится.","A reply is recorded for this part of the request. Check which question it addresses.")};
    const answer=matched.get(t);
    if (!answer) return result;
    return {...result,status:"resolved",answer,reason:tr("Координатор подтвердил получение ответа · ","The coordinator confirmed receipt of a reply · ")+channels[answer.channel]+"."};
  });
}

export function styledQuestion(question,style) {
  return style?.tone==="courteous" ? question.replace(/^Can you /,"Could you please ") : question;
}
export function emailDraft(row,topic,audience,question,style) {
  const colleague=audience==="colleague";
  return {to:colleague ? topic.recipients.join(", ") : "",
    subject:colleague ? "Question about ECN "+row.ecnNumber : row.itemNumber ? "Question about "+row.itemNumber : "Information request",
    body:[style.greeting,styledQuestion(question,style),style.closing].filter(Boolean).join("\n\n")};
}
