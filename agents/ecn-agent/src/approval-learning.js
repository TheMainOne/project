import { digest } from "./ai/knowledge.js";

// An approved pattern can fill in departments, never a contact or a decision.
// Keep the procedural plan intact so offline reviews and memory edits always
// compare against the original independent review.
export function includeLearnedRoute(data,advice) {
  const routes=advice.filter(a=>a.kind==="approval" && a.semantic && a.departments?.length);
  if (!routes.length || data.memory?.record || data.attempt) return data;
  const rule=routes[0], departments=rule.departments;
  const existing=data.plan?.choices?.map(c=>c.department) || [];
  const conflicts=routes.length!==1 ||
    departments.some(dept=>!data.groups.some(group=>group.department===dept)) ||
    data.groups.some(group=>group.current && !departments.includes(group.department)) ||
    existing.some(dept=>!departments.includes(dept)) ||
    (existing.length>0 && departments.some(dept=>!existing.includes(dept))) ||
    Boolean(data.plan?.error || (data.plan?.review && !["PASS","RULE_APPLIED"].includes(data.plan.review.status)));
  const learnedRoute={id:rule.id,version:rule.version,departments,conflicts};
  const basis=digest(["learned-approval/v1",data.basis,learnedRoute]);
  return {...data,basis,learnedRoute};
}

export function dispatchEvidence(ctx,data,emails) {
  const {id,ecnNumber,site,ecnType,itemNumber,itemDescription,description,implementation,customer,fields}=ctx.row;
  const row={id,ecnNumber,site,ecnType,itemNumber,itemDescription,description,implementation,
    customer:customer || fields?.find(f=>/^customer$/i.test(f.title))?.value || "",
    attachments:(ctx.row.attachments || []).map(({id,parentType,parentId,name,attachmentType,mimeType,sizeInKb,createdAt,version,modifiedAt})=>
      ({id,parentType,parentId,name,attachmentType,mimeType,sizeInKb,createdAt,version,modifiedAt}))};
  const expected=data.learnedRoute && !data.learnedRoute.conflicts ? data.learnedRoute.departments :
    data.plan?.error ? [] : (data.plan?.choices || []).map(c=>c.department);
  const departments=ctx.groups.filter((g,i)=>emails[i]).map(g=>g.department);
  const suggested=ctx.groups.filter(g=>expected.includes(g.department)).map(g=>g.department);
  return {row,knowledgeVersion:ctx.kb.version,departments,suggested,suggestionKnown:suggested.length>0};
}

export function publicAttempt(record) {
  if (!record?.learning) return record;
  const {learning,...receipt}=record;
  return receipt;
}
