import { readFileSync } from "node:fs";
import { localDay, monitorSettings } from "./approval-monitor/clock.js";
import { fileURLToPath } from "node:url";
import { parseEnv } from "node:util";
import { inAutomationHours } from "./automation-hours.js";
import { ECF_SHEET_ID, ECN_ARCHIVE_SHEET_ID, ECN_ARCHIVE_NUMBER_COLUMN_ID } from "./sheet-ids.js";

export const projectDirectory = fileURLToPath(new URL("../", import.meta.url));
export { ECF_SHEET_ID, ECN_ARCHIVE_SHEET_ID, ECN_ARCHIVE_NUMBER_COLUMN_ID };

function integerSetting(value, fallback, minimum, maximum, name) {
  const number = value === undefined || value === "" ? fallback : Number(value);
  if (!Number.isInteger(number) || number < minimum || number > maximum) {
    throw new Error(name + " must be an integer from " + minimum + " to " + maximum);
  }
  return number;
}

function flag(value, name) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!["", "true", "false"].includes(normalized)) throw new Error(name + " must be true or false");
  return normalized === "true";
}

export function followupAgentSettings(env) {
  const mode = (env.JARVIS_FOLLOWUP_AGENT_MODE || "disabled").trim().toLowerCase();
  if (!["disabled", "shadow", "auto"].includes(mode))
    throw new Error("JARVIS_FOLLOWUP_AGENT_MODE must be disabled, shadow or auto");
  const email = (env.ECN_FOLLOWUP_EMAIL || "").trim().toLowerCase();
  const susanEmails = [...new Set((env.ECN_FOLLOWUP_SUSAN_EMAILS || "").toLowerCase()
    .split(",").map(s => s.trim()).filter(Boolean))];
  const susanUntil = (env.ECN_FOLLOWUP_SUSAN_UNTIL || "").trim();
  if (susanEmails.length > 12 || susanEmails.some(s => !/^[\w.%+-]+@[\w.-]+\.[a-z]{2,}$/.test(s) || s === email))
    throw new Error("ECN_FOLLOWUP_SUSAN_EMAILS requires distinct historical email addresses");
  if ((susanUntil || susanEmails.length) && (susanUntil.length !== 10 || !localDay(susanUntil)))
    throw new Error("Set ECN_FOLLOWUP_SUSAN_UNTIL to the inclusive last day in YYYY-MM-DD format");
  return {mode, susanEmails, susanUntil, holidays:monitorSettings(env).holidays,
    ai:flag(env.JARVIS_FOLLOWUP_AGENT_AI ?? "true","JARVIS_FOLLOWUP_AGENT_AI"),
    reviewerModel:(env.JARVIS_FOLLOWUP_REVIEW_MODEL || "").trim(),
    total:integerSetting(env.JARVIS_FOLLOWUP_DAILY_LIMIT, 12, 1, 100, "JARVIS_FOLLOWUP_DAILY_LIMIT"),
    perRecipient:integerSetting(env.JARVIS_FOLLOWUP_RECIPIENT_LIMIT, 3, 1, 10, "JARVIS_FOLLOWUP_RECIPIENT_LIMIT")};
}

