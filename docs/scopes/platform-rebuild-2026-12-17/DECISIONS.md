# Platform rebuild — decisions

One dated entry per owner answer, per deviation from [TECHNICAL_SCOPE.md](TECHNICAL_SCOPE.md) and per resolved "verify" item. Newest at the bottom. The builder appends; nobody rewrites an earlier entry — a changed decision gets a new entry that names the one it replaces.

## Owner answers, 18 December 2026

Answers to the fourteen questions of SCOPE.md section 15. "Owner's words" are quoted as given.

| # | Question | Owner's words | Recorded decision |
|---|---|---|---|
| D1 | Connection addresses for ChatGPT and Claude | "yup move to mcp.trialagents" | Endpoints `https://mcp.trialagents.com/platform/claude` and `/platform/chatgpt`; both plugins republished; old addresses retired at cutover. |
| D2 | Two-step sign-in and verified email in the shared account | "add verified emails only for now" | Add email verification to the shared TrialAgents account (a change in `intel_agent_app`, its own reviewed pull request). No two-step sign-in; the two-step settings screen is removed from the interface. |
| D3 | Drop per-app assistant commands | "agree" | Removed. Assistants use the record tools on the app's tables. |
| D4 | Text recognition for scanned documents | "lets rely on the assistants doing text recognitition, include a note in the error message prompting assistant to run OCR and store the file as text" | No recognition on the server. Reading the text of a scanned file returns `text_unavailable` with guidance to recognise the text and store it; a `store_text` action saves it, marked as recognised by that assistant. |
| D5 | External accounts in ChatGPT and Claude | "agree" | Website only in the first release. |
| D6 | Catalog apps approved for launch in their newest form | "all 16" | All 16 switched-on apps are seeded in their v2 form. |
| D7 | Do the eight Radars stay without scheduled scans | "yes" | Read together with D6: the eight Radars stay, as table apps without scans or alerts; their descriptions are reworded so they do not promise digests. |
| D8 | Calculated columns | "there are no existing users or tables that we need to keep. but new platform should support calculated columns" | Supported. Design chosen by the scope's author on that basis, **for the owner to confirm**: the database evaluates every calculated column; the JavaScript entered in the unchanged field editor is limited to a defined subset that compiles to SQL (TECHNICAL_SCOPE.md 6.5). Alternative if refused: full JavaScript in an interpreter on the server, values stored on save. |
| D9 | Where the rebuild is developed | "main" | Developed on `main` through pull requests. Consequence: before the first change to the interface source, the owner switches off automatic deploys of the current service or confirms it may stop working (TECHNICAL_SCOPE.md 3.1). |
| D10 | Billing | "agree" | Shared Stripe set-up; the Subscription page keeps its appearance. |
| D11 | Retention | "90 days for all" | 90 days for restoring archived tables, columns and merged rows, and 90 days before a deleted workspace and its log are removed. |
| D12 | Build only the access model of 19 November 2026 | "agree" | Yes. No per-column rules, tracker-tab restrictions or workflow rows. |
| D13 | Remove the code lab and app functions | "agree" | Removed with automations. |
| D14 | Shared documents stay readable by the recipient until the share ends | "ok" | Kept; the sharing review says so. |

Also stated by the owner on 18 December 2026: there are no existing users or tables that need to be kept.

## Owner answers, 18 December 2026 (second round)

| # | Subject | Owner's words | Recorded decision |
|---|---|---|---|
| D15 | Verified email (replaces D2) | "not approved. no need for email verification for now" | The shared TrialAgents account is not changed: no email verification and no two-step sign-in. D2 is withdrawn. Inside the Platform an address grants access only with proof the Platform already has a mechanism for: the one-time exchange code, entered once per account and address, or the emailed link of an app share (TECHNICAL_SCOPE.md 5.2, 17.1, 17.2). |
| D16 | Current service during the rebuild (completes D9) | "fine to stop working , not public yet." | The current service may stop working while the rebuild lands on `main`. No step to protect it is required. The builder still does not suspend or delete it; that stays with the owner. |

