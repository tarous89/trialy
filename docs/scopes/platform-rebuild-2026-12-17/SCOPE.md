# TrialAgents Platform rebuild — product scope

Status: scope of 17 December 2026, with the owner's answers of 18 December 2026 worked in. Nothing described here has been built. The fourteen questions of section 15 and the eight questions that followed the external review of 18 December 2026 (section 15.1) are answered, and the answers are recorded in [DECISIONS.md](DECISIONS.md). Later decisions of the same day, on sending and on plans, are worked in (section 15.2). A second external review, made on the merged scope, is worked in as well (section 15.3), with the owner's answers to it (D32 to D34). No question is open.
Companion documents: [TECHNICAL_SCOPE.md](TECHNICAL_SCOPE.md) (the build specification) and appendices A to D (inventories of what exists today).

This document says what the rebuilt product is, what stays, what goes and what the owner still has to decide. It avoids implementation detail; the technical scope carries that.

## 1. Summary

The Platform is rebuilt from an empty repository layout and hosted inside the Intel web service, next to Pipeline, Outsource, CTIS, Feasibility and Fundraise. It keeps today's screens and loses automations. The new build starts with empty workspaces: no data, apps or accounts are moved from the current service.

The rebuild exists to fix three measured problems of the current service, which follow from its foundations and cannot be patched away:

| Problem today | Evidence | What replaces it |
|---|---|---|
| Every record of every table sits in one generic table as a JSON document. Filtering, sorting and search read the whole table; tables with calculated or looked-up columns stop working above 1,000 rows. | `migrations/001_core.sql:13-21`, `src/domain/data-service.ts:74-88` | Each table a team creates becomes a real database table with typed columns and indexes. |
| Access is worked out again on every request, and re-checked every 30 seconds. Opening one app took 596 database queries before tuning and 58 after; the only production sample is a median of 849 ms with 134 to 146 queries. | `docs/PERFORMANCE_MEASUREMENT.md`, Appendix C §D.5 | Access is worked out once per session and reused until something changes it (section 5.3). |
| App code runs on the server in an interpreter, two runs at a time per process. A full web browser is started on the server to check an app's design while the workspace is locked. | Appendix C §A.5, `src/workspace/service.ts:628-666` | App code runs in the user's browser. The server only stores apps and answers data requests. |

## 2. Priorities

Set by the owner, in this order. Where two goals conflict, the earlier one wins.

1. Performance.
2. Flexibility in hosting any code an assistant generates.
3. Access control and audit.

## 3. Decisions already taken

