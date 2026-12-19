# TrialAgents Platform rebuild — technical scope

Status: scope of 17 December 2026 with the owner's answers of 18 December 2026 worked in ([DECISIONS.md](DECISIONS.md)). Nothing described here has been built.
External review of 18 December 2026: its findings and the owner's answers to them (D18 to D25) are worked into the text, and so are the two decisions that followed the same day (D26 on sends, D27 to D30 on plans; marked "Owner D26" and so on). A short "Review F…" comment marks each place and says what changed and why; section 27 is the index.
Second external review of 18 December 2026, made on the merged scope: its findings are worked in and marked "Second review S…"; section 28 is the index.
Audience: the engineer or agent who builds it, who may have no other context. Read [SCOPE.md](SCOPE.md) first for the product intent, then this document, then the appendices as each phase needs them.

| Appendix | Content | Needed in phase |
|---|---|---|
| [A](appendix-a-ui-operations.md) | Every server operation and endpoint the interface uses today, classified keep / exchange / automation-only; the app frame protocol; the automation elements to remove | 2, 3, 6 |
| [B](appendix-b-exchange.md) | External exchange as implemented: tables, operations, recipient pages, email, background work, couplings to the core | 4, 5 |
| [C](appendix-c-apps-connectors-access.md) | Today's app format, catalog, connectors, access model and logs | 1, 3, 4 |
| [D](appendix-d-intel-hosting.md) | How apps are hosted inside the Intel web service | 2, 6 |

The appendices describe the current implementation at commit `5a767e9` of this repository and the sibling repositories on 17 December 2026. They were produced by reading source; nothing was run. Each lists what it did not verify. Re-check a reference against the code before relying on it.

## 0. Rules for the builder

1. **Priorities** (owner): performance first, flexibility in hosting generated code second, access control and audit third. Where this document is silent, decide by that order and record the decision.
2. **This document fixes the architecture and the contracts.** It does not fix names of internal functions or file-level structure beyond section 3. Where it says "verify", check the stated assumption in code before building on it.
3. **Do not reuse the current server code** (`src/server`, `src/domain`, `src/workspace`, `src/foundation`, `src/app-services`, `src/connectors` as a whole, `migrations/`). Its foundations are what is being replaced. Exceptions, which are ported: the items listed in section 3.3.
4. **Do reuse the interface source** (`src/web`, `src/shared`, `src/embed`, `src/frame-engine`, style sheets). Permitted edits to it are listed in section 14.2 and nowhere else.
5. **Record deviations.** Keep `docs/scopes/platform-rebuild-2026-12-17/DECISIONS.md`: one dated entry per deviation from this document, per resolved "verify" item and per owner answer. It already holds the owner's answers D1 to D25 of 18 December 2026.
6. **No secrets in the repository**, in environment variables documented in files, or in setup scripts. Keys are named, never given.
7. **Readable code.** Normal formatting, one concern per module, no module above roughly 400 lines. The current source packs whole functions on single lines and has files of 100 to 200 KB; do not carry that style over.
8. **Each phase has an exit test** (section 21). A phase is not done until its test passes and its measurements are written into `docs/scopes/platform-rebuild-2026-12-17/MEASUREMENTS.md`.
9. **Stop and ask the owner** before: deleting or changing anything in the running service or its database; changing the shared account system in Intel (section 5.2); publishing plugins; binding the `platform.trialagents.com` domain to the Intel service.

## 1. Goals and non-goals

Goals: the four functions and the kept surface defined in SCOPE.md sections 4 to 10, inside the budgets of section 20.

Non-goals: data or account migration from the current service; server-side execution of customer code; object storage; automations of any kind; redesign of any kept screen; redesign of external exchange.

## 2. Architecture overview

```
 Browser (website)              ChatGPT / Claude
 ┌──────────────────────┐       ┌───────────────────────────────┐
 │ React interface      │       │ model ──MCP tools (<20)──┐    │
 │ (reused source)      │       │ panel = same React       │    │
 │  call(op, args)      │       │  call(op, args)          │    │
 │   │   ┌────────────┐ │       │   │   ┌────────────┐     │    │
 │   │   │ app frame  │ │       │   │   │ app frame  │     │    │
 │   │   │ (sandbox)  │ │       │   │   │ (sandbox)  │     │    │
 │   │   └─────┬──────┘ │       │   │   └─────┬──────┘     │    │
 │   │  postMessage     │       │   │  postMessage         │    │
 └───┼──────────────────┘       └───┼──────────────────────┼────┘
     │ POST /api/platform           │ one panel-only tool  │
     │ (cookie + CSRF)              │ (OAuth bearer)       │
     ▼                              ▼                      ▼
 ┌──────────────────────── Intel web service (Next.js) ─────────────┐
 │ adapter: authenticate → principal                                │
 │ operation router  ── one table of operations, shared by all three│
 │ access snapshot cache (per session, versioned)                   │
 │ catalog cache (per workspace, versioned)                         │
 │ query compiler / write path / schema tools / previews            │
 │ connectors transport · email · documents                         │
 └───────────────┬──────────────────────────────────────────────────┘
                 │ one flight, one transaction per request
                 ▼
 ┌──────────────── PostgreSQL (shared Intel database) ──────────────┐
 │ schema platform      control plane: orgs, workspaces, catalog,   │
 │                      apps, access, connectors, exchange, previews│
 │ schema ws_<id>       one per workspace: real typed tables, links,│
 │                      audit log                                   │
 └───────────────▲──────────────────────────────────────────────────┘
                 │
 ┌───────────────┴───────────── worker thread ──────────────────────┐
 │ email outbox · exchange reminders and digests · text extraction  │
 │ · delivery status · stored-column backfills · clean-up           │
 └──────────────────────────────────────────────────────────────────┘
```

Principles:

1. **One operation router.** The website, the panel and the model-visible tools all end in the same table of operations with the same access checks. There is no second code path for assistants.
2. **One round trip per request.** A request is one network flight that holds one transaction: the values, then context and version checks, then the data statement (section 7).
3. **Access is data, compiled into queries.** A session's rights are computed once, cached, and applied when SQL is generated. A version counter in the database makes the cache safe (section 9).
4. **The database does the work.** Real tables and indexes for filtering, sorting, search and totals; triggers for the audit log; transactional DDL for schema changes.
5. **App code never runs on the server.** It runs in a sandboxed browser frame and reaches data only through the same operation router (section 12).

## 3. Repository, branch and language

### 3.1 Branch

The rebuild is developed on `main` of this repository, through pull requests (owner decision D9). The current service is not public and may stop working (owner decision D16), so nothing has to be kept running while the interface source and the build change:

- If `main` deploys the current service automatically (`render.yaml`: `trialy-web`, `trialy-worker`), its deploys will start failing during the rebuild. That is accepted. Tell the owner when it first happens so the two services can be suspended; do not suspend or delete them yourself (rule 9).
- New code goes into the new directories of 3.2. The old server directories are deleted in the phase that replaces them, together with their tests, so that the test run on `main` never contains two servers for longer than one phase.
- The existing CI job (about 40 minutes) is split: the old suite runs only while its code exists.

### 3.2 Layout

Follow the layout of the sibling apps (Appendix D1), so that staging into Intel works the same way:

```
app/server/        server code (TypeScript source in src/, emitted ESM in dist/)
  schema.sql       control-plane schema, idempotent, additive only
app/shared/        code used by server, website and panel (validation, operation names, limits)
app/web/           website entry (reuses src/web)
app/panel/         ChatGPT / Claude panel entry (reuses src/embed)
app/frames/        the two frame documents (compat, native) and the app SDK
app/vendor/        vendored browser libraries offered to native apps
mcp/               tools.mjs, http.mjs
integration/intel-app/    adapter.ts, worker.mjs, app/** routes, types/*.d.mts, edits.mjs, INTEL-EDITS.md
integration/shared-mcp/   platform_ingress.py and its test
plugins/claude/  plugins/chatgpt/
templates/         catalog apps (carried over, section 18)
scripts/           build, stage-app.mjs, record-fixtures.mjs, load test
tests/
docs/
```

The current top-level `src/` stays in place during the rebuild as the source of the interface; `app/web` and `app/panel` import from it. Move it only after cutover.

### 3.3 Language and reuse

- Server: TypeScript, `strict`, compiled by `tsc` to ESM `.mjs` with `.d.mts` declarations. Reason for deviating from the siblings' hand-written `.mjs`: `src/shared/validation.ts` and `src/shared/schema.ts` are TypeScript shared with the interface, and the worker thread imports plain ESM. `scripts/stage-app.mjs` stages the emitted files.
- Database client: Intel's shared postgres.js client through the adapter (Appendix D6). Requests use the adapter's `request(values, work)`, four messages without bind parameters written in one flight on a reserved connection, not its `transaction()` (section 7.1). Note its serializer quirks; the worker's own client must set serializers 114 and 3802.
- Ported from the current code, after review, not copied blindly:
  - `src/shared/validation.ts`, `src/shared/schema.ts`, `src/shared/formulas.ts`, `src/shared/custom-layout.ts`, `src/shared/app-kit.ts`.
  - `src/frame-engine/*`, `src/shared/frontend-frame.ts`, `scripts/build-frame-engine.mjs` (the compat runtime, section 12.4).
  - `src/connectors/secrets.ts` and `src/connectors/transport.ts` (53 lines together; Appendix C §C.4, §C.5).
  - The external exchange module (section 16).
  - Document text extraction with pdfjs, mammoth and jszip.
  - Field-type validation rules and limits, so that existing interface behaviour and messages stay the same.
- Tests: `node --test` on PGlite through a `tests/host-db.mjs` that mimics Intel's client (Appendix D9), plus one job on real PostgreSQL for budgets, DDL locking and load.

## 4. Hosting in the Intel web service

Appendix D is the checklist. Summary of what the Platform adds, using the house names with `<app>` = `platform`:

| Item | Where (in `intel_agent_app` unless stated) |
|---|---|
| Staged code | `app/lib/platform/` (server, shared, adapter, mcp), `public/platform-assets/`, `scripts/platform-worker.mjs`, `app/lib/platform/SOURCE.md` |
| Host routing | `proxy.ts`: host `platform.trialagents.com` → `/platform-app`; info pages |
| Page shell | `app/platform-app/route.ts`: static HTML, strict CSP (`script-src 'self'`), `frame-src` limited to the frame route |
| API | `POST /api/platform` body `{op, input, workspace, requestId}`; `GET /api/platform/file/...` for downloads, images, app bundles and frame documents; a streamed `POST /api/platform/upload` |
| External pages | `POST /api/platform/external` (recipient and link pages), `POST /api/platform/webhooks/resend` |
| MCP | `app/platform/{claude,chatgpt}/route.ts`; `intel_mcp/src/intel_mcp/platform_ingress.py` chained in `bootstrap.py` |
| OAuth | `platformResource()` in `oauth-config.ts`, allowlists, consent wording, per-app shims, protected-resource metadata (Appendix D4) |
| Worker | `scripts/platform-worker.mjs` in the `deferred` list of `scripts/service-workers.mjs`; flag in `start-render.mjs`; env in `workspace-runtime-memory.mjs`; path trigger in the memory-gate workflow |
| Flag | `PLATFORM_ENABLED` (on unless `false`) gates page, API, MCP, OAuth audiences, worker, webhook |
| Admin, billing, info | `app/lib/admin-apps.ts`, Stripe webhook branch, `app/platform-info/[section]/page.tsx` |
| Edits to Intel's own files | through `integration/intel-app/edits.mjs` (checked, idempotent), listed in `INTEL-EDITS.md`; never a patch file |

Constraints that shape the design (Appendix D10):

- 512 MiB for the whole service; the web process runs with a 160 MiB V8 heap. Every in-process cache in this document has a byte budget and an eviction rule. The memory gate (`startPeak<=512`, `appReserve<340`) must pass with the Platform enabled.
- Five database connections shared by all apps. No request may hold a connection while it waits on anything other than the database: not on a connector call, not on email, not on a bundler.
- Request bodies: 24 MiB JSON on the web route, 32 MB and 120 s through the MCP hop.
- The database is shared with the other apps. Every Platform transaction sets `statement_timeout` and `lock_timeout` (section 7.1).

Resource protection (the numbers are starting values; set them from the phase 0 measurements and record them):

1. A governor in the adapter: the Platform holds at most 3 of the 5 pooled connections at once and one workspace at most 2. A request that gets none within 2 s receives a retryable `busy`.
2. A byte budget per response (rows, connector results, document text) on top of the row limits. Truncation is reported, never silent.
3. The worker runs with `resourceLimits` in each of its two lanes (section 22), extracts one document at a time under page and time caps, and marks a file `extraction = 'failed'` instead of retrying without end.
4. The esbuild child process has a memory cap and counts in the memory gate.
5. The load test of section 20 runs while a synthetic load exercises the sibling apps on the same pool.

If the gate or the load test fails, memory or the pool is raised for all apps (SCOPE.md section 3, decision 1); it is not worked around.

> **Review F1.9 (18 Dec 2026).** The five controls above are new. *Why:* five connections and a 160 MiB heap are shared by every TrialAgents app, so one busy workspace must not be able to take all of either.

