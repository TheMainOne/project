# ECN Agent and JARVIS

[Руководство на русском](README_RU.md) · [Local dashboard](http://127.0.0.1:4310)

[Amazon Linux 2023 deployment guide (RU)](deploy/EC2_RU.md) · The EC2 workspace stays available 24/7. The systemd service sets `JARVIS_WORK_HOURS_ONLY=true` to restrict automatic work to weekdays from 08:00 to 18:00 New York time. Local starts keep their existing behavior by default. Use `npm run ec2:check` for an offline check or `npm run ec2:check -- --mongo` to read shared database metadata before deployment.

[Cloud Compliance sign-in](https://cloudcompliance.duckdns.org/api/jarvis/) opens the full workspace. After hours you can refresh Smartsheet, post comments, send for approval and request AI analysis with the usual permissions, confirmation steps and limits. [Read-only monitoring](https://cloudcompliance.duckdns.org/api/jarvis/?monitor=1) also works when the service is down.

## AI review after numbering

**Request actions** tracks Purchasing Review and Planning Review separately from Pre-Approval. Removing Incoming Inspection requires Purchasing Review, even if lot documentation still needs verification. This requirement follows the ECN through approval. For a new CleanPack WV item, handbook section 16 calls for both reviews. Other requests use the ECN instructions, discussions, sheet fields, attachment analysis and comparable cases.

**Required** means a review needs to be requested. The agent does not send it automatically. A combined Purchasing/Planning checkbox cannot complete both reviews. If an explicit waiver contradicts a mandatory rule, verify the exception and record your decision in the plan.

In **Overview** and **Approvals**, open **Verification evidence** under Pre-Approval. JARVIS checks the AI proposal against the request, attachment findings, applicable coordinator rules and the Pre-Approval section of the published matrix. Implementation Review and Completion Notification appear separately. The archive counts cover comparable requests with recorded approvals. Examples help explain or challenge a proposal. They cannot authorize a new role.

When the evidence conflicts or the scope is unclear, review the proposal and select the recipients yourself. Existing assignments and your explicit corrections are preserved. Opening a current saved review repeats the checks locally. If the request or knowledge version has changed, run a new analysis before relying on the result.

For a one-time review, open a numbered ECN in **Initial Review** and choose **Suggest approvers with OpenAI** next to its title. Confirm to review just this revision, including requests numbered before automatic analysis started. **Rerun OpenAI analysis** reads supported files again and requests a fresh decision. Other ECNs and automatic enrolment settings stay unchanged.

Check the suggestions and evidence in **Overview**. Edit recipients in **Approvals** before separately confirming dispatch to Smartsheet. Saved corrections and confirmed rules retain priority. Manual runs share the daily and monthly UTC limits with background tasks. If either limit is already reached, a new run is declined and the previous result is kept.

Install the updated dependencies with `npm ci`, set `JARVIS_ENABLED=true` and `JARVIS_NUMBERED_ANALYSIS=true` in `.env`, and restart. Configure OpenAI and Smartsheet access and publish the knowledge base with a DWKID-7206 matrix. Leave `JARVIS_AUTO_ANALYZE=false` to keep the existing backlog out of automatic analysis. **AI for newly numbered ECNs** has its own [Control Panel](http://127.0.0.1:4310/jarvis/control) switch, independent of workflow routing.

The first snapshot of an empty store is the baseline. A new Initial Review row with a number or a previously blank number assigned by a person or the agent starts a review. Further changes while in Initial Review refresh the decision. The agent sends ECN fields, comments, supported row and discussion files, the full published official knowledge base, matching confirmed rules, selected precedents and contact options to OpenAI with `store:false`.

PDF, DOCX, XLSX, CSV, TXT, PNG, JPEG and WebP are supported. For MSG and EML, only extracted message text up to 40,000 characters is included. Check nested files manually. Each batch allows up to five files, 12 MiB per file and 20 MiB total. Multiple batches use separate extraction requests and a final decision request. Each counts toward the shared limits. Completed batches survive restarts and quota waits until the next UTC period.

Open **Overview → Decision evidence** for citations, file findings and coverage warnings. Check the **Action plan** and edit recipients in **Approvals**. Only explicit confirmation dispatches approvals.

## JARVIS workspace

After updating, restart the agent once and open [Home](http://127.0.0.1:4310/). Press Ctrl+K to find an ECN, item or customer. Select the agent status to check synchronization, pause monitoring or open the event log.

- **All ECNs** switches between table and cards. [Full sheet](http://127.0.0.1:4310/sheet) retains the original grid and tools.
- **Approvals** → **Ready to send** → **Review approvers** opens the recipient editor. **Review & send** shows the final recipients, replacements and removals. Only **Confirm & send** submits to Smartsheet.
- **My tasks** shows the next step from each ECN plan, including packaging approvals, customer notifications and replies. A deadline for another action is labelled separately. **On hold** keeps the assignment, original due date and history while suspending reminders. Initial Review and pending approvals stay in **Approvals**. If you reload a comment draft, reselect its file before sending.
- **Analytics** groups rows by status. **Settings** gives access to the advanced Command Center, monitors, learning and archive when enabled.

The greeting uses `ECN_DISPLAY_NAME` or the first and last name in `ECN_FOLLOWUP_EMAIL`. The browser remembers the last three ECNs opened for quick access.

## Weekly follow-ups

Open [Notifications](http://127.0.0.1:4310/?view=notifications) from the sidebar or the bell. **Sent** lists confirmed weekly, one-time and approval reminders with recipients and New York timestamps. Select one to see the original request, the message when its text can be verified, and the date update in `Comment/Updates` for weekly reminders. A missing date does not mean the message failed. Search by ECN, recipient or message, filter by type or period, and download the filtered list as CSV.

**Scheduled**, **Needs review** and **Paused** show open requests. Check the next send, pause a request, or match its original entry in `Comment/Updates`. [Review conversations](http://127.0.0.1:4310/followups) opens the detailed queue. Use **Weekly follow-ups** in the [Control Panel](http://127.0.0.1:4310/jarvis/control) for the whole schedule.

To authorize automatic replies for **existing and new** open requests, set `ECN_WEEKLY_FOLLOWUPS=true` in `.env` and restart JARVIS. The default is off. Set `JARVIS_ENABLED=true`, your Smartsheet account address in `ECN_FOLLOWUP_EMAIL` and a `SMARTSHEET_API_TOKEN` with permission to reply and edit `Comment/Updates`. For unattended AI review, set `OPENAI_API_KEY` and `ECN_FOLLOWUP_AI_AUTO=true`. Background reviews use the shared AI allowance. Weekly delivery has its own permission. Approval Monitoring reminders still require individual confirmation.

- Keep the agent running and monitoring active. On Mondays from 09:00 New York time, each sync checks your unanswered questions and assignments with explicit `@email` recipients. At least seven days must have passed since the latest request, edit or reminder. Dates entered by hand count. A missed Monday waits until the next Monday.
- For distinct assignments in the same comment, AI identifies the addressees and quotes the original requests. JARVIS verifies the addresses and replies. One weekly message mentions only the people due for a reminder. It uses task-specific questions where supported and a general question otherwise.
- In **Needs review**, use **Who still needs to reply?** to select the assignees and **Confirm recipients**. Leave out people who were only copied. You can reset this selection. Changes to the original request or a new reply trigger a fresh check.
- A specific commitment from an assignee protects the entire promised calendar day in New York. A promise for Monday moves the earliest possible reminder to the following Monday. Confirmed completion retires that assignment. Unclear replies or conflicting dates require review.
- When **Comment/Updates** uses different wording, verify the suggestion and explicitly link the original entry. Hints use recipients, dates, actions, item numbers, revisions and verified quotes from the AI analysis. Check name-only matches carefully. A suggestion alone cannot authorize delivery. A confirmed link applies on the next eligible check, survives added dates and stops working if the linked text changes.
- After verifying a new reply in the original thread, JARVIS adds only the date to the existing entry, for example `12/07/26 & 12/14/26 - @name@example.com Has the customer signed?`. If delivery or the date update is uncertain, check the discussion first. For a confirmed reply with a missing date, add that date to the existing entry. The agent keeps the receipt across restarts to prevent a duplicate.

## Update an existing installation

1. Stop the running agent with Ctrl+C in its terminal.
2. Extract the update into `agents/ecn-agent`, replacing the program files. Keep the existing `.env` and `data` directory on each laptop. No data migration is required for this update.
3. Use Node.js 24 or later. From `agents/ecn-agent`, run `npm.cmd ci` if dependencies are missing, then `npm.cmd start`.
4. Open the [dashboard](http://127.0.0.1:4310) and choose **EN** or **RU** in the header. Save unfinished edits before switching. The current page reloads and the server keeps running.

For a new installation, see the [setup guide](README_RU.md) and [knowledge base instructions](AI_RU.md) in Russian before enabling integrations.

## Routing and next steps

Open **Impact analysis** in the ECN plan to see the evidence for each affected area. An unknown area is left open for review. If **Clarifying questions** appear, answer those you can and click **Recalculate plan**. To clear an answer, choose the blank option and recalculate. The operations store keeps answers for this request. A scope change prompts a fresh review. Only the proposed plan and route change. People, approvals and the original row in Smartsheet stay as they were.

[ECN backtesting](http://127.0.0.1:4310/jarvis/backtest) runs with the Implementation archive scan. Filter by type, topic or action, then open a count to review individual ECNs. The replay applies today's published rules to reconstructed intake fields. Descriptions may have been edited since submission. It hides the evaluated ECN's assignments, discussions and results, and uses examples closed before its start date. Without a usable start date or date in the number it uses no examples. Department comparisons exclude unresolved routes. Requested, pending and completed actions count as documented. Review flags, explicit waivers and predictions without evidence are separate.

Open an ECN in the grid, Approvals, Command Center or Orchestrator. **ECN execution plan** starts at Initial Review and covers Pre-Approval, implementation, reviews and signatures, notifications and closure. Click **Next step** or an item under **Reviews and documents** to inspect the reasons, roles, sources and examples. A compound request can have several factors. Each action appears once. Internal completion notices, customer letters, signatures and delivery are separate steps.

Use **Mark complete**, **Exclude from plan** or **Restore automatic status** to adjust an individual step. Decisions and reasons are saved per ECN in the existing operations store. The plan shows the latest 100 decisions. New evidence can trigger a recheck. Decisions in this plan do not modify the implementation checklist, trigger messages, change approvals or close the ECN in Smartsheet. Verify all open steps and the final result before closing the ECN manually.

The [action matrix](http://127.0.0.1:4310/jarvis/action-matrix) compares actions across change factors. Open a factor, an action or an ECN number for examples, exceptions and a timeline. The report separates events with unknown dates and flags abbreviated timelines. Differences between groups are descriptive. [Archive findings](http://127.0.0.1:4310/jarvis/guidance) compares actions, topics and published DWKID-7206 rows.

Only unique closed ECNs with descriptions enter the sample. Complete routes require an approval from each assigned department. Each ECN counts once per action. A combined Purchasing/Planning flag stays separate. A blank field supplies no waiver. A “Likely” label requires at least six comparable examples with 80% documented activity, 70% completion and no explicit waivers or conflicts. Check applicability, site and exceptions before sending.

Run the archive scan under [Intelligent Learning 4.0](http://127.0.0.1:4310/jarvis/implementation) to refresh the evidence. MongoDB updates `kb_state.guidanceStudy` with the verified implementation snapshot. Opening a card or report does not write to Smartsheet or call a model. Evidence comes from sheet fields and conversations. Review attachment contents separately.

## ECN workflow and Purchasing and Planning requests

1. Open **Action plan** to see the current Smartsheet stage and next step. Expand a step to see prerequisites. Pre-Approval, packaging signatures, notification approval, dispatch and responses are tracked separately. Independent reviews can proceed in parallel.
2. **Intelligent Learning 6.0** compares each action separately. It starts with exact and local matches, then considers comparable sites and company history. Company totals include cases with an unknown site. The groups overlap. Outcomes, requests, waivers, conflicts and missing evidence have separate counts. Archive frequency alone can suggest a likely action. Routine Incoming Inspection removal after three accepted lots keeps Quality Pre-Approval separate from mandatory Purchasing Review.
   - **Overview** highlights up to two open questions. Select one, answer it and recalculate the plan. To clear a decision select **Unknown**. This updates the plan locally without calling OpenAI or posting to Smartsheet.
   - The next enabled analysis sends the relevant answers and per-action archive examples, including exceptions, alongside the ECN, supported files and published knowledge. For a firm AI recommendation JARVIS checks the quoted ECN fact and applicable instruction. File quotes are checked against the model's reading of the attachment. Review the original when in doubt. Earlier unsupported claims are marked for review. Opening a card does not re-run paid analysis.
3. After confirmed Pre-Approval, use **Overview** or **Action plan** → **Prepare request**. For likely or uncertain reviews, expand **Confirm whether a review is needed** and confirm the need separately. Holds, declines, incomplete sync and outstanding prerequisites block sending.
4. Check the address and edit the English comment. Keep a single `@email`, the ECN number and a direct Purchasing Review or Planning Review request. Select **Preview request** → **Confirm and send**. JARVIS rechecks the row, files, discussions and contact list before posting a new Smartsheet comment. Status, assignees and review flags stay unchanged.
5. A saved checklist assignment takes priority. Otherwise a suggestion requires at least two consistent individual reviews on the same site, type and topic and a match to the current department list. Shared Purchasing/Planning and Pre-Approval contacts are excluded. Restricted columns allow listed addresses only. The next Implementation archive scan adds hashed reviewer keys. Existing studies already support action comparisons.
6. Check the recipient and due date on the card or in **Implementation Monitor** after sync. This form allows one confirmed request per row, ECN number and department. When delivery is uncertain, inspect the discussion and use **Verify delivery** if a receipt exists. JARVIS does not retry automatically. With Conversation Intelligence enabled, a clear recipient response in the same thread can resolve the step. A promise to reply keeps it pending.

## Orchestrator 2.0

Open the [Orchestrator dashboard](http://127.0.0.1:4310/jarvis/orchestrator) from Command Center. When JARVIS is enabled, the default shadow mode evaluates numbered **Initial Review** rows from a fresh, complete snapshot. The existing numberer retains responsibility for assigning numbers.

1. Intake checks eligibility and the description. The analyst identifies the change and uses current cited review results when available.
2. Three workers concurrently inspect applicable procedures, archived examples and attachment coverage. Historical examples alone cannot establish a required department.
3. The router proposes Pre-Approval recipients. The reviewer rechecks deterministic sources or independently assesses a model draft, with up to two revisions. The orchestrator checks source freshness, contacts and unresolved issues before releasing the result to the dashboard.
4. **Route ready** indicates a checked proposal. **Needs review** indicates a human decision. Inspect the step evidence and history, review required files on the ECN and use **Run again**. Review recipients separately on the existing Approvals page. This workflow does not prefill the live form, dispatch requests, change statuses or send messages.
5. When an unchanged request moves to **Sent for Approvals**, JARVIS compares the ready prediction with actual assignments. Changed inputs invalidate prior results. The workflow retries temporary failures a limited number of times and resumes from saved steps. With MongoDB enabled, each row has a separate `meta` record in `ecn_operations` under `jarvisWorkflow/v1/<rowId>`. No migration is required.

Use [Control Panel](http://127.0.0.1:4310/jarvis/control) to choose automatic dry runs, manual runs or off. The environment default is `JARVIS_WORKFLOW_MODE=shadow`. Alternatives are `manual` and `disabled`. An explicit `disabled` locks the feature off.

Additional model requests are off by default. With a configured OpenAI key, **Orchestrator AI routing** can send ECN data and procedure excerpts to the model for ambiguous cases, subject to the shared JARVIS budget. In shadow mode this covers all eligible requests. Set `JARVIS_WORKFLOW_AI_ENABLED=false` to lock it off or `true` to enable it by default. File coverage uses metadata and existing citations unless AI routing and `JARVIS_WORKFLOW_FILES_ENABLED=true` are both enabled, allowing required supported files to be sent to the model. Other automations keep their existing settings.

## Conversation Intelligence Agent

Open [Conversation Intelligence](http://127.0.0.1:4310/jarvis/conversations) from Command Center. Filter by ECN, action or status to see the request, recipient, reply, timestamps, explanation and next step. Follow the links to the original ECN comments, checklist or an open implementation step.

- JARVIS checks synced discussions on active, numbered ECNs. It compares the topic, thread, recipient, timing and edits. Use one `@email` and one action per request for reliable matching. An explicit review dispatch without a recipient can sometimes use the manually assigned owner.
- If the recipient answers **Please review open purchase orders** with **No open orders. We are good to proceed.** in the same thread, the post-approval Purchasing Review step completes when there are no conflicts or other outstanding requests for that action. Its matching reminder drops out. Planning stays separate.
- The agent also recognizes Pricing, drawings, SAP updates, customer notifications, cost rolls and packaging specifications. It looks for confirmation of the specific work. Promises, blockers and ambiguous replies require review. Use the checklist to override the result.
- Analysis uses local English and Russian rules. It makes no model calls, sends no messages, does not close ECNs and does not write to Smartsheet or SAP. Existing Follow-up delivery settings still apply. The queue rechecks the request before sending. Stale snapshots hide suggestions in the conversations view.
- Enabled by default with JARVIS. Switch it off under **Control Panel → Conversation Intelligence** or set `JARVIS_CONVERSATION_INTELLIGENCE_ENABLED=false` in `.env` and restart. No migration or archive scan is needed.

## Intelligent Learning 4.0

Open [Intelligent Learning 4.0](http://127.0.0.1:4310/jarvis/implementation) from Command Center. A current ECN Archive study can be used immediately after upgrading.

- Start with **Strong candidates** or **Planning + Purchasing**. Check both topic and site. Site cohorts can overlap the global sample.
- Inspect the supporting discussions, Comment/Updates, field-only observations, descriptions and exceptions. A request alone cannot prove completion. Each ECN contributes one outcome per action. Cases without evidence remain in the denominator.
- High review priority requires at least 10 ECNs, a request or completion in at least 90% of the sample, completion in at least 70%, and supporting discussions or row notes in at least half of the positive cases. Waivers, conflicts and unclear outcomes prevent high priority. These thresholds only affect review order.
- Enter a reason and approve or reject one suggestion at a time. Optionally advance to the next candidate. A coordinator can revoke a suggestion. Changes to the evidence require another review. These decisions concern post-approval steps and leave Pre-Approval unchanged.

## Implementation Monitoring Agent

Open [Implementation Monitor](http://127.0.0.1:4310/jarvis/implementation-monitor) from Command Center, an active checklist or a Proactive Assistant alert. Filter the outstanding steps by due date, department or owner. Inspect the evidence, then mark the result in the checklist. Completed and waived steps leave the queue.

- **Waiting** requires dispatch evidence. JARVIS uses a discussion or dated row note. For undated dispatches the first observation is a lower bound. A combined Purchasing/Planning flag or conflicting evidence needs individual review.
- The first threshold in `JARVIS_APPROVAL_MONITOR_DAYS` sets the default due date (normally three business days). The start day is day zero. Items are due on the date shown. Later thresholds raise visibility. The calendar uses the approval monitor's time zone and holidays.
- **Edit owner and due date** saves an optional email and date in JARVIS. Clear either field to restore automatic detection. Pre-Approval contacts are never assigned by default. Changes to the underlying checklist invalidate an old edit form.
- Due requests with a clear owner and current data can provide an editable English reminder for copying. A recipient's reply in the same thread holds the reminder for review. Ambiguous replies do not complete tasks.
- The Control Panel switch is independent of Approval Monitoring. Implementation Monitor defaults to on with JARVIS. Set `JARVIS_IMPLEMENTATION_MONITOR_ENABLED=false` to disable it. Checklists and assignments remain stored. The monitor sends no messages and never changes Smartsheet or SAP.

## Required actions after approval

Open [Command Center](http://127.0.0.1:4310/jarvis?advanced=1) → **Required actions** or follow **Required actions ↗** on the ECN. With JARVIS enabled, each numbered row in `Approved` or `Approved - Awaiting Further Action` gets one checklist, including rows in the saved snapshot at startup. An existing checklist stays active during Customer Notification.

1. Each sync checks the description, review flags, Comment/Updates, discussions and replies. Expand **Evidence** to inspect the source. Archive suggestions require an approved rule. A shared Purchasing/Planning checkbox needs clarification.
2. Check whether SAP needs an update and add other steps as needed. Mark steps done or not required, reopen them or clear a manual decision. A new request for the same action prompts another check. A change to the scope of work resets decisions.
3. Verify implementation once the steps are resolved. If discussions or configured archive guidance are unavailable, wait for the data to recover. Close the ECN manually in Smartsheet. The task leaves the queue on sync. Cancellation, removal and return to approval also end the cycle.

Decisions and the latest 60 history entries for an active task use the existing operational store. In MongoDB these records are in `ecn_operations`, table `meta`, with keys starting with `jarvisChecklist/v1/`. Checklists use no model calls, send no messages and never modify Smartsheet or SAP.

## Implementation Intelligence

Open [Implementation Intelligence](http://127.0.0.1:4310/jarvis/implementation) from Command Center, Learning or an active ECN. It uses the published MongoDB knowledge base and requires JARVIS, Learning, Archive and access to the ECN Archive sheet and its discussions.

1. **Analyze archive and discussions** reads rows, threads and replies on demand. It checks pagination and the sheet version before saving. If a scan fails, the previous study remains available. The study uses closed ECNs with a number and description, excluding duplicate numbers. Comment totals cover the closed requests before deduplication.
2. Filter by topic, action and site. Review Planning, Purchasing, Pricing, customer notification, drawings, packaging specifications, Cost Roll and SAP. Expand a case to see its timeline, supporting excerpts and source link. Undated events remain undated.
3. Local English and Russian patterns check the description, both update columns, conversations and structured fields. Each ECN contributes once per action. A request and its completion count separately in the timeline. A joint Purchasing/Planning flag does not identify the reviewer. Notification approval alone cannot establish delivery. Missing evidence, explicit waivers and conflicts have separate states. Check the sources for each decision.
4. An actionable suggestion requires at least three distinct single-topic cases with supporting evidence in the selected scope. Mixed work, manual topics and the joint flag require individual review. Check frequency and exceptions. Approve, reject or revoke each suggestion with a reason. Changed evidence suspends previous decisions for review.
5. Select an **Active ECN** for assigned Pre-Approval departments, additional actions and links for closure checks. The ECN's own evidence and site decisions take priority. Approved suggestions prompt a manual check. The module sends no messages and makes no changes in Smartsheet or SAP.

Analysis runs without model calls. MongoDB retains case descriptions, action signals, short excerpts and source links. The `kb_state` pointers `implementationStudy` and `implementationReview` reference the study and decision log independently of procedures, precedents and Pre-Approval rules.

## Approval Simulator and Shadow Mode

In the [Approval Rules Center](http://127.0.0.1:4310/jarvis/rules), select a topic, open **Simulator**, choose departments and click **Test rule against archive**. You can also test a draft directly from the editor. The simulator uses the latest saved archive study. Publishing a rule requires separate confirmation.

- For a narrow rule, select eligible cases. Broaden the sample to single-topic requests or all verified ECNs in the current scope. The archive may lack the original conversations and attachments.
- Compare the proposed departments with actual Pre-Approvals by year. Inspect individual cases for missed and extra departments. A separate benchmark tests the most common route from earlier years on the latest archive year. A tie or missing sample leaves the benchmark unscored.

Open [Shadow Mode](http://127.0.0.1:4310/jarvis/shadow) from Command Center or Learning. With JARVIS Learning enabled, it records the first available forecast for each numbered ECN in Initial Review. Existing preparation settings and AI limits apply. Forecasts use the agent's operations store, under `meta` in `ecn_operations` when using MongoDB.

Only dispatches through the agent with verified Smartsheet status and approvers count. Monthly results use verification time in UTC. Changing the person within a department preserves a match. Updated ECNs before dispatch, preassigned contacts and decisions without a prior forecast are excluded. Past dispatches receive no retrospective predictions. Both tools leave Smartsheet unchanged and never send approvals.

## Intelligent Learning 3.0 · Approval Rules Center

Open [Approval Rules Center](http://127.0.0.1:4310/jarvis/rules) from Command Center or Learning. This feature uses the shared MongoDB knowledge store, a published knowledge base and the enabled JARVIS, Learning and Archive modules.

1. **Analyze archive** reads ECN Archive on demand. The agent checks the source version throughout the scan and keeps the previous snapshot if reading fails. Only closed ECNs with a number and description enter the study. Duplicate numbers, missing decisions and incomplete Pre-Approvals stay visible under **Examples** and are excluded from route counts. Later workflow stages do not count as Pre-Approvals.
2. Choose a topic. Local text patterns assign one primary topic per ECN. **Statistics** shows route variants, the leading route by ECN year, field coverage and differences in participation by site, customer, material family or item. Comparisons require at least five populated cases per side and a difference of 20 percentage points. The item filter accepts individual codes containing digits. **Approvers** resolves historical addresses only within the latest ECF directory for that department.
3. Check **Examples** and **Matrix**. Matrix rows are possible references. A difference can reflect which product type or procedure applies. Use the four filters to narrow the rule. Example search and pagination leave the rule scope unchanged.
4. **Review and approve** lets you edit departments, acknowledge matrix differences and record a reason. For new rules the editor preselects a route only when it occurs in a majority of the single requests. Saving a decision does not send anything to Smartsheet. The approval form still requires contact selection and confirmation. The existing CSD, Incoming Inspection and CGS decisions remain separate.
5. Open **Decisions** to revisit a scope, revise a rule or revoke it. More specific conditions take priority. Conflicting scopes and extra instructions require manual review. Pausing Learning or Archive disables suggestions from the center. Changed evidence brings affected decisions back for review on the next scan.

MongoDB stores the study and decision log as separate immutable assets referenced by `kb_state.ruleStudy` and `kb_state.routeReview`. The latter is created on the first decision. The study keeps hashed contact identifiers and source links. The official library, published archive precedents and individual ECN corrections retain their own versions.

## Intelligent Learning 2.0

With `JARVIS_ENABLED=true`, open [Learning](http://127.0.0.1:4310/jarvis/learning) from the sheet or Command Center. Learning is enabled by default. Use [Control Panel](http://127.0.0.1:4310/jarvis/control) to pause it or set `JARVIS_LEARNING_ENABLED=false` to disable it at startup.

1. Submit ECNs through the agent as usual. Learning uses the departments only after Smartsheet confirms the status and contacts. You can also save a correction and its reason for approvers, SAP instructions, customer notification, comment wording or closure. Choose **Only this ECN** for exceptions.
2. Check **Review** for suggestions. For example, “Create a CSD using the attached print” and “Prepare a customer specification drawing” can support one Engineering rule across different items. The local matcher recognizes five types of simple Change requests in English and Russian — creating or revising a CSD, changing packaging material, revising label artwork and updating a BOM. It needs at least two distinct ECNs, different items, a matching site and a consistent decision. If all approval routes already match their suggestions, there is no new routing proposal. Other requests retain exact matching by site, ECN type, item (or full description if missing) and corrected text. Notifications also match the customer.
3. Review the source ECNs, edit the guidance, then publish or reject it. Publishing requires two current examples. **Preselect departments** is a separate opt-in for matching approvals. A reviewed pattern can check department boxes on an eligible Initial Review form. It never fills in people from those examples. Existing contacts, reviewer findings, comments and personal corrections can prevent preselection. Check recipients and confirm each submission yourself.
4. Withdraw an example or revoke guidance at any time. Conflicts, changed evidence and changes to the official knowledge version suspend reuse. Ordinary status changes and archiving a reviewed example can preserve published guidance. The official handbook and the model remain unchanged. Guidance is available on matching ECNs, in tasks and [JARVIS Chat](http://127.0.0.1:4310/jarvis/chat).

**Department match** compares proposed and sent department sets for new, verified submissions with a recorded proposal. It excludes missing baselines and manual examples. Changing people within the same department leaves this rate unchanged. **Decision details** also shows manual corrections and which departments were added or removed. Excluding an example from learning does not undo a submission.

### Reviewed archive routes

In **Learning → Active**, coordinator decisions show the Pre-Approval departments, version and examples. MongoDB stores this guidance in a separate `kb_assets` document referenced by `kb_state.coordinatorRoutes`. The rules apply to the confirmed sheet and official knowledge version. A new official version requires review. Pausing Learning suspends the rules.

- For a Change that only removes the Incoming Inspection flag after acceptance of three distinct lots, recommend **Quality alone** for Pre-Approval. The published coordinator exception takes precedence over the general route in DWKID-7206 row 40. When the request only mentions completed inspections, JARVIS checks the AI's file findings for matching material, lot IDs and acceptance. An inspection log can confirm all three lots. Repeated IDs count once. Missing evidence, conflicts, defects and extra work require manual review. The same check applies to current saved analyses without another API call. Later stages and confirmation before sending remain separate.
- Recommend Quality for a routine flag or associated inspection text. Review defects, additional work and unclear conditions manually. The coordinator decision leaves DWKID-7206 row 40 unchanged.
- For a New ECN requesting a material number for a CGS order, recommend Marketing & Project Management, Engineering, Quality, Materials and Pricing.

These rules suggest departments only. Existing case corrections take priority. You can edit the route and choose each contact before confirming submission to Smartsheet.

## Proactive Assistant

Open [Assistant](http://127.0.0.1:4310/jarvis/proactive) from the sheet or Command Center. The banner links to the highest-priority active alert. The inbox uses the latest synchronized ECNs, discussions, file metadata and tasks. It highlights delayed or declined approvals, status mismatches, questions addressed to you, follow-ups, missing attachments, intake, overdue tasks and possible closure checks. Personal conversation alerts use `ECN_FOLLOWUP_EMAIL`.

- Review the evidence and open the relevant row, task or approval. Snooze an alert for 4, 24 or 72 hours, dismiss it until the evidence changes, or restore it.
- If someone requested a document and a file appeared later, check the file yourself. Its timing does not prove it resolves the request. A contextual reminder can be reviewed when Approval Monitoring permits it. The agent checks the recipient, discussion and relevant attachment metadata again before posting. Each Approval Monitoring reminder requires individual confirmation.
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

Open [JARVIS Chat](http://127.0.0.1:4310/jarvis/chat) from the grid or Command Center. Open it from a row or task to ask about that ECN. Try “Which approvals are overdue in Engineering?”, “What about Quality?” and “Prepare reminders.” Review and confirm each eligible draft in Approval Monitoring before sending. Chat cannot update Smartsheet.

The agent uses the latest saved sheet snapshot and previously analyzed archive cases. Check the snapshot time and source links. Item history uses the creation date on the current sheet and completion date in the archive. Attachment search lists files without reading their contents. Closure suggestions still require checking implementation, SAP work and customer notification.

With **Allow AI** enabled, open questions can send the question, relevant ECN and knowledge excerpts and a preceding AI exchange to the configured OpenAI endpoint. These manual requests may incur costs. The server checks source IDs and verbatim quotes, which cannot verify interpretation. When verification fails, the agent shows local excerpts. Disable AI in the composer or set `JARVIS_CHAT_AI_ENABLED=false` for local search only. Chat is on by default when `JARVIS_ENABLED=true`. Set `JARVIS_CHAT_ENABLED=false` to disable chat.

Conversation history shares the operations store. Both laptops see the same conversations and deletions with shared MongoDB. Use Refresh to load changes from another laptop. History keeps up to 30 conversations, the last 40 exchanges per conversation and 4 MiB overall. No migration is needed for this update.

## Tests

Run `npm.cmd test` from the agent directory. The language tests cover the dashboard, shared preference, AI output, notifications and approval confirmations with test data.
