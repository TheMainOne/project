# ECN Agent and JARVIS

[Руководство на русском](README_RU.md) · [Local dashboard](http://127.0.0.1:4310)

## Update an existing installation

1. Stop the running agent with Ctrl+C in its terminal.
2. Extract the update into `agents/ecn-agent`, replacing the program files. Keep the existing `.env` and `data` directory on each laptop. No data migration is required for this update.
3. Use Node.js 24 or later. From `agents/ecn-agent`, run `npm.cmd ci` if dependencies are missing, then `npm.cmd start`.
4. Open the [dashboard](http://127.0.0.1:4310) and choose **EN** or **RU** in the header. Save unfinished edits before switching. The current page reloads and the server keeps running.

For a new installation, see the [setup guide](README_RU.md) and [knowledge base instructions](AI_RU.md) in Russian before enabling integrations.

## Intelligent Learning Agent

With `JARVIS_ENABLED=true`, open [Learning](http://127.0.0.1:4310/jarvis/learning) from the sheet or Command Center. The feature defaults to on. Set `JARVIS_LEARNING_ENABLED=false` to disable it on a device.

1. Select a numbered ECN and a category such as approvers, SAP instructions, customer notification, comment wording or closure. Record your correction and the reason. Select **Only this ECN** for exceptions.
2. When the same decision applies to another ECN, reuse its wording. A suggestion requires the same corrected text on two different ECN numbers with matching site, change type and item. If there is no item number, the entire change description must match. Notification suggestions also match the customer.
3. Inspect the evidence, edit the proposed guidance and publish it or reject it. You can withdraw corrections and revoke publications. Conflicting examples, changes to key evidence and a new official knowledge version suspend reuse. Normal status updates and the removal of reviewed examples from the live sheet can preserve previously published advice. New publication requires two live examples.

Published guidance appears in matching rows, tasks, relevant review forms and scoped [JARVIS Chat](http://127.0.0.1:4310/jarvis/chat) answers. Ask “What have you learned for this ECN?” from a row. This is a separate advisory record. It does not train a model, change the official handbook or existing routing memory, contact anyone or write to Smartsheet or SAP. Corrections are entered explicitly. Earlier chat answers remain in the conversation history after a rule is revoked.

## JARVIS Control Panel

Open [Control Panel](http://127.0.0.1:4310/jarvis/control) with `JARVIS_ENABLED=true`. Select modes, review the changes and confirm. The running agent checks the new settings on subsequent operations. Use the `.env` option to restore each installation’s own defaults. Changing a setting does not undo requests already sent.

- Manage numbering, analysis, routing, approval monitoring, SAP plans, conversations, archive access, learning, chat and action permissions. Approval routing can run on demand, after automatic numbering or for all eligible Initial Review rows. Direct sheet operations keep their existing safeguards. Each approval reminder requires individual confirmation. The panel cannot grant write permissions excluded by a device’s configuration.
- Daily and monthly counters show background request reservations in UTC. Zero pauses those requests. Manual requests can still consume tokens. The token summary includes responses reporting usage on this device since startup, including manual work. It resets on restart and does not estimate charges.
- Both laptops must run the update against the same MongoDB operations store and sheet to share preferences, corrections and decisions. In local mode these remain on one device. The device list uses computer names, a one-minute heartbeat and a three-minute timeout. Use distinct names. The panel retains the last 50 settings changes. Learning stores up to 200 recent history entries within its 2 MiB state limit. Refresh and recheck your edits if a different tab or laptop saved first.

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
