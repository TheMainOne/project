import { agentEnvironment } from "../src/config.js";
import { language } from "../src/i18n.js";

// These scripts also export library functions. Keep the CLI preference local
// so publishing from either language produces identical documents and hashes.
let commandLanguage;
export function initializeCliLanguage() {
  commandLanguage=agentEnvironment().ECN_LANGUAGE?.trim().toLowerCase()==="en" ? "en" : "ru";
}

export function cliText(ru,en) {
  return (commandLanguage ?? language())==="en" ? en : ru;
}

export async function cliError(error) {
  const { messageText } = await import("../src/locales/presentation.js");
  return messageText(error.message,commandLanguage ?? language());
}
