# TrialAgents Platform rebuild — product scope

Status: draft for owner review, 17 December 2026. Nothing described here has been built.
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

## 4. What stays the same

The React components, style sheets and wording of the website and of the ChatGPT and Claude panels are reused. This is possible because every screen talks to the server through one injected function, `call(name, arguments)`; what sits behind that function is replaced (Appendix A). The interface uses 167 server operations today: 119 are kept and 48 exist only for automations.

The interface source may be edited only in the ways listed in the technical scope, section 14.2: the connection to the server, removal of automation elements, removal of the old "legacy" mode, sign-in links, and the one new screen. Every such edit is logged in a file the owner can review.

Kept screens: Home, Apps, the app view, Templates and installation, Create, Database (tables, columns, links, import, record history), Access, Logs, Connectors, Review (pending changes and the approval footer), Documents, project and app settings, sharing, the external exchange screens (rooms, updates, collection links) and the recipient pages.

The proof that the interface is unchanged is the existing set of browser tests and screenshot comparisons (48 test files, 61 screenshot files), run against the new build for every kept screen.

### 4.1 Changes a user will notice

These cannot be avoided under the decisions above.

1. The Automations page, its sidebar entry, the automation rows in the install dialog, the "Automations" filter in Logs and on Home, the "Include automations" checkbox when duplicating an app, and the two "background research" cards on the Connectors page are gone. Appendix A section 4b lists about 60 places in kept screens where an automation element is removed. The rule is to remove the element, not to leave it empty.
2. Sign-in, sign-up, password reset and the consent page shown when connecting ChatGPT or Claude become the shared TrialAgents pages used by the other apps. One account then works across all TrialAgents apps.
3. The account security page loses two-step sign-in unless it is added to the shared account system (open question 2).
4. One new screen is added: "Shared with me", a list for external recipients who signed in (section 8).
5. The ChatGPT and Claude plugins are republished with new connection addresses (open question 1).
6. Catalog apps lose their research, summary, digest and alert features (section 10).
7. The code lab (a screen titled "Automations" for functions, runs and schedules) and the "Run" button for functions in the app editor are removed with automations (open question 13).
8. The Access page no longer lists rows for single columns, tracker tabs or automations, because the rules behind them are not rebuilt (open question 12).
9. The older "legacy" tabs, reachable only with a special address, are not carried over.
10. Temporary trackers for people who are not signed in (inside ChatGPT and Claude) are not carried over.

## 5. The four functions

### 5.1 Host every app an assistant generates, in one workspace

What the team gets: an assistant writes an app, a person approves it, and it appears in the workspace next to the others, on the website and inside ChatGPT and Claude.

How it is met:

- An app is a set of files plus a short declaration of what it needs: which tables and columns it reads or writes, which connectors it calls, whether it sends email or uses external exchange.
- Two kinds of app code are accepted:
  - **Standard web code** (new): ordinary HTML, CSS and JavaScript, or TypeScript and JSX components. This is what ChatGPT and Claude write by default, so far less platform-specific instruction is needed.
  - **Today's app format**: the 16 catalog apps and any app written against the current format keep working, in the browser instead of on the server.
- The simple tracker, form and chart apps that are configuration only (no code) keep working as today.
- Each saved version is kept unchanged, so any version can be restored.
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
- Calculated columns are stored when a row is saved, so they can be sorted and filtered like any other column.

Proof: load test with 100,000 rows per table inside the time targets of section 11; two apps bound to one table show each other's change without a reload of the data layer.

### 5.3 Enforce access and keep an audit trail, with minimal delay

What the team gets: the same rules as today's decided model (Appendix C §D.6): organization owner, member, app owner, editor and viewer; a team default per app; access per table, where an app's own tables follow the role on the app; two dials for each assistant (Data and Apps: edit, view only, blocked); a switch for sending to people outside the workspace.

How it is met:

- When a person starts a session, their effective rights are worked out once and kept in memory.
- The workspace carries a counter that goes up whenever anything that affects access changes: a role, a team default, a table permission, an assistant dial, a member removed. Each request carries the counter value its rights were computed for; the database refuses the request if the value is stale, and the rights are recomputed once.
- The result: an unchanged session never recomputes access, yet a removed member loses access on their very next request. This is stricter than "check once per day" and costs nothing extra per request.
- Per-column permissions, the workspace-level roles (editor, viewer, inspector) and the per-app allow lists of the old model are not rebuilt; the decisions of 19 November 2026 already retired them.
- Every change to data is recorded by the database itself, in the same transaction as the change: who, through what (person, ChatGPT, Claude, external recipient, system), through which app, which fields, old and new values. Application code cannot skip it. Changes to tables, access, connectors, apps and exchange are recorded the same way.
- The log cannot be edited. Record history and undo read from it.
- Reads are not logged row by row. Connector calls, emails, document downloads by external recipients and sign-ins are.