export function jarvisSettings(env) {
  const workflowMode=(env.JARVIS_WORKFLOW_MODE || "shadow").trim().toLowerCase();
  if (!["shadow","manual","disabled"].includes(workflowMode)) throw new Error("JARVIS_WORKFLOW_MODE must be shadow, manual or disabled");
  const followupSendMode=(env.JARVIS_FOLLOWUP_SEND_MODE || "confirm").trim().toLowerCase();
  if (!["disabled","confirm","auto"].includes(followupSendMode)) throw new Error("JARVIS_FOLLOWUP_SEND_MODE must be disabled, confirm or auto");
  return {
    jarvisEnabled: flag(env.JARVIS_ENABLED, "JARVIS_ENABLED"),
    jarvisWorkflowMode:workflowMode,
    jarvisWorkflowAiAllowed:String(env.JARVIS_WORKFLOW_AI_ENABLED ?? "").trim().toLowerCase()!=="false",
    jarvisWorkflowAiEnabled:flag(env.JARVIS_WORKFLOW_AI_ENABLED,"JARVIS_WORKFLOW_AI_ENABLED"),
    jarvisWorkflowFilesEnabled:flag(env.JARVIS_WORKFLOW_FILES_ENABLED,"JARVIS_WORKFLOW_FILES_ENABLED"),
    jarvisChatEnabled: flag(env.JARVIS_CHAT_ENABLED ?? "true", "JARVIS_CHAT_ENABLED"),
    jarvisLearningEnabled: flag(env.JARVIS_LEARNING_ENABLED ?? "true", "JARVIS_LEARNING_ENABLED"),
    jarvisProactiveEnabled: flag(env.JARVIS_PROACTIVE_ENABLED ?? "true", "JARVIS_PROACTIVE_ENABLED"),
    jarvisChatAiEnabled: flag(env.JARVIS_CHAT_AI_ENABLED ?? "true", "JARVIS_CHAT_AI_ENABLED"),
    jarvisApprovalMonitorEnabled: flag(env.JARVIS_APPROVAL_MONITOR_ENABLED ?? "true","JARVIS_APPROVAL_MONITOR_ENABLED"),
    jarvisImplementationMonitorEnabled: flag(env.JARVIS_IMPLEMENTATION_MONITOR_ENABLED ?? "true","JARVIS_IMPLEMENTATION_MONITOR_ENABLED"),
    jarvisConversationIntelligenceEnabled: flag(env.JARVIS_CONVERSATION_INTELLIGENCE_ENABLED ?? "true","JARVIS_CONVERSATION_INTELLIGENCE_ENABLED"),
    jarvisApprovalRemindersEnabled: flag(env.JARVIS_APPROVAL_REMINDERS_ENABLED,"JARVIS_APPROVAL_REMINDERS_ENABLED"),
    approvalMonitor: monitorSettings(env),
    jarvisAutoAnalyze: flag(env.JARVIS_AUTO_ANALYZE, "JARVIS_AUTO_ANALYZE"),
    jarvisNumberedAnalysis: flag(env.JARVIS_NUMBERED_ANALYSIS, "JARVIS_NUMBERED_ANALYSIS"),
    jarvisAutoApprovals: flag(env.JARVIS_AUTO_APPROVALS, "JARVIS_AUTO_APPROVALS"),
    jarvisApprovalReviewEnabled: flag(env.JARVIS_APPROVAL_REVIEW_ENABLED, "JARVIS_APPROVAL_REVIEW_ENABLED"),
    jarvisApprovalMemoryEnabled: flag(env.JARVIS_APPROVAL_MEMORY_ENABLED, "JARVIS_APPROVAL_MEMORY_ENABLED"),
    jarvisArchiveEnabled: flag(env.JARVIS_ARCHIVE_ENABLED, "JARVIS_ARCHIVE_ENABLED"),
    jarvisArchiveContactsEnabled: flag(env.JARVIS_ARCHIVE_CONTACTS_ENABLED ?? "true", "JARVIS_ARCHIVE_CONTACTS_ENABLED"),
    jarvisApprovalReviewModel: (env.JARVIS_APPROVAL_REVIEW_MODEL || "").trim(),
    jarvisSapPlanEnabled: flag(env.JARVIS_SAP_PLAN_ENABLED,"JARVIS_SAP_PLAN_ENABLED"),
    jarvisAutoSapPlans: flag(env.JARVIS_AUTO_SAP_PLANS,"JARVIS_AUTO_SAP_PLANS"),
    jarvisSapModel: (env.JARVIS_SAP_MODEL || "").trim(),
    jarvisSapReviewModel: (env.JARVIS_SAP_REVIEW_MODEL || "").trim(),
    jarvisCommunicationEnabled: flag(env.JARVIS_COMMUNICATION_ENABLED,"JARVIS_COMMUNICATION_ENABLED"),
    jarvisCommunicationModel: (env.JARVIS_COMMUNICATION_MODEL || "").trim(),
    jarvisFollowupSendMode: followupSendMode,
    jarvisActionsEnabled: flag(env.JARVIS_ACTIONS_ENABLED, "JARVIS_ACTIONS_ENABLED"),
    jarvisDailyLimit: integerSetting(env.JARVIS_AI_DAILY_REQUESTS, 5, 0, 1000, "JARVIS_AI_DAILY_REQUESTS"),
    jarvisMonthlyLimit: integerSetting(env.JARVIS_AI_MONTHLY_REQUESTS, 50, 0, 10000, "JARVIS_AI_MONTHLY_REQUESTS"),
  };
}

