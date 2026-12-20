# Platform rebuild scope — 17 December 2026

Status on 20 December 2026 — **Phase 7 implemented on the rebuild branch.** The Database page and both assistant integrations use the schema planner. See [the schema tool guide](SCHEMA_TOOLS.md) and [measurements](MEASUREMENTS.md) for the tests and open checks. Production validation, owner cutover and plugin publication are still pending.

Build the Phase 2 website with `node scripts/build-platform-web.mjs` and the server with `node scripts/build-server.mjs`. The website is served from `dist/platform-web/platform.html` under the Intel host. The original Vite build still targets the existing service. For local checks use a disposable PostgreSQL 16 database with pg_trgm, owned by a non-superuser login with CREATEROLE. Set PLATFORM_TEST_DATABASE_URL to that test database. Run `node --import tsx --test tests/platform/*.test.ts` and, with the website built and Playwright Chromium installed, `node --import tsx --test tests/platform/web/*.test.ts`. Set PLATFORM_SCREENSHOTS to an output directory for captures. No provider credentials are needed.

The owner asked for the Platform to be rebuilt from scratch, hosted inside the Intel web service like the other TrialAgents apps, with the interface kept as it is, automations removed, and four functions: host every assistant-generated app in one workspace; link all apps to one database; enforce access control and audit with minimal delay; keep the database schema clear and mergeable. Priorities: performance, then flexibility in hosting code, then access control and audit.

## Read in this order

| Document | For whom | Content |
|---|---|---|
| [SCOPE.md](SCOPE.md) | Owner | What is built, what stays, what goes, risks, and the 14 questions with the owner's answers |
| [DECISIONS.md](DECISIONS.md) | Owner and builder | The owner's answers D1 to D34; the builder adds deviations and resolved checks here |
| [TECHNICAL_SCOPE.md](TECHNICAL_SCOPE.md) | The builder (person or agent, possibly with no other context) | Architecture, data model, request protocol, access, audit, schema tools, app hosting, approvals, interface compatibility, connectors, email, exchange, assistants, budgets, phases with exit tests, items to verify |
| [Appendix A](appendix-a-ui-operations.md) | Builder | Every server operation and endpoint the interface uses today; what is automation-only; the app frame protocol |
| [Appendix B](appendix-b-exchange.md) | Builder | External exchange, sharing, email and documents as implemented |
| [Appendix C](appendix-c-apps-connectors-access.md) | Builder | Today's app format, the catalog, connectors, the access model and logs |
| [Appendix D](appendix-d-intel-hosting.md) | Builder | How an app is hosted in the Intel web service |

## What is still needed from the owner

1. D35 allows trusted native code on the website. Chromium prerender and WebRTC remain known risks. Native execution in assistant hosts is disabled pending actual host tests.
2. Confirm project visibility. The current build follows B44 and B45. Project names are visible to workspace members and access is set on apps. The old project creation switch had no storage behind it in this model.

An external review of 18 December 2026 and the owner's answers to it (D18 to D25) are worked into both scopes; TECHNICAL_SCOPE.md section 27 is the index. Two decisions of the same day followed: an assistant's send is trusted and sending is limited by plan only (D26), and the four plans with their prices and limits (D27 to D31). A second external review of the merged scope is worked in as well (TECHNICAL_SCOPE.md section 28), with the owner's answers to it (D32 to D34).

## How the appendices were made

By reading source code on 17 December 2026: this repository at commit `5a767e9` on `main`, and `intel_agent_app`, `intel_mcp`, `trialagents_outsource`, `trialagents_feasibility` at the commits named in Appendix D. No build, test or server was run for them. Each appendix ends with what it did not verify, and the technical scope repeats the open items in its section 24. File and line references will drift as those repositories change.

## Files the build adds to this folder

Entries in `DECISIONS.md`, and:

`MEASUREMENTS.md` (results against the budgets), `UI_CHANGES.md` (every edit to the reused interface source).

Already present: `evidence/single-flight.mjs`, the measurement of 18 December 2026 behind TECHNICAL_SCOPE.md sections 7.1 and 9.5 (one database round trip per request, and a database role per workspace), and `evidence/log-and-deadline.mjs`, the measurement behind the request form of section 7.1 (which forms leave record values in the database log, and the deadline for a whole request). Phase 0 turns both into permanent tests.