Approvals: today an approval counts as "a person clicked" because a particular tool was called. In the rebuild, a click produces a one-time approval code tied to that person, that workspace and that exact change, issued where the assistant cannot read it. Changes to access, sends to outside recipients and connector credentials can only be approved on the website. A residual limit is stated openly in the technical scope: inside ChatGPT and Claude the platform relies on the host to keep panel-only messages away from the model.

Proof: a removed member's next request fails; no data change exists without a log entry (checked by a test that compares tables against the log); the time targets in section 11 hold with access checks on.

### 5.4 Keep the database schema clear, and let a person or an assistant clean and merge it

What the team gets: one place that shows every table, its columns, which apps use it and how full it is; and safe operations to tidy it.

How it is met:

- **Describe**: tables, columns, links, the apps bound to each, row counts, how many rows have a value in each column, and pairs of tables or columns that look alike.
- **Find duplicates**: rows in a table that are likely the same thing (same key, or near-identical names).
- **Change**: rename a table or column; change a column's type; archive and restore; merge two columns; merge two tables; merge duplicate rows.
- Every change follows the same path: the platform prepares a plan and an impact report (rows affected, apps affected, values that would not convert), a person approves, the change is applied in one step that either completes or leaves nothing behind, and it is logged.
- Apps stay connected: an app refers to tables and columns by permanent identifiers, so a rename never breaks an app, and a merge re-points the apps of the absorbed table to the surviving one.
- Nothing is destroyed at once: the absorbed table or column is archived and can be restored within a retention period.
- An assistant may prepare any of these plans; a person approves.

Proof: merge two tables that three apps use and all three still open with the merged rows; restore undoes it.

## 6. Connectors

Kept as today: the connector to any HTTPS service, encrypted credentials, the protections against calling internal addresses, permissions per operation, rate limits and the activity list. Credentials are entered, and new connectors approved, on the website only.

Changed:

1. ChatGPT and Claude can run a permitted operation directly. Today they can only prepare a request for a person to confirm.
2. Apps can call a permitted operation directly from their code.
3. No new setting is needed. Each operation is already marked by the owner as reading or changing something outside. Reading operations run directly. Changing operations run directly when a person triggers them by a click in an app, and need a person's confirmation when an assistant asks for them.
4. The response size limit rises from 64 KB to about 1 MB and calls may run up to two minutes, so that services such as OpenAI are usable.

## 7. Email

Two ways to send, both available to apps and to assistants:

1. **Through TrialAgents**: the shared sender with today's guard rails. Recipients are limited to members of the workspace and people the workspace already exchanges with; daily limits apply.
2. **Through the customer's own Resend account**: the customer connects their Resend key and sending domain. Messages go from their address to any recipient, under their own account and reputation.

External exchange messages (invitations, reminders, verification codes) keep using the TrialAgents sender.

## 8. External exchange and external accounts

External exchange is carried over whole: data rooms, document requests, updates to outside recipients, questions and answers, collection links, access levels, expiry and revocation, the daily room digest for recipients, and delivery tracking. Appendix B lists every part.

New in this scope: a recipient may create a TrialAgents account.

- Without an account everything works as today: the emailed link plus a one-time code.
- With an account: the first time, the recipient proves the address once through the emailed link or code; from then on signing in replaces the code. A "Shared with me" list shows every room and request shared with that address across organizations.
- An external account is never a member of the workspace. It sees only what was shared, at the level set by the sender, and it loses access when the share expires or is revoked.
- Proposed limit for the first release: external accounts use the website only, not ChatGPT or Claude (open question 5).

Sharing a single app stays as today: by email (the recipient signs in with that address and gets a role on that one app) or by a public read-only link. Such a recipient appears in "Shared with me" as well. Collection links (outside forms and live views) also stay.

## 9. Assistants (ChatGPT and Claude)

- Under 20 tools visible to the assistant instead of about 200, and one short guide instead of about 95 KB of mandatory reading. The tool list shrinks from 516 KB to a target under 30 KB.
- What an assistant can do: open the workspace or an app; read the schema; query and save records; propose schema changes; read, write and preview app files; propose installing a template; call connectors; read documents; read exchange status and prepare an email; read logs; read access and propose a change.
- What an assistant cannot do: approve its own proposals, enter credentials, change access, or send to outside recipients without a person's approval.
- The panel shown inside ChatGPT and Claude is the same interface as the website.
- Removed: the per-app "commands" (27 to 50 per catalog app) through which assistants operated an app. Assistants read and write the app's tables directly, under the same rights (open question 3).

