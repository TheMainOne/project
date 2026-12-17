# ECN Agent and JARVIS

[Руководство на русском](README_RU.md) · [Local dashboard](http://127.0.0.1:4310)

## Update an existing installation

1. Stop the running agent with Ctrl+C in its terminal.
2. Extract the update into `agents/ecn-agent`, replacing the program files. Keep the existing `.env` and `data` directory on each laptop. No data migration is required for this update.
3. Use Node.js 24 or later. From `agents/ecn-agent`, run `npm.cmd ci` if dependencies are missing, then `npm.cmd start`.
4. Open the [dashboard](http://127.0.0.1:4310) and choose **EN** or **RU** in the header. Save unfinished edits before switching. The current page reloads and the server keeps running.

For a new installation, see the [setup guide](README_RU.md) and [knowledge base instructions](AI_RU.md) in Russian before enabling integrations.

## Intelligent Learning 2.0

With `JARVIS_ENABLED=true`, open [Learning](http://127.0.0.1:4310/jarvis/learning) from the sheet or Command Center. Learning is enabled by default. Use [Control Panel](http://127.0.0.1:4310/jarvis/control) to pause it or set `JARVIS_LEARNING_ENABLED=false` to disable it at startup.

1. Submit ECNs through the agent as usual. Learning uses the departments only after Smartsheet confirms the status and contacts. You can also save a correction and its reason for approvers, SAP instructions, customer notification, comment wording or closure. Choose **Only this ECN** for exceptions.
2. Check **Review** for suggestions. For example, “Create a CSD using the attached print” and “Prepare a customer specification drawing” can support one Engineering rule across different items. The local matcher recognizes five types of simple Change requests in English and Russian — creating or revising a CSD, changing packaging material, revising label artwork and updating a BOM. It needs at least two distinct ECNs, different items, a matching site and a consistent decision. If all approval routes already match their suggestions, there is no new routing proposal. Other requests retain exact matching by site, ECN type, item (or full description if missing) and corrected text. Notifications also match the customer.
3. Review the source ECNs, edit the guidance, then publish or reject it. Publishing requires two current examples. **Preselect departments** is a separate opt-in for matching approvals. A reviewed pattern can check department boxes on an eligible Initial Review form. It never fills in people from those examples. Existing contacts, reviewer findings, comments and personal corrections can prevent preselection. Check recipients and confirm each submission yourself.
4. Withdraw an example or revoke guidance at any time. Conflicts, changed evidence and changes to the official knowledge version suspend reuse. Ordinary status changes and archiving a reviewed example can preserve published guidance. The official handbook and the model remain unchanged. Guidance is available on matching ECNs, in tasks and [JARVIS Chat](http://127.0.0.1:4310/jarvis/chat).

**Department match** compares proposed and sent department sets for new, verified submissions with a recorded proposal. It excludes missing baselines and manual examples. Changing people within the same department leaves this rate unchanged. **Decision details** also shows manual corrections and which departments were added or removed. Excluding an example from learning does not undo a submission.

## Proactive Assistant

Open [Assistant](http://127.0.0.1:4310/jarvis/proactive) from the sheet or Command Center. The banner links to the highest-priority active alert. The inbox uses the latest synchronized ECNs, discussions, file metadata and tasks. It highlights delayed or declined approvals, status mismatches, questions addressed to you, follow-ups, missing attachments, intake, overdue tasks and possible closure checks. Personal conversation alerts use `ECN_FOLLOWUP_EMAIL`.

- Review the evidence and open the relevant row, task or approval. Snooze an alert for 4, 24 or 72 hours, dismiss it until the evidence changes, or restore it.
- If someone requested a document and a file appeared later, check the file yourself. Its timing does not prove it resolves the request. A contextual reminder can be reviewed when Approval Monitoring permits it. The agent checks the recipient, discussion and relevant attachment metadata again before posting. Reminders always require individual confirmation.
- The inbox uses no additional AI calls and sends nothing on its own. A stale or incomplete snapshot blocks contextual drafts. Manage alerts in Control Panel or set `JARVIS_PROACTIVE_ENABLED=false`. With shared operations in MongoDB, decisions about alerts and learning use the existing operations store.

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
