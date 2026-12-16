import { language, t, withLanguage } from "../i18n.js";
import { chatFacts } from "./facts.js";
import { parseQuestion, questionLanguage } from "./query.js";
import { explain } from "./evidence.js";

const fail=status=>{throw Object.assign(new Error("Chat request failed"),{status});};
const help=()=>t(
  "Я могу показать просроченные согласования, подобрать заявки для проверки перед закрытием, найти историю материала и объяснить рекомендации. Укажи номер ECN или открой чат из строки.\n\nНапример, «Какие ECN задерживает Engineering?» Затем уточни «А у Quality?» или «Подготовь напоминания».",
  "I can list overdue approvals, find ECNs to review before closing, look up an item’s history and explain recommendations. Enter an ECN number or open chat from its row.\n\nTry “Which approvals are overdue in Engineering?” Then ask “What about Quality?” or “Prepare reminders.”"
);
const readonly=()=>t(
  "Чат не отправляет сообщения и не изменяет ECN. Можно попросить подготовить напоминания. Проверь текст и подтверди каждую отправку в разделе контроля согласований.",
  "Chat cannot send messages or change an ECN. Ask me to prepare reminders, then review and confirm each one in Approval Monitoring."
);

function publicThread(thread) {
  if (!thread) return null;
  const {rowId,ecnNumber}=thread.turns.at(-1)?.context || {};
  return {...thread,turns:thread.turns.map(({context,...visible})=>visible),
    ...(rowId ? {context:{rowId,ecnNumber}} : {})};
}

// Keep reviewed corrections separate from the model's evidence and prior AI
// answers. Only an unambiguous, explicitly scoped question can surface them.
function includeGuidance(result,query,learning,store) {
  const topics={row:"all",learning:"all",explain:"all",why:"approval",pending:"approval",sap:"sap",comments:"comment",closure:"closure"};
  const topic=topics[query.intent];
  if (!topic || !(query.ecn || query.rowId) || !result.rowId) return;
  const row=store.row(result.rowId);
  if (!row || (query.ecn && row.ecnNumber!==query.ecn)) return;
  const matches=learning?.guidance(row).filter(item=>topic==="all" || item.kind===topic) || [];
  if (!matches.length) {
    if (query.intent==="learning") result.answer+="\n"+(learning
      ? t("Для этой ECN пока нет опубликованных рекомендаций.","No published guidance for this ECN yet.")
      : t("Обучение отключено.","Learning is disabled."));
    return;
  }
  const labels={approval:t("Согласующие","Approvers"),sap:"SAP",comment:t("Комментарий","Comment"),
    notification:t("Уведомление клиента","Customer notification"),closure:t("Закрытие","Closure")};
  const heading=t("Проверенные рекомендации. Перед применением сверь их с процедурой.",
    "Reviewed guidance. Check it against the procedure before use.");
  const lines=[];
  for (const item of matches) {
    const label=labels[item.kind]+" · v"+item.version;
    const evidence=item.sources.slice(0,5).map(s=>s.number).join(", ");
    result.sources.push({label:"Intelligent Learning · "+label,url:"/jarvis/learning?"+new URLSearchParams({rowId:row.id,category:item.kind}),
      detail:(result.mode==="ai" ? item.text+"\n" : "")+"ECN "+evidence});
    lines.push(label+"\n"+item.text);
  }
  if (result.mode==="ai") result.notice=[result.notice,heading,t("См. источники.","See sources.")].filter(Boolean).join(" ");
  else result.answer+="\n\n"+heading+"\n"+lines.join("\n\n");
}

