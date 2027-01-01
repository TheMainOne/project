import { createRequire } from "node:module";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import manifest from "../package.json" with { type: "json" };
import { loadConfig } from "../src/config.js";
import { cliText as t, initializeCliLanguage } from "./cli-language.js";

// The EC2 installation must share the existing queues and numbering ledger.
// Keep local npm start independent of these deployment-specific checks.
export function checkSettings(config) {
  const errors = [], warnings = [];
  if (!config.jarvisEnabled) errors.push("JARVIS_ENABLED=true");
  if (!config.token) errors.push("SMARTSHEET_API_TOKEN");
  if (!config.knowledgeMongo || !config.operationsMongo)
    errors.push("ECN_KNOWLEDGE_STORAGE=mongo, ECN_OPERATIONS_STORAGE=mongo, ECN_KNOWLEDGE_MONGO_URI / DATABASE_URL");
  if (!config.openaiKey) warnings.push("OPENAI_API_KEY");
  if (!config.followupEmail) warnings.push("ECN_FOLLOWUP_EMAIL");
  const agent=config.followupAgent;
  if (agent && agent.mode!=="disabled" && !agent.susanEmails.length) warnings.push("ECN_FOLLOWUP_SUSAN_EMAILS / ECN_FOLLOWUP_SUSAN_UNTIL");
  if (agent?.ai && agent.mode!=="disabled" && !(config.jarvisCommunicationEnabled && config.followupAiAuto))
    warnings.push("JARVIS_COMMUNICATION_ENABLED=true + ECN_FOLLOWUP_AI_AUTO=true");
  if (agent?.mode==="auto" && !(config.jarvisActionsEnabled && config.jarvisCommunicationEnabled &&
      config.jarvisFollowupSendMode==="auto")) warnings.push("JARVIS_ACTIONS_ENABLED=true + JARVIS_COMMUNICATION_ENABLED=true + JARVIS_FOLLOWUP_SEND_MODE=auto");
  return { errors, warnings };
}

// Only read the metadata. Opening the live runtime would also register a
// device, initialize indexes and potentially schedule work.
export async function checkMongo(config, connectKnowledge, connectOperations) {
  const kb = await connectKnowledge(config.knowledgeMongo);
  try {
    const current = await kb.store.requiredHead();
    if (!current.official) return t("Нет опубликованной базы знаний.", "No published knowledge base.");
  } finally {
    await kb.close();
  }
  const ops = await connectOperations(config.operationsMongo, config.sheetId);
  try {
    const state = await ops.head({ projection: { format: 1, dataset: 1 } });
    if (state?.format !== 1 || !state.dataset)
      return t("Не найдена рабочая база для этого листа ECF.", "No operational dataset for this ECF sheet.");
  } finally {
    await ops.close();
  }
}

async function main() {
  initializeCliLanguage();
  if (process.argv.slice(2).some(arg => arg !== "--mongo")) return "npm run ec2:check [-- --mongo]";
  if (Number(process.versions.node.split(".")[0]) < 24) return "Node.js 24+";
  const require = createRequire(import.meta.url);
  for (const name of Object.keys(manifest.dependencies)) {
    try { require.resolve(name); }
    catch { return t("Выполни npm ci в agents/ecn-agent.", "Run npm ci in agents/ecn-agent."); }
  }
  const config = loadConfig();
  const { errors, warnings } = checkSettings(config);
  if (errors.length) return t("Проверь настройки", "Check settings") + " · " + errors.join(", ");
  if (warnings.length) console.warn(t("Не заданы", "Unset") + " · " + warnings.join(", "));
  const flag = value => value ? "on" : "off";
  console.log("JARVIS · Node " + process.versions.node + " · 127.0.0.1:" + config.port +
    " · MongoDB " + config.operationsMongo.database);
  console.log("ECN_AUTO_NUMBER=" + flag(config.autoNumber) +
    " JARVIS_NUMBERED_ANALYSIS=" + flag(config.jarvisNumberedAnalysis) +
    " ECN_FOLLOWUP_AI_AUTO=" + flag(config.followupAiAuto) +
    " ECN_WEEKLY_FOLLOWUPS=" + flag(config.weeklyFollowups && config.followupAgent.mode==="disabled") +
    " JARVIS_FOLLOWUP_AGENT_MODE=" + config.followupAgent.mode +
    " JARVIS_FOLLOWUP_AGENT_AI=" + flag(config.followupAgent.ai && config.followupAgent.mode!=="disabled") +
    " SUSAN_HISTORY=" + flag(config.followupAgent.susanEmails.length));
  if (process.argv.includes("--mongo")) {
    try {
      const { connectKnowledge } = await import("../src/knowledge/mongo-store.js");
      const { connectOperations } = await import("../src/operations/repository.js");
      const error = await checkMongo(config, connectKnowledge, connectOperations);
      if (error) return error;
      console.log(t("MongoDB · найдены общая база знаний и рабочие данные.", "MongoDB · knowledge and operations found."));
    } catch {
      return t("Проверь доступ к MongoDB и наличие базы знаний.", "Check MongoDB access and knowledge availability.");
    }
  } else console.log(t("Конфигурация проверена локально.", "Configuration checked offline."));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  // Never pass a raw driver error, connection string or invalid URL to journald.
  const error = await main().catch(() => t("Проверь параметры .env агента и проекта.", "Check the agent and project .env settings."));
  if (error) {
    console.error(error);
    process.exitCode = 1;
  }
}
