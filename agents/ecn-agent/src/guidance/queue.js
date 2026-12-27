import { setImmediate as yieldToServer } from "node:timers/promises";
import { digest, officialKnowledgeVersion } from "../ai/knowledge.js";
import { policyMode } from "../core/policy-engine.js";
import { language } from "../i18n.js";
import { CHECKLIST_PREFIX } from "../implementation/checklist.js";
import { EXECUTION_PREFIX } from "./execution.js";
import { guidanceFor } from "./service.js";
import { workflowFor } from "./workflow.js";

// Initial and in-flight approvals have their own queues and delivery checks.
// Reading this projection must never prepare an approval or launch analysis.
function tracked(row) {
  if (!String(row.ecnNumber ?? "").trim()) return false;
  const {stage,closed}=workflowFor(row);
  return !closed && stage!=="initial" && stage!=="approvals";
}

function summarize(row,plan) {
  const {workflow,next}=plan;
  if (workflow.closed || !next) return null;
  const steps=plan.stages.flatMap(s=>s.items);
  const step=steps.find(i=>i.id===next.id);
  // A monitor may still have a deadline for a step waived in this plan.
  const resolved=steps.filter(i=>["completed","notRequired"].includes(i.status)).map(i=>i.id);
  return {rowId:String(row.id),number:row.ecnNumber,status:row.status,stage:workflow.stage,
    action:next.id,label:next.label,reason:next.reason,stepStatus:step.status,sources:step.sources,
    stageLabel:workflow.label,resolved};
}

export function createGuidanceQueue({config,store,followupIds}) {
  const caches=new Map(),pending=new Map();
  let ids=[];
  function context() {
    const sync=store.getMeta("lastSyncAt");
    const source=config.knowledgeSource;
    let knowledge,partial=false;
    try {
      const head=source?.implementationHead?.();
      const local=source?.official ? source : config.knowledgeDirectory;
      knowledge=head ? [head.official,head.guidanceStudy,head.routeReview,head.coordinatorRoutes,head.editions] :
        local && officialKnowledgeVersion(local);
    } catch {
      // A publication outage must not hide a specialist stage in the sheet.
      partial=true;
    }
    return {partial,key:digest([language(),knowledge,config.jarvisArchiveEnabled,config.jarvisLearningEnabled,
      policyMode("conversation.analyze",config),store.getMeta("commentsInitialized"),store.getMeta("attachmentsInitialized"),
      store.getMeta("commentsSyncAt")===sync,store.getMeta("attachmentsSyncAt")===sync])};
  }
  function revision(id) {
    const intake=store.tasks?.intakeState?.(id,false);
    return [store.shared?.revision?.(EXECUTION_PREFIX+id),store.shared?.revision?.(CHECKLIST_PREFIX+id),
      intake?.status==="COMPLETED" ? [intake.id,intake.updatedAt] : null];
  }
  // /api/state polls only current revisions. No row bodies, files, archive
  // scans or guidance computation are needed for this invalidation key.
  function stamp() {
    try {
      return digest([store.getMeta("lastSyncAt"),store.getMeta("sheet")?.version,
        store.getMeta("workflowSnapshotComplete"),context(),
        ids.map(id=>[id,store.tasks?.currentVersion?.(id),revision(id)])]);
    } catch { return null; }
  }
  async function build(locale,previous) {
    const lastSyncAt=store.getMeta("lastSyncAt");
    const snapshot=store.readRows();
    const rows=snapshot.filter(tracked);
    ids=snapshot.map(row=>row.id);
    const start=stamp(),items=[],cache=new Map();
    const unavailable={lastSyncAt,partial:true,items:[]};
    if (!start) return unavailable;
    const current=context();
    const basis=digest([current.key,store.getMeta("sheet")?.columns]);
    let partial=current.partial;
    const source=config.knowledgeSource;
    // Resolve once per batch, including when the archive is temporarily
    // unavailable. Never retry a failing remote fetch for every ECN.
    let reader=config;
    if (config.jarvisArchiveEnabled && config.jarvisLearningEnabled!==false && source?.guidanceStudy) {
      let study;
      try { study=await source.guidanceStudy(); }
      catch { partial=true; }
      reader={...config,knowledgeSource:{...source,guidanceStudy:()=>study}};
    }
    const reuse=!partial && previous?.cache;
    for (const [index,row] of rows.entries()) {
      if (index && index%4===0) await yieldToServer();
      if (store.getMeta("lastSyncAt")!==lastSyncAt) return unavailable;
      try {
        const key=digest([row,basis,revision(row.id)]);
        const old=reuse && reuse.get(row.id);
        let item=old?.item;
        if (key!==old?.key) {
          const card=await guidanceFor(row.id,{config:reader,store,followupIds});
          if (!card || card.number!==String(row.ecnNumber)) { partial=true; continue; }
          item=summarize(row,card.executionPlan);
        }
        if (item) items.push(item);
        cache.set(row.id,{key,item});
      } catch { partial=true; }
    }
    // A sync or decision during the asynchronous batch invalidates the join.
    if (stamp()!==start) return unavailable;
    const data={lastSyncAt,partial,items};
    if (!partial) caches.set(locale,{stamp:start,cache,data});
    return data;
  }
  function overview() {
    const locale=language();
    if (pending.has(locale)) return pending.get(locale);
    const previous=caches.get(locale);
    if (previous && previous.stamp===stamp()) return Promise.resolve(previous.data);
    const work=build(locale,previous).finally(()=>pending.delete(locale));
    pending.set(locale,work);
    return work;
  }
  return {stamp,overview};
}
