# Measurements

Results of the build against TECHNICAL_SCOPE.md. A measurement is never dropped: later runs are added below earlier ones.

## Phase 0, architecture validation (18 December 2026)

**Where.** The builder's machine: 4 virtual cores (Intel Xeon 2.3 GHz), 16 GB memory, PostgreSQL 16.15 with `shared_buffers` 512 MB and default logging plus `log_min_duration_statement = 200`. The web process and the database ran on the same machine; a proxy between them added 1 ms each way (owner decision D18) and counted flights. The login role is an ordinary role (`CREATEROLE`, not superuser, no `BYPASSRLS`). Client: Intel's own `db/index.ts` and `db/client-config.mjs` (postgres.js 3.4.7, `prepare: false`, pool of 5), loaded from a checkout of `intel_agent_app` at `c0bb7e2`.

**Data set.** The workload of section 20: 20 workspaces, each a schema with its own role and 20 tables, three of them with 100,000 rows (text, number, date, status, a link to another table, a generated search column with a trigram index). 7.0 GB in all. A sibling table outside the Platform stands for the other apps on the same pool.

**How to repeat.** `tests/phase0/request.test.mjs` (permanent tests; run in CI by `.github/workflows/platform-rebuild.yml`), `tests/phase0/bench/seed.mjs`, `queries.mjs`, `load.mjs`, `memory.mjs`, and `tests/containment/containment.test.mjs`.

### Assumptions