| D17 | Calculated-columns design (confirms D8) | "calculated columns design is fine" | Confirmed: the database evaluates every calculated column; the field editor accepts the JavaScript subset of TECHNICAL_SCOPE.md 6.5. No interpreter on the server. |

## Owner answers, 18 December 2026 (third round, after the external review)

An outside review of the scope returned 27 findings. Nineteen were settled from the scope and earlier decisions (TECHNICAL_SCOPE.md section 27); these eight went to the owner.

| # | Subject | Owner's words | Recorded decision |
|---|---|---|---|
| D18 | Phase 0, where it is measured, and the single round trip | "yes. no staging copy. ok, but first try to find a way for accomodating a single trip" | A phase 0 of tests only comes before phase 1 (TECHNICAL_SCOPE.md 21). There is no staging copy of the Intel service: measurements run on PostgreSQL 16 in CI and on the builder's machine and are repeated on production before cutover. One round trip per request is the aim; three or more are accepted only after the ways of section 7.1 were tried, with the evidence recorded. First result, 18 December 2026: one message without bind parameters makes one flight with Intel's client settings (`evidence/single-flight.mjs`). |
| D19 | A database role per workspace | "yes, from launch" | Required from launch, no longer optional hardening (9.5). |
| D20 | Sends to people outside the organization | "not sure i follow, an approval can be done by user in website (single send click no need for confirmation) or by assistant after confirming with user (no need for addtional click)" | One rule (13.2 item 6). A person's click on Send is the approval; no second confirmation is added. An assistant sends after confirming recipients and content with the person in the conversation; no click in the panel or on the website is required. Read as covering every send to people outside: emails through either sender, exchange emails and invitations, publishing to recipients. This replaces "an assistant's send is always a preview" and takes external sends out of the website-only list. The person's external-send right, the limits and the log stay. The platform cannot check that the conversation took place; this is stated as a risk. Connector calls marked `write` are not sends to people and keep their own rule (15.2). |
| D21 | Restoring a merge after later edits | "agree" | Full revert only while no affected row was edited since; afterwards restore brings the archived table, column or rows back and leaves current data and app connections as they are, with a report (11.3). |
| D22 | Schema changes an app owner may approve | "ok" | Only `create_table` and `add_column` for the app's own tables. Everything else needs an organization owner (11.3; decisions R3 and A2 of 19 November). |
| D23 | Access to a table with no rule | "ok" | `edit` for members. Guests and links never get it; assistants stay capped by their Data level (9.1). |
| D24 | Libraries for native apps at launch | "ok" | `react` and `react-dom` themselves, one chart library, one icon set, one date library, `htm`, the SDK and the kit style sheet, at pinned versions. The builder records the exact packages and versions here (12.3). |
| D25 | Fuzzy duplicate and similarity detection | "ok" | Later release. The first release matches exactly after normalisation and compares tables and columns from the catalog only (11.1). |

Also settled in this round without a new owner answer, because an earlier decision already covers it: no in-place restore of an older app version (decision A12 of 19 November; TECHNICAL_SCOPE.md 12.1).

## Owner decisions, 18 December 2026 (fourth round, on sending and plans)

Given after the owner read how D20 had been recorded, with its limits and its stated risk.

