import { createFollowups } from "./followups.js";
import { createFollowupAgent } from "./followup-agent/service.js";
import { createFollowupCell } from "./communication/followup-cell.js";
import { createApprovals } from "./approvals.js";
import { createApprovalMonitor } from "./approval-monitor/service.js";
import { createArchiveService } from "./archive/service.js";
import { connectKnowledge } from "./knowledge/mongo-store.js";
import { openOperations } from "./operations/runtime.js";
import { createKnowledgeRuntime, createSharedArchiveService } from "./knowledge/runtime.js";
import { policyMode } from "./core/policy-engine.js";
import { loadConfig } from "./config.js";
import { openStore } from "./store.js";
import { createSmartsheetReader } from "./smartsheet.js";
import { createMonitor } from "./monitor.js";
import { createPanelServer } from "./http.js";
import { createNumberingApi } from "./numbering-api.js";
import { openNumberingStore } from "./numbering-store.js";
import { createNumberer } from "./numbering.js";
import { createSmartsheetWriter } from "./smartsheet-write.js";
import { createCommentService, createWriteQueue } from "./comment-service.js";

import { createReviewService } from "./ai/reviews.js";
import { projectIntake } from "./ai/intake-resolution.js";
import { createSapService } from "./sap/service.js";
import { analysisContextVersion } from "./core/agent-registry.js";
import { createOrchestrator } from "./core/orchestrator.js";
import { createWorkflow } from "./workflow/service.js";
import { createEvidenceWorkers } from "./workflow/evidence.js";
import { createRouteWorker } from "./workflow/route.js";
import { createActionExecutor } from "./core/action-executor.js";
import { createTelegramService } from "./telegram/service.js";
import { createControl } from "./control/service.js";
import { createLearning } from "./learning/service.js";
import { createProactive } from "./proactive/service.js";
import { language, setLanguageSource, t } from "./i18n.js";
import { messageText } from "./locales/presentation.js";

if (Number(process.versions.node.split(".")[0]) < 24) {
  console.error("Для этого комплекта нужен Node.js 24 LTS или новее.");
  process.exit(1);
}