| # | Decision | Source |
|---|---|---|
| 1 | Rebuild from scratch; host in the Intel web service like the other apps. If the shared service needs more memory, it is raised for all apps. | Owner, 16–17 Dec 2026 |
| 2 | The user interface stays exactly as it is. Automations are removed. | Owner |
| 3 | Connectors stay, and ChatGPT may use them (today no assistant can run a connector call). | Owner |
| 4 | External exchange, email and sign-in are part of the first release. | Owner |
| 5 | Research, summary and update functions are removed from every app. A person who wants a schedule sets it up in their own assistant. | Owner |
| 6 | Apps may call outside services through connectors (for example OpenAI) and may send email through TrialAgents or through the customer's own Resend account. | Owner |
| 7 | External recipients may create a TrialAgents account to reach what was shared with them. | Owner |
| 8 | Files stay in PostgreSQL for now. | Owner |
| 9 | Older apps are dropped. The new build starts empty; the current catalog apps are carried over in their newest form. | Owner |
| 10 | The scope lives in this repository and may be built by a different agent. | Owner |
| 11 | ChatGPT and Claude connect through `mcp.trialagents.com/platform/...`; both plugins are republished. | Owner, 18 Dec 2026 |
| 12 | The shared TrialAgents account is not changed: no email verification and no two-step sign-in for now. | Owner, 18 Dec 2026 |
| 13 | Per-app assistant commands, the code lab and app functions are removed. | Owner, 18 Dec 2026 |
| 14 | No text recognition on the server. An assistant that meets a scanned file is told to recognise the text itself and store it. | Owner, 18 Dec 2026 |
| 15 | External accounts use the website only in the first release. | Owner, 18 Dec 2026 |
| 16 | All 16 catalog apps launch in their newest form, including the eight Radars without scheduled scans. | Owner, 18 Dec 2026 |
| 17 | Calculated columns are supported. Nothing existing has to stay compatible. | Owner, 18 Dec 2026 |
| 18 | The rebuild is developed on `main`. The current service is not public and may stop working meanwhile. | Owner, 18 Dec 2026 |
| 19 | Billing uses the shared Stripe set-up. The plans are those of decision 32. | Owner, 18 Dec 2026 |
| 20 | Retention is 90 days for everything: restores of archived items and logs of a deleted workspace. | Owner, 18 Dec 2026 |
| 21 | Only the access model of 19 November 2026 is built. | Owner, 18 Dec 2026 |
| 22 | A document shared with an outside recipient stays readable until the share ends. | Owner, 18 Dec 2026 |
| 23 | A short phase 0 proves the central technical assumptions before the build. There is no staging copy; a single database round trip per request is the aim, and more are accepted only after the ways to reach one were tried. | Owner, 18 Dec 2026 (D18) |
| 24 | Each workspace gets its own database role from launch. | Owner, 18 Dec 2026 (D19) |
| 25 | Sending to people outside: a person's click on Send is the approval, with no further confirmation; an assistant's send needs no click either. Completed by decision 31. | Owner, 18 Dec 2026 (D20) |
| 26 | A merge is reverted in full only while nothing was edited after it; later, restore brings the archived items back and leaves current data alone. | Owner, 18 Dec 2026 (D21) |
| 27 | An app owner approves only new tables and columns for the app's own tables; every other schema change needs an organization owner. | Owner, 18 Dec 2026 (D22) |
| 28 | A member can edit a shared table unless an owner restricts it. | Owner, 18 Dec 2026 (D23) |
| 29 | Standard web apps can use React, a chart library, an icon set and date utilities, at fixed versions. | Owner, 18 Dec 2026 (D24) |
| 30 | Duplicate detection starts with exact matches after normalisation; near-identical names come later. | Owner, 18 Dec 2026 (D25) |
| 31 | An assistant's send is trusted as the person's request. The restrictions on sending are lifted: no per-person right, no recipient rule, no limits per workspace or per recipient. Sending is limited by plan only. | Owner, 18 Dec 2026 (D26) |
| 32 | Four plans: Free, Startup at $195 a month, Business at $495 a month, Enterprise at a custom price, with limits on emails to people outside per day, apps and team members (section 7.1). | Owner, 18 Dec 2026 (D27) |
| 33 | The email limit applies only to emails sent from the TrialAgents domain. Emails through the customer's own Resend account are not counted. | Owner, 18 Dec 2026 (D28) |
| 34 | Plans also limit file storage: 1 GB on Free, 10 GB on Startup, 100 GB on Business. | Owner, 18 Dec 2026 (D29) |
| 35 | The ChatGPT and Claude plugins offer no upgrade. A limit message there links to account settings on the website. | Owner, 18 Dec 2026 (D30) |
| 36 | The per-person switch "Send to people outside the workspace" is removed from the Access page. | Owner, 18 Dec 2026 (D31) |
| 37 | A document follows the records it is attached to; one attached to nothing is open to every member; assistants read only documents marked readable by assistants. The old per-document and per-folder lists of people are not rebuilt. | Owner, 18 Dec 2026 (D32) |
| 38 | An email sent by an app is shown by the platform with a Cancel button for 10 seconds. One click sends; no confirmation is added. | Owner, 18 Dec 2026 (D33) |
| 39 | An unpublished app version may read data and call read-only connector operations. It cannot save, send email or change anything outside. | Owner, 18 Dec 2026 (D34) |

## 4. What stays the same

The React components, style sheets and wording of the website and of the ChatGPT and Claude panels are reused. This is possible because every screen talks to the server through one injected function, `call(name, arguments)`; what sits behind that function is replaced (Appendix A). The interface uses 167 server operations today: 119 are kept and 48 exist only for automations.

The interface source may be edited only in the ways listed in the technical scope, section 14.2: the connection to the server, removal of automation elements, removal of the old "legacy" mode, sign-in links, the one new screen, a few required texts, and the plan cards of the Subscription page. Every such edit is logged in a file the owner can review.

Kept screens: Home, Apps, the app view, Templates and installation, Create, Database (tables, columns, links, import, record history), Access, Logs, Connectors, Review (pending changes and the approval footer), Documents, project and app settings, sharing, the external exchange screens (rooms, updates, collection links) and the recipient pages.

The proof that the interface is unchanged is the existing set of browser tests and screenshot comparisons (48 test files, 61 screenshot files), run against the new build for every kept screen.

### 4.1 Changes a user will notice

These cannot be avoided under the decisions above.

