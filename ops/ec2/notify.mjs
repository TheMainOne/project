// Use the existing, independently configured notifier in deploy-webhook.
// The parent isolates all its output and bounds the process lifetime.
import sendTelegramMessage from "../telegramNotify.js";
await sendTelegramMessage(process.argv[2]);
