# Appendix D — Hosting conventions in the Intel web service

Read-only findings, 17 December 2026, from `trialagents_outsource` 0c2e4ba, `trialagents_feasibility` 25a6d04, `intel_agent_app` c0bb7e2 and `intel_mcp` da0471e. Paths are relative to each repository root. Items marked *unverified* were not confirmed in code. Re-check every reference against the current head before relying on it: these repositories move daily.

Two facts to know first:

- `platform.trialagents.com` is bound today to the separate Render service `trialy-web` with its own database (`trialy/render.yaml:3-10`, `intel_agent_app/app/lib/admin-apps.ts:5-6`). Cutover moves the domain to the Intel service.
- Fundraise is the newest and largest hosted app and the closest precedent for external viewers and large files. Its source repository was not available for this review; its vendored copy is `intel_agent_app/app/lib/fundraise/`.

## D1. Source repository layout and staging

- **Layout** (`trialagents_feasibility/README.md:9-18`): `app/server/` (plain ESM store, rules, mail, billing, live, `schema.sql`), `app/shared/` (code used by server, web and panels), `app/web/`, `mcp/` (`tools.mjs`, `http.mjs`), `integration/intel-app/` (`adapter.ts`, `worker.mjs`, `app/**` routes, `types/*.d.mts`), `integration/shared-mcp/<app>_ingress.py` with its test, `plugins/claude`, `plugins/chatgpt`, `scripts/`, `tests/`, `docs/`.
- **Build**: `npm run build` (esbuild) writes `dist/<app>.html`, `<app>.js`, `<app>-claude.html`, `<app>-chatgpt.html`. The web page must contain no inline script.
- **Stage**: `node scripts/stage-app.mjs /path/to/intel_agent_app` copies `app/server` and `app/shared` to `app/lib/<app>/`, the adapter to `app/lib/<app>/adapter.ts`, `mcp/*.mjs` to `app/lib/<app>/mcp/`, `integration/intel-app/app/**` to `app/**`, the worker to `scripts/<app>-worker.mjs`, `dist/*` to `public/<app>-assets/` (committed in Intel), and writes `app/lib/<app>/SOURCE.md` naming the staged commit.
- **Edits to Intel's own files**: use Feasibility's `integration/intel-app/edits.mjs` (checked, idempotent search-and-replace; file list in `INTEL-EDITS.md`), not a `host.patch`. Outsource's patch stopped applying once Intel moved on.
- **Render commands**: `package.json` defines `render:build` and `render:start` (`npx drizzle-kit migrate && node scripts/start-render.mjs`). Whether the Render dashboard uses exactly these is *unverified*; Intel has no `render.yaml`.
- Stage only a pushed, merged commit: where assets are rebuilt at deploy (CTIS), Render fetches the commit named in `SOURCE.md` from GitHub.

## D2. Routing

- `proxy.ts:58-88`: on an app host, `/` and `/r/<token>` rewrite to `/<app>-app`; `/about|connectors|support|privacy|terms` rewrite to `/<app>-info/<section>`. Every other path falls through to the shared site, which is how `/auth` works on the app host.
- **Shell**: `app/<app>-app/route.ts` returns `public/<app>-assets/<app>.html` with a strict CSP (`script-src 'self'`, `frame-ancestors 'self'`) and `private, no-store`. Screens are hash routes.
- **API**: one RPC endpoint, `POST /api/<app>`, body `{op,input,workspace,requestId,revision}`. The route refuses any `Authorization` header, checks `Origin`, calls `authenticatedUser`, then runs the store as that person. JSON is capped at 24 MiB.
- **External party**: `POST /api/<app>/respond`. Fundraise adds `/view`, a streamed `/upload` and `/file/[ticket]`.
- **Live updates**: `GET /api/<app>/events?workspace=<uuid>` is SSE. An audit trigger sends `NOTIFY <app>_activity`; one LISTEN connection per process fans out (`app/server/live.mjs`). `<APP>_LISTEN_DATABASE_URL` exists for use behind a transaction pooler.