1. The Automations page, its sidebar entry, the automation rows in the install dialog, the "Automations" filter in Logs and on Home, the "Include automations" checkbox when duplicating an app, and the two "background research" cards on the Connectors page are gone. Appendix A section 4b lists about 60 places in kept screens where an automation element is removed. The rule is to remove the element, not to leave it empty.
2. Sign-in, sign-up, password reset and the consent page shown when connecting ChatGPT or Claude become the shared TrialAgents pages used by the other apps. One account then works across all TrialAgents apps.
3. Two-step sign-in is no longer offered; its settings screen is removed.
4. One new screen is added: "Shared with me", a list for external recipients who signed in (section 8).
5. The ChatGPT and Claude plugins are republished with new connection addresses under `mcp.trialagents.com/platform/`. Existing connections have to be made again.
6. Catalog apps lose their research, summary, digest and alert features (section 10).
7. The code lab (a screen titled "Automations" for functions, runs and schedules) and the "Run" button for functions in the app editor are removed with automations.
8. The Access page no longer lists rows for single columns, tracker tabs or automations, because the rules behind them are not rebuilt.
9. The older "legacy" tabs, reachable only with a special address, are not carried over.
10. Temporary trackers for people who are not signed in (inside ChatGPT and Claude) are not carried over.
11. The Access page no longer shows the switch "Send to people outside the workspace". Every member may send; the plan limits how much (decisions 31 and 36).
12. The Subscription page shows the four plans of section 7.1 and today's use against their limits, in place of the single Team plan at €490 a month (decision 32).
13. When a plan limit is reached, a message says which limit. On the website it adds that an organization owner can upgrade. Inside ChatGPT and Claude it offers no upgrade and shows no price; it links to account settings on the website (decision 35).

## 5. The four functions

### 5.1 Host every app an assistant generates, in one workspace

What the team gets: an assistant writes an app, a person approves it, and it appears in the workspace next to the others, on the website and inside ChatGPT and Claude.

How it is met:

- An app is a set of files plus a short declaration of what it needs: which tables and columns it reads or writes, which connectors it calls, whether it sends email or uses external exchange.
- Two kinds of app code are accepted:
  - **Standard web code** (new): ordinary HTML, CSS and JavaScript, or TypeScript and JSX components with React and a fixed set of libraries (charts, icons, dates). This is what ChatGPT and Claude write by default, so far less platform-specific instruction is needed.
  - **Today's app format**: the 16 catalog apps and any app written against the current format keep working, in the browser instead of on the server.
- The simple tracker, form and chart apps that are configuration only (no code) keep working as today.
- Each saved version is kept unchanged as read-only history. An older version comes back only as a new reviewed revision made from its files (decision A12 of 19 November 2026).
- App code runs in a locked frame in the browser. It has no network access. Everything it does with data, connectors, email or documents goes through the platform, which checks the declaration and the person's rights.

Limit: an app cannot run its own code on the TrialAgents servers. Work that must happen on a server is done by calling a connector. This keeps the shared service fast and safe; running customer code on a server is a later, separate decision.

Proof: an assistant, given only the short guide, builds and publishes a working app in three tool calls or fewer; the 16 catalog apps pass their existing tests on the new runtime.

### 5.2 Link every app to one database

What the team gets: all apps in a workspace read and write the same tables. A contract added in one app is the contract another app shows.

How it is met:

- Each workspace has its own set of real database tables. A table a team creates, or an app brings, becomes a table with typed columns: text, number, date, yes/no, choice, link to another table, document.
- Apps are bound to tables and columns, not to copies. Two apps bound to the same table always see the same rows.
- When an app is installed, each table it needs is either connected to an existing table of the same shape or created. The installer proposes connections first, so installing a second app does not silently create a second "Organizations" table.
- Filtering, sorting, search, totals and looked-up columns are done by the database with indexes, so a table with 100,000 rows behaves like one with 100.
- Calculated columns are supported and are worked out by the database itself, so they are always current and can be sorted, filtered and totalled like any other column. The field editor stays as it is; the JavaScript it accepts for a calculation is limited to expressions the database can evaluate (arithmetic, comparisons, conditions, text and date functions), and anything else is refused with a clear message.

Proof: load test with 100,000 rows per table inside the time targets of section 11; two apps bound to one table show each other's change without a reload of the data layer.

### 5.3 Enforce access and keep an audit trail, with minimal delay

