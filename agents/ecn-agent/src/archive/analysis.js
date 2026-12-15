import { language } from "../i18n.js";
import { createKnowledgeSearch, digest } from "../ai/knowledge.js";
import { isSimpleCsd } from "../csd-approvals.js";
import { csdRule, parseMatrixSection } from "../routing/evidence.js";

const key = value => String(value ?? "").toLowerCase().trim().replace(/\s+/g," ");
const phrase = value => key(value).replace(/[.!?]+$/,"");
export const siteKey = site => key(site).match(/^\d{4}\b/)?.[0] || key(site);
export const customerKey = value => key(value) ? digest(["archive-customer/1",key(value)]) : "";
export function contactKey(value) {
  const email = key(value);
  return email.length <= 254 && /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)
    ? digest(["archive-contact/1",email]) : "";
}
const pre = row => row.decisions.filter(d => d.stage === "Pre-Approval");
const departments = (row, result) => pre(row).filter(d => key(d.decision) === result).map(d => d.department);
const signature = row => pre(row).map(d => d.department + "=" + (key(d.decision) || "unknown")).sort().join("|");
const simpleRequest = row => isSimpleCsd({description:row.description,ecnType:row.ecnType,itemNumber:row.itemNumber});
// Closed CSD rows commonly include a dated status log. Other notes may
// introduce work beyond the drawing and must stay out of CSD contact matching.
const statusNote = /^(?:(?:\d{1,2}\/\d{1,2}\/\d{2,4}|\d{4}-\d{2}-\d{2})\s*[-–:]\s*)?(?:sent for approvals?|approved|completed and closed)\.?$/i;
const hasScopeNotes = row => (row.notes || []).some(note =>
  note.split(/\r?\n/).some(line => line.trim() && !statusNote.test(line.trim())));

export function createArchiveAnalysis(kb) {
  const docs = new Map(kb.documents.map(d => [d.id,d]));
  const sections = kb.sections.filter(s => ["procedure","handbook"].includes(docs.get(s.document)?.kind) &&
    !/(?:^| › )(?:пример(?:\s|$)|учебный\s)/iu.test(s.heading));
  const search = createKnowledgeSearch({sections});
  const sources = new Map(sections.map(section => {
    const doc = docs.get(section.document), matrix = parseMatrixSection(section);
    return [section.id,{id:section.id,label:[doc.title,doc.revision,section.heading].join(" · "),text:section.text,
      expected:matrix?.departments[0] ?? null,scenario:matrix?.type || ""}];
  }));
  const csd = {...csdRule,expected:["Engineering"],scenario:"CSD"};
  const matrixRules=[...sources.values()].filter(r=>r.scenario);
  return row => {
    const description=phrase(row.description);
    const exact=matrixRules.filter(r=>phrase(r.scenario)===description);
    const embedded=matrixRules.filter(r=>{
      const name=phrase(r.scenario);
      return name.split(/\s+/).length>=2 && (" "+description.replace(/[,:;.!?()]/g," ")+" ").includes(" "+name+" ");
    });
    let matched=simpleRequest(row) ? csd : exact.length===1 ? exact[0] : null;
    let method=matched ? (row.notes.length ? "candidate" : "exact") : "";
    if(!matched && embedded.length===1){matched=embedded[0];method="candidate";}
    const query = [row.description,row.itemDescription,...row.notes].join(" ");
    const related = search(query,5).map(s => sources.get(s.id));
    const references = [...new Map([...(matched ? [matched] : []),...exact,...related].map(s => [s.id,s])).values()];
    return {row,references,referenceId:matched?.id || "", referenceMethod:method,
      statement:observedStatement(row)};
  };
}

export function observedStatement(row,outputLanguage=language()) {
  const english=outputLanguage==="en";
  const labels=english ? [["approved","approved"],["declined","declined"],["submitted","submitted for approval"]] :
    [["approved","согласовали"],["declined","отклонили"],["submitted","получили на согласование"]];
  const facts = labels
    .map(([value,verb]) => {const names=departments(row,value);return names.length ? verb + " — " + names.join(", ") : "";}).filter(Boolean);
  if (english) return facts.length ? "ECN "+row.number+" · "+facts.join(". ")+"." :
    "ECN "+row.number+" has no departmental Pre-Approval results.";
  return facts.length ? "В ECN " + row.number + " " + facts.join(". ") + "." :
    "В ECN " + row.number + " результат Pre-Approval по подразделениям не указан.";
}