To verify with the owner or in the Render dashboard: the production PostgreSQL version (CI pins 16); whether the service ever runs more than one instance (this design is correct either way, section 9.4); whether the database role may `CREATE SCHEMA`, `CREATE EXTENSION pg_trgm` and `CREATE ROLE` (the siblings' workers already create schemas; roles are needed by section 9.5).

## 5. Identity

### 5.1 Principals

Every request resolves to one principal before the router runs:

| Principal | How authenticated | May be |
|---|---|---|
| `person` | Intel session cookie `intel_agent_session` plus CSRF token on writes | organization owner or member |
| `chatgpt`, `claude` | OAuth bearer for resource `https://mcp.trialagents.com/platform/chatgpt` or `/claude`; the assistant is taken from the audience | the signed-in person, further limited by the assistant levels |
| `guest` | Intel session of an account that holds an app share (section 17.2) | role on the shared apps only |
| `link` | token of a public app link or collection link | what the link grants, read-only unless the link says otherwise |
| `recipient` | exchange token plus one-time code, or exchange token plus a signed-in account whose address was claimed (section 17.1) | what the exchange grants |
| `system` | the worker | fixed jobs only |

The principal, the acting person's id, the app (if any) and a request id are set as transaction-local settings in every transaction and are written into the audit log by trigger (section 10).

### 5.2 Accounts and sign-in

The Platform uses Intel's shared accounts (`public.users`, `sessions`; Appendix D3). The Platform's own `local_accounts`, `session`, `oauth_*`, MFA and sign-in pages are not rebuilt.

Consequences to handle:

- **CSRF.** The interface expects `GET /api/me` to return `{user, csrf, workspaces}` and sends `X-CSRF-Token` on writes (Appendix A §1). Intel's sibling apps check `Origin` instead. Implement both: the `me` operation returns a per-session token derived by HMAC from the session id, and the route checks `Origin` and the token.
- **The shared account system is not changed** (owner decision D15, which replaces D2): no email verification and no two-step sign-in for now. Intel has neither (`email_verified` exists as a column and is never set). Consequences inside the Platform: an account's email address proves nothing by itself, so wherever an address grants access the Platform asks for proof it already has a mechanism for (section 17.1); the `MfaSettings` screen and its entry in `AccountSecurity` are removed as a listed interface edit (section 14.2 item 4).
- **Session lookup cost.** `authenticatedUser(request)` is one query. The adapter may cache the result in process for at most 30 seconds, keyed by the hash of the session token. A sign-out or password change therefore takes effect within 30 seconds on the Platform. Record the chosen value.
- **OAuth introspection** (`introspectAccessToken`, then the user row) may be cached the same way for at most 60 seconds; access tokens live 15 minutes.
- **Return addresses.** Add the Platform host and its paths (`/apps/...`, `/join`, `/join-app`, `/shared-app`, `/exchange`, `/collect`) to the allowed `?return=` targets in `app/auth/page.tsx`, and the product label to `app/lib/email.ts`.

### 5.3 Organizations and workspaces

- `platform.organizations` and `platform.org_members(role: owner | member)`. At least one owner always (enforced by trigger).
- `platform.workspaces` belong to one organization. Signing in creates nothing by itself. An organization and its first workspace are created only by `initialize_account`, which the interface calls in three cases: a signed-in account with no organization and nothing shared with it opens the Platform's own entry (`/`); the person chooses "Create your own workspace" on the "Shared with me" screen; or an assistant panel opens for an account with no organization, as today. An account that arrives through an exchange link, an app share (`/join-app`), a collection link or `/shared` stays without an organization (17.1). One that accepts an invitation (`/join`) joins the inviting organization and gets none of its own.
- Invitations to an organization are kept as today (`W/invitations`, Appendix A §3b; Appendix B §4.4): the owner creates a link with a label, a role and grants, valid 1 to 30 days; the platform sends no email; whoever opens the link while signed in to an Intel account and accepts becomes a member. The link is the credential, so no address check applies.

> **Review F2.3 (18 Dec 2026).** Creating an organization no longer follows from the first sign-in. *Why:* that contradicted 17.1, where an external account is never a member of any organization or workspace.

### 5.4 Plans and limits

Owner decisions D27 to D30. A plan belongs to an organization.

| Plan | Price | Emails to people outside through the TrialAgents sender, per day | Apps | Team members | File storage |
|---|---|---|---|---|---|
| Free | none | 10 | 5 | 3 | 1 GB |
| Startup | $195 a month | 50 | 20 | 10 | 10 GB |
| Business | $495 a month | 200 | 100 | 99 | 100 GB |
| Enterprise | agreed with each customer | set per organization | set per organization | set per organization | set per organization |

These four numbers are the only differences between plans in the first release. Every function is available on every plan. 1 GB is 2^30 bytes.

```sql
platform.plans(id text pk, name, price_cents int, currency text,
               external_emails_per_day int, max_apps int, max_members int,
               storage_bytes bigint)                                         -- seeded: free, startup, business, enterprise
platform.organizations(…, plan text not null default 'free' → platform.plans,
               plan_limits jsonb,                                            -- Enterprise only: the agreed numbers
               storage_used bigint not null default 0)
platform.org_usage(org_id, day date, external_emails int not null default 0, pk(org_id, day))
```

What is counted:

- **Emails to people outside.** Only emails that leave through the TrialAgents sender, that is, from the TrialAgents domain (owner decision D28). One for each recipient address of each message, when the address is not the account address of a member of the organization: `send_email` with sender `trialagents` (15.3), exchange invitations, reminders, updates, digests and notices (16), and app-share invitations (17.2). Not counted: anything sent through the customer's own Resend connection, emails to members, one-time codes (they keep their own limit of 5 an hour) and invitations to join the organization (a link, no email; 5.3). A day is a calendar day in UTC.
- **Apps.** Rows of `platform.apps` that are not archived, over all workspaces of the organization. The draft of a new app counts.
- **Team members.** Rows of `platform.org_members`, owners included. Guests, link visitors and exchange recipients are not members and do not count.
- **File storage.** The sum of `size` over the rows of `platform.blobs` in all workspaces of the organization (owner decision D29): documents and their versions, files received from exchange recipients and through collection links from the moment they arrive (16.2), and app files. A file is counted once per workspace however many versions point to it. Archived files count until they are removed after 90 days (D11), because they are still stored. Table rows, the log and extracted text do not count.

Enforcement is in the database, inside the one flight of the request (7.1), so it adds no round trip:

1. `platform.claim_external_emails(n)` runs in the statement that writes outbox rows for the TrialAgents sender. It adds `n` to today's row of `org_usage` (`insert … on conflict … do update … returning`) and raises `PV007` when the sum passes the limit. The transaction rolls back: the send is refused whole, nothing is queued and the counter is unchanged.
2. `platform.claim_app_slot()` runs when an app row is created (draft of a new app, installation, duplicate) or restored from the archive. It locks the organization row, counts and raises `PV007` at the limit.
3. `platform.claim_member_slot()` runs when an invitation is created (check only) and when it is accepted (lock, count, insert).
4. `platform.claim_storage(bytes)` runs in the transaction that inserts a new row of `platform.blobs`: it adds to `organizations.storage_used` and raises `PV007` past the limit. The first request of an upload (6.6) compares the declared size with the room left and refuses at once, so that nobody sends 25 MB to learn it. The clean-up job (22) subtracts when it removes a file, and the daily size job recomputes the counter from `platform.blobs`. An upload by an exchange recipient into a full organization is refused with a neutral message ("this organization cannot receive files at the moment") and logged as in item 7.
5. All four are `security definer`: the workspace role cannot read rows of other workspaces (9.5). The limit is `plan_limits` when set, else the row of `platform.plans`.
6. The router maps `PV007` to the error `plan_limit` with `{limit: 'external_emails' | 'apps' | 'members' | 'storage', max, used, plan}`. The interface shows it through the shared notice (14.2 item 8). On the website, for example: "Your Free plan allows 10 emails a day to people outside your organization. An organization owner can upgrade on the Subscription page." Inside ChatGPT and Claude the rule below applies.
7. Emails the worker creates (scheduled reminders, digests, notices; 16.4) claim in the same way when they are queued. Without quota the item stays scheduled and is tried again after the next 00:00 UTC; a reminder or notice whose date has passed by then is dropped. One `org_audit` row per organization and day records that the limit was reached.
8. Usage above the limit of the current plan (a subscription ended, a lower plan chosen): nothing is archived, removed or blocked. New apps, new members, further sends and further uploads are refused until usage is under the limit.

No upgrade inside ChatGPT and Claude (owner decision D30). The plugins offer no upgrade: no button, no price, no plan comparison and no checkout, neither in the panel nor in a tool result, a tool description, the guide or the plugin listing.

- In the panel the `plan_limit` notice names the limit and carries one link, "Open account settings", to Settings on the website (`/?tab=access&settings=account`), opened the way the panel opens the connector review link today. Example: "Your organization's plan allows 10 emails a day to people outside. Plans are managed in account settings on the website."
- A tool result with `plan_limit` carries the same sentence and the same address, and nothing else about plans.
- The Subscription tab exists on the website only, as today (`src/web/main.tsx`; the panel has no Settings). Checkout and the billing portal are refused for every caller except a person on the website, as today (`origin !== 'human'` → 403).

Billing:

- Stripe, through Intel's shared set-up (D10; Appendix D8). Two recurring prices in US dollars, created by the owner in the Stripe dashboard; their ids come from the environment (`PLATFORM_STRIPE_PRICE_STARTUP`, `PLATFORM_STRIPE_PRICE_BUSINESS`; names only, rule 6 of section 0 applies).
- An organization owner starts checkout for one organization. The organization id is set on the subscription itself (`subscription_data.metadata.platform_organization`, as today's code sets `subscription_data[metadata][product]`), because later subscription events carry the subscription's metadata, not the checkout session's. `organizations.billing` stores the Stripe customer id and subscription id.
- The webhook branch does not trust the order of events. It records each event id once (`platform.stripe_events`), and for any subscription event it fetches the subscription's current state from Stripe and applies that: the plan is the one whose price id the subscription holds now; an ended or unpaid subscription puts the organization back on `free`. Returning from checkout runs the same reconciliation, and so does a daily job for every organization with a subscription. Test: the events of one upgrade delivered in reverse order, and twice, end in the same plan.
- Changing between Startup and Business, and cancelling, go through Stripe's billing portal ("Manage subscription", as today).
- Enterprise has no checkout. TrialAgents sets `plan = 'enterprise'` and `plan_limits` with a documented script (`scripts/set-plan.mjs`); no screen is built for it in the first release.
- Today's subscription is not carried over: one product, "TrialAgents Team" at €490 a month, with the Stripe ids kept on the user row (`src/server/subscription.ts`). The rebuild starts with no subscribers.

The Subscription page changes only as far as 14.2 item 9 allows.

> **Owner D28 to D30 (18 Dec 2026).** Emails through the customer's own Resend connection are not counted; file storage is a fourth limit; the plugins offer no upgrade and link to account settings on the website. *Why:* the owner's answers to the points left open after D27. The limit on emails protects the TrialAgents domain, so it applies only there.
>
> **Second review S1.8 and S2.4 (18 Dec 2026).** Received files count from arrival, and billing follows the subscription's current state. *Why:* files waiting for acceptance were stored outside the counted table; and metadata on the checkout session is not on later subscription events, which may also arrive out of order.

> **Owner D27 (18 Dec 2026).** This section is new. It replaces "the Subscription page keeps its appearance" of D10 and backlog decision K1 of 19 November 2026, which had left plans, seats and quotas open. *Why:* the owner replaced the send restrictions with limits by plan and named the plans, prices and limits.

## 6. Data plane

### 6.1 Schemas

- **`platform`**: the control plane. Created by `app/server/schema.sql`, idempotent and additive, applied by the worker under `pg_advisory_xact_lock(hashtext('platform.schema.v1'))` and lazily by the first request (house convention).
- **`ws_<32 hex of the workspace uuid>`**: one schema per workspace, created with the workspace. Holds one real table per user table, link tables, the workspace audit log and project membership.

Why a schema per workspace: isolation by `search_path` with no row filter on any data statement; no `workspace_id` in any index; `DROP SCHEMA` deletes a workspace completely; a workspace can be dumped or moved on its own. Scaling boundary, stated plainly: PostgreSQL is comfortable with tens of thousands of tables; at roughly 50 tables per workspace this design is sound into the low thousands of workspaces. Beyond that, move workspaces across databases (the per-workspace schema makes this a dump and restore). Do not optimise for that now.

### 6.2 Control-plane tables (sketch)

Types and constraints are indicative; names are fixed unless there is a reason recorded in `DECISIONS.md`. Every table that belongs to a workspace carries `workspace_id not null`, also where the sketch leaves it out for brevity, and a child table references its parent by `(workspace_id, <parent id>)` (section 9.5).

```sql
-- organizations and people
platform.organizations(id uuid pk, name, created_at, billing jsonb, plan text not null default 'free', plan_limits jsonb)   -- section 5.4
platform.plans(…), platform.org_usage(org_id, day, external_emails)   -- section 5.4
platform.org_members(org_id, user_id text → public.users, role text check (role in ('owner','member')), created_at, pk(org_id,user_id))
platform.invitations(id, org_id, label, role, grants jsonb, token_hash, expires_at, accepted_at, revoked_at, created_by)

-- workspaces
platform.workspaces(
  id uuid pk, org_id, name, schema_name text unique, db_role text unique,   -- section 9.5
  access_version bigint not null default 1,   -- bumped by triggers, section 9.3
  schema_version bigint not null default 1,   -- bumped by every catalog change
  home_version   bigint not null default 1,   -- bumped when apps or projects change
  chatgpt_data_max, chatgpt_apps_max, claude_data_max, claude_apps_max text default 'edit',
  archived_at, created_at)
platform.workspace_members(workspace_id, user_id, pk(workspace_id,user_id))   -- no external_send flag (D26)
platform.assistant_limits(workspace_id, user_id, assistant, data_level, apps_level, pk(...))
platform.projects(id, workspace_id, name, archived_at, version)

-- catalog: the description of every workspace table
platform.tables(
  id uuid pk, workspace_id, key text, label text, physical_name text,      -- 't_' || 16 hex, never reused
  origin_app_id uuid null,       -- an app's own table follows the app role
  searchable uuid[] ,            -- column ids included in _search
  archived_at, version int, unique(workspace_id,key))
platform.columns(
  id uuid pk, table_id, key text, label text, physical_name text,          -- 'c_' || 12 hex, never reused
  kind text,                     -- text|number|money|date|boolean|select|relationship|person|document|table|field
  multiple boolean, required boolean, unique_key boolean, choices jsonb, target_table_id uuid null,
  derivation jsonb null,         -- formula | computed | lookup, section 6.5
  renderer jsonb null, position int, archived_at, aliases text[] default '{}', unique(table_id,key))
platform.views(id, workspace_id, table_id, kind, config jsonb, version, created_by)
platform.table_access(workspace_id, table_id uuid null, subject_kind text, user_id text null, level text)
                                 -- table_id null = every table that is not an app's own; subject_kind team|user; level none|view|edit

-- apps
platform.apps(id uuid pk, workspace_id, project_id null, name, kind text,   -- code|tracker|form|visualization
  runtime text,                  -- native|compat-v2|standard
  current_version_id, team_default_role text default 'editor', template_id, template_version,
  archived_at, version int)
platform.app_versions(id, app_id, n int, manifest jsonb, source_digest text, document_digest text null,
  state text,                    -- draft|published|superseded
  created_by, principal, created_at, note)
platform.app_files(version_id, path text, sha256 text, size int, pk(version_id,path))
platform.app_members(app_id, user_id, role text check (role in ('owner','editor','viewer')), granted_by, granted_at, pk(app_id,user_id))
platform.app_bindings(app_id, role text, table_id, pk(app_id,role))          -- which table a declared role is bound to
platform.app_binding_columns(app_id, role, field text, column_id, mode text check (mode in ('read','write')), pk(app_id,role,field))
platform.app_person_context(app_id, user_id, context jsonb, pk(app_id,user_id))
platform.app_access_requests(...)   -- as today, Appendix C §D.2
platform.app_shares(id, app_id, kind text, email null, token_hash, mode text, expires_at, revoked_at, accepted_by, accepted_at)

-- content-addressed storage in PostgreSQL (owner decision: files stay in PostgreSQL)
platform.blobs(workspace_id, sha256 text, size int, bytes bytea, created_at, pk(workspace_id,sha256))
platform.documents(id, workspace_id, name, archived_at)
platform.document_places(workspace_id, document_id, table_id, row_id, column_id, pk(…))   -- where a document is attached (9.6)
platform.document_controls(…), platform.acknowledgements(…)   -- review state, reviewer, expiry, folder label, read confirmations: as today (Appendix B §8.1)
platform.document_versions(id, document_id, n, sha256, filename, mime, size, uploaded_by, uploaded_at, ai_readable boolean, extraction text)
platform.document_text(version_id, page int, text text, tsv tsvector, pk(version_id,page))

-- previews, approvals, idempotency
platform.previews(id uuid pk, workspace_id, user_id, principal, kind, operation jsonb, digest text,
  access_version bigint, schema_version bigint, impact jsonb, created_at, expires_at, consumed_at, result jsonb)
platform.approval_tokens(token_hash pk, user_id, workspace_id, digest, channel text, expires_at, used_at)
platform.request_keys(workspace_id, user_id, scope text, key text, digest text, result jsonb, created_at, pk(workspace_id,user_id,scope,key))   -- scope: principal, app, grant (7.3)

-- connectors, email (section 15), exchange (section 16), organization-level audit (section 10)
```

Blobs are scoped to a workspace on purpose: sharing bytes across workspaces would let one workspace learn that another holds the same file.

### 6.3 Workspace tables

For each row of `platform.tables` there is one table `ws_<id>.t_<hex>`:

```sql
create table ws_x.t_ab12… (
  id          uuid primary key default gen_random_uuid(),
  _version    integer not null default 1,
  _created_at timestamptz not null default now(),
  _updated_at timestamptz not null default now(),
  _created_by text, _updated_by text,
  _archived_at timestamptz,
  _search     text generated always as (…) stored,   -- section 6.4
  c_…         <typed columns>
);
```

Kind to type:

| Field kind | Column type | Notes |
|---|---|---|
| `text` | `text` | length limits from `validation.ts` enforced in the write path |
| `number` | `double precision` | |
| `money` | `numeric(20,4)` | sent to the interface in the form it expects today (verify in `validation.ts`) |
| `date` | `date` | wire form `YYYY-MM-DD` |
| `boolean` | `boolean` | |
| `select` | `text` | allowed values in `platform.columns.choices`, checked in the write path, not by a database constraint, so that changing choices is not DDL |
| `relationship` single | `uuid` with a foreign key to the target table, `on delete set null` | index on the column |
| `relationship` multiple (up to 100) | link table `ws_x.l_<hex>(source_id, target_id, position, pk(source_id,target_id))` with both foreign keys and an index on `target_id` | |
| `person` | `text` (user id); multiple → `text[]` with a GIN index | |
| `document` | `uuid` (document version id); multiple → `uuid[]` | |
| `table`, `field` | `text` (catalog key references) | |

Other per-workspace tables: `ws_x._project_rows(project_id, table_id, row_id, pk(project_id,table_id,row_id))` for project scope (today's `project_records`), and `ws_x._audit` (section 10).

Archiving a row sets `_archived_at`; every read adds `_archived_at is null` unless archived rows are asked for. A partial index `(… ) where _archived_at is null` is used for the default sort.

### 6.4 Indexes and search

Created automatically, never chosen by the user:

- Primary key; `(_updated_at desc, id)` partial on live rows for the default sort and for keyset paging.
- Every single-link column; both sides of every link table.
- `unique_key` columns: a partial unique index on live rows. This replaces today's application-level uniqueness check, which can race.
- Search: `_search` is `lower(coalesce(c_a,'') || ' ' || coalesce(c_b,'') …)` over the columns in `platform.tables.searchable` (default: all `text` and `select` columns, at most 12), with a GIN trigram index (`pg_trgm`). A search term of three or more characters uses the index; shorter terms scan. Changing the searchable set rebuilds the generated column and is a schema change.
- Further B-tree indexes are created only by an explicit `add_index` step (`plan_schema_change`), at most 8 per table; the catalog templates declare the ones their first screens need. Statements slower than 200 ms are logged with table, filter fields and sort fields (no values), so a missing index is found from measurements.

> **Review F3.4 (18 Dec 2026).** Index recommendations by `describe_schema` are left out of the first release. *Why:* predictable indexes plus measurement are enough for an empty start.

### 6.5 Calculated columns

Owner decisions D8 and D17: calculated columns must be supported, there is nothing existing to stay compatible with, and the design below is confirmed. No catalog app declares one (checked: no `computed`, `lookup` or `formula` in `templates/`); they are created on the Database page through the field editor, which is kept as it is ("Entered value", the four fixed formulas, "JavaScript calculation" with input field keys and a JavaScript body, "Linked field lookup").

Design: **every calculated column is evaluated by the database.** No interpreter runs on the server.

| Derivation | Implementation | Sort, filter, total |
|---|---|---|
| `formula` (sum, product, difference, ratio of numeric columns of the same row) | PostgreSQL generated stored column | yes, indexable |
| `lookup` (a value, or `first, sum, count, min, max, join`, through a link) | SQL expression compiled into the query: a correlated subquery on the indexed link | yes, in SQL |
| `computed`, all inputs stored columns of the same row | the JavaScript body is compiled to an SQL expression and becomes a generated stored column | yes, indexable |
| `computed` with a `lookup` or another calculated column among its inputs | the same compiled expression, inlined into the query (a generated column cannot refer to other tables or other generated columns) | yes, in SQL, without an index |

The JavaScript body is accepted in a defined subset and translated when the schema change is planned:

- Shape: optional `const name = <expression>;` lines, optional `if (<condition>) return <expression>;` lines, and a final `return <expression>;`.
- Expressions: `input.<key>`; number, string, boolean and `null` literals; `+ - * / %`; unary `-` and `!`; `=== !== < <= > >=`; `&& || ??`; the conditional operator; parentheses; template literals; and a fixed list of calls: `Math.round, floor, ceil, abs, min, max, pow, sqrt`, `Number()`, `String()`, `toFixed`, `toUpperCase`, `toLowerCase`, `trim`, `length`, `includes`, `startsWith`, `endsWith`, `Date.parse` (so that date differences in days work as they do in today's examples).
- Anything else (loops, function definitions, other globals, the current time, random numbers) is refused at plan time with a message that names the construct and lists what is allowed. Extend the subset when a real need appears; do not add an interpreter.
- Semantics are SQL's and are documented in the editor's help text: a missing input makes the result empty; division by zero gives empty; `+` concatenates when an operand is text; the result is cast to the column's kind and a result that cannot be cast is a plan-time error where it can be known and empty otherwise.
- Parse with a small JavaScript parser loaded only when a schema change is planned. Every identifier in the generated SQL comes from the catalog and every literal is emitted as a typed SQL literal by the compiler, never by string pasting of user text.

Consequences: values are never stale and need no backfill job (adding or changing a generated column rewrites the table inside the schema change, section 11.3); imports do not run code per row; today's failure above 1,000 rows disappears; the server needs no QuickJS. Dependency cycles, and the removal of a column another calculation depends on, are rejected at plan time. The response keeps today's per-value status field (`row.derived[key]`), always "ok" or "empty".

Limits, checked at plan time: a calculation may build on other calculated columns at most 3 deep and use at most 5 lookups in total; a `lookup` aggregate reads at most the 100 links a multiple relationship allows. `describe_schema` marks calculated columns that cannot use an index. Section 20 has two lines of its own for sorting and filtering by a `lookup` and by an inlined `computed` column. If one of them fails, the fallback is fixed in advance: that `lookup` is kept in a real column maintained by database triggers on the link and on the source table, and indexed. That is still evaluation by the database (D17). Do not build the stored form before a measurement asks for it. The stored form moves the cost to writes: one source row may feed thousands of rows, and a save of it would rewrite them all. So it has its own gate: section 20 has a line for saving a source row with 1,000 dependents, a lookup is stored only when that line passes, and a lookup whose source rows feed more than 1,000 rows each stays computed at read time and is marked as not indexable.

Order of building. The translator is built core first: `return` with `input` references, literals, arithmetic, comparison, `&& || ??`, the conditional operator and the `Math` calls, each with tests. The remaining items of the list above follow before release, because the field editor's own help names them (`docs/FIELD_CAPABILITIES.md`: `Date.parse`). Nothing beyond the list is added without a request from a user.

> **Review F1.7 (18 Dec 2026).** Limits, two budget lines and a fixed fallback were added; decision D17 is unchanged. *Why:* a correlated lookup cannot use an index for sorting, so without a limit and a measured line it could bring back the slow tables this rebuild removes.
>
> **Second review S1.9 and S3.1 (18 Dec 2026).** The stored fallback has a write-side gate, and the translator is built core first. *Why:* keeping a lookup in a column makes every save of a widely used source row as large as its dependents; and the language list is small but need not all exist before the first schema test passes.

Field renderers of kind `code` (display code that receives `input.value`; `docs/FIELD_CAPABILITIES.md`) are display only: run them in the browser with the QuickJS engine the interface already ships for apps (verify where they run today).

### 6.6 Documents

- Bytes in `platform.blobs`, 25 MB per file, within the organization's storage limit (section 5.4). PostgreSQL stores `bytea` out of line (TOAST); never select `bytes` in a statement that also returns other rows.
- Upload: the interface sends base64 in JSON today (`preview_document_upload`). Through Intel's 24 MiB JSON limit that carries about 17 MB. To keep 25 MB, the upload helper streams to `POST /api/platform/upload` in 1 MB parts (Fundraise precedent, Appendix D10) and then calls the unchanged operation with a reference instead of base64. This is a transport edit (section 14.2).
- Download and viewing stream from the database in chunks through `GET /api/platform/file/document/<versionId>`, after an access check, with `private, no-store`.
- Text extraction runs in the worker (pdfjs, mammoth, jszip) and fills `platform.document_text` with a `tsvector` per page for `documents.search` and `documents.quote`.
- No optical character recognition runs on the server (owner decision D4). A file with no extractable text is stored with `extraction = 'no_text'`. The assistant is asked to do the recognition:
  - `documents` (read text, search, quote) on such a version returns the error `text_unavailable` with this guidance in the message: the file is scanned or an image; read it yourself, recognise the text, and store it with `documents` action `store_text`, then repeat the request.
  - `documents` action `get_original` returns the file to the assistant: an image as image content; a PDF as an embedded file where the host accepts one (verify per host), otherwise the message asks the person to attach the file in the conversation.
  - `store_text({versionId, pages: [{page, text}]})` writes `platform.document_text` and sets `extraction = 'assistant'`. It needs write access to the document and Data level Edit, is logged with the assistant as principal, and is refused when text already exists from server extraction.
  - Text stored this way is marked "recognised by ChatGPT" or "recognised by Claude" wherever the interface shows the extraction state (the state label already exists; verify), and `documents.quote` results on it carry `source: 'assistant'`, because an exact-quote check against text an assistant typed is weaker evidence.
  - On the website a scanned file shows today's "no readable text" state.

## 7. Request protocol

### 7.1 One flight, one transaction

Every operation that touches workspace data runs as one transaction sent in one network flight: four simple-protocol messages written to one reserved connection without waiting for answers in between, none with bind parameters.

```sql
begin
select set_config('platform.args', $q7f3k2${"workspace": "…", "user": "…", "principal": "…", …}$q7f3k2$, true)   -- the values message
select platform.begin_request(); <data statement(s) generated by the compiler>                                    -- the work message
commit
```

The values travel alone in the second message, and the text of the work message holds identifiers and keys only. This split exists because of the database's own log. PostgreSQL writes the text of a message to its log when a statement in it raises an error (`log_min_error_statement`, default `error`) or runs longer than the provider's slow-statement threshold (`log_min_duration_statement`). The values message does one assignment: it cannot raise and it takes microseconds, so it is not logged; only a server stalled for longer than the slow-statement threshold could log it. The work message can fail or be slow, is then logged, and contains no value. When a statement in the work message raises, the rest of that message is skipped, the transaction is in its failed state and `commit` ends it as a rollback.

Measured on PostgreSQL 16 with postgres.js 3.4.7 and Intel's setting `prepare:false`, through a proxy that counts flights, against a server with default logging plus a slow-statement log of 200 ms ([evidence/log-and-deadline.mjs](evidence/log-and-deadline.mjs); the flight counts of the forms tried first are in [evidence/single-flight.mjs](evidence/single-flight.mjs)):

| Way of sending the same request | Flights | Record value in the server log when the request is refused | when it is slow |
|---|---|---|---|
| A. One message with the values as a literal inside it (this section as revised on 18 December) | 1 | **yes** | **yes** |
| B. One function call with the values as one bound parameter | 2 | no | **yes** |
| C. Split into a values message and a work message (the form above) | 1 | no | no |
| D. A conventional transaction with bound parameters (`sql.begin`) | 6 to 7 | no | **yes** |

What explains the table: `sql.begin` awaits `BEGIN` and `COMMIT` separately, and with `prepare:false` every statement that has a bound parameter is described first, which costs a second flight per statement. PostgreSQL logs bound parameters with a slow statement (`log_parameter_max_length`, default: in full) and not with a failed one (`log_parameter_max_length_on_error`, default 0). An ordinary database role cannot change any of these settings for itself (`42501`, measured), so the form has to be safe under the provider's settings.

Rules that follow:

1. The hot path does not use the adapter's `transaction()` (Appendix D6). The adapter gains `request(values, work)`: it reserves one connection (`getSql().reserve()`), writes the four messages without awaiting, collects the results and releases the connection. `transaction()` stays in use where the count does not matter (schema changes, imports, the worker).
2. Values never appear in SQL text other than the values message. They travel as JSON inside a dollar-quoted literal whose tag is random per request and is checked not to occur in the document. One function in the adapter builds that literal and nothing else may; a fuzz test covers it. Statements read values by key with a cast, and a save unpacks its rows once with `jsonb_to_recordset`, not once per value.
3. A value read from JSON is not a constant to the planner. Phase 0 measures the queries of section 20 in this form. Where a plan suffers, the compiler may emit that one value as a typed literal in the work message, for numbers, uuids, dates and booleans only, never for text. Such a literal can reach the log, which is why text is excluded; `MEASUREMENTS.md` lists every query that uses one.
4. **No record value in the database log** is a requirement with its own permanent test: refused and slow requests carrying marker values are sent to a server with default logging and a slow-statement log, and the log is searched for the markers. What no form avoids is the detail line PostgreSQL adds to a constraint error ("Key (email)=(…) already exists", "Failing row contains …"; measured). The write path therefore validates before it writes (8.2 step 1), and the unique-value check of 8.2 step 6 runs as a read before the write, so that a violation is the exception. Phase 0 reads the provider's settings (`log_statement`, `log_min_duration_statement`, `log_error_verbosity`); with `log_statement` set to `mod` or `all` every form leaks and the owner has it changed before any customer data is stored.
5. **Phase 0 compares the forms on the workload of section 20** and does not take C on the flight count alone: forms C, B and D, measured for 95th-percentile latency end to end, throughput, time a connection is held, memory of the web process, database CPU and the effect on the sibling apps' synthetic load. The fastest form that passes the log test is built; between forms within measurement noise of each other the simpler one wins. Owner decision D18 stands: one round trip is the aim, and a form with three or more is accepted only with that evidence recorded.
6. If the reserved connection cannot be used through Intel's own client module, form B is the second choice.

"Round trip" in this document means one such flight, and the counter of section 20 counts flights.

> **Review F1.1 (18 Dec 2026).** The request stopped being a pipelined `sql.begin`. *Why:* the client does not send `sql.begin` in one round trip (6 flights measured); the owner asked for a single trip to be found before any fallback is accepted (D18).
>
> **Second review S1.1 and S5 (18 Dec 2026).** The values now travel in a message of their own, and phase 0 compares three forms on the real workload. *Why:* with the values inside the one message, every refused or slow request wrote record values into the database log (measured). The split keeps one flight and wrote none. The existing measurement proved flight counts for a small request, not which form is fastest under load.

`platform.begin_request` is one `plpgsql` function that reads its arguments from `platform.args` and:

1. takes the shared workspace lock with `pg_try_advisory_xact_lock_shared(<workspace key>)` and raises `PV004` (schema change in progress) at once when it is not granted. It never waits. Schema changes take the exclusive form of the same lock (section 7.2), so no data statement ever runs against a half-changed table. Shared advisory locks are held in memory and write nothing;
2. sets transaction-local settings: `search_path` to the workspace schema, `lock_timeout` (3 s), the request deadline (below), the actor settings read by the audit triggers (`platform.user`, `platform.principal`, `platform.app`, `platform.request`) and, for a `recipient`, the exchange and group the row policies of section 9.5 compare against;
3. reads `access_version`, `schema_version` and `archived_at` of the workspace and raises SQLSTATE `PV001` (stale versions; the message carries the current values) or `PV002` (archived, for writes) when they do not match. For the principals `guest`, `link` and `recipient` it also checks the grant row: `revoked_at is null and (expires_at is null or expires_at > now())` (section 9.2). A grant without an end date is valid, as today (Appendix B §1.1: `exchanges.expires_at` is nullable);
4. switches to the workspace's database role with `set_config('role', …, true)` as its last step, so every statement after it runs with rights on that workspace only (section 9.5);
5. returns the workspace's data revision (section 12.5).

**Request deadline.** `statement_timeout` limits each statement separately, so it does not bound a request of several statements: four statements of 1 s under a timeout of 1.5 s ran for 4 s (measured). `begin_request` therefore sets `platform.deadline` to now plus the request's budget (15 s for the hot path; the former per-statement value), and the compiler puts `select platform.tick()` in front of every data statement. `tick` sets `statement_timeout` to the time left and raises `PV008` when none is left, so the whole request ends at its deadline wherever it is (measured: stopped at 2.5 s of a 2.5 s budget, connection clean). The adapter cancels the request from outside one second after the deadline as a backstop. The router answers `PV008` with a retryable `busy`.

> **Second review S1.5 and S2.5 (18 Dec 2026).** The deadline is new, and a grant with no end date passes step 3. *Why:* a batch of twelve queries with counts could otherwise hold one of five shared connections for minutes; and `expires_at > now()` is not true for an empty date, so every exchange without an end date would have been refused.

On `PV004` the server retries from outside the pool (3 attempts, 100 to 400 ms apart) and then answers with a retryable "workspace is being updated".

> **Review F1.2 (18 Dec 2026).** The workspace lock is now tried, never waited for, by readers and by schema changes alike. *Why:* as first written, every request of a workspace would wait behind a schema change of up to 60 s while holding one of five shared connections, which would stop every TrialAgents app.

A raised error rolls the transaction back and the statements after it are not executed. Both measurements showed this: a refused save changed no row and left the connection clean for the next request. Phase 0 turns the scripts into permanent tests, repeats them through Intel's own client module, and repeats them behind a transaction pooler if the service is ever put behind one. The server then reloads what is stale (the access snapshot, the catalog, or both), recompiles and retries once. A second failure is returned to the client as `access_changed` or `schema_changed`, which the interface already handles (Appendix A §5c lists the codes it knows).

The same holds for errors `42P01`, `42703` and `42804` (missing table or column, type mismatch): treat as a stale catalog, reload, retry once.

No statement in the hot path takes a row lock on `platform.workspaces`. The current code locks that row at 70 sites; that is the main source of contention being removed.

### 7.2 Connection budget

- Reads and saves: one connection for one round trip.
- Operations that wait on something external (connector calls, email sends, bundling, text extraction) do their database work before and after in two separate short transactions and hold no connection in between.
- Imports: rows are inserted in statements of at most 1,000 rows, inside one transaction, with a ceiling of 50,000 rows per import and a statement timeout of 60 s.
- Schema changes: one transaction. The exclusive advisory lock is taken with `pg_try_advisory_xact_lock`, retried from outside the transaction for up to 5 s, so a change never queues in front of readers; `lock_timeout` 3 s. Inside a web request a change may run for at most 5 s and touch at most 20,000 rows (starting values). Anything larger is applied by the worker on its own connection, in the same single-transaction way (section 11.3). While a large change runs, that one workspace is paused and nothing else is. Building a copy and swapping it in is not part of the first release; add it if a measured pause exceeds 60 s.

### 7.3 Idempotency

Every write operation accepts a client `requestKey` (the interface already sends one for `save_app_records`). In a keyed write the statement after `begin_request` is `select platform.claim_request_key()`, which reads the key and a digest from the arguments and inserts the key. The key is scoped to the context it ran in: workspace, user, principal, app and, for `guest`, `link` and `recipient`, the grant. The digest is a hash of the canonical changes and of that context. If the key exists it raises `PV005` (same digest: a replay) or `PV006` (same key, different payload: `409 key_reused`), and the raise stops the message before the write statement runs, as `PV001` does. The write statement stores its own result in the key row as its last common table expression, so key, data and result commit together or not at all. The stored result holds ids, versions and the undo id only, never field values. On `PV005` the replay has already passed `begin_request` and the access check against today's snapshot; the server then reads the rows of the stored ids in a second flight through the normal read path, so the caller gets what it may read now, with `replayed: true`. A duplicate that arrives while the first is still running waits on the unique index until the first commits and then takes the same path. Keys are kept 24 hours. Test: the same save sent twice at once, and twice in sequence, changes the rows once.

> **Review F1.6 (18 Dec 2026).** Replaces `insert … on conflict do nothing returning`, which returns no row on a conflict and does not stop the statements sent after it. *Why:* a retried save must never apply twice.
>
> **Second review S1.6 (18 Dec 2026).** The key carries its context and the stored result no longer holds values. *Why:* a replay through another app, another principal or after a right was reduced must not return what the first call was allowed to see.

## 8. Reads and writes

### 8.1 Structured query

One query shape is accepted from every caller (interface, app SDK, assistants) and compiled to SQL that reads its values from the request's arguments (section 7.1). There is no free-form SQL from clients.

```ts
type Query = {
  table: TableRef,                         // table id, or {app, role}
  select?: FieldKey[],                     // default: all readable
  filter?: Filter[],                       // up to 8: {field, op, value}
  search?: string,                         // up to 500 chars
  sort?: {field: FieldKey, direction: 'asc'|'desc'}[],   // up to 3
  limit?: number,                          // 0..100 (default 25); 0 = count only
  offset?: number,                         // kept for the existing interface, up to 1,000,000
  after?: Cursor,                          // keyset paging for the SDK and assistants
  archived?: 'active'|'archived'|'all',
  count?: boolean                          // default true for the interface, false for the SDK
}
type Aggregate = { table, groupBy?: FieldKey, metrics: {op:'count'|'sum'|'avg'|'min'|'max', field?}[], filter?, search? }
```

- Filter operators: today's `equals, contains, empty` (`src/shared/schema.ts`) plus `not_equals, in, gt, gte, lt, lte, between, not_empty` for the SDK and assistants.
- The compiler works only from the catalog snapshot and the access snapshot. Identifiers come from `physical_name` values it loaded itself; every value travels in the request's JSON arguments (section 7.1), never in SQL text.
- Rows are returned in today's shape `{id, version, data: {<field key>: value}}`. When the caller is an app, field keys are the keys of its binding (`platform.app_binding_columns.field`), so a merged or re-pointed column keeps the name the app uses.
- A batch of up to 12 queries (`queryMany`, today's `records.readMany` and `read_app_data`) is one request with one `begin_request`, under one deadline (7.1).
- The count for a filtered page is a second statement in the same work message. For the SDK, `count` is off by default.
- Project scope: when the app's manifest scope is `project`, the compiler adds `exists (select 1 from _project_rows where project_id = $p and table_id = $t and row_id = id)`.

### 8.2 Write path

```ts
type Change =
  | {kind:'create_record', table, values, id?}
  | {kind:'update_record', table, id, expectedVersion, values}
  | {kind:'archive_record', table, id, expectedVersion}
  | {kind:'restore_record', table, id, expectedVersion}
save(changes: Change[1..50], {requestKey, app?})
```

1. Validate in process with the ported `validation.ts` against the catalog (types, required, choices, limits, link targets of the right table). Link targets are verified by the foreign key, not by a prior read.
2. Check write access against the snapshot (and, through an app, the binding column modes).
3. Calculated columns need no step here: the database evaluates them (section 6.5).
4. Send one request (section 7.1): the arguments, `begin_request`, `claim_request_key` (7.3), then **one** statement for the whole save, built from data-modifying common table expressions. The default is one expression per table and kind of change, not one per change: the changes of a kind are unpacked once and joined on `id` and expected version,
   `with c as (select * from jsonb_to_recordset(<changes of this table>) as c(id uuid, expected bigint, …)), u as (update t set …, _version = t._version + 1, _updated_at = now(), _updated_by = $u from c where t.id = c.id and t._version = c.expected returning …), … select platform.require_rows((select count(*) from u) + …, $n), …`,
   where a column absent from a change keeps its value. The last expression raises the revision of every table written (section 12.5). Phase 0 measures this grouped form against one expression per change, up to 50, and the simpler one stays unless it misses the budget of section 20.
5. An update that matches no row means a version conflict or a missing row. `platform.require_rows` raises `PV003` when the number of affected rows differs from the number of changes, so a save applies completely or not at all. On `PV003` the server runs the slow path: read the current rows and, from the audit log, the fields changed since `expectedVersion`. If none of the fields in the change were touched, re-apply on the current version; otherwise return `409 stale_value` with the newer value per field, as today.
6. Unique values are checked before the write, by an `exists` on the unique index in the same statement, which raises `PV009` with the field and no value; a race that still reaches the index (`23505`) returns the same `409 conflict` naming the field. Foreign-key violations (`23503`) return `invalid_input` naming the link. This order keeps values out of the database log (7.1 rule 4).

Access through other tables. The compiler applies the access snapshot to every table a statement touches, not only the one named in `table`: the source table of a `lookup`, the target of a relationship whose label or fields are returned, and the tables behind `groupBy` and metrics. A calculated or linked value whose source the caller cannot read is treated as a column the caller cannot read: left out of rows and refused in `filter`, `sort`, `search` and `aggregate`. `_search` holds stored columns of its own row only, so search cannot reach another table.

Writes follow the same rule. A link may be set only to a row in a table the caller can read and, through an app with scope `project`, only to a row of that project (an `exists` on `_project_rows` inside the save statement, no extra flight). `update_record`, `archive_record` and `restore_record` through such an app carry the same project predicate, and `create_record` adds the `_project_rows` row in the same statement. The fuzz test of 9.5 has a cross-table and a cross-project variant.

> **Review F1.8 (18 Dec 2026).** Both paragraphs above are new and follow decision A2 of 19 November ("the platform enforces table access for records, linked apps, assistants … and history"). *Why:* 8.1 scoped project reads only, and nothing said what a lookup or a link shows of a table the reader has no access to.
>
> **Second review S3.2 (18 Dec 2026).** Step 4 groups changes by table and kind where it had one expression per change. *Why:* fifty separate modifying expressions in every save is more generated SQL than the task needs; the grouped form is shorter and is measured against the other before either is fixed.

Record edits by a person, or by an assistant whose Data level is Edit, save directly (decision A6 of 19 November 2026). Changes to schema, access, apps, connectors and exchange go through a preview (section 13).

### 8.3 Undo and history

- History of a row is read from the audit log (section 10) by `(table_id, row_id)`, filtered to the fields the reader may see today.
- Undo: every save's audit rows share a request id. `undo.list` returns the acting person's last 20 saves of the last 60 minutes in the open app; `undo.run` applies the inverse values if `_version` of each row is still the one the save produced, otherwise it refuses. No separate undo table.

## 9. Access

### 9.1 Model

Build the model decided on 19 November 2026 (`docs/scopes/PLATFORM_DECISIONS_SNAPSHOT_2026-11-19.md`, R1 to R5 and A1 to A7; summary in Appendix C §D.6). Do not rebuild the legacy layer (per-column rules, workspace roles editor / viewer / inspector, `allowed_users`, `allowed_types`, `database_browse`, `direct_data`, tracker-tab rules, workflow rules).

Rules, in evaluation order:

1. **Workspace gate.** A person reaches a workspace as an organization owner, or as an organization member with a row in `workspace_members`, or through a share or an exchange. Anyone else → not found. Archived workspace → read only.
2. **Organization owner** → owner of every app, edit on every table, sees the full log.
3. **App role** = the person's row in `app_members`, else the app's `team_default_role` (`editor` by default, `viewer` or `none`), for members only. Guests and links never get the team default.
4. **Table access.**
   - A table with `origin_app_id` follows the role on that app: none → no access, viewer → read, editor or owner → write.
   - Any other table follows `platform.table_access`: the most specific row wins (person and table, then team and table, then person and all tables, then team and all tables). Default for members when no row exists: `edit` (owner decision D23). Guests and links never get this default, and an assistant stays capped by its Data level.
   - Through an app, the effective right on a table is the lower of the table right and the app role, and is further limited to the columns and modes of the app's binding.
5. **Assistants.** For principal `chatgpt` or `claude`: the lower of the organization maximum, the person's own rights and the person's personal limit, separately for Data and for Apps. Data `view` removes writes; Data `blocked` removes all record access. Apps is `blocked` unless the person owns the target app or is creating a new one; Apps `edit` still requires a person's approval for every app change (decision A4).
6. **Sending to people outside.** There is no per-person right any more (owner decisions D26 and D31); the `external_send` flag of today is not rebuilt. An organization owner or member may send to people outside the organization wherever the app or screen offers it. A guest, a link visitor or an exchange recipient never sends on the organization's behalf. An assistant acting for a member sends with Data level Edit, and its send counts as that person's request (section 13.2 item 6). Volume is limited by the organization's plan only (section 5.4).
7. **Project scope.** An app whose manifest scope is `project` sees only rows in `_project_rows` for its project.

Cases that follow from the rules above, stated so that nobody has to derive them:

- An app's own table follows the role on its origin app for everyone, also when other apps are bound to it. A person with no role on the origin app has no access to that table through any app, and sharing warns about it (decision A5).
- A table has one origin app or none, never two.
- After `merge_tables` the surviving table keeps its own origin and access rows; the absorbed table's access rows are archived with it. The impact report lists every person who gains access to the absorbed rows, and a merge that widens access is approved by an organization owner on the website only.

> **Review F4.1 (18 Dec 2026).** The default for a table with no rule is `edit` (D23), and the three cases above are spelled out. *Why:* with `view` as default, apps could not write to shared tables until an owner opened each one; decision A2 requires that restricted data stays protected through a merge.

> **Owner D26 (18 Dec 2026).** Rule 6 no longer names a right, and the Access page no longer shows the row "Send to people outside the workspace". *Why:* the owner lifted the restrictions on sending and limits it by plan only. The assistant dials stay: they are the organization's own setting for what an assistant may do.

Who may change what: as in Appendix C §D.2 (an owner sets any role; an editor grants Editor or Viewer; a viewer grants Viewer; only owners lower or remove; never your own role; people only, never an assistant). Access requests and member removal with ownership transfer are kept as implemented today.

Access grid (`read_access_grid`, `save_access_grid`): the interface renders whatever row kinds the server returns. Return `project`, `tool`, `database`, `table` and `connection` rows. Do not return `column`, `app_section`, `workflow` or `automation` rows (owner decision D12), nor the `external_send` row (owner decision D26). Both are visible changes listed in SCOPE.md section 4.1.

### 9.2 Snapshot

Computed by one SQL statement per `(workspace, user, principal)`, and for `guest`, `link` and `recipient` per `(workspace, principal, grant)` (see the bullets below the type):

```ts
type AccessSnapshot = {
  workspaceId, userId, principal, accessVersion,
  orgRole: 'owner'|'member'|null, archived: boolean,
  assistant: null | {data:'edit'|'view'|'blocked', apps:'edit'|'view'|'blocked'},
  apps:   Map<appId,   {role:'owner'|'editor'|'viewer', projectId: string|null}>,
  tables: Map<tableId, 'view'|'edit'>,              // direct access, as on the Database page
  connectors: Map<connectorId, Set<operationId>>,   // operations this person may run
  shares: …, exchange: …                            // for guest, link and recipient principals
}
```

- Cached in process, least recently used, budget 8 MiB (roughly 2,000 snapshots), maximum age 24 hours. The 24 hours are the owner's "once per day"; the version check below is what makes it safe.
- The effective rights of an app on its tables (role ∩ binding ∩ assistant level) are derived from the snapshot and the app's manifest in process and memoised per `(snapshot, app version)`.

- For `guest`, `link` and `recipient` the cache key is `(workspace, principal, grant id)`, where the grant is the app share, the link or the exchange (with the account, for a claimed address). Two links never share a snapshot.
- Time is not a version. Every snapshot carries `validUntil`, the earliest `expires_at` among the grants and connector permissions it contains, and is dropped at that moment. For these three principals `begin_request` also checks the grant row on every request, in the same flight (section 7.1). Test: a share that expires between two requests is refused on the second although nothing was written in between.

> **Review F1.5 (18 Dec 2026).** The two rules above are new. *Why:* expiry does not fire a trigger, so `access_version` alone would leave an expired share usable for up to 24 hours, and a key without the grant would mix two links.

### 9.3 Invalidation

`platform.workspaces.access_version` is incremented, in the same transaction as the change, by statement-level triggers on every table that feeds the snapshot: `org_members`, `workspace_members`, `assistant_limits`, `app_members`, `app_shares`, `table_access`, `apps` (columns `team_default_role`, `archived_at`, `project_id`), `app_bindings`, `app_binding_columns`, `projects.archived_at`, `tables.origin_app_id`, `tables.archived_at`, connector permissions, the four assistant maximum columns and `archived_at` of the workspace itself. A change to an organization's membership bumps every workspace of that organization.

Triggers, not application code, do this. Today the counter is bumped from 15 call sites (Appendix C §D.5); a forgotten site is a security defect. A test enumerates the access tables and proves that a change to each one changes the counter.

Every request passes its snapshot's `accessVersion` to `begin_request` (section 7.1). A stale value fails the request before any data statement runs; the snapshot is rebuilt and the request retried once. Result: no additional query on an unchanged session, and a revoked right is gone on the next request.

The interface's 30-second re-check (`check_component_access`, `check_account_home`; Appendix A §1 item 11) stays as it is and becomes one indexed read of three counters.

### 9.4 More than one server instance

Nothing in sections 7 to 9 depends on a single process: each cache entry is validated against the database on every request. Running several instances costs only duplicate cache fills.

### 9.5 Isolation between workspaces

- `search_path` is set to exactly one workspace schema for the transaction; generated SQL never qualifies a table with another schema, and a test asserts that compiled SQL contains no schema-qualified name. `search_path` decides which table a name means. It is not a privilege, so it is the first barrier and not the only one.
- The schema name comes from `platform.workspaces` by workspace id after the access gate, never from client input.
- **One database role per workspace, from launch (owner decision D19).** Creating a workspace creates a role without login, named in `platform.workspaces.db_role`, and grants it: usage on its own schema; select, insert and update on that schema's tables through default privileges; select and insert, never update or delete, on `_audit` (history, undo and the log screens read it inside the request, section 10.3; what a person sees of it is filtered by the router as for every other table); execute on the Platform's functions; and what it needs on the row-secured tables of `platform`. The service's login role is a member of every workspace role. `begin_request` switches to the workspace role as its last step, for that transaction only, so a statement that names another workspace's schema fails with `42501` whatever the compiler produced. Schema changes and the worker's own jobs run as the login role. An operation that needs rows of workspace tables from several workspaces sends one request per workspace; operations that read `platform` tables only are control-plane operations (below) and send one. This was shown to work inside one flight on PostgreSQL 16 on 18 December 2026 (`evidence/single-flight.mjs`). Phase 0 measures its cost and confirms that the production database user may create roles; if it may not, stop and ask the owner.
- Every table in `platform` that belongs to a workspace carries `workspace_id not null`, including those the sketch of 6.2 shows without it (`columns`, `app_versions`, `app_files`, `app_members`, `app_bindings`, `app_binding_columns`, `app_person_context`, `app_shares`, `app_access_requests`, `document_versions`, `document_text`). A child table references its parent with a composite foreign key `(workspace_id, <parent id>)`, so a row cannot point into another workspace. All of them have forced row-level security with one plain policy: `workspace_id = any(<the workspace ids set by begin_request for this transaction>)`. It costs one comparison and is what the ported exchange queries rely on (section 16). A test lists every `platform` table and fails for one that has neither the column with the policy nor an entry in a short list of global tables (organizations, their members, invitations, templates).
- **Control-plane operations** (Home, the workspace list, Database across workspaces, "Shared with me", account and billing) read `platform` tables only and never a workspace schema. They start with `platform.begin_control_request()` in place of `begin_request`: it works out the list of workspaces itself, from the memberships, shares and claimed addresses of the signed-in user, never from an argument; sets that list for the row policies; and does not switch role. Anything such a screen shows from inside a workspace (a row count on a card) comes from the catalog, where the write path keeps it, not from the workspace's tables. Section 20 has a line for Home with a person who belongs to 50 workspaces. Verify that the login role is neither superuser nor `BYPASSRLS`.
- **Recipients are separated from each other by the database, as today** (Appendix B §1: "a recipient sees only their own exchange, group, files, messages, events and the group's clarifications"). The workspace policy alone would leave that to application filters, and two competing vendors answer the same request inside one workspace. So every exchange table that holds recipient data gets a second, restrictive policy: for the principal `recipient` a row is visible only when its `exchange_id` is the one `begin_request` set, or, for group-level rows (the brief, clarifications, shared documents), when its `group_id` is. `document_versions` and `blobs` get the matching restrictive policy: a recipient reads only the versions listed in the group's shared documents at an open level (today's `exchange_document`). The policies compare columns with two transaction settings; they call no function that reads other tables. `link` and `guest` principals get the same treatment for the link's and the share's own rows.
- **Tests run as the production kind of role.** CI creates a login role that is neither superuser nor table owner, and every test of this section and the fixture comparison of 14.3 run through it. A superuser skips privileges and row policies, so a suite run as one proves nothing here.
- Test: a fuzz test issues every operation with workspace A's session and workspace B's identifiers and expects "not found" for all. A second test runs hand-written SQL that names workspace B's schema under workspace A's role and expects `42501`. A third puts two vendors on one request in one workspace and calls every recipient endpoint with vendor A's session and vendor B's identifiers, and runs hand-written SQL over every exchange table under vendor A's settings: no row of vendor B is returned. A fourth walks the permission matrix: for each operation, the statements it sends succeed under the workspace role and the same statements fail under another workspace's role.

> **Review F1.3 (18 Dec 2026).** `workspace_id`, composite keys and the policy now cover every workspace-owned table, and a database role per workspace is required from launch (D19) where it was optional hardening. *Why:* the policy could not apply to tables that lacked the column, and `search_path` alone is name resolution, not a privilege.
>
> **Second review S1.2, S2.1 and S2.2 (18 Dec 2026).** Recipient-level policies are kept; the workspace role may read `_audit`; control-plane operations are defined; the tests run under an ordinary role. *Why:* replacing today's recipient policies with the workspace policy alone would have left the separation of two vendors to application code; an insert-only log could not serve history and undo; and "one request per workspace" contradicted the single query for Home.

### 9.6 Documents

Today's rules for documents are per-document and per-folder lists of allowed people and an assistant flag (`document_access`, `folder_access`; Appendix B §8.1). The lists belong to the legacy layer retired on 19 November, and their screens are unreachable (Appendix A: `AccessRules.tsx`, "dead"). The decisions of 19 November give no rule for documents, so this section sets one. It follows decision A2: data an owner restricted stays restricted wherever it is reached. The owner accepted it on 18 December 2026 (decision D32).

1. **A document follows the places it is attached to.** `platform.document_places` holds one row for each record field (a column of kind `document`) that contains the document; the write path maintains it in the same statement as the record. A member may read a document when they may read at least one of its places, and may add a version, change its controls or archive it when they may edit one.
2. **A document attached to nothing** (uploaded on the Documents page) is readable and editable by every member of the workspace, like a table with no rule (D23).
3. **Organization owner:** every document.
4. **Through an app:** the manifest's `documents` level (`none`, `read`, `write`) caps the above, and the app sees only documents attached to rows of its bound tables that the viewer can read, plus those uploaded through it.
5. **Assistants:** only versions with `ai_readable = true`, and never above the person's own right or with Data `blocked`. The flag is the "AI" choice of the upload dialog and of acceptance, kept as today, and is changed through the document's controls by someone who may edit the document.
6. **Guests** of a shared app: rule 4 for that app, at the shared role. **Links:** no documents. **Recipients:** only the versions listed in their group's shared documents at an open level, until the share ends (D14), enforced by the row policy of 9.5.
7. **Not rebuilt:** per-document and per-folder lists of allowed people. The folder stays a label for grouping. Review state, reviewer, expiry and read confirmations are kept as today.

One predicate implements rules 1 to 6 and every path uses it: the list, search, text and quotes, the download and viewer routes, `get_original` and `store_text` (6.6), choosing documents to share (a person can share only what they can read), and `documents.*` in the SDK. Search applies it inside the query, not to the results. Test: a matrix of the principals above against each of those paths, with a document attached to a restricted table, one attached to nothing and one with `ai_readable` off.

> **Second review S1.3 (18 Dec 2026).** This section is new. *Why:* the document tables had no access rule at all, while documents are where the most confidential material sits.

## 10. Audit

### 10.1 Storage

- `ws_<id>._audit`: everything that happens inside a workspace. (`_rev`, the table revisions of section 12.5, and `_recovery`, the merge recovery records of section 11.3, sit beside it.)

```sql
ws_x._audit(
  seq bigint generated always as identity primary key,
  at timestamptz not null default now(),
  request_id uuid, user_id text, principal text, app_id uuid,
  action text,            -- row.insert|row.update|row.archive|row.restore|row.delete|schema.*|access.*|app.*|connector.*|email.*|exchange.*|document.*
  table_id uuid, row_id uuid,
  changes jsonb,          -- {"<column id>": [old, new]} for changed fields only
  detail jsonb,           -- non-row events: the plan, the review, counts, status
  authorization jsonb)    -- how it was authorised: direct, approval token id and channel, preview id
indexes: (table_id, row_id, seq desc), (at desc), (app_id, at desc), (user_id, at desc), (request_id)
```

- `platform.org_audit`: events above a workspace (membership, owners, assistant maximum, invitations, account linking, billing). Same columns without row fields.
- Both are append-only: a trigger rejects `update` and `delete`. A deleted workspace is kept, inaccessible, for 90 days and then its schema is dropped and with it its log (owner decision D11: 90 days for everything).
- The worker records the row count and size of every `_audit` once a day. Partitioning by month is designed when a workspace approaches 5 million rows; it is not built in the first release.

> **Review F3.1 (18 Dec 2026).** The automatic conversion to monthly partitions was removed. *Why:* the build starts empty, and decision P8 of 19 November adds capacity on measured need, not on estimates.

### 10.2 How rows get there

- **Row changes:** every workspace table has three statement-level triggers (`after insert`, `after update`, `after delete`) with transition tables. Each trigger issues one `insert … select` into `_audit` for all affected rows, computing the changed columns by comparing `to_jsonb(old)` and `to_jsonb(new)`. Actor fields come from the transaction settings set by `begin_request`. A statement that changes 1,000 rows writes 1,000 audit rows with one insert.
- The triggers are created with the table by the schema tools; a test asserts that every table in every workspace schema has them.
- A transaction with no actor settings (someone writing by hand) is rejected by the trigger. The worker sets principal `system`.
- **Everything else** (schema changes, access changes, app publication, connector calls, emails, exchange events, document downloads by external principals, approvals) is written by the operation router through one function, in the same transaction as the change.
- Reads by members are not logged. Reads by `recipient`, `guest` and `link` principals of documents are logged (the exchange module already records views; keep its own event tables, section 16).
- Values are stored whole. A text value above 64 KB is stored as its hash plus the first 8 KB; such a change cannot be undone automatically and the log says so.

- **Links and project membership:** link tables (`l_…`) and `_project_rows` get the same statement-level triggers. A change of links is logged against the source row: one `_audit` row per source row with `changes = {"<relationship column id>": [ids before, ids after]}`; a change of project membership is logged as action `row.project` with the project ids before and after. The write path raises the source row's `_version` and `_updated_at` in the same statement, so history, `stale_value` and undo treat a link change like any other field change. Rows changed by a foreign key's `set null` are logged by the referencing table's own triggers, under the actor that caused the delete. The audit completeness test covers link tables and project membership.

> **Review F2.4 (18 Dec 2026).** The bullet on links and project membership is new. *Why:* "every workspace table" did not clearly include them, and undo and history depend on the log being complete.

### 10.3 Reading the log

Keep the operations and visibility rules of Appendix C §D.7 (`read_workspace_activity`, `read_activity_changes`, `read_app_log`, `record_versions`, the CSV export):

- Organization owner as a person: the whole workspace log.
- App owner: the app's log.
- Anyone: history of rows they can read today, with fields filtered by today's rights.
- An owner's assistant does not get the full view.
- The category `automation` and the run outcomes disappear with automations.

Column ids in `changes` are translated to current labels when read, so history survives renames and merges.

## 11. Schema tools (function 4)

### 11.1 Describe

`describe_schema` returns, from the catalog plus PostgreSQL statistics, without scanning tables:

- tables (key, label, origin app, live row estimate from `pg_class.reltuples`, last change), columns (key, label, kind, required, unique, derivation, null fraction and distinct estimate from `pg_stats`), links, indexes;
- which apps are bound to each table and column, with mode;
- **similar tables**: pairs whose column keys and kinds overlap by at least 60 percent, or that were created from the same template contract;
- **similar columns** within a table: same kind and labels that are equal after normalisation (case, spaces, punctuation, singular and plural);
- unused columns (bound by no app, null fraction above 0.99) and tables with no bound app.

Exact counts are available on request (`exact: true`), bounded by the statement timeout.

`find_duplicates(table, by?)`: groups of rows that have the same value in the chosen columns after normalisation (lower case, trimmed, punctuation and repeated spaces removed). Default columns: the `unique_key` columns, else the first text column. Returns at most 200 groups, each with the rows and the differing fields. It reports; it never merges or corrects (decision X4 of 19 November).

> **Review F3.2 (18 Dec 2026).** Trigram similarity for near-identical rows, label distance and null-pattern statistics wait for a later release (owner decision D25). *Why:* exact matching on declared keys is what decision X4 asks for and needs no comparison across a whole table.

### 11.2 Changes

Every schema change is a preview (section 13) of kind `schema_change` holding a list of steps. Step kinds:

| Step | What happens physically |
|---|---|
| `create_table`, `add_column` | `create table` / `alter table add column`, catalog rows, audit triggers |
| `rename_table`, `rename_column` | catalog label only. Keys and physical names do not change, so no app breaks |
| `change_kind` | `alter table … alter column type … using <conversion>`; refused when the impact report finds values that do not convert, unless the plan says to set them to empty |
| `set_required`, `set_unique`, `set_choices`, `set_derivation`, `set_searchable`, `add_index`, `drop_index` | constraint, index or catalog change |
| `archive_table`, `archive_column`, `restore_*` | catalog flag only; the physical object stays until the retention period ends and the worker drops it |
| `merge_columns(from, into, rule)` | `update` filling `into` from `from` by rule (`keep_into`, `keep_from`, `concatenate`, `prefer_non_empty`); bindings and views re-pointed to `into`; `from.key` added to `into.aliases`; `from` archived |
| `merge_tables(from, into, column_map, match?)` | rows of `from` inserted into `into` through the column map (or matched to existing rows by `match` and merged field by field); every link that pointed to `from` re-pointed, using an id map kept in `ws_x._merge_map`; app bindings re-pointed; `from` archived |
| `merge_rows(table, keep, absorb[], field_rule)` | values combined by rule, links re-pointed to `keep`, absorbed rows archived with a pointer to `keep` |
| `link_tables`, `unlink_tables` | create or archive a link column or link table |

### 11.3 Plan, approve, apply

1. **Plan** (`plan_schema_change`): validates the steps against the catalog, then computes the impact with read-only queries: rows affected, apps and views affected, values that will not convert, uniqueness conflicts, people who gain access, estimated duration. Stores the preview with the `schema_version` it was planned against and a hash of what the checks found. An assistant may call this.
2. **Approve**: an organization owner approves any schema change. An app owner may approve only `create_table` and `add_column` for the app's own tables; every other step, and every step on another table, needs an organization owner (owner decision D22; decisions R3 and A2 of 19 November). Where the approval may be given is in the table of section 13.2: steps that archive or merge on the website only, the others also in the panel.
3. **Apply**: one transaction — exclusive advisory lock on the workspace (taken as in section 7.2), `schema_version` re-checked, the checks of the plan run again, all steps executed (PostgreSQL DDL is transactional), catalog updated, `schema_version` incremented (and `access_version` where bindings changed), one audit row with the full plan and counts. Any failure rolls everything back.
4. **Re-validation at apply.** Rows can change between plan and apply without changing `schema_version`. Under the exclusive lock the checks behind the impact report are therefore run again: values that do not convert, uniqueness conflicts, the matched pairs of a `merge_tables`, the `_version` of every row named in a `merge_rows`. The apply stops with "changed since review" when a new blocker appears or the matched set differs from the one reviewed. Counts that merely differ are written to the audit row.
5. Plans estimated above 5 seconds, or above 20,000 affected rows (starting values), are not applied inside a web request. The worker applies them, still as one transaction, and the preview shows "applying".
6. **Restore** (owner decisions D11 and D21): archived tables, columns and absorbed rows can be restored for 90 days. A merge is reverted in full only while no row it touched has been edited since. The apply writes a recovery record of its own, kept 90 days (`ws_x._recovery`, keyed by the request id of the apply): every value the merge overwrote, in full whatever its size, and every link and binding it re-pointed, before and after. The log is not the source for this, because it stores a value above 64 KB as a hash (10.2). The revert applies the inverse after checking, as undo does, the `_version` of each row, and also that every re-pointed binding and link still has the value the merge gave it. Once any affected row, binding or link has changed, the full revert is refused with the list of what changed, and restore does the lesser thing: it brings the archived table, column or rows back as they were at the merge and leaves the surviving table's current data and the apps' connections as they are, with a report of what was not reverted. Nothing is resolved automatically.

> **Review F2.1 (18 Dec 2026).** An app owner's approval is limited to adding tables and columns for the app's own tables (D22). *Why:* decisions R3 and A2 give app ownership no database administration beyond new tables for the app.
>
> **Review F1.10 (18 Dec 2026).** Step 4 is new, and step 6 says what a restore promises after later edits (D21). *Why:* a person approves an impact report, so the change applied must be the one that report described; and a merge cannot be undone exactly once the merged rows have been edited.
>
> **Second review S2.3 and S2.6 (18 Dec 2026).** The revert reads a recovery record and checks bindings; the place of approval is defined once, in 13.2. *Why:* the log truncates large values, so it could not restore them; and this step allowed the panel for every schema change while 13.2 required the website for merges and drops.

### 11.4 Keeping apps connected

- Apps bind to tables and columns by id through `app_bindings` and `app_binding_columns`; manifests hold role and field names only. Schema changes edit bindings, never app code.
- When a template is installed, each declared role is matched against existing tables: exact contract match first, then the similarity measure of 11.1. The installation dialog (kept, `read_data_access` / `confirm_data_access`) shows the proposed connections; "connect to existing" is the default when a match exists.
- A step that would leave a bound, required column without a target is refused at plan time with the list of apps.

## 12. App hosting

### 12.1 App model

An app is a row in `platform.apps` with immutable versions. A version is a set of files (content-addressed in `platform.blobs`) plus a manifest:

```ts
type Manifest = {
  manifest: 2,
  runtime: 'native' | 'compat-v2' | 'standard',
  scope: 'workspace' | 'project',
  entry?: string,                              // native: 'index.html' or 'main.tsx'
  roles: { role: string, contract?: string, optional?: boolean,
           fields: { field: string, kind: Kind, mode: 'read'|'write', required?: boolean }[] }[],
  connectors?: { connector: string, operations: string[] }[],
  email?: { senders: ('trialagents'|'own')[] },
  documents?: 'none'|'read'|'write',
  exchange?: boolean,
  layout?: …                                   // templateLayoutSchema of compat apps
}
```

Limits: 200 files and 2 MB of source per version; built document 3 MB; manifest 64 KB; 60 roles; 200 fields.

Version states: `draft` (visible to its author and the app owners), `published` (what everyone else runs), `superseded`. A draft is code nobody has approved, so it can look but not act: it reads records and documents under the viewer's own rights, and every capability with an effect is refused by the server with `draft_preview`: `save`, `undo.run`, `email.send`, `connectors.call` for an operation whose effect is `write` or `unknown`, every `exchange` write, `documents.upload` and `state.set`. A connector operation with effect `read` runs in a draft (owner decision D34), under the same checks as in a published version: the operation lists the person and the app, the draft's manifest declares it, and the limits of 15.2 apply. The host shows the existing preview notice for a refused action. Publishing is a preview of kind `publish_app` approved by an app owner (decision A3). If the new manifest changes roles, connectors, email or exchange use, the installation dialog is shown again before it applies (decision A4).

No operation puts an older version back in place (decision A12 of 19 November: "No rollback or restore action for previous versions"; "a correction to a published app goes through a new reviewed revision"). Bringing an old version back means creating a new draft from its files (`read_app`, then `write_app`) and publishing it. That runs the same manifest check and, where roles changed, the same installation dialog as any revision, so roles are always checked against the bindings as they are now. Bindings therefore belong to the app, not to a version.

> **Review F2.5 (18 Dec 2026).** The paragraph above is new. *Why:* bindings per version would only be needed for an in-place restore, which an earlier owner decision already excludes.
>
> **Second review S4.1 (18 Dec 2026).** A draft's limits are listed in full where only saves were named. *Why:* unapproved code that could send email or change something outside would make the approval at publication meaningless. Read-only connector calls stay possible (D34), so that an app built on an outside service can be tried before it is published; what such a call can send out is bounded by the connector's own definition (15.2).

### 12.2 Runtimes

| Runtime | What the code is | Where it runs | For |
|---|---|---|---|
| `standard` | no code: configuration for the tracker, form and chart components of the interface (`ToolLayout`, `TrackerRecordForm`, `standard-tool.ts`) | the interface itself | simple trackers, forms, dashboards (`prepare_tool_template`) |
| `compat-v2` | today's format: one synchronous function `(input, tools) => {html, css, state, notice?, context?}` with the marker `'use trialagents v2'` (Appendix C §A) | QuickJS-WASM inside the existing frame document | the 16 catalog apps and apps written against today's guide |
| `native` | ordinary web code: `index.html` with scripts and styles, or a TypeScript / JSX entry | directly in a sandboxed frame | everything an assistant generates from now on |

### 12.3 Native runtime

**Build at publish and at preview.** Input files → one self-contained HTML document:

- `index.html` entry: local scripts, styles and images referenced by relative path are inlined. No bundler is involved.
- `.ts`, `.tsx`, `.jsx` entry, or any `import`: bundled with esbuild (`format: 'iife'`, `platform: 'browser'`, no network, no file system outside the version's files). Bare imports resolve only against `app/vendor/` (owner decision D24: `react` and `react-dom` themselves, not an alias; one chart library, one icon set and one date library, for example `recharts`, `lucide-react` and `date-fns`; `htm`; the SDK `@trialagents/app`; the kit style sheet; all at pinned versions recorded in `DECISIONS.md`). Anything else is a build error that names the allowed list. There is never a package install at build or run time.
- esbuild runs as its own child service, one build at a time, queue of 3, 10 s per build, stopped after 60 s idle, and holds no database connection. Its memory is capped and is part of the memory gate. If the gate fails, memory is raised for all apps (SCOPE.md section 3, decision 1); there is no second bundler.
- The built document is stored once under its SHA-256 (`app_versions.document_digest`).

What generated code may rely on. `read_guide` states, and one test per item proves: the vendored libraries with exact versions; that a bare import outside the list fails the build with the list in the message; the asset formats (PNG, JPEG, GIF, WebP, SVG, WOFF2, inlined as data URLs inside the 3 MB document); and what a sandboxed frame does not have (network, cookies, `localStorage`, IndexedDB, workers, downloads, pop-ups, forms that navigate). A library is added only by a reviewed pull request to `app/vendor/`, approved by the owner and recorded in `DECISIONS.md`, never at run time and never at an assistant's request.

> **Review F3.3 (18 Dec 2026).** The `sucrase` fallback was removed. *Why:* two bundlers mean two sets of build behaviour for the same app source, and the owner already agreed to raise memory if needed.
>
> **Review F4.2 (18 Dec 2026).** The library list is the one of D24 and the paragraph above is new. *Why:* assistants write against React, and they can only write code that builds the first time if the supported set is stated exactly.

**Containment.** Two nested frames:

```
host page (interface)                                       trusted, authenticated
└─ shell frame   sandbox="allow-scripts", generic document  trusted code, no secrets, public, immutable cache
   └─ app frame  sandbox="allow-scripts", srcdoc = built app document   untrusted
```

- The shell document is the same for every app, is served from `GET /api/platform/file/frame/native-<digest>` with `Cache-Control: public, max-age=31536000, immutable` and a CSP header; inside Claude, where the host needs it inline, it is passed as `srcdoc` with the same policy in a `<meta>` element.
- Shell policy: `default-src 'none'; script-src 'unsafe-inline' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:; media-src data: blob:; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'; webrtc 'block'`, plus a `frame-src` value that permits only the app document. The app frame inherits this policy.
- The host fetches the built app document by digest through the authenticated route (`GET /api/platform/file/app/<digest>`, `private, immutable`; in the panel through the panel tool), keeps it in memory by digest, and posts it to the shell, which creates the app frame.
- The app frame has no network, no storage that survives (opaque origin), no pop-ups, no top navigation, no forms, no downloads. Everything goes through `postMessage` to the shell, which forwards well-formed messages to the host. The host is the only component that talks to the server, and the server authorises every request against the manifest and the snapshot. The shell and the host never insert app-provided HTML into their own documents.
- **Required test** (`tests/containment/`): a hostile app that tries, in Chromium, Firefox and WebKit, to reach an outside address by `fetch`, `XMLHttpRequest`, `WebSocket`, `EventSource`, `sendBeacon`, image, script, style, font, media, `<link rel=prefetch|preconnect|dns-prefetch>`, form submission, `location` assignment, meta refresh, `window.open`, anchor with `target`, nested frames, workers, WebRTC, and by reading anything of the shell or host. A local server records any request it receives. Under D35, website availability is independent of the recorded engine limitations. Browser isolation remains separate work. The exact `frame-src` value is whatever makes the self-navigation cases pass in all three.
- **Residual risk to state to the owner:** containment of native apps rests on the browser's frame sandbox and content security policy, not on an interpreter. Channels that such policies do not fully cover in every engine (DNS prefetch, WebRTC where `webrtc 'block'` is unsupported) may leak a few bytes per attempt. Compensating controls: an app version is published only after an app owner's approval; publication is logged with author and principal; an organization owner can switch native apps off for the workspace; app code only ever receives data the viewing person may read.

**SDK** (`@trialagents/app`, also available as `window.trialagents` for plain scripts). All calls return promises and are subject to the manifest:

```ts
me():        {userId, name, appRole, writable, principal, viewport}
schema():    {roles: {role, table, fields: {field, kind, mode, label}[], connected}[]}
query(role, q): {rows, next?, total?}         queryMany([{role, ...q}]) up to 12
aggregate(role, a)
save(changes, {requestKey?}): {status:'saved', rows, undoId}
undo.list()  undo.run(undoId)
documents.list() .search(q) .text(versionId, offset) .quote(versionId, quote) .upload(context)   // upload opens the platform dialog
connectors.list()  connectors.call(connector, operation, parameters, {requestKey?})
email.send({sender, to, subject, text, html?})
exchange.<the read and write names of Appendix C §A.2>
state.get() state.set(value)                  // per person and app, up to 4 KB, stored server-side
navigate(route)  notice(kind, message)  openRecord(role, id)  on('data', handler)   // host tells the app when its tables changed
```

Limits per app frame: 20 requests per second, 12 queries per batch, 50 changes per save, 1 MiB per message.

Execution limits for native code:

1. Heartbeat from the app itself: the build puts a small platform script first into every built app document, before any app code. It answers a ping that the host sends through the shell every 2 s. A browser may run the app frame in another process than the shell, so an answer from the shell alone would prove nothing about the app. After three missed answers the host unloads the app frame and shows the existing "app unavailable" state with the reason "stopped responding" and a reload action, and logs it for the app owner with the app version.
2. Where a browser runs the frame on the host's own thread the host cannot run that timer. So the host also keeps a marker for each running app version, set before it starts the app and removed when the app is closed or the page is left in the normal way (`pagehide`). A marker found at the next load means the page ended while that app was open, at start-up or later, and the app is not started again until the person chooses to.
3. A message from the frame above 1 MiB or beyond the rate limit is dropped and counted; a frame that keeps exceeding them is unloaded.
4. The containment test also runs inside the ChatGPT and the Claude host (nested sandboxed frames, `srcdoc`, the shell policy). A host where it fails does not run native apps until it passes. In that host a native app stays in the lists and opens to the existing "app unavailable" state with the text "This app opens on the website" and a link to it; nothing is converted to another runtime. `write_app` still accepts native apps there and answers with the website address of the draft in place of opening it in the panel. If both hosts fail in phase 0, stop and ask the owner before phase 3, because assistants would then build apps their own panel cannot show.
5. Tests: an app with an endless loop at start-up, and one that starts normally and loops on a later click, in the three engines and both hosts; each ends in the "stopped responding" state or, on a shared thread, is held back at the next load.

> **Review F1.11 (18 Dec 2026).** The four limits above are new. *Why:* native code runs without an interpreter, so nothing else stops an endless loop, and neither assistant host has yet been shown to allow the nested frames.
>
> **Second review S1.10 and S4.2 (18 Dec 2026).** The heartbeat is answered inside the app frame, the marker covers a freeze after start-up, and a failing host has a defined behaviour. *Why:* a responsive shell can hide a frozen app, and "gets other runtimes only" did not say what a person sees when opening a native app there.

### 12.4 Compat runtime

Keep the frame document, sanitiser, kit and engine as they are (`src/frame-engine`, `src/shared/frontend-frame.ts`, `src/shared/app-kit.ts`), including the stricter hash-pinned policy. Remove every dependence on a server-side run. Appendix C §A.5 lists the 13 cases in which a v2 app needs the server today; each needs the behaviour below.

| # | Today (server) | Rebuild (browser) |
|---|---|---|
| 1 | First render on the server, reads recorded as a seed | The host sends the app code and an empty store. The app renders once with pending-shaped results, the frame requests its misses as one `queryMany` batch, and renders again. To avoid the double paint on later opens, the host stores, per app version, the list of reads of the first screen and requests them in parallel with the code. The first-screen verification step disappears with the seed. |
| 2 | Every `records.save` replayed on the server | The frame sends the changes to the host; the host calls `save`; the store is patched from the returned rows, including created rows (today `create_record` is not patched locally); the app re-renders locally. |
| 3 | App commands for assistants | Removed (owner decision D3). Assistants use `query_records` and `save_records` on the app's roles. The line `const appCommands=[…]` in existing sources is ignored. |
| 4 | `undo.list`, `undo.run` | Operations of section 8.3 through the host. |
| 5 | `layout.propose` | Preview of kind `app_layout` through the host and the approval footer. |
| 6 | Exchange writes | Operation router; the rule "direct save versus review" (Appendix C §A.2) moves from the app dispatcher into the exchange operation itself. |
| 7 | `connectors.*` | Section 15. `actions.*` and `functions.*` return `capability_unavailable`. |
| 8 | `files.text`, `files.image` | Served by the host from the app version's files. |
| 9 | `tools.list` | Answered locally from a static list. |
| 10 | `records.propose` (v1 name) | `capability_unavailable`. |
| 11 | Document upload follow-up | As case 2. |
| 12 | Fallback to the server when the engine cannot start, the output is invalid or the code throws | There is no server to fall back to. Show the existing "app unavailable" state (`AppUnavailable.tsx`) with the reason, and log the failure with app version and reason for the app owner. WebAssembly blocked by the browser is reported as such. |
| 13 | Store reset after side effects | The host invalidates the store entries of the tables a save touched and of any role bound to them. |

Results of calls that reach the server are asynchronous in the browser, while the app function is synchronous. Keep today's mechanism: the call returns a pending-shaped value, the frame records it, performs it after the run and renders again with the result in the store (this is how read misses work today).

Per-event limits stay: 100 capability calls, 4 MiB read budget, 15 s.

### 12.5 Serving and caching

| Thing | Key | Cache |
|---|---|---|
| Shell documents (compat, native) | content digest in the URL | public, immutable |
| App code (compat) and built app documents (native) | content digest | private, immutable in the browser; host memory by digest (today's `app-code.ts` keeps 8) |
| Catalog | `(workspace, schema_version)` | server process, 24 MiB budget, least recently used |
| Access snapshot | `(workspace, user, principal)` validated by `access_version` | server process, 8 MiB |
| App rows | per table, invalidated by save and by `on('data')` | browser only, 120 s as today |

Opening an app whose code the browser already holds costs one round trip: the first-screen `queryMany`.

How a host learns of a change it did not make. Every workspace schema has `_rev(table_id primary key, rev bigint)`. A write raises the revision of each table it changed, in the same transaction, as the last expression of the save statement (8.2 step 4) and the last statement of an import or a worker job; rows are taken in `table_id` order. A revision becomes visible only when its transaction commits, so no order of commits can hide a change. `begin_request` returns the sum of the workspace's revisions, at no extra flight, and every router response carries it as `dataRev`. When the host sees another value than the one it holds, it asks once for the revisions (`table_revisions()`, one small read), compares them with its own, drops its cached rows of the tables that differ and raises `on('data')` in the open apps bound to them. The existing 30-second re-check returns the same number. So an active tab or panel learns of a change by another person, tab or assistant on its next request, and an idle one within 30 s. The 120 s age limit stays as a backstop. No event stream is built in the first release.

> **Review F4.3 (18 Dec 2026).** The paragraph above is new. *Why:* the table named `on('data')` without saying how the host learns of someone else's change.
>
> **Second review S1.7 and S3.3 (18 Dec 2026).** Table revisions replace the log's sequence number. *Why:* sequence numbers are handed out before commit, so a change that commits late could be skipped by a host that had already moved past its number; and reading the log to find changed tables tied the cache to the audit trail for no gain.

### 12.6 Removed from app hosting

The server interpreter and its child processes; the 429 `runtime_busy` path; the Chromium design check (`src/workspace/design-quality.ts`); `run_component_frontend` as a server run (the operation name stays for the `standard` runtime's tracker reads if the interface needs it; verify); guest temporary trackers (`open_tracker_preview`, `run_tracker_preview`, `/save-preview`); the v1 app format and `render_project_component`.

## 13. Previews and approvals

### 13.1 Prepare, then confirm

The interface makes almost every non-record write in two calls (Appendix A §1 item 12): `prepare_*` returns a stored preview `{id, digest, …}`; a confirm call sends `{previewId, digest, confirmed: true}`. Keep this contract for every change kind the interface sends (Appendix A §2b, class CORE and EXCHANGE) and for the specialised pairs (connectors, access grid, app sharing, installation, layout, template update).

- One table, `platform.previews`. The digest is SHA-256 over the canonical operation, the `access_version` and `schema_version` at preparation, and the acting principal. Confirmation recomputes it; a mismatch returns the interface's existing "changed since review" error.
- Previews expire (default 7 days; connector and exchange reviews 15 minutes as today). Today they never expire.
- Pending previews feed `list_waiting_reviews` and `list_pending_app_changes` (the approval footer). Only source `workspace` remains; sources `automation`, `code` and `run` are gone.

### 13.2 Proving that a person approved

Today a confirmation counts as a person's click when it arrives through a panel-only tool with the same bearer token the model uses (`src/server/workspace-foundation.ts:164`, `src/server/apps.ts:122`); `docs/WRITE_AUTHORIZATION.md` itself says this is no proof. Replace with:

1. **Website:** confirmation requires the session cookie and the CSRF token. Principal `person`. Sufficient for every kind.
2. **Panel:** confirmation requires a single-use approval token. The panel obtains it by calling the panel-only tool with `op: 'begin_approval'` and the preview digest; the token is returned in the tool result's `_meta`, which hosts do not show to the model, is bound to `{user, workspace, digest}`, lives 2 minutes and is stored hashed in `platform.approval_tokens`. The confirm call must carry it.
3. **Where each kind may be approved.** This table is the only place that says so; other sections refer to it.

   | Change | Website | Panel, with an approval token | Model-visible tool |
   |---|---|---|---|
   | Record edits | direct, no approval (8.2) | direct | direct with Data level Edit |
   | Schema: steps that archive or merge (`archive_table`, `archive_column`, `merge_columns`, `merge_tables`, `merge_rows`, `unlink_tables`) | yes | no | never |
   | Schema: every other step | yes | yes | never |
   | App: publish, install, update, layout, sharing | yes | yes | never |
   | Access: grid, roles, team default, assistant levels; member removal | yes | no | never |
   | Connector: create, change, credentials | yes | no | never |
   | Connector call with effect `write` or `unknown` asked by an assistant | yes | yes | never |
   | Exchange changes that send nothing | yes | yes | never |
   | Sends to people outside | item 6 | item 6 | item 6 |
   | Subscription | yes | no (5.4) | never |

   Where the panel may not approve, it shows the review link, as it does today for connectors.
4. The audit row of every approved change records the channel (`website`, `panel-chatgpt`, `panel-claude`) and the token id.
5. A model-visible tool can never confirm a preview. `commit_change` with a `review` argument (today model-visible, `src/server/mcp.ts:114`) is not carried over.
6. **Sends to people outside the organization** (owner decisions D20 and D26): emails through either sender, exchange emails and invitations, publishing to recipients. One rule for all of them:
   - A person's click on Send is the approval, on the website or in the panel, where the approval token of item 2 travels with the click. No second confirmation is added. A kept review screen whose button is that Send click stays as it is.
   - An assistant's send is taken as the person's request. No click in the panel or on the website is required, and the send tools take no confirmation flag. Their descriptions say to send when the person asked for it and to tell the person what was sent; they are annotated as having an effect outside, so that a host can ask in its own way. This is a send, not the confirmation of a preview, so item 5 stands.
   - The only limit on volume is the organization's plan (section 5.4). The limits per workspace and per recipient of today, the recipient rule of the TrialAgents sender and the per-person right are not rebuilt (15.3, 9.1 rule 6). The suppression and unsubscribe lists stay: they serve the people who receive the email.
   - The audit row records the person, the principal and the channel: `website`, `panel-chatgpt`, `panel-claude`, `conversation-chatgpt` or `conversation-claude`.

> **Review F1.4 and F2.2 (18 Dec 2026).** Item 6 replaces "external sends" in the website-only list and "an assistant's send is always a preview" in 15.3 (D20). *Why:* the same kind of send was treated in three different ways; the owner set one rule.

> **Owner D26 (18 Dec 2026).** Item 6 no longer asks the assistant for a confirmation flag and no longer refers to a send right or to daily limits. *Why:* the owner's words: "if assistant approves, we trust it was based on user's request. lets lift these restrictions on sending emails. just limit sending based on subscription to avoid spam". The rule covers sends only; every other approval in this section is unchanged.

Residual dependence, to be stated to the owner: in the panel, the platform still relies on ChatGPT and Claude to keep panel-only tools and `_meta` away from the model. The token adds a second barrier and an audit trail; it is not cryptographic proof of a human. Item 3 exists because of this. For item 6 the owner decided that an assistant's send is trusted as the person's request (D26). The plan limit bounds the volume and the log records every send.

## 14. Interface compatibility

### 14.1 The seam

Every component receives one function `call(name, args, options)` (Appendix A §1). On the website it is `foundationClient(api)` in `src/web/foundation-client.ts`, a table of 178 names mapped to REST paths; in the panel it is `bridge.callServerTool`. A further 95 endpoints are fetched directly through `api(path, …)` or as link addresses.

Replace only the transport:

- **Website `call`:** `POST /api/platform` with `{op: name, input: args, workspace, requestId}`. One route, one router.
- **Website `api(path)`:** a client-side table translates each kept path of Appendix A §3 into an operation and calls the same route. The components keep calling `api('/api/workspaces/…')`. Paths that must be real addresses (document download, template images, app code by digest, frame documents, widget parts) are rewritten by their existing URL-builder helpers to `/api/platform/file/…`.
- **Panel `call`:** one panel-only tool, `platform_workspace_request`, with `{op, input, workspace, requestId}` (house convention, Appendix D5). `viewTool` renaming and the few direct bridge calls (Appendix A §1 item 7) map onto operations.
- **Public pages** (`/public-app/call`, `/external-exchange/*`, `/external-data`, `/api/invitation`): `POST /api/platform/external` with the token headers they send today.

Operation names, argument names, response keys and error codes are the contract. Where Appendix A marks a response "unverified", read the current handler before implementing.

### 14.2 Permitted edits to interface source

Only these. Log each in `docs/scopes/platform-rebuild-2026-12-17/UI_CHANGES.md` with file and reason.

1. Transport: `src/web/foundation-client.ts`, the `api()` helper and start-up reads in `src/web/main.tsx` and `public/start.js`, URL builders, the bridge wiring in `src/embed/main.tsx`, the upload helper (section 6.6).
2. Removal of automation elements: exactly the files of Appendix A §4a and the places of §4b. Rule: remove the element; do not leave an empty shell fed by an empty response.
3. Removal of legacy mode: the branches behind `simpleApps === false` and `?legacy=1` (older record, document and activity tabs) and the four unimported files (Appendix A §3f). The rebuild always runs with `simpleApps` on. Before removing an operation marked "legacy" in Appendix A, verify that no screen reachable with `simpleApps` on calls it.
4. Sign-in: links to `/auth/login`, `/auth/logout`, `/auth/security`, `/auth/connections` point to the Intel equivalents (section 5.2). The two-step sign-in screen (`src/web/MfaSettings.tsx`) and its entry are removed (owner decision D15).
5. One addition: the "Shared with me" list (section 17.1), built from existing components and styles, with a "Create your own workspace" action (section 5.3).
6. The app frame host (`FrontendCodeRuntime.tsx`): the changes of section 12.4 and the native shell. No visual change.
7. Wording that names automations in kept dialogs (archive, duplicate, remove member, assistant level descriptions; Appendix A §4b) is shortened by removing the automation clause only.

8. Wording that an owner decision or this document requires, using existing components and with no change of layout: the help text of "JavaScript calculation" in the field editor (D17, section 6.5); one sentence in the sharing review saying that a shared document stays readable until the share ends (D14, section 16.3); the extraction label "recognised by ChatGPT" or "recognised by Claude" if no label exists (D4, section 6.6); the "applying" state of a schema change in the existing review (11.3); and the messages for new error codes (`busy`, `user_action_required`, `plan_limit`, workspace being updated, app stopped responding), shown through the shared notice or the existing "app unavailable" state.
9. The Subscription page (`src/web/Subscription.tsx`), for the plans of section 5.4, with the existing cards, list and button styles and no new layout: "Current subscription" shows the plan name (Free, Startup, Business or Enterprise) in place of Personal or Team, and four more rows in its existing details list with the current use against the limits (emails to people outside today, apps, team members, file storage); the single "Team subscription" card becomes one card each for Startup, Business and Enterprise, listing the price and the four limits; the Enterprise card has a contact link in place of the upgrade button. The server returns the plans and the usage, so the page holds no prices. The lines of today's Team card that section 5.4 does not define (connectors, support) are not shown. The page stays on the website only; nothing like it is added to the panel (5.4, D30).

> **Review F2.7 (18 Dec 2026).** Item 8 is new. *Why:* sections 6.5, 6.6, 11.3 and 16.3 already require these texts, while rule 4 of section 0 forbids any edit that is not in this list.

> **Owner D27 (18 Dec 2026).** Item 9 and the `plan_limit` message are new. *Why:* the page offers one plan, Team at €490 a month with unlimited apps; the owner set four plans with other prices and limits.

Anything else that looks necessary is a deviation: record it and ask.

### 14.3 Proving behaviour is unchanged

1. **Recorded fixtures.** Before writing the router, run the current server on PGlite (its test harness does this) under a script, `scripts/record-fixtures.mjs`, that drives every kept operation of Appendix A against seeded data and stores request and response pairs. The new router must return the same keys and value types for the same requests (values that are ids or times are compared by shape). This turns "unverified" shapes into tests and is the fastest way to find what each of the 119 kept operations really returns.
2. **Existing browser tests.** The 48 Playwright specifications and 61 screenshot files run against the new build for every kept screen. A screenshot may differ only where `UI_CHANGES.md` lists a change.
3. **Existing unit tests of ported modules** (validation, formulas, kit, frame engine, layout, exchange) are carried over with the modules.

## 15. Connectors and email

### 15.1 What is kept

From the current implementation (Appendix C §C): the single connector type `generic_https`; the configuration and operation schema (`src/connectors/schema.ts`); encryption (`secrets.ts`: AES-256-GCM, key rotation list, sealed format `v1.<keyId>.<data>`); transport protections (`transport.ts`: HTTPS and port 443 only, public addresses only, address pinned for the connection, no redirects, no encoded responses); owner-only creation, managers, per-operation permissions (`users`, `apps`, `aiEnabled`); credentials entered and connectors approved by a person on the website only, with no tool that reads or writes a secret; per-minute limits; the activity list without bodies; parameter mappings from record fields and permitted response fields and save destinations.

Environment (names only; values are set by the owner in the hosting dashboard): `PLATFORM_CONNECTOR_ENCRYPTION_KEY`, `PLATFORM_CONNECTOR_PREVIOUS_ENCRYPTION_KEYS`.

### 15.2 What changes

| Today | Rebuild |
|---|---|
| An assistant can only prepare a call for a person to confirm (`prepare_connector_call` never dispatches) | Model-visible tool `call_connector` dispatches a permitted operation |
| `connector_invocations.app_id NOT NULL` | `platform.connector_calls.app_id` nullable; `principal` recorded |
| App capability behind the flag `SIMPLE_APPS_ENABLED`; no catalog app uses it | `connectors.call` available to both code runtimes when the manifest declares the connector and operation |
| Review required when the effect is not `read` **or** the caller supplies any parameter | Rule below |
| Every call queued as a job | `immediate` operations run in the request; `background` operations are queued for the worker |
| Request and response capped at 64 KiB; arrays cut to 100 rows; immediate timeout up to 60 s | Request 256 KiB; response 1 MiB; array cut-off 1,000 rows; immediate timeout up to 120 s (the MCP hop allows 120 s; use 100 s there) |

**When a call runs without a review.** No new setting is added to the connector form; the existing `effect` of the operation decides.

| Caller | Effect `read` | Effect `write` or `unknown` |
|---|---|---|
| Person in an app | runs | runs if the call follows a user action; otherwise refused with `user_action_required` |
| Person using "Test operation" on the Connectors page | runs | review, as today |
| Assistant (`call_connector`) | runs if `aiEnabled` | returns `review_required`; a person approves on the website or in the panel with an approval token |

"Follows a user action" is established by trusted frame code, not by the app: in the compat runtime the event kind is `click` or `submit`; in the native runtime the shell checks `navigator.userActivation.isActive` when it receives the call (activation inside the app frame is visible to its parent). Include this in the containment tests.

What a user action proves, and what it does not. It proves that the person interacted with the app within the last seconds. It does not prove that the click was meant for this call: an app could send on a click on a tab. The platform therefore does not rely on the click to make an outward action visible:

- For an email from an app the host shows its own notice, outside the app frame, naming the recipients and the subject, with a Cancel action for 10 seconds (the notice with an action that the app host already shows for Undo, `FrontendCodeRuntime.tsx`). The outbox row is written at once with `not_before` 10 s ahead; Cancel removes it and gives the plan count back. The person clicks once and nothing is confirmed twice (D20), yet no email leaves unseen.
- For a connector call with effect `write` or `unknown` the host shows the same kind of notice naming the connector and the operation. It cannot be cancelled: the call has run.
- Both are in the connector activity and the log with the app version.
- A stricter form exists and is not built: a send dialog drawn by the platform, whose Send button would be the only way for an app to send. It binds the click to the exact message, and it adds a step to every send from an app. The owner chose the notice with Cancel (decision D33).

> **Second review S1.4 (18 Dec 2026).** The paragraph and the notices are new. *Why:* activation shows a recent click, not what the click was for. The owner has decided that a single click sends and that an assistant's send is trusted (D20, D26), so the fix here makes the action visible and cancellable and does not add a confirmation (accepted as D33).

What bounds the data an app can send out through a connector: the destination is fixed by the connector (origin, path template, HTTPS only, no redirects); the operation must list the app and the person, and the manifest must declare it; parameters are limited to those the owner declared, with kind, choices and size; an approval given through a preview is bound to the exact payload by its digest (13.1); and the connector activity records the size of the caller-supplied parameters of every call. A `read` operation that the owner allowed for an app runs without review, because sending data to that service is what the owner approved (SCOPE.md section 6, item 3). Sends to people follow section 13.2 item 6.

> **Review F1.4 (18 Dec 2026).** The paragraph above states the existing bounds in one place and adds the size record. *Why:* user activation shows only that the person clicked something, so the bounds have to come from what the owner configured, not from the click.

All permission checks of today stay: the operation must list the person; through an app it must list the app and the manifest must declare it; for an assistant `aiEnabled` must be set. Mapped parameters are read server-side under the caller's rights.

**Execution.** Transaction 1: authorise against the snapshot, rate-limit by counting recent rows of `connector_calls`, insert the call row as `running` with its `request_key` (unique per connector and user; a repeat returns the stored outcome with `replayed: true`). Then the outbound request with no database connection held; at most 8 outbound requests at a time per process, further ones wait up to 5 s and then fail with `busy`. Transaction 2: store status, sizes, duration and the filtered result; write the audit row. A call whose outcome is unknown after a failure is never retried automatically when its effect is not `read` (as today).

### 15.3 Email

One operation, `send_email`, behind the SDK's `email.send` and the assistant tool:

```ts
send_email({sender: 'trialagents' | <connector id>, to: string[1..20], subject, text, html?, requestKey})
```

| | Sender `trialagents` | Sender = the customer's own Resend connection |
|---|---|---|
| Transport | Intel's Resend account (`app/lib/email.ts`), display name "<organization> via TrialAgents", reply-to the acting person | A `generic_https` connector with base `https://api.resend.com`, bearer credential and an operation `POST /emails`; the platform recognises that base address as an email sender, builds the request and adds `Idempotency-Key` |
| Recipients | Any address | Any address |
| Limits | The organization's plan limit of emails to people outside per day (section 5.4); the suppression and unsubscribe lists | No plan limit (owner decision D28); the connector's own per-minute limits; the customer's Resend account bears the reputation |
| Set-up | none | An assistant prepares the connector from a built-in recipe with `prepare_connector`; an owner approves it and enters the key and the sending address on the website |

Rules for both: from an app, a send must follow a user action and is shown by the host with a 10-second Cancel (15.2); that click is the approval; an assistant's send is taken as the person's request (section 13.2 item 6, owner decision D26); the sender is an organization owner or member, or an assistant acting for one (9.1 rule 6). For the TrialAgents sender the plan limit is claimed in the transaction that writes the email to the outbox (`platform.claim_external_emails`, section 5.4); over the limit the send is refused whole with `plan_limit`. Every send is written to the outbox in the same transaction as its audit row and delivered by the worker (section 22).

> **Owner D26 and D27 (18 Dec 2026).** The TrialAgents sender reaches any address; the limits of 200 emails per workspace and 20 per recipient in 24 hours (Appendix B §5.6) are not rebuilt; the plan limit replaces them. It counts the TrialAgents sender only (D28). *Why:* the owner lifted the restrictions and limits sending by plan, to protect the TrialAgents domain.

Verification codes must not wait for the worker's 15 s loop. The code email is written to the outbox and committed; the request answers at once; the web process then makes one delivery attempt straight away, holding no database connection (10 s timeout, `Idempotency-Key` = the email id, the row leased so that the worker does not send it as well). If the attempt fails the row stays queued and the worker retries with the normal backoff. The recipient page keeps its "send again" action under the existing limit of 5 codes per hour.

> **Review F2.6 (18 Dec 2026).** Replaces "sent in the request as today". *Why:* today nothing is sent in the request; the worker, polling every 2 s, sends the code (Appendix B §5.8). With a 15 s loop that would be a visible regression.

Delivery status: add a Svix-signed Resend webhook route, `POST /api/platform/webhooks/resend` (none exists in Intel; Appendix D7). It records events; the worker applies them to messages and to the suppression list. For customer-owned Resend accounts no webhook is received; their messages show "sent" only.

## 16. External exchange

### 16.1 Approach

Port the module; do not redesign it. Appendix B is the inventory: about 25 tables, 23 app-facing write operations, 11 change kinds sent by the interface, 22 recipient endpoints, 12 email types, 13 background behaviours. The behavioural specification is its existing tests (`tests/external-exchange*.test.ts`, `tests/exchange-*.test.ts`), which are carried over.

- Tables move to schema `platform` with their current names prefixed where needed, each with `workspace_id` and the forced row-level policy of section 9.5. The current policies call `trialy_security.*` functions. Replace the workspace part with the plain policy, and keep the recipient part as the restrictive policies of section 9.5, which compare a row's exchange or group with the one set for the request. Every recipient-side request resolves its token first (`platform.exchange_tokens`: token hash → workspace, group, exchange), and `begin_request` sets those three.
- Recipient pages (`RecipientExchange.tsx`, `RecipientRoom.tsx`, `PublicExchange.tsx`) are reused; their endpoints (Appendix A §3d) are served by `POST /api/platform/external` and file routes.

### 16.2 Seams to re-implement on the new core

Appendix B §7 lists each coupling. In the rebuild:

| Coupling today | Rebuild |
|---|---|
| Reads table definitions from `entity_types` | Catalog snapshot |
| Reads and writes `records` directly (about 8 places), including tracked-table sync writing status rows into the app's tables | The write path of section 8.2 with principal `system` or `recipient` and the app's binding, so validation, audit and versions apply |
| `document_versions`, `document_payloads` | `platform.document_versions`, `platform.blobs`, under the document rule of section 9.6 |
| Received files kept as bytes in `exchange_files` and `submission_files` until accepted (Appendix B §8.1) | The bytes go into `platform.blobs` on arrival, drafts included, through `platform.claim_storage` (5.4); the two tables keep the `sha256`. Acceptance points a document version at the same blob and copies nothing. A removed draft file or an abandoned draft loses its blob in the clean-up job, which gives the storage back |
| `audit_events` | `ws_x._audit` through the audit function; exchange's own event tables stay |
| Access: `external_send`, group owner, inspector exclusion | Snapshot: organization owner, or member with the role the app requires. The `external_send` flag and the inspector role no longer exist (D26) |
| App bindings and "reads cover only groups the app created" | `app_id` on the group; manifest `exchange: true` |
| Workspace row lock around writes | Removed. Where the module relied on it for ordering (verify each site), use `select … for update` on the exchange group row |
| Review flow (`review_required`) | Previews of section 13; sends to recipients follow section 13.2 item 6 |
| Email outbox, suppression, unsubscribe, delivery events | Kept as tables of the module; transport and webhook of section 15.3 |
| File screening (`src/domain/file-screening.ts`) | Ported unchanged; applies to every recipient upload and to member uploads |

### 16.3 Known defects to fix during the port

From Appendix B (verify each against the code before changing behaviour):

1. `current_exchange()` assumes the group owner is the organization owner.
2. `EXCHANGE_EXPOSE_CODES` returns the one-time code in the response; the rebuilt service must have no such switch outside tests.
3. `extend_exchange` with notification skips the send rule; it must follow section 13.2 item 6.
4. Scheduled email batches skip the sending-budget check at send time. In the rebuild the budget is the plan limit, claimed when the batch is queued (section 5.4 item 7).
5. The `/report-abuse` link in emails has no handler.
6. Dead edit branches in `/public-app/call` (public edit mode was removed by migration 096).
7. Access to a shared document is not re-checked after sharing: once shared, a version stays readable by the recipient whatever happens to the document's own rules. Owner decision D14: keep this behaviour, and say so in the sharing review.
8. Received files do not count as stored files before acceptance and have no shared limit (Appendix B §8.1); in the rebuild they are blobs from arrival (16.2).

### 16.4 Not automations

The scheduled parts of exchange are kept: pre-approved reminders, the pre-approved daily room digest, deadline and access-ending notices, hot and quiet notices, tracked-table sync, delivery status, text extraction. None uses the automation subsystem (Appendix B §6). What is removed are the app-level automations that sit next to exchange in Data Room, Investor Updates and Partnerships (Appendix B §9 item 8).

## 17. People outside the organization

### 17.1 External accounts and "Shared with me"

Requirement (owner): a recipient may sign up to TrialAgents to reach what was shared with them.

- Access without an account is unchanged: link plus one-time code (Appendix B §3.2).
- **Claim.** Sign-up does not verify addresses (owner decision D15), so a signed-in account reaches what was sent to an address only after it has proved control of that address once, with the mechanism exchange already has: the one-time code emailed to that address, entered while signed in on an exchange link. `platform.external_identities(user_id, email, verified_at, method)` records the proof. An emailed link alone is not proof: a forwarded link plus a new account registered with the recipient's address would otherwise open everything sent to that person. Until the claim, an account gets the code step exactly as a visitor without an account does.
- **After the claim:** for every exchange or app share addressed to a claimed address, the signed-in session replaces the code step. Gates, levels, expiry, revocation and acknowledgement apply exactly as for a code session; the exchange module's per-request check stays.
- **"Shared with me":** operation `list_shared_with_me` returns, across organizations, the exchanges and app shares addressed to the account's claimed addresses: organization, title, kind (room, request, update, app), state, end date, link. One new screen at `/shared`, built from existing list components; a signed-in account with no organization lands there.
- An external account is never a row in `org_members` or `workspace_members`, is not billed, cannot create a workspace from this path (creating its own organization is the normal sign-up and is separate), and has principal `recipient` or `guest` with no assistant access in the first release (owner decision D5): an OAuth token of an account without an organization gets "no workspace" from `open_workspace`.
- Account emails use the product label of the Platform (`app/lib/email.ts`).

### 17.2 App sharing

Kept as today (Appendix B §4.3; operations `prepare_app_sharing`, `list_app_shares`, `revoke_app_share`, `/join-app`, `/shared-app`):

- **By email:** the recipient opens the emailed link, signs in or signs up with exactly that address and accepts (as today, and as Outsource and Feasibility do; the emailed link is the proof of address here, and a forwarded link is the known weakness of this pattern); they become principal `guest` with the shared role on that app and the app's bound data only. Today this creates a membership of kind `guest`; in the rebuild it is a row in `app_shares` with `accepted_by`, and no membership.
- **Public link:** read-only, anonymous, principal `link`. Today the server creates a synthetic user and runs the app on the server; in the rebuild the frame runs in the visitor's browser and reads through `/api/platform/external` with the link token, 60 requests per minute as today.
- Only an app owner shares; guests never receive the team default; revocation bumps `access_version`.

### 17.3 Collection links

Form and view links (`external_links`, `/collect`, `/external-data`; Appendix B §4.1) are kept as part of the exchange port.

## 18. Catalog apps

- Carry over all 16 apps that are switched on (Appendix C §B.1) in their v2 form, as `compat-v2`. The owner approved all 16 for launch in that form on 18 December 2026 (decision D6); their v2 versions, drafts in the current service, are the seed versions of the rebuild.
- Strip automations from each (Appendix C §B.2): `recipeDeclarations`, `functionDeclarations`, `automationRoles` in manifests; `functions.*` and `actions.*` calls; `platform:automations` links; screens and buttons that only serve those. Bump each app's version. Their own tests are carried over and adjusted.
- Remove the line `const appCommands=[…]` handling (section 12.4 case 3).
- Cross-app contracts actually used (Appendix C §B.4) are kept: `programs.plan_items`, `runway.month_closes`, `fundraise.tranches`, `dataroom.access_grants`, `dataroom.engagement`, `contracts.obligations`, `croselection.awards`, and the `core.v1` roles.
- The catalog is seeded from files staged with the code into `platform.templates`; card images and screenshots are served from `GET /api/platform/file/template/…`.
- The eight Radars stay, without scheduled scans and alerts (owner decision D7): each is a table app that a person, or the person's own assistant, fills in. Reword their catalog summaries (`src/shared/template-gallery.ts:14-21`) and any in-app text that promises weekly or monthly digests; this is a listed interface edit (section 14.2 item 2).
- The 16 switched-off apps and everything v1 are not carried over.

## 19. Assistants: tools, panel, plugins

### 19.1 Endpoints

House pattern (Appendix D4, D5): `https://mcp.trialagents.com/platform/claude` and `/platform/chatgpt`, forwarded by `intel_mcp` to Intel routes; OAuth through the shared issuer; stateless handler built per request with `@modelcontextprotocol/server`. The current addresses `platform.trialagents.com/mcp` and `/claude/mcp` are retired at cutover (owner decision D1).

### 19.2 Model-visible tools

Fewer than 20, with a `tools/list` response under 30 KB (today about 200 tools and 516 KB). Target list; names may be adjusted to house style, the two limits may not:

| Tool | Does |
|---|---|
| `open_workspace` | Shows the panel on Home or a named screen |
| `open_app` | Shows the panel on an app or a draft |
| `describe_schema` | Section 11.1 |
| `query_records` | Section 8.1; by table or by app role |
| `save_records` | Section 8.2; direct when the person's Data level for this assistant is Edit |
| `find_duplicates` | Section 11.1 |
| `plan_schema_change` | Section 11.3; returns the impact and a review link |
| `read_app` | Manifest and files of an app version |
| `write_app` | Creates or replaces a draft version from files and a manifest; builds it; returns build errors or opens the draft in the panel for the person's approval |
| `templates` | Lists catalog apps; prepares an installation for approval |
| `connectors` | Lists connectors and operations the person may use; prepares a new connector for approval on the website |
| `call_connector` | Section 15.2 |
| `documents` | Search, list, read text, check a quote; for scanned files, fetch the original and store recognised text (section 6.6) |
| `exchange` | Reads groups, recipients, submissions, messages |
| `prepare_exchange` | Prepares exchange changes for a person's approval. Emails to recipients (invitations, reminders, published updates) are sent at the person's request and count against the plan limit (sections 13.2 item 6 and 5.4) |
| `send_email` | Section 15.3; sends at the person's request, with no further click; through the TrialAgents sender it counts against the plan limit (sections 13.2 item 6 and 5.4) |
| `read_logs` | Section 10.3 under the person's rights (never the full owner view) |
| `access` | Reads effective access; prepares a change for approval on the website |
| `read_guide` | One guide, under 8 KB, on building apps: manifest, SDK, vendored libraries, limits |

Every tool result is text plus structured content; errors carry the same codes as the router. The server instructions are a few lines; there is no mandatory multi-document reading.

### 19.3 Panel

One self-contained HTML document per host at `ui://trialagents-platform/<host>-workspace-<sha12>.html` (MIME `text/html;profile=mcp-app`), built from `src/embed`. It reaches the server only through `platform_workspace_request`, which is visible to the panel and not to the model. Measure the document size: Intel holds each panel document in memory per process; today's lazy "widget parts" (`/widget-parts`, `read_widget_part`) are kept if needed to stay near the siblings' size of about 1 MB.

### 19.4 Plugins

`plugins/claude` and `plugins/chatgpt` are rewritten: one short skill each (today's skill text and guides total about 95 KB), new endpoints, version reset. Publishing them is an owner action. Neither plugin, its listing nor its skill mentions prices or offers an upgrade (section 5.4, D30).

## 20. Budgets and measurement

The build is accepted against these numbers, measured on PostgreSQL 16 under the workload defined below the table.

| Operation | Database round trips | Server time, 95th percentile |
|---|---|---|
| `read_account_home` (Apps home) | ≤ 2 | 60 ms |
| `read_account_home` for a person who belongs to 50 workspaces | ≤ 2 | 120 ms |
| Open an app, code cached in the browser | 1 (`queryMany` of the first screen) | 80 ms |
| Open an app, first time | 2 | 150 ms |
| `read_database_table` / `query_records`, filter and sort on indexed columns, page of 25, with count | 1 | 50 ms |
| Search, term of 3 or more characters, 100,000 rows | 1 | 80 ms |
| Sort or filter by a `lookup` column, 100,000 rows | 1 | 400 ms |
| Sort or filter by an inlined `computed` column, 100,000 rows | 1 | 400 ms |
| `save` of 1 to 50 changes | 1 | 40 ms |
| `save` of a source row with 1,000 dependents of a stored lookup (only if the fallback of 6.5 is built) | 1 | 200 ms |
| Access re-check (`check_component_access`) | 1 | 10 ms |
| Access snapshot rebuild | 1 | 25 ms |
| Catalog load, 100 tables | 1 | 40 ms |
| `tools/list` | 0 | under 30 KB |
| Session or token lookup, when not cached | + 1 | — |

- **Round trips are enforced in tests.** The database adapter counts round trips per request; every operation's test asserts its number. A change that adds a query fails the build.
- Memory: the Intel memory gate passes with `PLATFORM_ENABLED` on; steady-state growth of the web process heap attributable to the Platform stays under 40 MiB with all caches full; the worker thread adds one connection.
- No statement in the load test runs longer than 1 s; none waits on a lock longer than 100 ms outside schema changes.
- Record results, the hardware and the data set in `MEASUREMENTS.md`. A measurement is never dropped.

**Workload** (starting values; change them only with an entry in `DECISIONS.md`):

- 20 workspaces, each with 20 tables, three of them with 100,000 rows, 10 apps and 50 members.
- 100 sessions at once in total: 50 in one workspace (the busy one) and 50 spread over the other 19. Each session waits 1 to 3 s between requests, which gives about 50 requests a second.
- Mix: 60% pages of a table or app with filter and sort, 10% search, 10% saves (1 to 5 changes; 1 in 20 of them 50 changes), 10% app opens (`queryMany`), 5% access re-checks, 5% Home.
- The sibling apps run their own synthetic load at the same time (section 4).
- A run lasts 10 minutes after caches are warm. Errors: none unexpected; `busy` from the governor on at most 0.1% of requests; no `PV008`.

**What blocks, and what may be excepted.**

| Kind of limit | If it is missed |
|---|---|
| Round trips per operation; the log test of 7.1 rule 4; every isolation and containment test; the Intel memory gate | The phase does not close. No exception. |
| Server time lines of the table; the end-to-end times of decision P1 | The phase does not close until the owner accepts the measured value in `DECISIONS.md`, with the cause and what was tried. Development of later phases may continue meanwhile; release may not. |
| Cold values | Recorded, not judged. |

Acceptance also requires:

1. Every number is reported warm (caches filled, 95th percentile over at least 1,000 requests) and cold (first request of a workspace after a process start). The cold value is recorded, not budgeted.
2. The network time between the web service and the database is recorded, because every budget above assumes one flight.
3. The load is the workload above: 20 workspaces at once, not one.
4. End-to-end times in a browser against decision P1 of 19 November, measured with the existing Playwright set-up: main content of an app visible within 2.5 s on a throttled mobile profile, filter and sort finished within 1 s, an edit shown at once and saved within 1 s.

Where it is measured (owner decision D18): there is no staging copy of the Intel service. Phase 0 and the phase exit tests measure on PostgreSQL 16 in CI and on the builder's machine, with a delay added between web process and database (1 ms each way until the real value is known). The full set is repeated on the production service before cutover, and cutover waits for it.

> **Review F4.4 (18 Dec 2026).** The four requirements and the place of measurement are new. *Why:* server time on one workspace with warm caches does not show what a person waits for.
>
> **Second review S4.3 and S4.4 (18 Dec 2026).** The workload and the consequence of a miss are defined. *Why:* "one workspace, 50 sessions" and "20 workspaces" stood side by side, and "record why" read as permission to miss a number that other sentences made a condition.

## 21. Phases and exit tests

External exchange, email and sign-in are part of the first release; the release is the end of phase 7. Phase 0 comes first and is short: it builds nothing of the product (owner decision D18). Phases 4 and 5 may overlap with 3 once phase 2 is done.

| Phase | Build | Exit test |
|---|---|---|
| 0. Architecture validation | Throwaway code and tests only: the split request of 7.1 through Intel's own client module, compared with a function call and with a conventional transaction on the workload of section 20; the log test; the provider's logging settings; the request deadline; grouped against per-change save statements; try-locks under a running schema change; the workspace role switch and its cost; the queries of section 20 on 100,000 rows with values read from JSON; a hostile native app in three browsers and inside the ChatGPT and the Claude host; esbuild and text extraction inside the Intel memory gate | Each assumption is written into `MEASUREMENTS.md` as proven, or as replaced by its stated fallback (7.1 rule 4, 9.5, 12.3). Both single-flight forms of 7.1 have been tried before three round trips are recorded as accepted. A failed assumption with no stated fallback stops the build and goes to the owner |
| 1. Data core | `schema.sql`; workspace schemas; catalog; compiler; write path; `begin_request`; access snapshot and triggers; audit triggers; round-trip counter; load script | Section 20 numbers for read, search, save, snapshot; access-table trigger test; audit completeness test (every row change has a log row); cross-workspace fuzz test |
| 2. Shell and sign-in | Staging into Intel; adapter; router; `me`, organizations, invitations, members; plans, limits and the Subscription page (5.4); Home, Apps list, Database, Access, Logs; previews; fixtures recorded from the current server | Fixture comparison for the operations of these screens; a fourth person cannot join a Free organization; a Stripe test subscription moves an organization to Startup and its end moves it back to Free; their Playwright and screenshot tests; Intel memory gate |
| 3. App hosting | Three runtimes; frame shells; SDK; build; publish and drafts; installation with table connection; catalog apps stripped of automations | 16 catalog apps open, read and save with no server run; a sixth app in a Free organization is refused with `plan_limit`; containment test in three browsers; a new native app built from files and published |
| 4. Connectors, email, worker | Section 15; worker thread; outbox; Resend webhook; documents and extraction | An app calls an HTTPS test service through a connector with no connection held during the call; both email senders deliver to a test inbox; the eleventh email to an outside address on one day from a Free organization is refused with `plan_limit` and nothing is queued; a 25 MB document uploads, extracts and is found by search; an email through the customer's own Resend connection is not counted; an upload that would pass 1 GB in a Free organization is refused before its bytes are sent |
| 5. External exchange | Section 16 and 17 | Carried-over exchange tests pass; recipient pages pass their browser tests; an external account claims an address and opens a room without a code; "Shared with me" lists it; revocation takes effect on the next request |
| 6. Assistants | Section 19; approval tokens | From a clean conversation in each host: build and publish an app in three tool calls or fewer plus one approval; ChatGPT runs a `read` connector call directly; a model-visible tool cannot confirm any preview (test); an assistant's `send_email` is queued with no click and logged with its conversation channel (test); a `plan_limit` answer in the panel and in a tool result links to account settings on the website and holds no price, upgrade button or checkout (test); for a scanned document the assistant receives `text_unavailable`, stores recognised text, and the document is then found by search |
| 7. Schema tools | Section 11 | Merge two tables used by three apps: all three open with merged rows; restore reverts it while nothing was edited, and after an edit the full revert is refused and the archived table comes back; merge columns and merge rows likewise; a plan against a stale `schema_version` is refused |

Catalog apps across phases. The exit test of phase 3 is: all 16 catalog apps open, read and save records with no server run, while `documents.*`, `exchange.*`, `connectors.*` and `email.*` answer `capability_unavailable` from a stub. Screens that need those are not part of this exit. Phase 4 runs again the apps that use documents, connectors or email. Phase 5 runs again the apps that use exchange and ends with the complete test suites of all 16 apps. The release test after phase 7 runs them once more.

> **Review F0 and F4.5 (18 Dec 2026).** Phase 0 is new (D18), and the paragraph above says what "16 apps open, read and save" means at the end of phase 3. *Why:* the central assumptions are cheaper to disprove before the build than after it, and several catalog apps cannot fully work before phases 4 and 5.

Cutover (owner action, after phase 7): bind `platform.trialagents.com` to the Intel service, deploy `intel_mcp`, publish plugins, switch the old service off. No data moves.

## 22. Background worker

One worker, `scripts/platform-worker.mjs`, added to the `deferred` list of Intel's `scripts/service-workers.mjs` (Appendix D7). It has two lanes, so that slow work cannot hold back delivery:

- **Delivery lane**, always running, one connection: the email outbox, exchange emails and notices, delivery events, tracked-table sync, `background` connector operations (at most 4 calls at a time, none holding the connection), clean-up and the daily size job. No job in this lane may run a transaction longer than 5 s.
- **Heavy lane**, a second thread started only while there is such work and stopped when idle, with its own `resourceLimits` and its own connection: long schema changes, text extraction, and import batches handed to the worker. One job at a time. While it runs the Platform's share of the pool is counted as one connection more (section 4).

Each lane claims its own job kinds, and a job kind has a maximum age after which a waiting job is reported (email 2 minutes, extraction 30 minutes). Test: a schema change of 60 s and a stuck extraction run in the heavy lane while a verification email and a reminder are delivered within their normal time.

The delivery lane applies `schema.sql`, then loops every 15 s (house cadence; exchange today polls every 2 s, so verification-code emails must not depend on the loop):

| Job | Source |
|---|---|
| Email outbox delivery, lease and backoff, suppression re-check | Appendix B §6.2; Intel outbox pattern |
| Pre-approved scheduled exchange emails; daily room digest | Appendix B §6.2 |
| Deadline, access-ending, access-ended, hot and quiet sweeps; notifications to members | Appendix B §6.2 |
| Tracked-table sync | Appendix B §6.2, through the write path |
| Delivery events from the webhook → message state and suppression list | Section 15.3 |
| Text extraction of uploaded and accepted documents (heavy lane) | Section 6.6 |
| `background` connector operations (delivery lane) | Section 15.2 |
| Long schema changes (heavy lane) | Section 11.3 |
| Daily row count and size of every `_audit`; stored file bytes per organization and in total, correcting `storage_used`; reconciliation of subscriptions with Stripe | Sections 10.1 and 5.4 |
| Clean-up: expired previews, approval tokens, request keys, verification codes; blobs nothing points to any more (removed draft files, abandoned drafts); merge recovery records after 90 days; archived tables, columns, absorbed rows and deleted workspaces after 90 days (owner decision D11) | new (today nothing is purged; Appendix B §6.2 last row) |

> **Second review S1.11 (18 Dec 2026).** Two lanes replace the single loop. *Why:* with one thread and one connection, a long merge or a slow extraction would have delayed every organization's emails and exchange notices.

Every job claims rows with `for update skip locked`, sets principal `system` with the person who authorised the action recorded where there is one, and is safe to run in two instances.

## 23. Removed

Not rebuilt, and no data kept for them: automations (definitions, schedules, recipes, runners, monitors, alerts, app actions, notifications `app_notification_*`); the code lab and functions (`foundation_*`, the "Run" button of the app editor; owner decision D13); the server interpreter and design check; own accounts, sessions, OAuth and MFA; guest temporary trackers; the v1 app format; legacy mode screens; record facts, observations, identity links and table mappings if they prove reachable only from legacy screens (verify, section 14.2 item 3); the separate worker service; the 33 client routes with no caller (Appendix A §2c); operations whose only callers are assistants' old tools.

`prepare_app_action` (an app step that sends email or calls a connector) is reachable today only from the Automations page. Its purpose is covered by `connectors.call` and `email.send` from app code; it is not rebuilt.

## 24. Risks and items to verify

Verify before relying on (each marked "verify" above is repeated here):

1. Whether `main` of this repository automatically deploys the current service; tell the owner when its deploys start failing (3.1).
2. PostgreSQL version in production; right to create schemas, roles and `pg_trgm`; the login role is not superuser or `BYPASSRLS` (4, 9.5).
3. The one-message request through Intel's own client module, and the plans of the section 20 queries when values are read from JSON (7.1; phase 0). The form itself was measured on 18 December 2026.
4. Resolved: the default table access for members is `edit` (owner decision D23).
5. `money` wire format (6.3); where field renderers of kind `code` run today (6.5).
6. How each host accepts a PDF returned by a tool, for assistant text recognition; that the interface has a label for the extraction state (6.6).
7. Reachability of each "legacy" operation with `simpleApps` on (14.2).
8. Whether `run_component_frontend` is needed by name for the standard tracker (12.6).
9. Resolved: today's email limits are not carried over; the plan limit replaces them (D26, D27). Which emails are sent inside the request is resolved: none today (Appendix B §5.8).
10. Each exchange defect and each workspace-lock site (16.2, 16.3).
11. Whether permitted response fields can express "the whole response" for services such as OpenAI (15.1).
12. Whether ChatGPT and Claude hide `_meta` and panel-only tools from the model in their current versions (13.2).
13. Whether the Intel service ever runs more than one instance (4).
14. Whether the ChatGPT and the Claude host allow the nested sandboxed frames of the native runtime (12.3; phase 0).
15. The disk size of the production database against the storage the plans promise (5.4): one Business organization may store 100 GB in PostgreSQL.
16. The provider's logging settings for the production database: `log_statement`, `log_min_duration_statement`, `log_error_verbosity`, `log_parameter_max_length`; who can read the database log and how long it is kept (7.1 rule 4; phase 0).
17. Whether browsers put the app frame in another process than the shell, per engine (12.3 limit 1); the app-level heartbeat is correct either way.
18. What Home shows from inside a workspace today, so that the catalog holds it (9.5, control-plane operations).

Risks:

| Risk | Mitigation |
|---|---|
| The kept interface surface is large: 119 operations, about 40 change kinds, 90 endpoints | Fixtures recorded from the current server; existing browser tests; phase 2 starts with the fixture script |
| Native app containment depends on browser behaviour | Containment test in three engines gates the runtime per engine; owner switch per workspace; publication approval and audit |
| Memory in the shared service | Budgets on every cache; esbuild started on demand; no interpreter on the server; memory gate in CI; owner agreed to raise the plan for all apps if needed |
| Five shared connections | One round trip per request; nothing external inside a transaction; statement and lock timeouts |
| One database shared with other apps | Timeouts; load test run with the sibling schemas present; fallback: a separate database for the Platform (per-workspace schemas make this a dump and restore) |
| Exchange port relied on row-level security and the workspace lock | Simple forced policy kept; each lock site reviewed; its tests carried over |
| Many relations as workspaces grow | Boundary stated in 6.1; workspaces can move to another database |
| DDL at run time from the web process | Only through the schema tools, in one transaction, under the exclusive workspace lock, with `lock_timeout` |
| No two-step sign-in and no verified email in the shared account (owner decision D15) | An address grants access only after the one-time code (exchange) or through the emailed link (app share); organization invitations are bearer links as today; high-risk approvals are website-only; revisit both after launch |
| An app share accepted through a forwarded link by someone who registers the recipient's address | Today's behaviour and the house pattern; shares expire, are revocable and are logged with the accepting account; add the one-time code here if the owner wants it |
| Calculated columns accept a subset of JavaScript | Clear plan-time errors naming what is allowed; the subset is extended on demand; apps cover anything more elaborate |
| Development on `main` breaks the current service's deploys | Accepted by the owner (D16): not public, may stop working |
| An assistant's send is trusted as the person's request, and the TrialAgents sender reaches any address (D26). The shared sending domain carries the reputation of every organization, free ones included | Plan limit per organization and day (10 on Free); suppression list fed by the Resend webhook; every send logged with person, assistant and channel; revisit if bounce or complaint rates rise |
| Plans promise up to 100 GB of files for each Business organization, and files are stored in the shared PostgreSQL database (D29; the earlier decision that files stay in PostgreSQL) | Verify item 15 before launch; the daily size job (22) records stored bytes per organization and in total; moving `platform.blobs` to object storage changes one module (25) and becomes necessary once the total nears the database's disk |
| A large schema change pauses its workspace | Only that workspace; changes above 5 s run on the worker; copy-and-swap is added if a measured pause exceeds 60 s |
| Record values in the database log | Values travel in a message that is never logged (7.1, measured); a permanent log test; unique values checked before the write. Left over: the detail line of a constraint error that still occurs, which every way of writing to PostgreSQL shares; the provider's settings are read in phase 0 |
| An app uses a click meant for something else to send an email or call a connector (activation proves a recent click only) | The host shows every outward action of an app in its own notice; an email can be cancelled for 10 s (D33); a draft can only read, and call read-only connector operations (D34); plan limit; log. A connector call that changes something cannot be cancelled, only shown |
| A draft may call read-only connector operations before anyone approved its code (D34) | The destination and the parameters are fixed by the connector the owner defined; the operation must list the app and the person; calls are in the connector activity |

## 25. Alternatives considered

| Choice | Alternative | Why not |
|---|---|---|
| Real tables per workspace | Keep one JSON table and add expression indexes per field | Index count grows with every field of every workspace on one table; no typed constraints or foreign keys; merges remain application logic |
| Schema per workspace | Shared typed tables with a `workspace_id` column | Not possible for user-defined tables without a table per workspace table anyway; a schema adds isolation by `search_path` at no query cost |
| Versioned access snapshot | Check access once per day | A removed member would keep access until the next day; the version check costs nothing extra |
| Versioned access snapshot | Row-level security functions evaluating access per row (today) | Measured cost today; rights rarely change, so compile them into the query |
| App code in the browser | Server interpreter (today) | Two concurrent runs per process; memory in a shared 512 MiB service; latency on every click |
| Native web code in a sandboxed frame | Only the interpreted format (today) | Assistants write ordinary web code far more reliably; this is the owner's second priority. The interpreted format stays available for those who want the stricter containment |
| Bundling on the server at publish | Bundling in the browser | A 10 MB bundler download for every author session; the server build is one short-lived child process |
| Calculated columns compiled to SQL from a JavaScript subset | Full JavaScript evaluated in an interpreter on every save (today) | Per-row interpreter runs on saves and imports, an interpreter in a 160 MiB process, stale values and backfills; with nothing existing to stay compatible with, database evaluation is faster and always consistent |
| One flight without bind parameters, the values in a message of their own | `sql.begin` with bound parameters; one function call with a bound parameter; one message with the values inside | 6 to 7 flights; 2 flights and values in the slow-statement log; 1 flight and values in the log on every refusal (7.1, measured). Phase 0 confirms the choice on the real workload |
| TypeScript emitted to ESM | Hand-written `.mjs` as in sibling apps | Shared TypeScript with the reused interface; type checking across the router contract |
| PostgreSQL for files | Object storage | Owner decision for now; the blob table is content-addressed so that moving later changes one module |

## 26. Glossary of legacy names

The reused interface and the appendices use older names. In new server code use the new ones; at the operation boundary accept the old ones.

| In today's code and operation names | Means |
|---|---|
| tool, tracker, component | app |
| node | project |
| type, entity type | table |
| field | column |
| record | row |
| foundation | code lab (removed) |
| tenant | organization |
| Trialy, `trialy.*` messages, `X-Trialy-*` headers | former product name; keep on the wire where the interface sends it |
| preview, review | a prepared change awaiting confirmation |
| role (in an app manifest) | a named table an app needs, bound to a real table at installation |
| binding | which table and columns an app role is connected to |

## 27. External review of 18 December 2026

An outside review of this scope returned 27 findings and one general recommendation. Each was compared with this document, with the owner's answers and with the decisions of 19 November 2026. None of them reversed an owner decision. Nineteen were settled from the scope and earlier decisions; eight went to the owner, whose answers are D18 to D25 in [DECISIONS.md](DECISIONS.md). All of it is worked into the text.

A comment that starts "Review F…" sits under the text it concerns and says in a line or two what changed and why. "F1.4" means finding 4 of the review's first table (1 design flaws and risks, 2 gaps and contradictions, 3 over-engineered for the first release, 4 unclear for another builder). F0 is the general recommendation.

| Finding | Subject | Outcome | Where |
|---|---|---|---|
| F0 | Prove the central assumptions before the build | Phase 0 added (D18) | 21 |
| F1.1 | One round trip per request is not what the client does | Request is one flight without bind parameters; measured at one flight (D18). Form changed again after the second review (S1.1) | 7.1 |
| F1.2 | A schema change can stop the whole service | Locks are tried, never waited for; large changes run on the worker | 7.1, 7.2 |
| F1.3 | Isolation between workspaces | `workspace_id` and policy on every table; a database role per workspace from launch (D19) | 9.5 |
| F1.4 | Apps can send data out through approved connectors | Bounds stated in one place; sends to people follow one rule (D20, D26) | 15.2, 13.2 |
| F1.5 | External access can outlive expiry or mix between links | Grant in the cache key; expiry and revocation checked on every request | 9.2 |
| F1.6 | Duplicate writes | The key is claimed before the write and the result stored with it | 7.3 |
| F1.7 | Calculated columns can be slow at 100,000 rows | Limits, two budget lines, a fixed fallback; D17 kept | 6.5, 20 |
| F1.8 | Access through lookups, links, totals and project scope | Access applies to every table a statement touches (decision A2) | 8.2 |
| F1.9 | Resource protection in the shared service | Governor, byte budgets, worker limits, load test beside the sibling apps | 4 |
| F1.10 | Merge approval and restore | Plan checked again at apply; full revert only while nothing was edited (D21) | 11.3 |
| F1.11 | Native app code has no execution limits | Heartbeat, freeze marker, message limits, test inside both assistant hosts | 12.3 |
| F2.1 | App owners approving schema changes | An app owner approves only new tables and columns of the app's own tables (D22) | 11.3 |
| F2.2 | One rule for sends to people outside | A person's Send click, or an assistant acting on the person's request; volume limited by plan only (D20, D26, D27) | 13.2, 5.4 |
| F2.3 | First sign-in creates an organization | Signing in creates nothing; creation depends on the entry | 5.3 |
| F2.4 | Link tables missing from the row audit | Same triggers, logged against the source row | 10.2 |
| F2.5 | Bindings per app while versions are immutable | No in-place restore of a version (decision A12); bindings stay per app | 12.1 |
| F2.6 | Verification codes "sent in the request as today" | Immediate attempt after the response; the worker retries | 15.3 |
| F2.7 | Permitted interface edits miss required texts | Item 8 added | 14.2 |
| F3.1 | Automatic partitioning of the audit log | Removed from the first release; size is recorded | 10.1 |
| F3.2 | Fuzzy duplicate and similarity detection | Exact matching after normalisation in the first release (D25) | 11.1 |
| F3.3 | Second bundler as a fallback | Removed | 12.3 |
| F3.4 | Automatic index recommendations | Removed from the first release; slow statements are logged | 6.4 |
| F4.1 | Default permissions | Default `edit` (D23); app-table, shared-table and merge cases spelled out | 9.1 |
| F4.2 | What generated code may rely on | React and a fixed library list (D24); the guide states the rest | 12.3 |
| F4.3 | How one tab learns of another's change | A change counter on every response and on the 30-second re-check | 12.5 |
| F4.4 | Performance acceptance | Warm and cold, 20 workspaces, end-to-end against decision P1; measured in CI and again on production before cutover (D18) | 20 |
| F4.5 | Phase dependencies | Stubs at the end of phase 3; full app tests after phase 5 and at release | 21 |

After the review, on the same day, the owner changed the outcome of F2.2 and added plans (D26 to D30): an assistant's send is trusted as the person's request, the restrictions on sending are lifted, and sending through the TrialAgents sender is limited by plan only; plans also limit apps, team members and file storage; the plugins offer no upgrade. Comments that start "Owner D26" and so on mark those places: 5.4, 9.1, 13.2, 14.2 and 15.3.

## 28. Second external review of 18 December 2026

A second outside review read the merged scope, the decisions, the appendices and the database experiment. Its verdict: proceed with phase 0, and resolve the critical findings before phase 1. Each finding was compared with this document, with the code where it cites the code, and with the owner's decisions; two claims about the database were tested ([evidence/log-and-deadline.mjs](evidence/log-and-deadline.mjs)). All 24 findings and the general concern were found to be right at least in part. None reversed an owner decision. Two set a product rule and went to the owner, who accepted both and changed one further point (D32 to D34; SCOPE.md section 15.3).

"S1.4" means finding 4 of the second review's first table (1 design flaws and risks, 2 gaps and contradictions, 3 over-engineered for the first release, 4 unclear for another builder). S5 is its closing concern.

| Finding | Subject | Assessment | Outcome | Where |
|---|---|---|---|---|
| S1.1 | Record values in database logs | Right, and measured: every refused or slow request logged its values. The proposed parameter form also logs them when slow | Values travel in a message of their own that is never logged; still one flight; permanent log test | 7.1 |
| S1.2 | Recipients separated only by workspace | Right | Recipient-level row policies kept; two-vendor test | 9.5, 16.1 |
| S1.3 | No rule for document access | Right | New rule: a document follows the places it is attached to (D32) | 9.6 |
| S1.4 | An app can use an unrelated click | Right about what a click proves; severity lower than stated, since an assistant may already send without any click (D26) | Host notice for every outward action of an app, with a 10-second Cancel for email; no added confirmation (D33) | 15.2, 15.3 |
| S1.5 | One request can hold a connection for minutes | Right, and measured | A deadline for the whole request, enforced in the database | 7.1 |
| S1.6 | A replay can return data from an earlier right | Partly: a replay already passes today's access check; the stored result was the gap | Key scoped to its context; stored result holds ids only; rows re-read under current rights | 7.3 |
| S1.7 | A late commit can be missed by other tabs | Right. Effect was a stale view for up to 120 s, not lost data | Table revisions raised inside the writing transaction | 12.5 |
| S1.8 | Received files escape the storage count | Right | Received files are blobs from arrival, counted and cleaned up | 16.2, 5.4 |
| S1.9 | Stored lookups can make saves slow | Right, for a fallback that is not built by default | A write-side budget line and a limit of 1,000 dependents | 6.5, 20 |
| S1.10 | The heartbeat watches the shell | Right | Heartbeat answered inside the app frame; marker covers later freezes; loop tests | 12.3 |
| S1.11 | One worker for unrelated work | Right | Two lanes with separate threads and connections | 22 |
| S2.1 | Log is insert-only for the role that must read it | Right | Select and insert on `_audit`; permission-matrix test under an ordinary role | 9.5 |
| S2.2 | One message per workspace against one query for Home | Right that it was unclear | Control-plane operations defined; Home line for 50 workspaces | 9.5, 20 |
| S2.3 | Merge reversal relies on a log that truncates | Right | Dedicated recovery record; bindings checked before a revert | 11.3 |
| S2.4 | Stripe metadata and event order | Right | Metadata on the subscription; events deduplicated; state fetched and reconciled | 5.4 |
| S2.5 | Grants without an end date are refused | Right | An empty end date is valid | 7.1 |
| S2.6 | Two answers on where schema changes are approved | Right | One table of who approves what, where | 13.2 |
| S3.1 | Calculation language larger than needed at first | Partly: the list is kept because the editor's help promises it | Built core first, the rest before release | 6.5 |
| S3.2 | Up to 50 modifying expressions per save | Right | Grouped by table and kind by default; both measured in phase 0 | 8.2 |
| S3.3 | Reading the log to find changed tables | Right | Replaced by table revisions | 12.5 |
| S4.1 | What a draft may do | Right | A draft reads, and may call read-only connector operations (D34); everything else with an effect is refused | 12.1 |
| S4.2 | Native runtime fails in a host | Right | The app opens on the website from that host; stop and ask if both fail | 12.3 |
| S4.3 | Workload of the performance test | Right | 20 workspaces, 100 sessions, a stated mix and error limit | 20 |
| S4.4 | Which limits block | Right | Table of blocking limits and of those the owner may except | 20 |
| S5 | Round trips are optimised ahead of measured performance | Right as a method; D18 stands | Phase 0 compares three forms on the real workload and builds the fastest one that passes the log test | 7.1, 21 |