What the team gets: the same rules as today's decided model (Appendix C §D.6): organization owner, member, app owner, editor and viewer; a team default per app; access per table, where an app's own tables follow the role on the app; two dials for each assistant (Data and Apps: edit, view only, blocked). The switch for sending to people outside the workspace is gone: every member may send, and the plan limits how much (section 7.1).

How it is met:

- When a person starts a session, their effective rights are worked out once and kept in memory.
- The workspace carries a counter that goes up whenever anything that affects access changes: a role, a team default, a table permission, an assistant dial, a member removed. Each request carries the counter value its rights were computed for; the database refuses the request if the value is stale, and the rights are recomputed once.
- The result: an unchanged session never recomputes access, yet a removed member loses access on their very next request. This is stricter than "check once per day" and costs nothing extra per request.
- Per-column permissions, the workspace-level roles (editor, viewer, inspector) and the per-app allow lists of the old model are not rebuilt; the decisions of 19 November 2026 already retired them.
- Every change to data is recorded by the database itself, in the same transaction as the change: who, through what (person, ChatGPT, Claude, external recipient, system), through which app, which fields, old and new values. Application code cannot skip it. Changes to tables, access, connectors, apps and exchange are recorded the same way.
- The log cannot be edited. Record history and undo read from it.
- Reads are not logged row by row. Connector calls, emails, document downloads by external recipients and sign-ins are.
- Documents follow the data they are attached to: a person who cannot read a table cannot read the documents attached to its records, also not through search. A document attached to nothing is open to every member. Assistants read only documents marked as readable by assistants. Today's per-document and per-folder lists of people are not rebuilt. This rule is new (decision 37).
- Two outside recipients in the same workspace, for example two vendors answering one request, are kept apart by the database itself, as today.
- Record values are kept out of the database's own log, and a permanent test checks it.

Approvals: today an approval counts as "a person clicked" because a particular tool was called. In the rebuild, a click produces a one-time approval code tied to that person, that workspace and that exact change, issued where the assistant cannot read it. Changes to access and connector credentials can only be approved on the website. A send to people outside is approved by the person's click on Send, with no further confirmation; an assistant's send is taken as the person's request and needs no click (decisions 25 and 31). A residual limit is stated openly in the technical scope: inside ChatGPT and Claude the platform relies on the host to keep panel-only messages away from the model.

Proof: a removed member's next request fails; no data change exists without a log entry (checked by a test that compares tables against the log); the time targets in section 11 hold with access checks on.

### 5.4 Keep the database schema clear, and let a person or an assistant clean and merge it

What the team gets: one place that shows every table, its columns, which apps use it and how full it is; and safe operations to tidy it.

How it is met:

- **Describe**: tables, columns, links, the apps bound to each, row counts, how many rows have a value in each column, and pairs of tables or columns that look alike.
- **Find duplicates**: rows in a table that are the same thing by key, or by name once case, spaces and punctuation are ignored. Near-identical names come in a later release.
- **Change**: rename a table or column; change a column's type; archive and restore; merge two columns; merge two tables; merge duplicate rows.
- Every change follows the same path: the platform prepares a plan and an impact report (rows affected, apps affected, values that would not convert), a person approves, the change is applied in one step that either completes or leaves nothing behind, and it is logged.
- Apps stay connected: an app refers to tables and columns by permanent identifiers, so a rename never breaks an app, and a merge re-points the apps of the absorbed table to the surviving one.
- Nothing is destroyed at once: the absorbed table or column is archived and can be restored for 90 days. A merge can be reverted in full while nobody has edited the affected rows since. After an edit, restore brings the archived table, column or rows back as they were and leaves the current data and the apps' connections alone, with a report.
- Who approves: an organization owner, for any change. An app owner may approve only new tables and new columns for the app's own tables.
- An assistant may prepare any of these plans; a person approves.

Proof: merge two tables that three apps use and all three still open with the merged rows; restore reverts it while nothing was edited.

## 6. Connectors

Kept as today: the connector to any HTTPS service, encrypted credentials, the protections against calling internal addresses, permissions per operation, rate limits and the activity list. Credentials are entered, and new connectors approved, on the website only.

Changed:

1. ChatGPT and Claude can run a permitted operation directly. Today they can only prepare a request for a person to confirm.
2. Apps can call a permitted operation directly from their code.
3. No new setting is needed. Each operation is already marked by the owner as reading or changing something outside. Reading operations run directly. Changing operations run directly when a person triggers them by a click in an app, and need a person's confirmation when an assistant asks for them.
4. The response size limit rises from 64 KB to about 1 MB and calls may run up to two minutes, so that services such as OpenAI are usable.