export function comparison(data) {
  const reference = data.references.find(r => r.id === data.referenceId);
  if (!reference || !Array.isArray(reference.expected)) return null;
  const approved = departments(data.row,"approved"), expected = reference.expected;
  return {expected, confirmed:expected.filter(d => approved.includes(d)),
    unverified:expected.filter(d => !approved.includes(d)), additional:approved.filter(d => !expected.includes(d))};
}

const noise = new Set("change please item create using attached print request existing new update items description should needs this that with from customer part number".split(" "));
function words(text) {
  return new Set((key(text).match(/[\p{L}\p{N}]+/gu) || []).filter(w => w.length > 2 && !noise.has(w)));
}
function similarity(row, other, topic) {
  if (row.ecnType && other.ecnType && key(row.ecnType) !== key(other.ecnType)) return 0;
  const sameItem = Boolean(row.itemNumber && key(row.itemNumber) === key(other.itemNumber));
  const a = words(row.description), b = words(other.description);
  const overlap = [...a].filter(word => b.has(word)).length;
  const fraction = overlap / (a.size + b.size - overlap || 1);
  if (!topic && !sameItem && !(overlap >= 2 && fraction >= .24)) return 0;
  return (topic ? 5 : 0) + (sameItem ? 3 : 0) + fraction + (row.site && siteKey(row.site) === siteKey(other.site) ? 1 : 0);
}

export function relatedExamples(data, candidates) {
  const route = signature(data.row);
  const related = candidates.filter(c => c.row.id !== data.row.id).map(c => {
    const topic = Boolean(data.referenceId && data.referenceId === c.referenceId);
    return {row:c.row,score:similarity(data.row,c.row,topic),different:signature(c.row) !== route};
  }).filter(c => c.score).sort((a,b) => b.score-a.score || b.row.completed.localeCompare(a.row.completed));
  // Reserve space for contrary evidence even when the most frequent route dominates.
  const chosen = [...related.filter(c => c.different).slice(0,2),...related.filter(c => !c.different).slice(0,2)];
  return chosen.map(({row,different}) => ({id:row.id,number:row.number,link:row.link,site:row.site,
    description:row.description,different,statement:observedStatement(row)}));
}

export function archiveDocument(data, revision) {
  const {row,statement,referenceId} = data;
  const id = "archive:" + row.id;
  const reference = data.references.find(r => r.id === referenceId);
  // Publishing other records must not rewrite this evidence or change the
  // knowledge fingerprint just because the coordinator switched languages.
  const archive = {id:row.id,number:row.number,description:row.description,site:row.site,ecnType:row.ecnType,
    itemNumber:row.itemNumber,completed:row.completed,link:row.link,referenceId,statement,observed:observedStatement(row,"ru")};
  // Keep assignment facts separate from searchable prose, UI precedent cards
  // and model inputs. Only current department addresses can resolve these keys.
  const preApproval = {
    customerKey:customerKey(row.customer), hasScopeNotes:hasScopeNotes(row), referenceMethod:data.referenceMethod || "",
    decisions:pre(row).map(d => ({
      department:d.department, decision:key(d.decision), date:d.date,
      contactKey:key(d.decision)==="approved" ? contactKey(d.contactEmail ?? d.contact) : "",
    })),
  };
  return {document:{id,kind:"precedent",title:"ECN Archive · " + row.number,revision:String(revision),archive,preApproval},
    section:{id:"kb:" + id + ":1",document:id,heading:[row.ecnType,row.site,row.description].filter(Boolean).join(" · "),
      text:[statement,archive.observed,reference?.label,row.link].filter(Boolean).join("\n")}};
}

export function matchingPrecedents(kb, row) {
  return kb.documents.filter(d => d.archive && d.archive.number !== row.ecnNumber).map(d => ({
    item:d.archive,score:similarity(row,d.archive,d.archive.referenceId === csdRule.id && simpleRequest(row)),
  })).filter(m => m.score).sort((a,b) => b.score-a.score || b.item.completed.localeCompare(a.item.completed))
    .slice(0,5).map(m => m.item);
}