## D3. Accounts and sign-in

- **`public.users`** (`db/schema.ts:63-76`): `id` text, `email` unique, `first_name`, `last_name`, `organization`, `password_hash` (scrypt), `email_verified` (default false, never set by any code path), plus Intel-specific columns.
- **Session**: cookie `intel_agent_session`, opaque token hashed in `sessions`, 30 days, httpOnly, lax, no `domain` attribute (so it is per host). Routes call `authenticatedUser(request)` (`app/lib/auth.ts:94-111`).
- **Pages**: shared `/auth?mode=login|signup`. App return is `?return=` (limited to `/`, `/r/<token>` or a query; each new host needs an edit in `app/auth/page.tsx`). OAuth return is `?return_to=/oauth/authorize?...`.
- **Password reset**: `/forgot-password` → `/api/auth/request-password-reset` (1-hour token) → `/reset-password`. The link base and subject are fixed to Intel and are not host-aware.
- **Product label** in account emails: `signupOrigin()` and `accountProduct()` in `app/lib/email.ts` (`ACCOUNT_HOSTS`, `CONNECTOR_RESOURCES`, `APP_NAMES`).
- **No MFA and no email verification** exist in the shared account system.
- **Emailed-link visitors**: Outsource and Feasibility require an account whose email equals the invited contact, plus the token. Fundraise needs no account: a 6-digit email code and a signed viewer cookie, or a matching signed-in account (`app/lib/fundraise/server/codes.mjs`).

## D4. OAuth for ChatGPT and Claude

- **Resource**: add `<app>Resource(chatgpt=false)` returning `https://mcp.trialagents.com/<app>/claude|chatgpt` (`app/lib/oauth-config.ts:37-50`) and a re-export module `app/lib/<app>-resource.ts`.
- **Allowlists to extend**: `oauth-validation.ts:44-53`, `oauth-account-lock.ts:7`, consent wording in `app/oauth/authorize/route.ts:52-60`, and `?product=` in `app/api/account/{claude,chatgpt}/route.ts`.
- **Shared server**: issuer `<issuer>/oauth/intel` with `/oauth/authorize`, `/oauth/token`, `/oauth/register`, `/oauth/revoke`. Dynamic registration, public PKCE clients only. Scopes `mcp:tools` and `offline_access`; access tokens 15 minutes, refresh tokens 30 days, rotating.
- **Per-app shims**: `app/oauth/<app>/{authorize,token}/route.ts` fill in a missing `resource` for ChatGPT. Metadata: `app/.well-known/oauth-protected-resource/<app>/{claude,chatgpt}/route.ts`.
- **Bearer check**: `introspectAccessToken(token)` (`oauth-server.ts:265-287`) must be active, carry the scope and have `resource === audience`; then the user row is loaded.
- **Assistant identity** comes from the audience path (`assistantFor`, `mcp/http.mjs`).

## D5. MCP

- **Public URLs**: `https://mcp.trialagents.com/<app>/claude` and `/chatgpt`, served by Intel routes `app/<app>/{claude,chatgpt}/route.ts`.
- **Forwarding**: `intel_mcp/src/intel_mcp/<app>_ingress.py` forwards those paths and the discovery paths to the Intel service. Headers are allowlisted, no cookies, 32 MB body limit, 120 s timeout. It is chained in `bootstrap.py`. Deploy `intel_mcp` after Intel.
- **SDK**: `@modelcontextprotocol/server` 2.4.0, low-level `Server` with `createMcpHandler(..., {legacy:'stateless'})`, built per request.
- **Widgets**: one self-contained HTML document per host, MIME `text/html;profile=mcp-app`, at `ui://trialagents-<app>/<host>-workspace-<sha12>.html`. The panel reaches data through one app-only tool, `<app>_workspace_request`.
- **Tool counts** (Outsource): Claude 4 tools plus the panel tool; ChatGPT 36.