## 7. Email

Two ways to send, both available to apps and to assistants:

1. **Through TrialAgents**: the shared sender, to any address. The message shows "<organization> via TrialAgents" and replies go to the person who sent it.
2. **Through the customer's own Resend account**: the customer connects their Resend key and sending domain. Messages go from their address to any recipient, under their own account and reputation. They are not counted towards the plan limit (decision 33).

External exchange messages (invitations, reminders, verification codes) keep using the TrialAgents sender.

Who may send: every member of the organization, and an assistant acting for a member. A person's click on Send is the approval. When an app sends an email, the platform shows a notice of its own with the recipients and a Cancel button for 10 seconds, so that a send caused by a click meant for something else is seen and can be stopped; no confirmation is added (decision 38). An assistant's send is taken as the person's request and needs no click (decisions 25 and 31). There is no per-person right to send, no rule about who may receive, and no limit per workspace or per recipient. Addresses that bounced, complained or unsubscribed are still skipped. Every send is logged.

### 7.1 Plans and limits

The amount of sending from the TrialAgents domain is limited by the organization's plan, to avoid spam. The same plans limit apps, team members and file storage (decisions 32 to 34).

| Plan | Price | Emails to people outside, per day | Apps | Team members | File storage |
|---|---|---|---|---|---|
| Free | none | 10 | 5 | 3 | 1 GB |
| Startup | $195 a month | 50 | 20 | 10 | 10 GB |
| Business | $495 a month | 200 | 100 | 99 | 100 GB |
| Enterprise | custom | agreed per customer | agreed per customer | agreed per customer | agreed per customer |

- **Emails to people outside** are counted per recipient, for the whole organization, per calendar day (UTC). Only emails sent from the TrialAgents domain count: emails from apps and assistants through the TrialAgents sender, exchange invitations, reminders, updates and digests, and invitations to a shared app. Emails through the customer's own Resend account, emails to members and one-time codes do not count.
- **Apps** are counted over all workspaces of the organization; archived apps do not count.
- **Team members** include the owners. Outside recipients and guests of a shared app do not count.
- **File storage** is the size of all stored files of the organization: documents and their versions, files received from outside recipients, and app files. Archived files count until they are removed after 90 days. Table data does not count.
- At a limit the action is refused with a message that names the limit. On the website it points to the Subscription page. Inside ChatGPT and Claude nothing offers an upgrade or shows a price: the message links to account settings on the website (decision 35). Automatic reminders wait for the next day.
- Nothing is removed when an organization is above a limit after moving to a lower plan. New apps, members, sends and uploads are refused until it is under the limit again.
- Apart from these four limits every function is available on every plan.
- Startup and Business are bought on the Subscription page of the website through Stripe, and nowhere else. Enterprise is set up by TrialAgents.

## 8. External exchange and external accounts

External exchange is carried over whole: data rooms, document requests, updates to outside recipients, questions and answers, collection links, access levels, expiry and revocation, the daily room digest for recipients, and delivery tracking. Appendix B lists every part.

New in this scope: a recipient may create a TrialAgents account.

- Without an account everything works as today: the emailed link plus a one-time code.
- With an account: the first time, the recipient enters the usual emailed code once while signed in; from then on signing in replaces the code for everything sent to that address. Accounts are not otherwise verified, so this one code is what proves the address. A "Shared with me" list shows every room and request shared with that address across organizations.
- An external account is never a member of the workspace. It sees only what was shared, at the level set by the sender, and it loses access when the share expires or is revoked.
- In the first release external accounts use the website only, not ChatGPT or Claude.

Sharing a single app stays as today: by email (the recipient signs in with that address and gets a role on that one app) or by a public read-only link. Such a recipient appears in "Shared with me" as well. Collection links (outside forms and live views) also stay.

## 9. Assistants (ChatGPT and Claude)

- Under 20 tools visible to the assistant instead of about 200, and one short guide instead of about 95 KB of mandatory reading. The tool list shrinks from 516 KB to a target under 30 KB.
- What an assistant can do: open the workspace or an app; read the schema; query and save records; propose schema changes; read, write and preview app files; propose installing a template; call connectors; read documents; read exchange status and prepare an email; read logs; read access and propose a change.
- What an assistant cannot do: approve its own proposals, enter credentials or change access. It can send to people outside when the person asks for it, with no further click, within the plan limit; the assistant's Data dial must be on edit.
- The panel shown inside ChatGPT and Claude is the same interface as the website.
- Removed: the per-app "commands" (27 to 50 per catalog app) through which assistants operated an app. Assistants read and write the app's tables directly, under the same rights.
- Scanned documents: the platform does not recognise text in images. When an assistant asks for the text of a scanned file, the answer tells it to read the file itself, recognise the text and store it with the document. Text stored this way is marked as recognised by that assistant.