## 10. Catalog apps at launch

Sixteen apps are switched on today and are carried over: Runway, Contracts, CRO Selection, Data Room, the eight Radars (Deal, Funding, Literature, Market, Patent, Pipeline, Regulatory, Trial), Fundraise, Investor Updates, Partnerships and Programs.

- They are carried in their newest form. For all sixteen that newest form is today a draft awaiting the owner's approval (the approved versions are the older format), so launch needs that approval (open question 6).
- Fourteen of the sixteen declare research, summary, digest or alert features (35 recommended automations and 32 functions in total). These are removed. Appendix C §B.2 lists them per app.
- The eight Radars are built around scheduled scans and alerts. Without them a Radar is a table that a person, or their own assistant, fills in. Whether Radars remain in the catalog is open question 7.
- The sixteen apps that are switched off today are not carried over.

## 11. Performance targets

Targets to be confirmed by measurement in the first phase; the build is not accepted without the measurements.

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

Automations in every form (pages, schedules, recipes, runners, monitors, functions, helpers, app notifications); the server-side app interpreter; the server-side design check with a full browser; the Platform's own sign-in, two-step sign-in and OAuth server; the separate worker service; temporary trackers for people who are not signed in; the code lab; the older tool names and the older app format; text recognition for scanned documents (open question 4); moving any existing workspace.

## 13. Delivery phases

Each phase ends with something that can be shown and measured. External exchange, email and sign-in are all inside the first release; the release is the end of phase 7.

| Phase | Content | Ends when |
|---|---|---|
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
5. **Radars without scans** may not be worth shipping (open question 7).
6. **No two-step sign-in** in the shared account system today (open question 2).
7. **One database for all TrialAgents apps.** A heavy Platform query can slow the other apps. Statement timeouts and the connection budget limit this; a separate database for the Platform is the fallback.

## 15. Open questions for the owner

Each has a recommendation. Phase 1 can start now. Questions 2, 9 and 12 should be answered before phase 2; 3, 6, 7 and 13 before phase 3; the rest before the phase they concern.

| # | Question | Recommendation |
|---|---|---|
| 1 | Connection addresses for ChatGPT and Claude: move to the house pattern `mcp.trialagents.com/platform/...` and republish both plugins, or keep `platform.trialagents.com/mcp`? | Move. Existing connections must be re-made either way because accounts change. |
| 2 | Two-step sign-in and verified email: the current Platform has two-step sign-in; the shared TrialAgents account has neither. | Add email verification and optional two-step sign-in to the shared account as part of phase 2. The Platform holds customers' business data and access control is one of its four functions. This benefits all apps. |
| 3 | Drop per-app assistant "commands"? | Yes. They need the server interpreter. Assistants work on the tables directly. |
| 4 | Drop text recognition for scanned documents? | Yes for the first release; it is memory-heavy. Scanned files are stored and shown but not searchable. |
| 5 | May external accounts use ChatGPT and Claude? | Not in the first release: website only. |
| 6 | Which catalog apps are approved for launch in their newest form? | All except the Radars, pending question 7. |
| 7 | Do the eight Radars stay without scheduled scans? | Ship one generic "Radar" table app, or none, instead of eight near-identical apps. |
| 8 | Calculated columns: keep JavaScript formulas (stored on save), or move to a small formula language the database evaluates? | Keep JavaScript and store on save: existing apps keep working. |
| 9 | Where is the rebuild developed and deployed from? `main` of this repository presumably still deploys the current service. | A long-lived branch, merged only at cutover; the current service stays up until then. |
| 10 | Billing: the Platform has a Subscription page; the other apps bill through the shared Stripe set-up. | Use the shared set-up; keep the page's appearance. |
| 11 | Retention: how long archived tables, columns and merged rows can be restored, and how long logs are kept after a workspace is deleted. | 90 days for restores; logs deleted with the workspace after 30 days. |
| 12 | Build only the access model decided on 19 November 2026 (owner, member, app roles, per-table access, assistant dials), without per-column rules and tracker-tab restrictions? The Access page then shows fewer kinds of rows. | Yes. The new build starts empty, so no older restriction needs protecting. |
| 13 | Remove the code lab and app functions together with automations? They let a person run and schedule code on the server. | Yes. They depend on the server interpreter and on schedules, both of which are removed. |
| 14 | A document shared with an outside recipient stays readable by them even if its own access rules change later (current behaviour). Keep? | Keep, and say so in the sharing review; ending the share is the way to withdraw it. |

## 16. Out of scope

Moving data or accounts from the current service; running customer code on TrialAgents servers; storage outside PostgreSQL; new connector types beyond HTTPS and Resend; mobile apps; any change to the look of kept screens; a public marketplace for apps.