export function createChat({config,store,monitor,jarvis,approvalMonitor,approvals,followups,sap,archive,learning,
  now=()=>new Date(),fetchImpl}) {
  const history=store.chat;
  const deps={config,store,monitor,jarvis,approvalMonitor,approvals,followups,sap,archive,now,fetchImpl};
  const aiEnabled=()=>Boolean(config.openaiKey && config.jarvisChatAiEnabled!==false);
  const active=new Map();
  function focus(id) {
    if (!id) return {};
    const row=store.row(id);
    return row ? {rowId:row.id,ecnNumber:row.ecnNumber} : {};
  }
  function overview(rowId) {
    const context=focus(rowId);
    if (rowId && !context.rowId) fail(404);
    return {threads:history.list(),language:language(),aiEnabled:aiEnabled(),monitorEnabled:Boolean(approvalMonitor && config.jarvisApprovalMonitorEnabled!==false),
      learningEnabled:Boolean(learning && config.jarvisLearningEnabled!==false),
      followupsEnabled:Boolean(followups && config.followupEmail),lastSyncAt:store.getMeta("lastSyncAt"),
      ...(rowId ? {context} : {})};
  }
  function freshness(lastSyncAt) {
    if (!lastSyncAt) return t("Ещё нет снимка ECF. Проверь синхронизацию.","No ECF snapshot yet. Check sync status.");
    const state=monitor?.status?.().state;
    if (["paused","error","needs_token"].includes(state) || now()-Date.parse(lastSyncAt)>Math.max(600000,3000*(config.pollSeconds || 120)))
      return t("Данные могут быть устаревшими. Проверь время синхронизации перед действием.",
        "Data may be out of date. Check the last sync before taking action.");
  }
  async function respond(input,thread) {
    const {threadId,requestId,previousRequestId,question}=input;
    const previous=thread?.turns.at(-1)?.context || focus(input.rowId);
    if (input.rowId && !previous.rowId) fail(404);
    const query=parseQuestion(question,previous);
    const lastSyncAt=store.getMeta("lastSyncAt");
    let result;
    if (["readonly","help"].includes(query.intent)) {
      result={answer:query.intent==="help" ? help() : readonly(),sources:[]};
    } else if (query.intent==="invalidPosition") {
      result={answer:t("Такой позиции в списке нет. Уточни номер ECN.","That position is not in the list. Please enter an ECN number.")};
    } else if (query.intent==="archiveLink") {
      result={answer:t("Открой сохранённую запись архива.","Open the saved archive record."),
        sources:[{label:"ECN "+query.archive,url:"/jarvis/archive?q="+encodeURIComponent(query.archive)}]};
    } else if (query.rowId && query.rowId===previous.rowId && previous.ecnNumber && focus(query.rowId).ecnNumber!==previous.ecnNumber) {
      result={answer:t("Строка изменилась. Укажи актуальный номер ECN.","The row changed. Enter the current ECN number."),sources:[]};
    } else if (["explain","compare"].includes(query.intent)) {
      result=await explain(deps,query,question,thread,aiEnabled() && input.useAi!==false);
    } else {
      result=await chatFacts({...deps,archive:config.jarvisArchiveEnabled===false ? null : archive,
        approvalMonitor:config.jarvisApprovalMonitorEnabled===false ? null : approvalMonitor},query);
    }

    includeGuidance(result,query,config.jarvisLearningEnabled===false ? null : learning,store);
    // Resolve references against the current row on the next turn. Never
    // treat a single match on a department-wide query as a permanent filter.
    const standalone=["pending","reminders","followups","summary","urgent","initial","closure","approved","declined"];
    const scope=(!standalone.includes(query.intent) || query.rowId || query.ecn) && result.rowId;
    const context=["help","readonly","invalidPosition","archiveLink"].includes(query.intent)
      ? previous : {query,...focus(scope),options:result.options || []};
    const notices=[result.notice,freshness(lastSyncAt)].filter(Boolean);
    const turn={requestId,question,answer:result.answer,sources:result.sources || [],drafts:result.drafts || [],
      mode:result.mode || "local",createdAt:now().toISOString(),lastSyncAt,context,
      ...(notices.length ? {notice:notices.join(" ")} : {})};
    // Slow model answers must not overwrite a later turn from another laptop.
    if (config.operations) await config.operations.refresh();
    return publicThread(history.append({threadId,previousRequestId,turn}));
  }
  async function ask(input) {
    const {threadId,requestId,previousRequestId}=input;
    const question=input.question.trim();
    const thread=history.get(threadId);
    const duplicate=thread?.turns.find(turn=>turn.requestId===requestId);
    if (duplicate) {
      if (duplicate.question!==question) fail(409);
      return publicThread(thread);
    }
    if ((thread?.turns.at(-1)?.requestId ?? null)!==previousRequestId) fail(409);
    const inFlight=active.get(threadId);
    if (inFlight) {
      if (inFlight.requestId===requestId && inFlight.question===question) return inFlight.work;
      fail(409);
    }
    if (active.size>=4) fail(429);
    const work=withLanguage(questionLanguage(question),()=>respond({...input,question},thread));
    active.set(threadId,{requestId,question,work});
    try {return await work;} finally {active.delete(threadId);}
  }
  return {
    ask,overview,get:id=>publicThread(history.get(id)),
    remove(id,parent) {
      if (active.has(id)) fail(409);
      history.remove(id,parent);
    },
  };
}