## 10. Catalog apps at launch

Sixteen apps are switched on today and are carried over: Runway, Contracts, CRO Selection, Data Room, the eight Radars (Deal, Funding, Literature, Market, Patent, Pipeline, Regulatory, Trial), Fundraise, Investor Updates, Partnerships and Programs.

- All sixteen are carried in their newest form. That form is a draft in the current service; the owner approved all sixteen for launch on 18 December 2026.
- Fourteen of the sixteen declare research, summary, digest or alert features (35 recommended automations and 32 functions in total). These are removed. Appendix C §B.2 lists them per app.
- The eight Radars stay. They are built around scheduled scans and alerts; without them a Radar is a table that a person, or their own assistant, fills in. Their catalog descriptions are reworded so that they no longer promise digests.
- The sixteen apps that are switched off today are not carried over.

## 11. Performance targets

Targets to be confirmed by measurement in phases 0 and 1; the build is not accepted without the measurements. The single round trip was measured on 18 December 2026 with the database client the Intel service uses, in a form that also keeps record values out of the database log. Phase 0 compares it with two simpler forms on the full workload and builds the fastest one that passes the log test.

| Action | Target | Today (where known) |
|---|---|---|
| Open Apps home | 2 database round trips or fewer | — |
| Open an app (code already cached by the browser) | 1 round trip for first-screen data | 58 queries after tuning |
| Read a page of a 100,000-row table, filtered and sorted | 1 round trip, under 50 ms in the database | whole-table scan |
| Save a record | 1 round trip | several statements plus a workspace lock |
| Access check on an unchanged session | no additional query | several queries per request |
| Tool list sent to an assistant | under 30 KB | 516 KB |
| Server memory | inside the shared service's existing limits, verified by its memory test | separate service |

"Round trip" means one exchange between the web server and the database. Session lookup adds at most one more when it is not already cached.

## 12. Removed

Automations in every form (pages, schedules, recipes, runners, monitors, functions, helpers, app notifications); the server-side app interpreter; the server-side design check with a full browser; the Platform's own sign-in, two-step sign-in and OAuth server; the separate worker service; temporary trackers for people who are not signed in; the code lab; the older tool names and the older app format; text recognition on the server for scanned documents (assistants do it, section 9); moving any existing workspace.

## 13. Delivery phases

Each phase ends with something that can be shown and measured. External exchange, email and sign-in are all inside the first release; the release is the end of phase 7. Phase 0 is short and builds nothing of the product.

| Phase | Content | Ends when |
|---|---|---|
| 0. Architecture validation | Tests only: the single round trip compared with two simpler forms, no record values in the database log, the database's logging settings at the provider, locks during a schema change, the database role per workspace, standard web apps contained in three browsers and inside ChatGPT and Claude, memory | Each assumption is recorded as proven or replaced by its stated fallback; anything else comes back to the owner |
| 1. Data core | Workspace tables, queries, saves, access snapshot, audit | Load test meets section 11 |
| 2. Shell and sign-in | Hosting in Intel, shared account, Home, Apps, Database, Access, Logs on the new server | Existing browser tests pass for these screens |
| 3. App hosting | Both app kinds, the tracker apps, catalog apps without automations | 16 catalog apps open and save |
| 4. Connectors, email, worker | Direct calls, both email senders, background delivery | An app calls OpenAI through a connector and sends an email |
| 5. External exchange | Rooms, requests, updates, recipient pages, external accounts, "Shared with me" | Existing exchange tests pass; an external account opens a room |
| 6. Assistants | Tools, panel, plugins for ChatGPT and Claude | An assistant builds and publishes an app; ChatGPT runs a connector call |
| 7. Schema tools | Describe, find duplicates, merge and the other changes | The proof in section 5.4 |

No timeline is given: it depends on who builds it and is for the owner to set after review.

## 14. Risks