## D6. Database

- **Client**: postgres.js `^3.4.7` via `getSql()`, pool `DATABASE_POOL_SIZE ?? 5`, `prepare:false`, `idle_timeout` 20 (`db/index.ts:25-41`).
- **Transaction adapter**: `{transaction: fn => getSql().begin(t => fn((s,p) => t.unsafe(s,p)))}` wrapped in `portable()`.
- **Serializer quirk**: the shared client sends Dates as ISO text, sends JSON text as-is and reads timestamps as text (`db/client-config.mjs`). A worker's own client must set serializers 114 and 3802 or jsonb is stored double-encoded.
- **Schema**: one Postgres schema per app, named after it, in a single idempotent, additive-only `schema.sql`. Drizzle migrations cover Intel's `public` tables only.
- **When applied**: by the worker under `pg_advisory_xact_lock(hashtext('<app>.schema.v1'))`; Feasibility and Fundraise also apply it lazily in routes.
- **Postgres version**: CI pins 16. The production version is *unverified*.

## D7. Background work

- Add `<app>-worker.mjs` to `scripts/service-workers.mjs` in the `deferred` list (started after the CTIS catalog load, because an extra thread at start reached 518 MiB). Also add the flag to `scripts/start-render.mjs`, the env to `scripts/workspace-runtime-memory.mjs` and the path trigger to `.github/workflows/workspace-redesign.yml`.
- A worker applies the schema, then delivers the outbox every 15 s. A thread restarts 15 s after it exits.
- **Outbox**: rows are written in the business transaction; delivery uses `FOR UPDATE SKIP LOCKED`, rechecks at send time and backs off `least(3600, 30×attempts)`.
- **Resend**: direct `fetch` with `Idempotency-Key: <app>/<mail id>` and a 10 s timeout. Display name "<org> via TrialAgents", reply-to the acting person.
- **No Resend webhook handler exists in Intel**; the only webhook route is Stripe's.

## D8. Flags, billing, admin and info pages

- `<APP>_ENABLED` is on unless set to `false` and gates the page, APIs, MCP, OAuth audiences, worker and webhook.
- Stripe: a branch on `metadata.<app>_workspace` in `app/api/stripe/webhook/route.ts`.
- Admin: `app/lib/admin-apps.ts` (`ADMIN_APPS`, `PROJECT_APPS`, `ARCHIVABLE`) plus read-only queries per app.
- Info pages: `app/<app>-info/[section]/page.tsx`.

## D9. Tests and CI

- App repositories: `node --test tests/*.test.mjs` on PGlite through a `tests/host-db.mjs` that mimics Intel's client. Browser tests need Playwright and skip without it. The app repositories have no CI of their own.
- Intel CI: `max-agent.yml` runs `npx tsc --noEmit` and `npx next build` on `app/**`; `mcp-research.yml` runs `tests/oauth-*.test.mjs`; `workspace-redesign.yml` runs the memory gate (`startPeak<=512`, `appReserve<340`, `scripts/workspace-runtime-memory.mjs:49-50`).
- Release order: merge Intel, then `intel_mcp`; add the Render custom domain and CNAME.

## D10. Constraints for a larger app

- **Memory**: 512 MiB shared; the web process runs with `--max-old-space-size=160 --max-semi-space-size=4` (`scripts/app-runtime-args.mjs:2`).
- **Bodies**: Next `proxyClientMaxBodySize` 40 MB; 24 MiB JSON on the web route; 32 MB through MCP.
- **Files**: Outsource stores files in Postgres as data URLs (8 MB each). Fundraise streams 1 MB parts (25 MB in Postgres, 100 MB with `FUNDRAISE_S3_*`).
- **Timeouts**: no `maxDuration` is set anywhere; the MCP hop is 120 s.
- **Per-process state**: panel HTML is read once per process (about 1 MB each, held in memory). No statement about multiple instances was found (*unverified*).
- **Pool**: 5 connections shared by all apps, plus one per worker thread.