| # | Subject | Owner's words | Recorded decision |
|---|---|---|---|
| D26 | Trust in an assistant's send; restrictions on sending (replaces part of D20) | "no, if assistant approves, we trust it was based on user's request. lets lift these restrictions on sending emails. just limit sending based on subscription to avoid spam." | An assistant's send is taken as the person's request: no confirmation flag on the send tools, no click, and no statement that the conversation cannot be checked beyond one line in the risk table. Lifted: the per-person right to send outside (the `external_send` flag and its row on the Access page), the rule that the TrialAgents sender reaches only members and current exchange addresses, and the limits of 200 emails per workspace and 20 per recipient in 24 hours. Kept: a send from an app follows a click; the assistant's Data dial must be on edit; guests, link visitors and recipients do not send for the organization; the suppression and unsubscribe lists; the log. From D20 stays: a person's click on Send is the approval, and the rule covers every send to people outside. Applies to sends only; other approvals are unchanged (TECHNICAL_SCOPE.md 9.1 rule 6, 13.2 item 6, 15.3). |
| D27 | Plans and limits (replaces "the Subscription page keeps its appearance" of D10, and backlog decision K1 of 19 November 2026) | "sharing emails outside organization require upgrade to premium / free: max 10 external emails a day, max 5 apps and 3 team members. / startup is 195 $ a month. max 50 external emails, 20 apps and 10 team members / business 495 $ a month. max 200 external emails, 100 apps and 99 team members / enterprise custom pricing" | Four plans per organization: Free (10 emails to people outside a day, 5 apps, 3 team members); Startup, $195 a month (50, 20, 10); Business, $495 a month (200, 100, 99); Enterprise, custom price and limits. Enforced in the database inside the request; at a limit the action is refused with `plan_limit` (TECHNICAL_SCOPE.md 5.4). The Subscription page shows the four plans (14.2 item 9). |

Readings by the scope's author that the owner has not corrected: 50 and 200 are per day; a day is a calendar day in UTC; prices are in US dollars; team members include owners; the limit counts each outside recipient of each message.

## Owner answers, 18 December 2026 (fifth round, on the points left open by D27)

| # | Subject | Owner's words | Recorded decision |
|---|---|---|---|
| D28 | Which emails the limit counts | "no, limits only apply to trialagents domain emails" | Only emails through the TrialAgents sender count. Emails through the customer's own Resend connection have no plan limit (TECHNICAL_SCOPE.md 5.4, 15.3). |
| D29 | Storage | "add storage limits as well 1 gb for free, 10 startup, 100 bsiness" | File storage is a fourth limit: 1 GB on Free, 10 GB on Startup, 100 GB on Business, set per organization on Enterprise. Counted over stored files; refused at upload (5.4). The lines of today's Team card on connectors and support are not shown. |
| D30 | Free sends 10 a day; upgrades in the plugins | "yes, but remove any upgrade options from plugins, link them to account settings in app instead" | Confirms the reading of D27: a free organization sends up to 10 a day and more requires an upgrade. The ChatGPT and Claude plugins offer no upgrade, price or checkout, in the panel, in tool results or in their texts; a limit message there links to account settings on the website (5.4). |
| D31 | The Access-page row "Send to people outside the workspace" | "Remove send switch" (after asking "what is access page switch?" and reading what it does today) | Removed, confirming how D26 was recorded: no `external_send` flag, no row on the Access page. Every organization owner and member may send and share outside; the plan limits the volume (TECHNICAL_SCOPE.md 9.1 rule 6). |

## Second external review, 18 December 2026

A second outside review of the merged scope returned 24 findings and a general concern. All were worked into TECHNICAL_SCOPE.md (section 28) without a new owner decision, because none touches one, except the two below. Two claims were tested on PostgreSQL 16 (`evidence/log-and-deadline.mjs`): with the request form of D18's first result, every refused or slow request wrote its record values into the database log; the split form now specified wrote none and still makes one flight. `statement_timeout` did not bound a request of several statements; the request deadline now specified did.

| # | Subject | Owner's words | Recorded decision |
|---|---|---|---|
| D32 | Who can read a document | "accept both rules" | The rule of TECHNICAL_SCOPE.md 9.6: a document follows the records it is attached to; one attached to nothing is open to every member; assistants read only documents marked readable by assistants; per-document and per-folder lists of people are not rebuilt. |
| D33 | An email sent by an app | "accept both rules" | The platform shows it with a Cancel button for 10 seconds; no confirmation is added (15.2). The platform send dialog is not built. |
| D34 | What a draft app version may do | "allow read-only connector calls in drafts" | A draft reads data and may call connector operations with effect `read`, under the same checks as a published version. Saving, email, exchange writes, uploads and connector operations that change something stay refused (12.1). |

