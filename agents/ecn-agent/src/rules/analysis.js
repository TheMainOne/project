import { digest } from "../ai/knowledge.js";
import { contactKey } from "../archive/analysis.js";
import { parseMatrixSection } from "../routing/evidence.js";
import { canonicalDepartments, departments } from "../learning/intent.js";
import { axes, classify, clean, dimensions, revision, topicById } from "./topics.js";

const aliases = new Map([
  ["Marketing-Product Mgrs",["Marketing & Project Management"]],
  ["Materials - Supply Chain",["Materials"]],
  ["Production/Operations",["Production","Operations"]],
  ["Pricing Admin.",["Pricing"]],
]);
function references(sections) {
  const result={};
  for (const section of sections) {
    const entry=parseMatrixSection(section);
    if (!entry) continue;
    const line=Number(section.heading.match(/строка (\d+)/u)[1]);
    result[line]={line,title:entry.type,departments:entry.departments[0]};
  }
  return result;
}
export function compareMatrix(matrix,selected) {
  return matrix.map(ref=>{
    const alternatives=ref.departments.map(name=>aliases.get(name) || [name]);
    const missing=ref.departments.filter((_,i)=>!alternatives[i].some(d=>selected.includes(d)));
    const extra=selected.filter(d=>!alternatives.some(list=>list.includes(d)));
    return {...ref,alternatives,missing,extra};
  });
}

export function buildStudy(source,{version,official,sections,sheetId,archiveSheetId,now=Date.now()}) {
  const all=Array.from(source), counts=new Map(), groups=new Map();
  for (const r of all) counts.set(clean(r.number),(counts.get(clean(r.number)) || 0)+1);
  const totals={raw:all.length,closed:0,duplicates:0,unresolved:0,valid:0,unclassified:0,mixed:0};
  for (const r of all) {
    if (!r.closed || !clean(r.number) || !clean(r.description)) continue;
    totals.closed++;
    const {id,mixed}=classify(r);
    if (!groups.has(id)) groups.set(id,[]);
    const pre=r.decisions.filter(d=>d.stage==="Pre-Approval");
    const route=canonicalDepartments(pre.map(d=>d.department));
    const reason=counts.get(clean(r.number))>1 ? "duplicates" :
      (!route?.length || pre.some(d=>clean(d.decision)!=="approved")) ? "unresolved" : "";
    totals[reason || "valid"]++;
    if (!reason && id.startsWith("other-")) totals.unclassified++;
    if (!reason && mixed) totals.mixed++;
    const contacts=reason ? [] : route.map(name=>{
      const d=pre.find(x=>x.department===name);
      return d.contactHash ?? contactKey(d.contactEmail ?? d.contact);
    });
    const link=/^https:\/\/app\.smartsheet\.com\/sheets\/[\w-]+\?rowId=\d+$/.test(r.link) ? r.link : "";
    groups.get(id).push({id:r.id,number:r.number,completed:r.completed,description:r.description,
      itemDescription:r.itemDescription,...dimensions(r),link,mixed,reason,
      route:reason ? [] : route,contacts,year:r.number.match(/^(20\d{2})\d{4}-/)?.[1] || ""});
  }
  const matrix=references(sections);
  const topics=[...groups].map(([id,cases])=>{
    cases.sort((a,b)=>b.number.localeCompare(a.number)||a.id.localeCompare(b.id));
    const refs=topicById(id).matrix.map(line=>matrix[line]).filter(Boolean);
    return {id,cases,matrix:refs,signature:digest([revision,official,id,refs,cases])};
  }).sort((a,b)=>a.id.localeCompare(b.id));
  return {format:1,revision,version,official,sheetId:String(sheetId),archiveSheetId:String(archiveSheetId),
    at:new Date(now).toISOString(),totals,topics};
}

function countBy(list,key) {
  const map=new Map();
  for (const item of list) {
    const k=key(item);
    if (k) map.set(k,(map.get(k)||0)+1);
  }
  return [...map].sort(([a,n],[b,m])=>m-n || a.localeCompare(b));
}
export function routes(list) {
  return countBy(list,r=>r.route.join("|")).map(([key,count])=>({departments:key.split("|"),count}));
}
// Keep free text visible in the example but never use a placeholder or a
// reference to an attachment as a shared material or customer identity.
function axisValue(row,axis) {
  const value=row[axis];
  if (!value || /^(?:n\/?a|none|all|unknown|tbd|various|multiple|see |as per |attached|[-?]+)(?:\b|$)/i.test(value)) return "";
  if (axis==="item" && !/^(?=.*\d)[a-z0-9][a-z0-9._/-]{0,79}$/i.test(value)) return "";
  return value;
}
export function matchesScope(row,scope) {
  return axes.every(axis=>!scope[axis] || axisValue(row,axis)===scope[axis]);
}
export function subset(topic,scope) {
  return topic.cases.filter(r=>!r.reason && matchesScope(r,scope));
}
const matchesRoute=(r,departments)=>r.route.join("|")===departments.join("|");