export function responsesEndpoint(value) {
  if (!value?.trim()) return undefined;
  const url = new URL(value.trim());
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    throw new Error("OPENAI_RESPONSES_URL requires an HTTPS URL without credentials, query or fragment");
  }
  return url.href;
}

export function telegramSettings(env) {
  const enabled = flag(env.JARVIS_TELEGRAM_ENABLED,"JARVIS_TELEGRAM_ENABLED");
  if (!enabled) return {enabled:false};
  if (!flag(env.JARVIS_ENABLED,"JARVIS_ENABLED")) throw new Error("Для Telegram включи JARVIS_ENABLED.");
  const token = (env.JARVIS_TELEGRAM_BOT_TOKEN || "").trim();
  if (!/^[1-9]\d{0,15}:[A-Za-z0-9_-]{20,}$/.test(token)) throw new Error("Проверь JARVIS_TELEGRAM_BOT_TOKEN отдельного бота.");
  const pairs = [...new Set((env.JARVIS_TELEGRAM_RECIPIENTS || "").split(",").map(s=>s.trim()).filter(Boolean))];
  if (!pairs.length || pairs.some(p=> !/^[1-9]\d{0,15}:-?[1-9]\d{0,15}$/.test(p) ||
      !p.split(":").every(id=>Number.isSafeInteger(Number(id))))) {
    throw new Error("Укажи разрешённые пары user_id:chat_id в JARVIS_TELEGRAM_RECIPIENTS.");
  }
  return {enabled,token,botId:token.split(":")[0],pairs};
}