let store;
let server;
let monitor;
let numberingStore;
let comments;
let reviews;
let sap;
let followups;
let followupAgent;
let approvals;
let jarvis;
let control;
let telegram;
let archive;
let knowledgeConnection;
let knowledge;
let knowledgeTimer;
let operations;
let preparation;
async function closeKnowledge() {
  clearInterval(knowledgeTimer);
  await knowledge?.close();
  await knowledgeConnection?.close();
}
try {
  const config = loadConfig();
  setLanguageSource(()=>config.language);
  if (config.operationsMongo) {
    operations = await openOperations(config.operationsMongo,config.sheetId);
    config.operations = operations;
  }
  if (config.knowledgeMongo) {
    knowledgeConnection = await connectKnowledge(config.knowledgeMongo, {lazy:true});
    knowledge = createKnowledgeRuntime(knowledgeConnection.store);
    config.knowledgeSource = knowledge;
    const refreshKnowledge=async()=>{
      await knowledge.refresh();
      if (config.jarvisEnabled && config.jarvisArchiveEnabled && config.jarvisLearningEnabled)
        await Promise.resolve(knowledge.guidanceStudy()).catch(()=>{ /* Optional evidence, retry on next refresh. */ });
    };
    try { await refreshKnowledge(); }
    catch (error) { console.error(messageText(error.status === 503 ? error.message : "Не удалось прочитать базу знаний MongoDB.",language())); }
    knowledgeTimer = setInterval(() => {
      if (config.automationAllowed()) void refreshKnowledge().catch(()=>{});
    }, 15000);
    knowledgeTimer.unref();
  }
  store = openStore(config.databasePath, config.sheetId, {
    operations,
    approvalMonitorEnabled:policyMode("approval.monitor",config)==="AUTO",
    jarvisEnabled: config.jarvisEnabled,
    ownReminders:(row,ids)=>config.followupAgent.mode==="auto" && comments?.ownReminders(row,ids,config.followupEmail),
    numberedAnalysisEnabled: () => config.jarvisNumberedAnalysis,
    projectIntake: (row,result) => projectIntake(config,row,result),
    jarvisContextVersion: () => analysisContextVersion(config),
  });
  const reader = createSmartsheetReader({ sheetId: config.sheetId, token: config.token });
  setLanguageSource(()=>store.getMeta("language") || config.language);
  const runExclusive = createWriteQueue();
  let numberer;
  if (config.autoNumber && config.token) {
    numberingStore = openNumberingStore(config.numberingDatabasePath,{operations});
    numberer = createNumberer({
      api: createNumberingApi({ sheetId: config.sheetId, token: config.token }), ledger: numberingStore,
      addEvent: store.addEvent, enabled: ()=>config.autoNumber && config.automationAllowed(), timeZone: config.numberingTimeZone,
      assertOwner: operations?.assertOwner, refreshSettings: config.jarvisEnabled ? operations?.refresh : undefined,
      archiveSheetId: config.archiveSheetId, archiveColumnId: config.archiveNumberColumnId,
    });
  }
  function afterSnapshot() {
    if (!config.automationAllowed()) return;
    telegram?.snapshotSaved?.();
    void jarvis?.wake();
    async function prepare() {
      // The preparation lease may have become available after closing time.
      if (!config.automationAllowed()) return;
      followups?.start(false);
      await Promise.allSettled([followupAgent?.tick(),approvals?.start(),sap?.start(),followups?.idle()]);
    }
    if (!preparation) preparation = (operations ? operations.withLease("preparation",prepare) : prepare())
      .catch(() => {}).finally(() => { preparation = null; });
  }
  monitor = createMonitor({
    operations,
    reader,
    store,
    pollSeconds: config.pollSeconds,
    tokenConfigured: Boolean(config.token),
    automationAllowed: config.automationAllowed,
    onSnapshotSaved: afterSnapshot,
    numberer: numberer ? { run: () => runExclusive(() => numberer.run()), stop: () => numberer.stop(), status: () => numberer.status() } : undefined,
  });
  comments = createCommentService({ filename: config.databasePath, sheetId: config.sheetId, store, operations,
    writer: createSmartsheetWriter({ sheetId: config.sheetId, token: config.token }),
    refresh: () => monitor.refreshAfterWrite(), runExclusive });
  reviews = createReviewService({ config, store, reader });
  if (config.jarvisSapPlanEnabled) sap=createSapService({config,store,reader});
  const cell=createFollowupCell({config,reader,runExclusive});
  followups = createFollowups({ config, store, comments, reader, refresh:() => monitor.refreshAfterWrite(),cell,
    canAutoSend:item=>Boolean(jarvis?.actions?.canAutoFollowup(item)),
    onDecision:rowId=>{jarvis?.actions?.refreshFollowups(rowId);telegram?.snapshotSaved?.();} });
  let learning;
  approvals = createApprovals({config,store,reader,ledger:numberingStore,runExclusive,refresh:() => monitor.refreshAfterWrite(),
    guidance:row=>learning?.guidance(row) || []});
  if (config.jarvisEnabled) {
    if (policyMode("archive.analyze",config)==="MANUAL")
      archive=knowledge ? createSharedArchiveService(config,knowledge) : createArchiveService(config);
    const actions = createActionExecutor({ config, store, comments, approvals, followups, reader });
    const workers={...createEvidenceWorkers({config,store,reviews}),...createRouteWorker({config,store,approvals})};
    const workflow=createWorkflow({config,store,monitor,reviews,workers});
    jarvis = createOrchestrator({ config, store, reviews, monitor, actions, workflow, approvals });
  }
  const approvalMonitor=policyMode("approval.monitor",config)==="AUTO" ?
    createApprovalMonitor({config,store,comments,reader,monitor,approvals}) : null;
  const channel={status:()=>telegram?.status() || {enabled:false}};
  learning=jarvis ? createLearning({config,store,approvals,sap}) : null;
  const proactive=jarvis ? createProactive({config,store,monitor,approvalMonitor,followups,jarvis}) : null;
  if (jarvis) control=createControl({config,store,monitor,jarvis,learning,telegram:channel});
  if (jarvis) followupAgent=createFollowupAgent({config,store,comments,reader,cell,monitor,
    canAutoSend:item=>Boolean(jarvis.actions.canAutoFollowup(item))});
  server = createPanelServer({ config, store, monitor, reader, comments, reviews, sap, followups, approvals, jarvis, archive, approvalMonitor,
    telegram:channel,control,learning,proactive,followupAgent });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(config.port, "127.0.0.1", resolve);
  });
  try {
    telegram = createTelegramService({config,store,jarvis,approvals,followups});
    telegram.start();
  } catch {
    telegram={status:()=>({enabled:false,error:"Не удалось открыть очередь Telegram."}),async close(){}};
  }
  if (telegram.status().error) console.error(messageText(telegram.status().error,language()));
  monitor.start();
  control?.start();
  jarvis?.start();
  console.log("ECN Agent — http://127.0.0.1:" + config.port);
  if (config.workHoursOnly) console.log("JARVIS · workspace 24/7 · automation Mon–Fri 08:00–18:00 America/New_York · " +
    (config.automationAllowed() ? "working hours" : "manual only"));
  console.log("ECF " + config.sheetId + " · " + (numberer && config.autoNumber ? t("автонумерация Initial Review по дате создания","Initial Review numbering by creation date") : t("наблюдение","monitoring")) + t(" · интервал "," · interval ") + config.pollSeconds + t(" с"," s"));
  console.log(t("Состояние и журнал · ","State and activity log · ") + (operations ? "MongoDB / "+config.operationsMongo.database : config.databasePath));
  console.log(t("Хранилище знаний · ","Knowledge storage · ") + (knowledge ? "MongoDB / " + config.knowledgeMongo.database : t("локальное","local")));
  if (!config.token) console.log(messageText("Заполни SMARTSHEET_API_TOKEN в agents/ecn-agent/.env и перезапусти приложение.",language()));
} catch (error) {
  const initialLanguage=language();
  setLanguageSource(()=>initialLanguage);
  await followupAgent?.close();
  await control?.close();
  await archive?.close();
  await telegram?.close();
  await jarvis?.close();
  await approvals?.close();
  await followups?.close();
  await reviews?.close();
  await sap?.close();
  await comments?.close();
  numberingStore?.close();
  store?.close();
  await closeKnowledge();
  await operations?.close();
  const message = error.code === "EADDRINUSE"
    ? "Порт занят. Проверь, запущен ли уже ECN Agent, или измени ECN_PORT в .env."
    : "Запуск не удался. " + (error.message || "Проверь Node.js, .env и доступ к папке data.");
  console.error(messageText(message,initialLanguage));
  process.exitCode = 1;
}

if (server?.listening) {
  let closing = false;
  async function shutdown() {
    if (closing) return;
    closing = true;
    console.log(messageText("Завершаю текущую проверку и закрываю журнал…",language()));
    server.close();
    await followupAgent?.close();
    await control?.close();
    await telegram.close();
    await archive?.close();
    await Promise.all([jarvis?.close(), monitor.stop(), reviews.close(),sap?.close()]);
    await Promise.all([followups.close(), approvals.close()]);
    await preparation;
    await comments.close();
    server.closeAllConnections();
    store.close();
    numberingStore?.close();
    await closeKnowledge();
    await operations?.close();
  }
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
