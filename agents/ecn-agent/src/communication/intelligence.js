import { isActiveRow } from "../store.js";
import { t } from "../i18n.js";
import { implementationLabel } from "../implementation/checklist.js";
import { policyMode } from "../core/policy-engine.js";
import { conversationsFor } from "./outcomes.js";

function effectOf(c,item) {
  if (!item) return "none";
  if (item.manual) return "manual";
  if (item.state==="completed" && c.state==="completed") return "completed";
  if (["unclear","conflict"].includes(item.state)) return "held";
  return "none";
}

function nextStep(c,effect,item,checklist) {
  if (effect==="manual") return t("Сверь ответ со своим решением. Изменить его можно в чек-листе.",
    "Compare the reply with your decision. You can change the decision in the checklist.");
  if (effect==="held" && (c.state==="completed" || c.state==="open")) return item.reason;
  if (c.state==="blocked") return t("Уточни, как устранить препятствие, и дождись нового подтверждения.",
    "Resolve the blocker and wait for a new confirmation.");
  if (c.state==="pending") return t("Дождись результата работы. Повторять запрос сейчас не нужно.",
    "Wait for the result. There is no need to repeat the request now.");
  if (c.state==="unclear") return t("Проверь исходные комментарии и уточни результат у исполнителя.",
    "Read the original comments and clarify the outcome with the owner.");
  if (c.state==="open") return t("Проверь срок и дождись ответа адресата.","Check the due date and wait for the recipient.");
  if (effect==="completed") {
    const next=checklist.items.find(i=>!["completed","notRequired","blocked"].includes(i.state));
    if (next) return next.label;
  }
  return t("Сверь ответ с текущим этапом ECN.","Check the reply against the current ECN stage.");
}

// Only derived views. No copy of the discussion or external action is stored.
export function createConversationIntelligence({store,config,monitor,readGuide,now=Date.now}) {
  async function overview() {
    const guide=await readGuide();
    const lastSyncAt=store.getMeta("lastSyncAt"), status=monitor.status();
    const paused=!!store.getMeta("paused") || status.state==="paused";
    const age=now()-Date.parse(lastSyncAt);
    const commentsAvailable=!!lastSyncAt && !!store.getMeta("commentsInitialized") &&
      store.getMeta("commentsSyncAt")===lastSyncAt;
    const stale=paused || status.error || ["error","needs_token","stopped"].includes(status.state) ||
      !Number.isFinite(age) || age < -60000 || age>Math.max(600000,3000*(config.pollSeconds || 120));
    let warning="";
    if (!commentsAvailable) warning=t("Дождись полной синхронизации комментариев Smartsheet.",
      "Wait for a complete sync of Smartsheet comments.");
    else if (stale) warning=t("Показан сохранённый снимок. Дождись обновления Smartsheet.",
      "Showing a saved snapshot. Wait for the next Smartsheet sync.");
    const items=[];
    if (commentsAvailable) {
      const entries=new Map(store.checklists.monitoringRows(guide).map(e=>[e.row.id,e]));
      for (const row of store.readRows()) {
        if (!isActiveRow(row) || !String(row.ecnNumber || "").trim()) continue;
        const entry=entries.get(row.id), checklist=entry?.task.checklist;
        const conversations=entry?.conversations || conversationsFor(row,guide);
        for (const c of conversations) {
          const item=checklist?.items.find(i=>i.action===c.action);
          const effect=effectOf(c,item);
          items.push({...c,rowId:row.id,number:row.ecnNumber,site:row.site,status:row.status,
            description:row.description,checklistActive:!!checklist,label:implementationLabel(c.action),
            monitorActive:!!item && !["completed","notRequired","blocked"].includes(item.state),
            effect,next:warning ? "" : nextStep(c,effect,item,checklist)});
        }
      }
      items.sort((a,b)=>(b.at || b.since).localeCompare(a.at || a.since));
    }
    return {lastSyncAt,paused,warning,commentsAvailable,items,timeZone:config.approvalMonitor?.timeZone,
      monitorEnabled:policyMode("implementation.monitor",config)==="AUTO"};
  }
  return {overview};
}
