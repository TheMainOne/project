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

## JARVIS Chat

Open [JARVIS Chat](http://127.0.0.1:4310/jarvis/chat) from the grid or Command Center. Open it from a row or task to ask about that ECN. Try “Which approvals are overdue in Engineering?”, “What about Quality?” and “Prepare reminders.” Review each eligible draft in Approval Monitoring. Only the existing explicit confirmation flow can send a reminder. Chat cannot update Smartsheet.

The agent uses the latest saved sheet snapshot and previously analyzed archive cases. Check the snapshot time and source links. Item history uses the creation date on the current sheet and completion date in the archive. Attachment search lists files without reading their contents. Closure suggestions still require checking implementation, SAP work and customer notification.

With **Allow AI** enabled, open questions can send the question, relevant ECN and knowledge excerpts and a preceding AI exchange to the configured OpenAI endpoint. These manual requests may incur costs. The server checks source IDs and verbatim quotes, which cannot verify interpretation. When verification fails, the agent shows local excerpts. Disable AI in the composer or set `JARVIS_CHAT_AI_ENABLED=false` for local search only. Chat is on by default when `JARVIS_ENABLED=true`. Set `JARVIS_CHAT_ENABLED=false` to disable chat.

Conversation history shares the operations store. Both laptops see the same conversations and deletions with shared MongoDB. Use Refresh to load changes from another laptop. History keeps up to 30 conversations, the last 40 exchanges per conversation and 4 MiB overall. No migration is needed for this update.

## Tests

Run `npm.cmd test` from the agent directory. The language tests cover the dashboard, shared preference, AI output, notifications and approval confirmations with test data.