| # | Assumption (section) | Result | Evidence |
|---|---|---|---|
| 1 | The split request is one flight through Intel's own client module (7.1) | **Proven, with one condition.** One flight for a read, for a batch of 12 queries and for a save of 50 changes with 2 KB of text each (200 KB of values). The condition: `TCP_NODELAY` on the client's sockets. postgres.js writes the four messages separately and flushes at 1,024 bytes; with Nagle's algorithm on, a request above about 1 KB takes two round trips. The Platform sets no-delay on the shared client when it is staged into Intel (builder entry B1). | Tests "flights per request", "a batch of 12 queries…", "without TCP_NODELAY…" |
| 2 | Form C against a function call (B) and a conventional transaction (D) on the workload (7.1 rule 5) | **C is built.** Flights per request: C 1, B 2, D 8. Under the 50 requests a second of section 20, with the sibling load: see the table below. C is fastest on every operation, holds a connection for the shortest time, and is the only form that passes the log test. Both single-flight forms (C, and the one-message form of 18 December) were tried; three round trips are not needed. | Load table below |
| 3 | No record value in the database log (7.1 rule 4) | **Proven for C.** A refused request (`PV001`), a save conflict (`PV003`) and a request slower than the slow-statement threshold, each carrying marker values, left no marker in the server log. B and D wrote the values into the log when slow. Now a permanent test. | Test "no record value reaches the database log…" |
| 4 | The provider's logging settings (24, item 16) | **Not verifiable from here.** Needs the production database's `log_statement`, `log_min_duration_statement`, `log_error_verbosity`, `log_parameter_max_length` and who can read the log. Form C does not depend on them: the values message is short-lived and is never the slow or failing statement. To be read on the production service before cutover. | — |
| 5 | The request deadline bounds a request of several statements (7.1) | **Proven.** A request of several slow statements with a 2 s budget ended at about 2.5 s with `PV008`; the connection was clean for the next request. | Test "the request deadline ends a request…" |
| 6 | A refused request changes nothing and leaves the connection clean (7.1) | **Proven.** | Test "a refused request leaves the connection clean…" |
| 7 | Grouped save statements against one expression per change (8.2) | **Grouped is built.** p95 for 1 / 5 / 50 changes: grouped 2.0 / 1.9 / 6.9 ms; per change 1.8 / 2.2 / 13.2 ms. Budget 40 ms. | Query table below |
| 8 | Try-locks under a running schema change (7.1, 11) | **Proven.** While a schema change holds the workspace lock, a request is refused at once with `PV004` and does not queue; another workspace is unaffected; an exclusive try is not granted while a reader runs, and never queues behind readers. | Test "a schema change in progress refuses requests at once…" |
| 9 | The workspace role switch and its cost (9.5) | **Proven.** `begin_request` with `set role` as its last step: p95 0.28 ms, against 0.31 ms without (no measurable cost). Under the workspace role a statement naming another workspace's table, its log, or `platform.workspaces` gets `42501`. A statement that runs `reset role` inside the request regains the login role: the role is a barrier for compiled SQL, which never contains it, and not a sandbox for arbitrary SQL; the Platform never runs SQL written by an app or a person. | Tests "the workspace role cannot reach another workspace…", query table |
| 10 | The queries of section 20 on 100,000 rows with values read from JSON (7.1 rule 3) | **Proven.** Every query is inside its budget, and the plans are the same with the value read from JSON as with a typed literal (the value is read once per statement through an InitPlan). The fallback of rule 3 (typed literals) is not needed. | Query table below |
| 11 | Audit by statement-level triggers: every row change has a log row with its actor; the log is append-only (10) | **Proven.** Changes are recorded per row with the actor; update or delete of `_audit` under the workspace role is refused (`42501`), and a write without an actor is refused (`PV010`). | Test "the log is append-only…" |
| 12 | A hostile native app reaches nothing outside its frame, in three engines (12.3) | **Chromium: not fully.** Of about 80 attempts, two get out in Chromium 158: `<link rel=prerender>` (a full request to an address of the app's choosing; no policy directive closes it, tried `prefetch-src`, `navigate-to` and a `sandbox` directive) and WebRTC (UDP to an address of the app's choosing; `webrtc 'block'` is not recognised). Everything else is blocked: fetch, XHR, WebSocket, EventSource, beacon, images, scripts, styles, fonts, media, prefetch, preconnect, dns-prefetch, preload, forms, navigation, meta refresh, `window.open`, anchors, downloads, nested frames, workers, service workers, worklets, storage, cookies, reading the shell or host. Firefox and WebKit: run in CI (not installed on the builder's machine); results added below. **By the rule of 12.3 the native runtime would be off in Chromium. This goes to the owner** (builder entry B6). | `tests/containment/`, `engines.json` |
| 13 | The same test inside the ChatGPT and the Claude host (12.3 limit 4) | **Not testable from here** (needs a signed-in session in each host). Fallback stated in 12.3: a host where it has not passed does not run native apps and shows "This app opens on the website". Carried to phase 6. | — |
| 14 | esbuild inside the memory gate (12.3, 4) | **Measured.** esbuild 0.28.2 as a child process: peak resident memory 62 MiB, 34 to 56 ms for a 229 KiB bundle; the host process grew by 9 MiB. The gate itself (`startPeak<=512`, `appReserve<340`) runs in Intel's CI once the Platform is staged (phase 2). | `bench/memory.mjs` |
| 15 | Text extraction inside the memory gate (6.6, 22) | **Measured.** pdfjs in a worker thread on Intel's two test documents (about 500 KiB each): peak growth 72 MiB and 13 MiB, 0.2 s each. One document at a time under `resourceLimits` stays as specified. | `bench/memory.mjs` |

### Request forms under the workload (assumption 2)

100 sessions, 50 in one workspace, about 50 requests a second, the mix of section 20, with the sibling load, 1 ms added each way. 180 s per form; the last line is the 10-minute run of the chosen form. Times in ms, end to end at the web process, 95th percentile.

| Form | Home | Open app | Page | Search | Save 1–5 | Save 50 | Re-check | Connection held p95 | Held in total | Sibling p95 | Errors |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Budget (server time) | 60 | 80 | 50 | 80 | 40 | 40 | 10 | | | | |
| C, split | 3.9 | 9.0 | 7.0 | 18.9 | 7.5 | 14.1 | 3.5 | 12.3 | 54 s | 16.9 | 0 |
| B, function call | 6.8 | 12.4 | 10.0 | 22.7 | 10.5 | 20.6 | 6.2 | 15.5 | 78 s | 17.1 | 0 |
| D, conventional transaction | 18.2 | 59.5 | 34.1 | 48.3 | 34.2 | 39.0 | 18.5 | 45.7 | 207 s | 17.2 | 0 |
| C without no-delay (120 s) | 4.0 | 8.9 | 7.1 | 19.6 | 9.3 | 17.0 | 3.5 | 13.1 | 37 s | 17.0 | 0 |
| **C, 10 minutes** | 3.8 | 8.3 | 6.8 | 18.6 | 7.3 | 14.2 | 3.5 | 12.7 | 180 s | 16.8 | 0 |

- Sibling load alone, without the Platform: p95 17.7 ms. The Platform's load does not slow the sibling apps on the shared pool.
- 10-minute run: 29,864 requests, 49.8 a second, 99th percentile at most 21.3 ms (search). Connections held for 180 s in total over 600 s: on average 0.3 of the 5 pooled connections. Database CPU 107 s over 600 s on 4 cores. Web process: 30 s CPU, peak resident memory 107 MiB, peak heap 35 MiB.
- No statement ran longer than 1 s; no `PV008`; no `busy`.
- Flights counted at the proxy over the 180 s runs, all connections: C 18,914; B 24,768; D 57,806.
- **Governor values (section 4) stay at their starting values:** the Platform at most 3 of the 5 connections, one workspace at most 2, `busy` after 2 s. At 50 requests a second the Platform uses a third of one connection on average.
- Cold values are not measured in phase 0 (there is no Platform process yet); they are recorded from phase 1.
- The network time between the Intel web service and its database is not known yet; 1 ms each way is assumed (D18). To be measured on the production service before cutover.

### Queries on a table of 100,000 rows (assumptions 7, 9, 10)

Form C, values read from JSON, no added delay (database time plus the local socket). 300 runs each, ms.

| Query | p50 | p95 | max | Budget |
|---|---|---|---|---|
| Page of 25, filter and sort on indexed columns, with count | 2.6 | 3.6 | 19.7 | 50 |
| Default page, newest first | 0.4 | 0.6 | 1.5 | 50 |
| Search, term of 3 characters | 4.9 | 6.4 | 9.2 | 80 |
| Search, term of 5 characters | 49.1 | 52.6 | 67.8 | 80 |
| Search, term with no match | 36.2 | 38.5 | 42.5 | 80 |
| Search, a term in every row | 37.4 | 46.3 | 57.9 | 80 |
| Sort by a lookup column | 208.7 | 244.0 | 264.9 | 400 |
| Filter by a lookup column | 0.7 | 0.9 | 4.8 | 400 |
| Sort by an inlined computed column | 208.6 | 241.4 | 280.8 | 400 |
| Filter by an inlined computed column | 82.7 | 90.8 | 102.0 | 400 |
| Count grouped by status | 19.1 | 23.1 | 27.8 | — |
| Save of 1, grouped | 1.3 | 2.0 | 3.9 | 40 |
| Save of 5, grouped | 1.7 | 1.9 | 3.7 | 40 |
| Save of 50, grouped | 6.0 | 6.9 | 47.3 | 40 |
| Save of 1, one expression per change | 1.3 | 1.8 | 4.3 | 40 |
| Save of 5, one expression per change | 1.9 | 2.2 | 3.9 | 40 |
| Save of 50, one expression per change | 11.3 | 13.2 | 46.5 | 40 |
| `begin_request` with the role switch | 0.16 | 0.28 | 3.3 | — |
| `begin_request` without `set role` | 0.15 | 0.31 | 4.4 | — |

A second search form was measured and rejected: collecting the matching ids first and then sorting them.

| Search through a matched set | p50 | p95 | max |
|---|---|---|---|
| 3 characters | 10.9 | 12.5 | 15.6 |
| 5 characters | 1.1 | 1.4 | 3.5 |
| No match | 0.5 | 0.8 | 2.5 |
| A term in every row | 274.8 | 355.1 | 376.2 |

It is faster for rare terms and breaks the 80 ms budget for a common one; the simple form stays inside the budget in every case, so the simple form is built (builder entry B3).

### Not measured in phase 0

- The provider's logging settings and the production role's rights (assumption 4).
- The containment test in Firefox and WebKit on the builder's machine (CI runs them) and inside the two assistant hosts (assumption 13).
- The Intel memory gate with the Platform enabled (phase 2, in Intel's CI).
- End-to-end times in a browser against decision P1 (from phase 3, when there is an interface to measure).

## Phase 1, data core (18 December 2026)

**Where.** The same machine and PostgreSQL 16.15 as phase 0, the same ordinary login role, the same proxy adding 1 ms each way and counting flights. The client is configured like Intel's shared client, with no-delay sockets (B1).

**What is measured.** The real code: `schema.sql`, provisioning, the catalog, the access snapshot, the compiler and the write path of `app/server`, called the way the router will call them (`queryRecords`, `queryMany`, `save`). Times are end to end at the web process, in ms, and include the 2 ms of added network time.

**Data set.** Built by `tests/platform/bench/seed.ts` through the provisioning and schema code: 20 workspaces, each its own schema and role with 20 tables (three of 100,000 rows: a unique code, name, notes, status, amount, date, a link to a table of 200 companies; search column with trigram index), 10 apps and 50 members; one more workspace with 100 tables of 19 fields for the catalog line. The rows were filled by one statement per table with the audit triggers off; every measured write goes through the write path and its triggers.

**How to repeat.** `tests/platform/bench/seed.ts`, then `MODE=queries` and `MODE=load` of `tests/platform/bench/load.ts`. The permanent tests are `tests/platform/*.test.ts` (19 tests; CI job "request protocol, data core and isolation").

### Each operation alone, warm

1,000 runs each (300 for the last-named slow ones), on a 100,000-row table. Flights are counted at the proxy.

| Operation | Flights | p50 | p95 | max | Budget (p95) |
|---|---|---|---|---|---|
| Page of 25, filter and sort on indexed columns, with count | 1 | 4.9 | 6 | 11.7 | 50 |
| Page of 25, filter by status, sort by date, with count (20,000 rows match), indexed | 1 | 5.2 | 5.7 | 11.5 | 50 |
| The same page on a table without that index | 1 | 35.7 | 41 | 49.6 | — |
| Default page, newest first | 1 | 3.6 | 4.1 | 7.1 | 50 |
| One record by id | 1 | 3.1 | 3.4 | 9.5 | 50 |
| Open an app: queryMany of four queries | 1 | 6.7 | 7.8 | 13.4 | 80 |
| Search, term of 3 characters | 1 | 4.1 | 4.6 | 9.6 | 80 |
| Search, term of 5 characters | 1 | 36.6 | 39.4 | 48.3 | 80 |
| Search, a term in every row | 1 | 3.5 | 3.9 | 9.2 | 80 |
| Sort by a lookup column | 1 | 18.2 | 19.7 | 22.7 | 400 |
| Filter by a lookup column | 1 | 3.8 | 4.3 | 6.9 | 400 |
| Count grouped by status | 1 | 9.9 | 10.7 | 15.2 | — |
| Save of 1 | 1 | 3.7 | 4.1 | 6.7 | 40 |
| Save of 5 | 1 | 4.2 | 5 | 96 | 40 |
| Save of 50 | 1 | 9.6 | 11.9 | 69 | 40 |
| Create of 1 | 1 | 4.2 | 4.8 | 10.3 | 40 |
| Access snapshot rebuild | 1 | 3.3 | 3.8 | 9.5 | 25 |
| Catalog load, 20 tables | 1 | 4 | 4.6 | 9.5 | 40 |
| Catalog load, 100 tables | 1 | 13.6 | 17.2 | 24.8 | 40 |

- **Cold** (the first page of a workspace after a process start: access snapshot, catalog, then the page): 3 flights, 20.1 ms. Recorded, not budgeted.
- "Filter and sort on indexed columns" is measured twice: by the link and the unique code (indexes every table has), and by status and date with the index a template would declare for that screen (6.4). Without that index the same page takes 41 ms at p95, still inside the budget.
- Sorting by a lookup first took 1,150 ms: the page statement built every row's fields before sorting, and the lookup was a sub-select that scanned the target once per row. Two changes brought it to 20 ms: the statement picks the page's ids first and builds fields only for those rows, and a lookup through a single link that a statement sorts or filters by is a left join on the target's primary key (builder entry B25).
- Sorting or filtering by an inlined `computed` column is not measured: the translator is built with the schema tools in phase 7 (B24). The line stays open.
- `read_account_home`, opening an app for the first time, the access re-check and `tools/list` belong to phases 2, 3 and 6.

### The workload of section 20

100 sessions (50 in one workspace, 50 over the other 19; each its own member with its own snapshot), 1 to 3 s between requests, 10 minutes after a 30 s warm-up, with a synthetic sibling load on the same pool of five connections, and the governor on (3 connections, 2 per workspace). Mix: 60% pages, 10% search, 10% saves (1 in 20 of 50 changes), 10% app opens; the 10% that section 20 gives to Home and the access re-check is a default page here, because those operations do not exist before phase 2.

| Operation | Requests | p50 | p95 | p99 | max | Budget (p95) |
|---|---|---|---|---|---|---|
| Page of 25 with filter, sort and count | 18068 | 5.7 | 7.1 | 8.4 | 19.5 | 50 |
| Search, 3 or 4 characters | 2920 | 6.6 | 14.1 | 16.3 | 21.7 | 80 |
| Open an app (`queryMany` of four) | 2950 | 8 | 22.7 | 24.8 | 29.6 | 80 |
| Save of 1 to 5 | 2807 | 5.4 | 6.9 | 8.5 | 219.9 | 40 |
| Save of 50 | 154 | 11.4 | 14.6 | 90.4 | 98.8 | 40 |
| Default page of a small table | 3017 | 3.9 | 5 | 6.2 | 11.4 | 50 |

- 29,916 requests, 49.6 a second. Errors: none. `busy` from the governor: 0. No `PV008`.
- Flights: one per request. Counted per operation in the adapter in a repeat run of 60 s: 3,010 requests, 3,010 flights (the proxy's total of 118,538 in the 10-minute run also holds the sibling load's transactions).
- Sibling load: p95 16.8 ms, as in phase 0 (16.8 with the Platform, 17.7 alone).
- Web process: 43.4 s CPU over 600 s, peak heap 36.3 MiB, peak resident memory 120.7 MiB, with 100 snapshots and 20 catalogs cached.
- The longest single request was a save of 220 ms (one occurrence; p99 8.5 ms). No statement ran longer than 1 s.

### Exit test of phase 1

| Required (section 21) | Result |
|---|---|
| Section 20 numbers for read, search, save, snapshot | Inside budget, one flight each (tables above) |
| Access-table trigger test | `access.test.ts`: every table that decides access raises the version on insert, update and delete; a request with an old version is refused and resent once |
| Audit completeness test | `audit.test.ts`: every row change of every table has a log row with its actor; the log cannot be changed by the workspace role; a write without an actor is refused |
| Cross-workspace fuzz test | `isolation.test.ts`: statements compiled for one workspace and sent as another are refused; compiled SQL names no schema and holds no value |
| The log test of 7.1 rule 4 on the real write path | `protocol.test.ts`: conflict, duplicate key, refused and slow requests leave no value in the server log |

### Not measured in phase 1

- The Intel memory gate (phase 2, in Intel's CI).
- Lines of section 20 that need the router, app hosting or the assistants (above).

## 19 December 2026 — Phase 2 progress

PostgreSQL 16.15, Node 24.24.0, local loopback without artificial latency, non-superuser with CREATEROLE and pg_trgm. Reproduced 42883 on an empty database before B48. The new core boots on an empty database. The protocol suite passed 11 tests, the platform suite 58 and the web suite 2. Approval tests cover simultaneous clicks, a failed receipt after a project insert, retry and the wrong confirmation route. A record confirmation including workspace lookup still takes four flights. Its underlying save takes one.

Home speed test run alone with PLATFORM_TEST_SPEED=1. These times measure router and database processing on synthetic accounts in this environment. They exclude website rendering, network transit to Render and sign-in.

| Operation | Rounds | p50 ms | p95 ms | p95 target ms |
|---|---:|---:|---:|---:|
| Home, 3 workspaces and 40 apps | 500 | 2.46 | 3.24 | 60 |
| Access recheck, same account | 500 | 0.73 | 1.00 | 60 |
| Miniatures, 12 cards | 200 | 3.08 | 4.62 | — |
| Home, 50 workspaces and 100 apps | 200 | 12.65 | 14.37 | 120 |
| Access recheck, same account | 200 | 2.28 | 4.45 | 120 |

The built website ran in Chromium with the real router and database. Playwright supplied the HTTP wrapper, identity and a billing test double. Tests loaded Home, Database, Logs, Access, Team, Account and Subscription, created a project, added a company and verified it after a reload. They checked the member view excludes billing. Screenshots are review artifacts. Visual comparison with the previous service remains open.

Two staging runs on local copies of the four targeted Intel files at c0bb7e2 applied all seven edits once. The staged server registered 77 operations. The full Intel production build, shared runtime memory gate, live host sessions and Stripe test-mode cycle remain open. No running service was modified.

## Phase 3 and Phase 4 acceptance, 19 Dec 2026

On the isolated Windows test host with PostgreSQL 16, the Phase 4 core suite passed 64 of 64 tests in 106.66 seconds against a fresh database. The protocol suite passed 11 of 11. The earlier Phase 3 baseline on PR #216 passed all five CI jobs.

- A published app called the local HTTPS service. The handler observed zero held Platform database connections. Replaying a request key made no second call. The same test exercised a reviewed write and a background request.
- The HTTPS test inbox accepted one message for each sender. Two workers competing for one message made one delivery. Cancelling an app message restored its allowance. Ten outside sends were queued on Free, the eleventh failed with plan_limit and the customer's send left the count at ten. A tampered event failed verification. Replaying a signed bounce applied it once and suppressed further delivery.
- A 25 MiB text upload in 25 parts took 2.367 seconds through extraction and search. The test also checks preflight refusal at the Free storage ceiling, restricted record attachments and recognized text on a scan.
- Chromium exercised all 16 catalog apps through their own save forms and fresh reads. Contracts, CRO Selection, Data Room, Partnerships and Investor Updates each uploaded and found a file. The website harness supplies the HTTP wrapper and identity.
- In an isolated copy of the seven affected Intel files, ten edits applied once. A second pass found all ten already present. The staged worker ran one cycle against an isolated database after clean production installs of both packages.

These runs did not use live email credentials, deploy the shared Intel service or measure its full memory budget. Exchange delivery and recipient verification belong to Phase 5. The D35 browser isolation risks remain open.

### Follow-up checks on 19 Dec 2026

A separate run passed a 25 MiB text file with content throughout all 25 parts to the staged worker. The worker started its extraction thread and search found the marker in the final part. Elapsed time was 5.840 seconds including upload and 4.746 seconds from worker start through search. The daily measurement recorded 26,214,400 file bytes.

A concurrent reader holding the shared workspace lock reproduced a 503 during app installation. The added regression test waits for rollback, releases the reader, and checks that the original confirmation succeeds on retry and returns the same receipt on replay. The wait occurs outside the approval transaction. The browser test also checks the actual connector approval link, payload display before dispatch, and cancellation of an app email.

The two widget files measured 1,596,558 and 298,885 bytes locally. Both widget build modes passed the loading-speed suite with the original size limits.

### Phase 5, 19 December 2026

The local PostgreSQL 16 run passed the core and browser suites. Chromium saved and reloaded all 16 catalog apps and uploaded and found documents in the five document-enabled apps. The recipient test used a signed-in account without membership, took its code from the isolated test outbox, cleared session storage, and reopened the room from Shared with me. After revocation the next page load denied access. The six additional catalog design checks passed with contrast warnings.

Separate integration cases exercise direct and reviewed collection, read-only public views, file screening and acceptance by reference, draft storage recovery, assistant sends, an anonymous viewer, an invited editor, and revocation. No real email, external account, or production worker is required for these checks.

## Phase 6 — 19 December 2026

The server advertises 19 model tools and one private panel tool. The serialized tools/list result including the private descriptor was 13,191 bytes for Claude and 13,209 bytes for ChatGPT. The self-contained HTML was 1,320,988 and 1,320,989 bytes respectively in the Windows build. The panel includes a gzip-compressed compatibility frame. There is no separate widget part fetch.

Stateless HTTP tests with an injected test identity exercised the two audience paths, one workspace read, the short guide and a draft build, followed by one private panel approval. The tests cover concurrent token use, wrong user, workspace, host and digest, expiry, an app share, a draft revision, direct connector reads, reviewed writes, queued mail, plan notices and scan recognition followed by search. Chromium used sandboxed frames and a local MCP Apps host simulator. No public host, OAuth grant, actual model session or live email was used.

All 28 staging edits matched the current Intel source. The isolated forwarding test checked cookie isolation, header filtering, the body cap and exact paths. These checks do not measure memory in the deployed service or certify native app containment in either assistant.

## Phase 7 — 20 December 2026

On Windows with local PostgreSQL 16, 100,000 rows, 40 warm samples per query and no added network delay, sorting by a calculation over a linked headcount and a row quantity took 171.4 ms at p95. Filtering took 5.8 ms. Both queries made one database flight. The original sort measured 1,560.3 ms at p95. EXPLAIN ANALYZE showed a parallel gather with a worker, taking 835.7 ms compared with 119.4 ms for the serial plan. The request-local setting in B66 leaves the shared database defaults alone. Repeat with SCHEMA_BENCH_RUNS=40 and tests/platform/schema-tools.test.ts. This closes the local inlined calculation measurement from Phase 1. Production latency and the Intel memory gate still need verification.

The PostgreSQL suite exercises three app bindings, column and row merges, changed matches, stale versions, full and partial recovery, a changed binding, daily expiry, a rolled-back batch, app-owner limits and an approved background index build. The website suite exercises the schema review link and the 16 catalog apps. The dedicated browser scenario opens three installed trackers on the merged records and verifies recovery on the original source tracker.

## Database release review (20 December 2026)

The PostgreSQL 16 rehearsal of the ordered catalog used 20 workspaces, 60 large tables, 100 sessions, five connections and two sibling clients. The database occupied 6,618 MB. Each Linux runner had two vCPUs, 7.7 GiB of memory and 128 MiB of shared buffers. The ten-minute measurement followed a 120-second warmup.

| Runner | Requests completed | Busy | Save 50 p95 | Sibling p95 | Statements over 1 s | Lock waits over 100 ms |
|---|---:|---:|---:|---:|---:|---:|
| EPYC 9V74 | 29,771 | 33 | 47.7 ms | 18.9 ms | 6 | 1 |
| EPYC 7763, unchanged code | 29,861 | 0 | 31.4 ms | 18.9 ms | 0 | 0 |

The first run missed the refusal and bulk-save budgets. The change in runner prevents attributing the difference to the application. The two runs included 145 and 158 mixed bulk saves. A separate 1,000-save run measured 13.8 ms p95 with one flight each. Keep the mixed workload and independent save measurements separate.

On local PostgreSQL 16 on Windows, an alternating comparison of the row audit trigger used eight rounds of 135 updates to 50 synthetic rows. It excluded the first ten updates of each round and verified the actor and field deltas on all 54,000 audit rows before rollback. Across 500 warm batches per version, median and p95 fell from 12.699 and 25.707 ms to 7.341 and 19.359 ms after retaining the JSON conversion per row and passing actor values separately. These timings cover the update and trigger on temporary tables. They exclude network and commit costs. A separate error-context test checks that a failed audit does not copy the actor into its dynamic SQL. The provider logging and capacity checks remain mandatory.
