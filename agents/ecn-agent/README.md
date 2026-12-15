# ECN Agent and JARVIS

[Руководство на русском](README_RU.md) · [Local dashboard](http://127.0.0.1:4310)

## Update an existing installation

1. Stop the running agent with Ctrl+C in its terminal.
2. Extract the update into `agents/ecn-agent`, replacing the program files. Keep the existing `.env` and `data` directory on each laptop. This language update requires no data migration.
3. Use Node.js 24 or later. From `agents/ecn-agent`, run `npm.cmd ci` if dependencies are missing, then `npm.cmd start`.
4. Open the [dashboard](http://127.0.0.1:4310) and choose **EN** or **RU** in the header. Save unfinished edits before switching. The current page reloads and the server keeps running.

For a new installation, see the [setup guide](README_RU.md) and [knowledge base instructions](AI_RU.md) in Russian before enabling integrations.

## Choose a language

The switch is available on the sheet, Approvals, Follow-up, Command Center, Approval Monitoring and Archive pages. It controls interface labels, system messages, new AI analyses and Telegram responses. The bot understands commands in both languages.

Laptops connected to the same MongoDB operations store share one preference. Refresh existing tabs on the other laptop to see the change. Local storage keeps the preference on that laptop. Before the first selection, the agent reads `ECN_LANGUAGE=en` or `ECN_LANGUAGE=ru` from `.env`. Existing installations without this setting default to Russian. Standalone console commands use the local environment setting.

Switching languages preserves ECN data, original comments, citations, manual corrections and saved results. It leaves pending confirmations in place. To get a review or SAP plan in another language, run it from the ECN panel after switching. The agent can reuse a matching saved result. Outgoing Smartsheet drafts remain in English.

## Tests

Run `npm.cmd test` from the agent directory. The language tests cover the dashboard, shared preference, AI output, notifications and approval confirmations with test data.
