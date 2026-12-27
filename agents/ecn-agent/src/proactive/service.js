import { t } from "../i18n.js";
import { digest } from "../ai/knowledge.js";
import { localDay } from "../approval-monitor/clock.js";
import { clean } from "../approval-monitor/tracking.js";
import { isActionableRow } from "../store.js";
import { collectSignals } from "./signals.js";

export const PROACTIVE_KEY="jarvisProactive/v1";
const stateOrder={active:0,snoozed:1,dismissed:2};
const priorityOrder={high:0,medium:1,low:2};
const empty=()=>({revision:0,decisions:{}});
const summary=()=>({active:0,urgent:0,snoozed:0,dismissed:0});
const hour=3600000;
const isHash=s=>typeof s==="string" && /^[0-9a-f]{64}$/.test(s);
function fail(status,message) {
  throw Object.assign(new Error(message),{status,code:"PROACTIVE"});
}
function stale() {
  fail(409,t("Ситуация изменилась. Обнови список и проверь подсказку.","The situation changed. Refresh the list and review the alert."));
}
function validate(input) {
  if (!input || typeof input!=="object" || Array.isArray(input) ||
      !isHash(input.id) || !isHash(input.basis) || !["snooze","dismiss","restore"].includes(input.action) ||
      (input.action==="snooze" && ![4,24,72].includes(input.hours)) ||
      Object.keys(input).length!==(input.action==="snooze" ? 4 : 3))
    fail(400,t("Проверь действие и срок отсрочки.","Check the action and snooze duration."));
}

function context(config,store,monitor,now) {
  const status=monitor.status();
  const lastSyncAt=store.getMeta("lastSyncAt");
  const time=Date.parse(lastSyncAt);
  const comments=Boolean(lastSyncAt && store.getMeta("commentsInitialized") && store.getMeta("commentsSyncAt")===lastSyncAt);
  const files=Boolean(lastSyncAt && store.getMeta("attachmentsInitialized") && store.getMeta("attachmentsSyncAt")===lastSyncAt);
  const warning=!Number.isFinite(time) ? t("Дождись первого снимка ECF.","Waiting for the first ECF snapshot.") :
    store.getMeta("paused") || status.error || ["paused","error","needs_token","stopped"].includes(status.state) ||
      time>now+60000 || now-time>Math.max(600000,3000*(config.pollSeconds || 120)) ?
      t("Снимок может быть устаревшим. Обнови данные перед действием.","The snapshot may be out of date. Refresh before acting.") :
    !comments || !files ? t("Дождись полной загрузки обсуждений и вложений.","Wait for a full sync of comments and attachments.") : "";
  return {lastSyncAt,comments,files,warning,now,owner:clean(config.followupEmail),
    day:localDay(now,config.approvalMonitor?.timeZone)};
}

function group(items) {
  const byRow=new Map();
  for (const item of items) {
    if (!byRow.has(item.rowId)) byRow.set(item.rowId,[]);
    byRow.get(item.rowId).push(item);
  }
  return id=>byRow.get(id) || [];
}