1. **"Exactly as is" hides a large surface.** The interface uses about 167 server operations. Each kept one must behave the same. Appendix A is the checklist; the existing tests are the proof. This is the largest part of the work.
2. **Standard web code in the browser is contained by the browser, not by an interpreter.** The frame has no network access and a test app tries every known escape in three browsers, but the protection is of a different kind from today's. The technical scope states the residual risk.
3. **Shared service limits.** The Intel service has 512 MB of memory and five database connections for all apps. The design avoids long-held connections and bounds its caches; the service's memory test is the gate. The owner has agreed to raise limits for all apps if needed.
4. **External exchange is large** (about 286 KB of code, 25 tables) and is ported, not redesigned. Seven known defects, listed in the technical scope section 16.3, are fixed during the port.
5. **Radars without scans** are tables to fill in. They ship by owner decision; their descriptions must not promise more.
6. **No two-step sign-in and no verified email**, by owner decision, for now. An email address therefore grants access only together with the emailed code or the emailed link, and changes to access and connector credentials can only be approved on the website.
7. **One database for all TrialAgents apps.** A heavy Platform query can slow the other apps. Statement timeouts and the connection budget limit this; a separate database for the Platform is the fallback.
8. **Sending is limited by plan only.** An assistant's send counts as the person's request, and the shared TrialAgents sender reaches any address (owner decisions D26 and D27). The plan limit bounds the volume, from 10 emails a day for a free organization, and every send is logged. The shared sending domain carries the reputation of all organizations, so bounce and complaint rates need watching after launch.
9. **A large schema change pauses its workspace** while it is applied. Other workspaces and apps are not affected.
10. **Storage sold against one shared database.** A Business organization may store 100 GB of files, and files stay in the PostgreSQL database shared with the other TrialAgents apps (decision 8). The database's disk has to be checked against this before launch; moving files to separate storage is the prepared fallback.
11. **An app can act on a click meant for something else.** The browser tells the platform that the person clicked, not what for. Every outward action of an app is therefore shown by the platform itself, an email can be cancelled for 10 seconds, and unpublished app versions cannot send, save or change anything outside; they may only read, including read-only connector calls.
12. **The database's own log.** Record values no longer reach it in normal operation. One case is left that every way of using this database shares: when a save breaks a uniqueness rule, the database writes the offending value into its log. The provider's logging settings are checked in phase 0.

## 15. Questions and the owner's answers

All fourteen questions were answered on 18 December 2026; answers 2 and 9 were revised and completed later the same day. None is open.

| # | Question | Answer | Where it lands |
|---|---|---|---|
| 1 | Connection addresses for ChatGPT and Claude | Move to `mcp.trialagents.com/platform/...`; republish both plugins | Technical scope 19.1 |
| 2 | Two-step sign-in and verified email in the shared account | Neither for now; the shared account is not changed | 5.2, 17.1 |
| 3 | Drop per-app assistant commands | Yes | 12.4 |
| 4 | Text recognition for scanned documents | Not on the server. Assistants do it: the error message tells the assistant to recognise the text and store it with the file | 6.6, 19.2 |
| 5 | External accounts in ChatGPT and Claude | Website only in the first release | 17.1 |
| 6 | Which catalog apps launch in their newest form | All 16 | 18 |
| 7 | Do the eight Radars stay without scheduled scans | Yes | 18 |
| 8 | Calculated columns | Must be supported; nothing existing needs to stay compatible. Design chosen on that basis: the database evaluates them, from a defined subset of JavaScript entered in the unchanged field editor | 6.5 |
| 9 | Where the rebuild is developed | `main`; the current service is not public and may stop working | 3.1 |
| 10 | Billing | Shared Stripe set-up. "The page keeps its appearance" was replaced on 18 December by the plans of section 7.1 (D27) | 7.1 |
| 11 | Retention | 90 days for everything | 10.1, 11.3, 22 |
| 12 | Build only the access model of 19 November 2026 | Yes | 9.1 |
| 13 | Remove the code lab and app functions | Yes | 23 |
| 14 | Shared documents stay readable by the recipient until the share ends | Yes; say so in the sharing review | 16.3 |

The design chosen for question 8 (calculated columns evaluated by the database, from a defined subset of JavaScript) was confirmed by the owner on 18 December 2026 (DECISIONS.md, D17).

### 15.1 Questions after the external review

An outside review of this scope on 18 December 2026 returned 27 findings. Nineteen were settled from the scope and earlier decisions; eight went to the owner. The technical scope, section 27, lists all of them.

