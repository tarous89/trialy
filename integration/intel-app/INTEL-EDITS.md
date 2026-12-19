# Edits to Intel's own files

Made by `integration/intel-app/edits.mjs` when `scripts/stage-app.mjs` runs. Each edit is checked
(its anchor must be present exactly once) and idempotent (an edit already made is skipped). No patch
file is used.

| File in `intel_agent_app` | Edit | Why |
|---|---|---|
| `package.json` | Install the locked server and compiler packages in the Render build | Match the target architecture |
| `scripts/service-workers.mjs` | Defer the Platform worker until the CTIS catalog is ready | Limit startup memory |
| `scripts/start-render.mjs` | Include Platform in the supervisor condition | Allow Platform to run independently |
| `proxy.ts` | On host `platform.trialagents.com`, `/` and the page routes `/apps/…`, `/shared-app`, `/join-app`, `/join`, `/shared`, `/collect`, `/exchange` rewrite to `/platform-app` | Host routing (section 4; Appendix A §3e) |
| `app/auth/page.tsx` | `platformReturn`: on the Platform host, `?return=` may be `/` with parameters or one of the page routes above; added to the destination after sign-in | Return addresses (5.2) |
| `app/lib/email.ts` | `SignupApp` gains `"platform"`; `ACCOUNT_HOSTS` and `APP_NAMES` gain the Platform host and the label "TrialAgents Platform" | Product label in account emails (5.2) |
| `app/api/stripe/webhook/route.ts` | A branch on `metadata.platform_organization` (also under `subscription_details`) that calls `platformWebhook` | Billing (5.4; Appendix D8) |

Files the staging adds (none of them exists in Intel before): `app/lib/platform/**`,
`app/api/platform/**` (including upload, document streaming and the signed Resend webhook),
`app/platform-app/route.ts`, `public/platform-assets/**` and `scripts/platform-worker.mjs`.

Not an edit: TCP no-delay on the shared database client (DECISIONS.md B1) is set by the adapter on
the client's `socket` option at its first use, so `db/client-config.mjs` is left as it is.

Shared-service memory measurements remain a release check. Later phases add the MCP routes and
OAuth audiences, admin and info pages.