// Derive the queue from local read models. Opening the page or polling the
// badge never schedules model calls, marks comments as seen or sends messages.
export function createProactive({config,store,monitor,approvalMonitor,followups,now=Date.now}) {
  const enabled=()=>config.jarvisProactiveEnabled!==false;
  function scan(execution=[]) {
    if (!enabled()) fail(403,t("Проактивные подсказки отключены.","Proactive alerts are disabled."));
    const ctx=context(config,store,monitor,Number(now()));
    const state=store.shared.get(PROACTIVE_KEY) || empty();
    const rows=store.readRows().filter(isActionableRow);
    const approvals=group(config.jarvisApprovalMonitorEnabled===false ? [] : approvalMonitor?.overview().items || []);
    const follow=group(ctx.comments && ctx.owner ? followups?.list(rows) || [] : []);
    // Dashboard listTasks() may reconcile pending operations. Use only the
    // underlying read-only task list, including during decision validation.
    const tasks=group(store.tasks?.list() || []);
    const steps=group(execution);
    const fingerprints=new Map(),items=[],counts=summary();
    for (const row of rows) {
      const number=row.ecnNumber?.trim() || "";
      if (!number && clean(row.status)!=="initial review") continue;
      const emit=(kind,subject,proof,data)=>{
        const id=digest([PROACTIVE_KEY,row.id,number,kind,subject]);
        if (fingerprints.has(id)) return;
        // A threshold change can reopen a dismissed alert. A new poll,
        // translation or daily change in the age printed on a draft cannot.
        const fingerprint=digest([id,row.status,row.priority,proof]);
        fingerprints.set(id,fingerprint);
        const saved=state.decisions[id];
        const applicable=saved?.fingerprint===fingerprint;
        const snoozing=applicable && saved.state==="snoozed" && saved.until>ctx.now;
        const mode=snoozing ? "snoozed" : applicable && saved.state==="dismissed" ? "dismissed" : "active";
        const basis=digest([fingerprint,mode,saved?.version,Boolean(ctx.warning),data.reminderBasis]);
        const priority=clean(row.priority)==="urgent" ? "high" : data.priority;
        counts[mode]++;
        if (mode==="active" && priority==="high") counts.urgent++;
        items.push({id,basis,rowId:row.id,number,kind,state:mode,until:snoozing ? new Date(saved.until).toISOString() : null,
          at:row.modifiedAt || row.createdAt || null,draft:"",reminderBasis:"",blocked:"",department:"",...data,priority});
      };
      collectSignals(row,ctx,{approvals:approvals(row.id),followups:follow(row.id),tasks:tasks(row.id),steps:steps(row.id)},emit);
    }
    items.sort((a,b)=>stateOrder[a.state]-stateOrder[b.state] || priorityOrder[a.priority]-priorityOrder[b.priority] ||
      String(b.at || "").localeCompare(String(a.at || "")) || a.id.localeCompare(b.id));
    return {fingerprints,state,now:ctx.now,view:{lastSyncAt:ctx.lastSyncAt,warning:ctx.warning,summary:counts,items}};
  }

  const overview=execution=>scan(execution).view;
  function preview(execution) {
    if (!enabled()) return {...summary(),first:null};
    const {items,summary:counts}=overview(execution);
    if (!counts.active) return {...counts,first:null};
    const {id,basis,number,title,reason,priority}=items[0];
    return {...counts,first:{id,basis,number,title,reason,priority}};
  }
  function act(input,execution) {
    validate(input);
    const {id,basis,action,hours}=input;
    const {view,state,fingerprints,now:at}=scan(execution);
    const item=view.items.find(a=>a.id===id);
    if (!item || item.basis!==basis || (action==="restore")!==(item.state!=="active")) stale();
    // Keep only hashes and timing information in shared storage, never
    // comments, filenames, recipients or drafts. The revision guards races.
    store.shared.update(PROACTIVE_KEY,previous=>{
      const current=previous || empty();
      if (current.revision!==state.revision) stale();
      const revision=current.revision+1;
      const decisions={...current.decisions};
      for (const [key,record] of Object.entries(decisions)) {
        if (!fingerprints.has(key) && record.at<at-90*24*hour) delete decisions[key];
      }
      decisions[id]={fingerprint:fingerprints.get(id),version:revision,at,
        state:action==="restore" ? "active" : action==="snooze" ? "snoozed" : "dismissed",
        until:action==="snooze" ? at+hours*hour : null};
      if (Object.keys(decisions).length>5000)
        fail(429,t("Достигнут лимит сохранённых решений.","The stored decision limit was reached."));
      return {revision,decisions};
    });
    return overview(execution);
  }
  return {overview,preview,summary:()=>enabled() ? overview().summary : summary(),act};
}