| # | Question | Answer | Where it lands |
|---|---|---|---|
| 15 | Add a phase 0 that proves the central assumptions first | Yes. No staging copy. More than one round trip is acceptable only after trying to reach one | Technical scope 7.1, 20, 21 |
| 16 | A database role per workspace from launch | Yes | 9.5 |
| 17 | One rule for sends to people outside | A person's Send click with no further confirmation, or an assistant, with no further click. Completed by D26: the assistant's send is trusted as the person's request | 13.2, 15.3 |
| 18 | What restoring a merge promises after later edits | Full revert only while nothing was edited; afterwards the archived items come back and current data stays | 11.3 |
| 19 | Which schema changes an app owner may approve | New tables and columns of the app's own tables only | 11.3 |
| 20 | Access to a table with no rule | Edit | 9.1 |
| 21 | Libraries for standard web apps | React, a chart library, an icon set, date utilities, at fixed versions | 12.3 |
| 22 | Fuzzy duplicate detection | Later release; exact matching after normalisation first | 11.1 |

### 15.2 Decisions after the review answers

Given by the owner on 18 December 2026, after reading how answer 17 had been recorded.

| # | Subject | Decision | Where it lands |
|---|---|---|---|
| 23 | Trust in an assistant's send, and the restrictions on sending | An assistant's send is trusted as the person's request. The restrictions on sending are lifted; sending is limited by plan only (D26) | Technical scope 9.1, 13.2, 15.3 |
| 24 | Plans | Free, Startup at $195 a month, Business at $495 a month, Enterprise at a custom price, with the limits of section 7.1 (D27) | 5.4, 14.2 |

The owner's answers to the three points left open after decision 24, given the same day:

| # | Point | Answer | Where it lands |
|---|---|---|---|
| 25 | "Require upgrade to premium" next to "free: max 10" | A free organization sends up to 10 a day; more requires an upgrade. The plugins offer no upgrade and link to account settings on the website (D30) | 5.4 |
| 26 | Do emails through the customer's own Resend account count | No. The limit applies only to emails from the TrialAgents domain (D28) | 5.4, 15.3 |
| 27 | Lines of today's Team card that the plans did not mention | Storage is a limit: 1 GB, 10 GB, 100 GB (D29). The lines on connectors and support are not shown | 5.4, 14.2 |

The last point, settled by the owner on 18 December 2026 (D31): the Access page row "Send to people outside the workspace" is removed. Today it is a switch per person, off for members until an owner switches it on and always on for owners; its help text reads "Lets this person create exchange links and send emails from no-reply@trialagents.com to people outside the workspace." In the rebuild every member may send and share outside, and the plan limits how much.

Also assumed, as the plain reading of the owner's words: the limits of 50 and 200 emails are per day like the 10; prices are in US dollars (today's page charges in euro); team members include the owners.

### 15.3 Second external review

A second outside review read the merged scope on 18 December 2026. It advised going ahead with phase 0 and resolving its critical findings before phase 1. All 24 findings were right at least in part, none reversed a decision, and all are worked in; the technical scope, section 28, lists each with its outcome. The main ones:

| Finding | What changed |
|---|---|
| Record values would have been written to the database log on every refused or slow request (confirmed by measurement) | The values now travel separately, in a way the database never logs. Still one round trip |
| Two outside recipients in one workspace were separated only by application code | Separation by the database itself is kept, as today |
| Documents had no access rule | New rule, to be confirmed (below) |
| An app could use a click on anything to send an email | The platform shows every such action and an email can be cancelled for 10 seconds (below) |
| One request could hold a database connection for minutes | Every request has a total time limit |
| One background worker for everything | Email delivery no longer waits behind long jobs |
| Files received from outside were not counted towards storage | They count from arrival |
| Performance test and its pass rules were ambiguous | Workload defined; which limits block and which the owner may except |

Two points set a product rule and went to the owner, who accepted both on 18 December 2026 and changed a third:

| # | Point | Decision |
|---|---|---|
| 28 | Who can read a document | Accepted (D32): it follows the records it is attached to; a document attached to nothing is open to every member; assistants read only documents marked readable by assistants; the old per-document and per-folder lists of people are not rebuilt |
| 29 | An email sent by an app | Accepted (D33): one click sends, and the platform shows the recipients with a Cancel button for 10 seconds. The platform-drawn send dialog is not built |
| 30 | What an unpublished app version may do | Changed (D34): besides reading data it may call read-only connector operations, so that an app built on an outside service can be tried before publication. Saving, sending and anything that changes something outside stay off |

## 16. Out of scope

Moving data or accounts from the current service; running customer code on TrialAgents servers; storage outside PostgreSQL; new connector types beyond HTTPS and Resend; mobile apps; any change to the look of kept screens; a public marketplace for apps.