## Builder entries

Dated entries by the builder: deviations, resolved "verify" items and owner answers received during the build. Earlier entries are never rewritten.

### 18 December 2026, phase 0

| # | Subject | Entry |
|---|---|---|
| B1 | `TCP_NODELAY` on the shared database client | postgres.js 3.4.7 leaves Nagle's algorithm on and writes the four messages of a split request separately, so a request above about 1 KB took two round trips. With no-delay set on the client's sockets it is one flight at every size measured (to 200 KB). The Platform sets it through the client's `socket` option when it is staged into Intel (phase 2, an edit to Intel's `db/client-config.mjs` listed with the other staged edits). It changes no behaviour of the sibling apps except that their small writes are no longer held back. Evidence: MEASUREMENTS.md, assumption 1. |
| B2 | Request form | Form C (split) is built. Measured against B and D on the workload of section 20; it is the fastest on every operation, holds connections for the shortest time and is the only form with no record value in the log. MEASUREMENTS.md, assumptions 2 and 3. |
| B3 | Search statement | The simple form (filter by the trigram index, sort, limit) is built. Collecting the matched ids first was faster for rare terms (1 ms against 50 ms) and broke the 80 ms budget for a term found in every row (355 ms). |
| B4 | Save statement | Grouped by table and kind, as section 8.2 specifies. One expression per change was measured: equal up to 5 changes, twice as slow at 50. |
| B5 | Creating a workspace is serialised | Two workspaces created at the same moment failed with "tuple concurrently updated" (concurrent grants to the same login role). Workspace creation takes a transaction-level advisory lock, so creations run one after another. It is rare and takes milliseconds. |
| B6 | Native app containment in Chromium: **open, with the owner** | The containment test found two ways out of the app frame in Chromium 158 that no policy closes: `<link rel=prerender>` (a request to any address, so data the viewer can read could be sent out by an app) and WebRTC (UDP to any address). Section 12.3 names WebRTC as a residual risk and says the native runtime is enabled only in engines where the test records none. Read strictly, native apps would be off in Chrome and Edge. Put to the owner with the Phase 0 pull request; phases 1 and 2 do not depend on the answer, phase 3 does. |
| B7 | Workspace role is a barrier for compiled SQL only | A statement that runs `reset role` inside a request regains the login role. The Platform never executes SQL text from an app, a person or an assistant; the compiler emits every statement and never emits `reset role` or `set role`. A test in phase 1 asserts that no compiled statement can contain either. |
| B8 | Audit `changes` are keyed by physical column name | The statement-level trigger records the changed columns under their physical names (`c_<id>`); the reader maps them to field names through the catalog, so a renamed field shows its current name in the log. |
| B9 | Governor values | Stay at the starting values of section 4 (3 of 5 connections, 2 per workspace, `busy` after 2 s): at 50 requests a second the Platform held on average 0.3 connections. |
| B10 | Not verified in phase 0 | The production database's logging settings and role rights (section 24 item 16); the containment test inside the ChatGPT and Claude hosts (fallback of 12.3 applies until it passes: native apps open on the website from those hosts); the Intel memory gate with the Platform enabled (phase 2). |
| B11 | Access version is two counters | A person's rights in a workspace also depend on their organization role, and one organization row would otherwise be written by every workspace. The version a request is checked against is `workspaces.access_version + organizations.access_version`: changes inside a workspace raise the workspace's counter, changes of organization membership raise the organization's. Both only rise, so the sum never repeats. (9.2) |
| B12 | `platform.workspaces` is not readable by workspace roles | The table has no `workspace_id` of its own kind to hang a policy on and holds every customer's name. Workspace roles have no grant on it; a request reads its own workspace through `platform.request_workspace()`, a definer function that returns one row for the workspace named in the request. Same for organizations, organization members, the organization log and `schema_applied`. |
| B13 | Log format of the write path | `changes` holds old and new value per changed physical column; a link list is logged as `{"added": [...]}` or `{"removed": [...]}` per statement; `detail.v` is the version the change produced, which is what a later save reads to tell which fields changed since the version it started from (8.2 rebase). Every update writes a log row, also one that changes nothing but the version. |
| B14 | Unique keys | A unique key is a partial unique index over the live rows on the trimmed, lower-cased value (text and choice fields), together with the fields named in `settings.uniqueWith`. The save statement checks it first and reports the field (`PV009`), so the person sees "Code must be unique" and not a database error; the index remains the guarantee under concurrency. Archived rows do not hold a key. |
| B15 | Lists | A `multiple` field of any kind but a link is an array column with a GIN index; a multiple link is a link table (6.4). |
| B16 | Page size and offset are literals in the statement | They are integers the compiler has range-checked, and as literals the planner can choose a top-N plan. Every other value is read from the request's arguments. The test "compiled SQL holds no value" covers both. |
| B17 | A refusal worked out from a cached snapshot is checked before it is given | A cached access snapshot is validated by the database only when a request is sent. "No access" and "not found" are decided in the process without sending anything, so they are decided again on a freshly loaded snapshot before the person is refused. Costs one flight on a refusal, none otherwise. |
| B18 | `schema.sql` is applied by digest | The file is idempotent and is applied under an advisory lock only when its digest differs from the one recorded in `platform.schema_applied`; an unchanged file costs one read at process start and takes no table lock. Found when two processes starting together deadlocked on re-applying grants. |
| B19 | People named in a record are checked in the save | A value of a person field must be a member of the workspace; the save statement checks it (`PV012`) in the same flight. |
| B20 | Tests run on PostgreSQL 16, not on PGlite | Section 9.5 requires tests as an ordinary role under row policies and role switches, with the split request on a real connection. The suite in `tests/platform` therefore needs a PostgreSQL 16 database (`PLATFORM_TEST_DATABASE_URL`); CI starts one. |
| B21 | `schema.sql` is one file of about 600 lines | Above the 400-line guide for modules. It is the single description of the control plane that is applied as one unit and compared by digest; splitting it would add an ordering to maintain and nothing to readability. |
| B22 | Governor | Built into the adapter as specified (3 connections, 2 per workspace, `busy` after 2 s). One addition: a request that can run now is not held behind queued requests of a workspace that is at its own limit, since those could not run in any case. |
| B23 | A save that names a version newer than the row's | Treated like any other differing version: the fields it changes are compared with what changed since, and nothing changed since a version that does not exist yet, so it is applied. It cannot overwrite anything unseen. |
| B24 | Deferred inside the data core | Undo (8.3) with the interface in phase 3. The computed-column translator with the schema tools in phase 7; until then no computed column can be created, and the compiler refuses to read one. Grants for guests, links and recipients in `begin_request` with phases 3 and 5. |
| B25 | Page statement and lookups | A page is read in two steps inside one statement: the ids of the page are picked by filter, sort and limit, then the fields are built for those rows only. A lookup through a single link that the statement sorts or filters by is compiled as a left join on the target's primary key instead of the correlated sub-select of 6.5; the result is the same (at most one target row) and the planner can hash the join or start from the target. Lookups in the returned fields, and lookups over a list of links, stay sub-selects. Measured: sort by a lookup on 100,000 rows 1,150 ms before, 20 ms after. |
| B26 | `PV013` | "Workspace not found" has its own state, because 5.4 gives `PV007` to plan limits. |
| B27 | Indexes | `addIndex` exists in the catalog code from phase 1 (one to four stored fields, live rows, at most 8 per table, recorded in `platform.tables.indexes`), so templates and the load test can declare the index of a first screen. The schema tools of phase 7 expose it as the `add_index` step. |
