# Edits to Intel's own files

Made by `integration/intel-app/edits.mjs` when `scripts/stage-app.mjs` runs. Each edit is checked
(its anchor must be present exactly once) and idempotent (an edit already made is skipped). No patch
file is used.

| File in `intel_agent_app` | Edit | Why |
|---|---|---|
| Production builds in `max-agent.yml`, `public-site.yml`, `site-agent.yml` and `workspace-redesign.yml` | Install the staged lockfiles before building Next.js | A clean checkout excludes nested `node_modules` |
| `.github/workflows/workspace-redesign.yml` | Watch Platform paths, install both packages, run the worker once and measure with Platform enabled on a synthetic, non-superuser database | Detect a broken or missing worker before accepting memory figures |
| `proxy.ts` | Route the five public plugin listing destinations to `/platform-info/[section]` on the Platform host | Serve signed-out help pages and direct privacy and terms requests to the existing TrialAgents policies |
| `package.json` | Install the locked server and compiler packages in the Render build | Match the target architecture |
| `scripts/service-workers.mjs` | Defer only the new Platform worker until CTIS is ready or the original timeout fires. Keep every sibling in its existing startup group. | Preserve existing startup and delivery behavior |
| `scripts/start-render.mjs` | Include Platform in the supervisor condition | Allow Platform to run independently |
| `proxy.ts` | On host `platform.trialagents.com`, `/` and the page routes `/apps/…`, `/shared-app`, `/join-app`, `/join`, `/shared`, `/collect`, `/exchange` rewrite to `/platform-app` | Host routing (section 4; Appendix A §3e) |
| `app/auth/page.tsx` | `platformReturn`: on the Platform host, `?return=` may be `/` with parameters or one of the page routes above; added to the destination after sign-in | Return addresses (5.2) |
| `app/lib/email.ts` | `SignupApp` gains `"platform"`; `ACCOUNT_HOSTS` and `APP_NAMES` gain the Platform host and the label "TrialAgents Platform" | Product label in account emails (5.2) |
| `app/lib/email.ts`, `app/api/auth/request-password-reset/route.ts` | Password-reset, new-account, support and plan emails for the Platform use `@mail.trialagents.com`. The welcome email stays on `alex@trialagents.com`. Other products keep their sender. Sign-ups forwarded by the Platform host or made from its connection count as Platform | Platform mail has its own subdomain (22 Dec 2026) |
| `app/api/stripe/webhook/route.ts` | A branch on `metadata.platform_organization` (also under `subscription_details`) that calls `platformWebhook` | Billing (5.4; Appendix D8) |

Files the staging adds (none of them exists in Intel before): `app/lib/platform/**`,
`app/api/platform/**` (including upload, document streaming and the signed Resend webhook),
`app/platform-app/route.ts`, `public/platform-assets/**` and `scripts/platform-worker.mjs`.

Not an edit: TCP no-delay on the shared database client (DECISIONS.md B1) is set by the adapter on
the client's `socket` option at its first use, so `db/client-config.mjs` is left as it is.

## Assistant endpoints

The staging step copies `mcp/` into `app/lib/platform/mcp` and both self-contained panel files into
`public/platform-assets`. Intel already supplies `@modelcontextprotocol/server` 2.4.0. The new
`app/platform/{claude,chatgpt}` handlers run on the shared web service. Discovery is under
`app/.well-known/oauth-protected-resource/platform/`. The ChatGPT authorize and token shims
supply the audience only when absent. Intel checks the issuer, grant and resource.

The checked edits extend Intel's OAuth configuration, audience validation, connection locks,
consent wording and both account connection routes. The consent page explains direct sends.
Only `PLATFORM_ENABLED=true` enables the full integration. A missing, false or unknown value
keeps it off. Use `PLATFORM_ENABLED=preview` for MCP discovery and unauthenticated challenges
only. Even a supplied bearer token is refused without introspection in preview. Web operations,
new grants, workers, billing and webhook dispatch require the exact value `true`.
Use the same mode on the MCP forwarder. Do not cut over the domain or publish during preview.

For the sibling MCP checkout run `node scripts/stage-platform-ingress.mjs /path/to/intel_mcp --check`
before staging without the flag. The script checks the existing ingress chain and installs the
four exact paths in `src/intel_mcp/bootstrap.py`. Test with
`python -B -m unittest discover -s integration/shared-mcp` in an environment with httpx and Starlette.
At release deploy the web service first. Verify both registered resources, both consent flows,
revocation, private tool visibility and the panel in each host before publishing the plugins.
Check the information pages and shared-service memory results on each staged build. Admin integration requires separate verification.

## Billing and delivery configuration

The website and the daily worker follow Intel's explicit `STRIPE_MODE`. Test mode uses
`STRIPE_SECRET_KEY_TEST`, `STRIPE_WEBHOOK_SECRET_TEST`, `PLATFORM_STRIPE_PRICE_STARTUP_TEST`
and `PLATFORM_STRIPE_PRICE_BUSINESS_TEST`. Live mode uses the corresponding names without
`_TEST`. Set both distinct recurring price IDs for the selected mode. A missing or mismatched
API key or incomplete price map disables checkout and daily reconciliation. Never switch
the shared production service into test mode for a rehearsal. Use a disposable database
and Stripe test mode for the upgrade, cancellation and repeated webhook checks.

The Platform also needs `PLATFORM_CONNECTOR_ENCRYPTION_KEY` for stored connection credentials
and `PLATFORM_RESEND_WEBHOOK_SECRET` for signed delivery events. Every TrialAgents sender except the welcome email is `@mail.trialagents.com`, fixed in code, not taken from
`AUTH_FROM_EMAIL`. Before release, `mail.trialagents.com` must be verified in Resend and
`RESEND_API_KEY` allowed to send from it, otherwise every Platform email fails. Check it,
delivery to a designated test inbox and event replay before cutover. Keep key values out
of source control and logs.