export function topicSummary(topic) {
  const {id}=topic, {type,title,mode}=topicById(id);
  const list=subset(topic,{}), top=routes(list)[0];
  const comparisons=compareMatrix(topic.matrix,top?.departments || []);
  return {id,type,title,mode,count:topic.cases.length,valid:list.length,single:list.filter(r=>!r.mixed).length,
    top:top || null,differs:!!top && comparisons.some(m=>m.missing.length || m.extra.length),
    lines:topic.matrix.map(r=>r.line)};
}

function people(cases,options,department) {
  const current=new Map(options.map(o=>[contactKey(o.email),o]).filter(([key])=>key));
  const key=r=>r.contacts[r.route.indexOf(department)];
  const known=cases.filter(r=>current.has(key(r)));
  return {unresolved:cases.length-known.length,people:countBy(known,key).map(([hash,count])=>{
    const person=current.get(hash), examples=known.filter(r=>key(r)===hash);
    return {name:person.name || person.email,email:person.email,count,latest:examples[0].number};
  })};
}

// Compare like-for-like within a topic, counting only populated fields.
// Show observed variation for review, never infer a rule from a percentage.
function variations(list,scope) {
  const result=[];
  for (const axis of axes) {
    if (scope[axis]) continue;
    const known=list.filter(r=>axisValue(r,axis));
    const groups=countBy(known,r=>r[axis]).filter(([,n])=>n>=5 && known.length-n>=5);
    if (!groups.length) continue;
    for (const department of departments) {
      const approved=known.filter(r=>r.route.includes(department));
      const options=groups.map(([value,n])=>{
        const count=approved.filter(r=>r[axis]===value).length;
        const other=approved.length-count, rest=known.length-n;
        return {axis,value,department,count,n,other,rest,difference:count/n-other/rest};
      }).sort((a,b)=>Math.abs(b.difference)-Math.abs(a.difference));
      if (Math.abs(options[0].difference)>=0.2) result.push(options[0]);
    }
  }
  return result.sort((a,b)=>Math.abs(b.difference)-Math.abs(a.difference));
}

// Recompute all denominators after each selection. Search and paging affect
// examples only and must never change the evidence used when confirming.
export function describe(topic,scope,directory,{query="",filter="",page=0}={}) {
  const list=subset(topic,scope), variants=routes(list), winner=variants[0]?.departments || [];
  const facets={}, periods=[];
  for (const axis of axes) {
    const rest=subset(topic,{...scope,[axis]:""});
    const frequencies=countBy(rest,r=>axisValue(r,axis));
    facets[axis]={missing:rest.filter(r=>!axisValue(r,axis)).length,total:rest.length,
      values:frequencies.map(([value,count])=>({value,count}))};
  }
  for (const [year,count] of countBy(list,r=>r.year).sort(([a],[b])=>b.localeCompare(a))) {
    const sample=list.filter(r=>r.year===year);
    periods.push({year,count,top:routes(sample)[0]});
  }
  const breakdown=departments.map(name=>{
    const cases=list.filter(r=>r.route.includes(name));
    return {name,count:cases.length,...people(cases,directory.get(name) || [],name)};
  });
  const different=r=>!r.reason && !matchesRoute(r,winner);
  const matrixDiff=r=>!r.reason && compareMatrix(topic.matrix,r.route).some(m=>m.extra.length || m.missing.length);
  const scoped=topic.cases.filter(r=>matchesScope(r,scope));
  const samples=scoped.filter(r=> {
    if (filter==="exceptions" && !different(r)) return false;
    if (filter==="excluded" && !r.reason) return false;
    if (filter==="matrix" && !matrixDiff(r)) return false;
    if (filter==="single" && (r.reason || r.mixed)) return false;
    return !query || clean([r.number,r.description,r.item,r.itemDescription,r.site,r.customer].join(" ")).includes(clean(query));
  });
  const size=8;
  const examples=samples.slice(page*size,(page+1)*size).map(({contacts,...r})=>({...r,
    different:different(r),matrixDiff:matrixDiff(r)}));
  const single=list.filter(r=>!r.mixed);
  return {valid:list.length,single:single.length,singleRoutes:routes(single),excluded:scoped.length-list.length,
    facets,variants,periods,breakdown,variations:variations(list,scope),matrix:compareMatrix(topic.matrix,winner),
    matrixDifferences:list.filter(matrixDiff).length,examples,total:samples.length,page,size};
}