export function agentEnvironment() {
  let file = {};
  try {
    file = parseEnv(readFileSync(new URL("../.env", import.meta.url), "utf8"));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  return { ...process.env, ...file };
}

export function knowledgeSettings(env = agentEnvironment()) {
  const mode = env.ECN_KNOWLEDGE_STORAGE?.trim().toLowerCase();
  if (mode === "local") return null;
  if (mode && mode !== "mongo") throw new Error("ECN_KNOWLEDGE_STORAGE must be mongo or local");
  let uri = env.ECN_KNOWLEDGE_MONGO_URI?.trim() || env.DATABASE_URL?.trim();
  if (!uri) {
    try { uri = parseEnv(readFileSync(new URL("../../../.env",import.meta.url),"utf8")).DATABASE_URL?.trim(); }
    catch (error) { if (error.code !== "ENOENT") throw error; }
  }
  if (!uri && !mode) return null;
  if (!/^mongodb(?:\+srv)?:\/\//.test(uri || "")) throw new Error("Укажи подключение ECN_KNOWLEDGE_MONGO_URI к MongoDB.");
  const database = env.ECN_KNOWLEDGE_MONGO_DB?.trim() || "jarvis_ecn";
  if (!/^[a-zA-Z0-9_-]{1,63}$/.test(database) || ["admin","local","config"].includes(database.toLowerCase())) throw new Error("Проверь ECN_KNOWLEDGE_MONGO_DB.");
  return {uri,database};
}

function coordinatorName(email) {
  const local=(email || "").trim().split("@")[0];
  if (!/^[a-z]+[._-][a-z]+$/i.test(local)) return "";
  return local.split(/[._-]/).map(part=>part[0].toUpperCase()+part.slice(1).toLowerCase()).join(" ");
}

export function loadConfig() {
  const env = agentEnvironment();
  const knowledgeMongo = knowledgeSettings(env);
  const operationsMode = (env.ECN_OPERATIONS_STORAGE || (knowledgeMongo ? "mongo" : "local")).trim().toLowerCase();
  if (!["mongo","local"].includes(operationsMode)) throw new Error("ECN_OPERATIONS_STORAGE must be mongo or local");
  if (operationsMode === "mongo" && !knowledgeMongo) throw new Error("Для общего рабочего хранилища настрой подключение базы знаний MongoDB.");
  const autoNumberValue = String(env.ECN_AUTO_NUMBER || "false").trim().toLowerCase();
  if (!["true", "false"].includes(autoNumberValue)) throw new Error("ECN_AUTO_NUMBER must be true or false");
  const followupAuto = String(env.ECN_FOLLOWUP_AI_AUTO || "false").trim().toLowerCase();
  if (!["true","false"].includes(followupAuto)) throw new Error("ECN_FOLLOWUP_AI_AUTO must be true or false");
  // The EC2 unit takes precedence over a copied laptop .env. Local npm start
  // stays unrestricted unless the same schedule is explicitly requested.
  const workHoursOnly = flag(process.env.JARVIS_WORK_HOURS_ONLY ?? env.JARVIS_WORK_HOURS_ONLY, "JARVIS_WORK_HOURS_ONLY");
  let telegram;
  try {telegram=telegramSettings(env);} catch(error){telegram={enabled:false,error:error.message};}
  return {
    ...jarvisSettings(env),
    workHoursOnly,
    automationAllowed: workHoursOnly ? inAutomationHours : () => true,
    language:env.ECN_LANGUAGE?.trim().toLowerCase()==="en" ? "en" : "ru",
    displayName:(env.ECN_DISPLAY_NAME || coordinatorName(env.ECN_FOLLOWUP_EMAIL)).trim().slice(0,80),
    telegram,
    openaiResponsesUrl: responsesEndpoint(env.OPENAI_RESPONSES_URL),
    followupAiAuto: followupAuto === "true",
    weeklyFollowups: flag(env.ECN_WEEKLY_FOLLOWUPS,"ECN_WEEKLY_FOLLOWUPS"),
    sheetId: ECF_SHEET_ID,
    followupEmail: (env.ECN_FOLLOWUP_EMAIL || "").trim().toLowerCase(),
    followupDays: integerSetting(env.ECN_FOLLOWUP_DAYS, 7, 1, 365, "ECN_FOLLOWUP_DAYS"),
    followupAgent: followupAgentSettings(env),
    openaiKey: (env.OPENAI_API_KEY || "").trim(),
    openaiModel: (env.OPENAI_MODEL || "").trim() || "gpt-5.4-mini",
    reviewDatabasePath: fileURLToPath(new URL("../data/ai-reviews.sqlite", import.meta.url)),
    knowledgeDirectory: fileURLToPath(new URL("../data/knowledge/", import.meta.url)),
    knowledgeMongo,
    operationsMongo: operationsMode === "mongo" ? knowledgeMongo : null,
    token: (env.SMARTSHEET_API_TOKEN || "").trim(),
    port: integerSetting(env.ECN_PORT, 4310, 1024, 65535, "ECN_PORT"),
    pollSeconds: integerSetting(env.ECN_POLL_SECONDS, 120, 30, 3600, "ECN_POLL_SECONDS"),
    autoNumber: autoNumberValue === "true",
    numberingTimeZone: "America/New_York",
    archiveSheetId: ECN_ARCHIVE_SHEET_ID,
    archiveNumberColumnId: ECN_ARCHIVE_NUMBER_COLUMN_ID,
    numberingDatabasePath: fileURLToPath(new URL("../data/numbering.sqlite", import.meta.url)),
    databasePath: fileURLToPath(new URL("../data/ecn.sqlite", import.meta.url)),
    publicDirectory: fileURLToPath(new URL("../public/", import.meta.url)),
  };
}
