import { t } from "../i18n.js";
import { analyzeConversations } from "./conversations.js";

export function conversationsFor(row,{conversationEnabled,ownEmail,now,followupIds}={},assignments={}) {
  if (!conversationEnabled || !row.discussions?.length) return [];
  const assignedOwners=Object.fromEntries(Object.entries(assignments).map(([key,value])=>[key,value.owner]));
  const reminders=followupIds?.(row,ownEmail);
  return analyzeConversations(row,{ownEmail,assignedOwners,now,reminders}).map(c=>{
    if (c.state!=="completed" || !["purchasing","planning"].includes(c.action)) return c;
    if (/\bno open\b|нет открытых|открытых .+ нет/iu.test(c.reply))
      return {...c,reason:c.action==="purchasing" ?
        t("Адресат подтвердил отсутствие открытых заказов на закупку в этой ветке.",
          "The recipient confirmed there are no open purchase orders in this thread.") :
        t("Адресат подтвердил отсутствие открытых заказов по запросу Planning в этой ветке.",
          "The recipient confirmed there are no open orders in this Planning thread.")};
    return c;
  });
}

// Live discussions supplement the extraction of individual notes. Keep the
// archived training facts and the signatures of existing rules unchanged.
export function applyConversations(step,conversations) {
  const group=conversations.filter(c=>c.action===step.action);
  if (!group.length || step.action==="purchasingPlanning") return step;
  const waiting=group.filter(c=>c.state!=="completed");
  const focus=waiting.find(c=>c.state!=="open") || waiting.at(-1) || group.at(-1);
  const evidence=[...step.evidence];
  function add(at,quote,state) {
    if (quote && !evidence.some(e=>e.source==="discussion" && e.at===at && e.quote===quote))
      evidence.push({action:step.action,source:"discussion",at,quote,state});
  }
  for (const c of group) {
    add(c.since,c.request,"requested");
    if (c.replyId) add(c.at,c.reply, c.state==="completed" ? "completed" : c.state==="pending" ? "pending" : "unclear");
  }
  evidence.sort((a,b)=>(a.at || "~").localeCompare(b.at || "~"));
  const result=(state,reason)=>({...step,state,reason,evidence,conversation:focus});
  const conflict=()=>result("conflict",t("В переписке и других источниках есть разные указания. Сверь их перед завершением.",
    "The conversation and other evidence disagree. Check both before completion."));
  if (step.evidence.some(e=>e.state==="notRequired")) return conflict();
  if (!waiting.length) {
    // A later instruction, an undated blocker or a fresh request without a
    // reliable order cannot be cleared by an earlier reply.
    const last=group.map(c=>c.at).sort().at(-1);
    if (!last || step.evidence.some(e=>["requested","pending","unclear"].includes(e.state) &&
        (e.at ? e.at>last || (e.at.length===10 && e.at===last.slice(0,10) && e.state==="pending") :
          e.state==="pending"))) return conflict();
    return result("completed",focus.reason);
  }
  if (step.state==="conflict") return conflict();
  if (waiting.length>1) return result("unclear",t("Открыто несколько запросов по этому действию. Проверь каждую ветку.",
    "Several requests are outstanding for this step. Review each thread."));
  if (focus.state!=="open") return result("unclear",focus.reason);
  if (step.state==="completed") {
    // Keep a separate explicit record of completion, unless a new request
    // has appeared since that result or another thread is still open.
    if (group.length>1 || !step.evidence.some(e=>e.state==="completed" && e.source!=="discussion" &&
        (e.at ? e.at>focus.since : e.source==="field"))) return conflict();
    return result(step.state,step.reason);
  }
  if (step.evidence.some(e=>e.state==="pending" && (!e.at || e.at>focus.since))) return conflict();
  return result(step.state==="pending" ? "pending" : "requested",focus.reason);
}
