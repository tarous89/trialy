# Platform rebuild scope — 17 December 2026

Status: **draft for owner review. Nothing in this folder has been built.** The running service and the rest of this repository are unchanged.

The owner asked for the Platform to be rebuilt from scratch, hosted inside the Intel web service like the other TrialAgents apps, with the interface kept as it is, automations removed, and four functions: host every assistant-generated app in one workspace; link all apps to one database; enforce access control and audit with minimal delay; keep the database schema clear and mergeable. Priorities: performance, then flexibility in hosting code, then access control and audit.

## Read in this order

| Document | For whom | Content |
|---|---|---|
| [SCOPE.md](SCOPE.md) | Owner | What is built, what stays, what goes, risks, and 14 open questions each with a recommendation |
| [TECHNICAL_SCOPE.md](TECHNICAL_SCOPE.md) | The builder (person or agent, possibly with no other context) | Architecture, data model, request protocol, access, audit, schema tools, app hosting, approvals, interface compatibility, connectors, email, exchange, assistants, budgets, phases with exit tests, items to verify |
| [Appendix A](appendix-a-ui-operations.md) | Builder | Every server operation and endpoint the interface uses today; what is automation-only; the app frame protocol |
| [Appendix B](appendix-b-exchange.md) | Builder | External exchange, sharing, email and documents as implemented |
| [Appendix C](appendix-c-apps-connectors-access.md) | Builder | Today's app format, the catalog, connectors, the access model and logs |
| [Appendix D](appendix-d-intel-hosting.md) | Builder | How an app is hosted in the Intel web service |

## What the owner is asked to do

1. Read SCOPE.md. Sections 4.1 (changes a user will notice) and 15 (open questions) need decisions.
2. Answer at least questions 2, 9 and 12 before phase 2 starts; phase 1 (the data core) does not depend on any open question.
3. Say who builds it. The technical scope is written so that a different agent can start from it.

## How the appendices were made

By reading source code on 17 December 2026: this repository at commit `5a767e9` on `main`, and `intel_agent_app`, `intel_mcp`, `trialagents_outsource`, `trialagents_feasibility` at the commits named in Appendix D. No build, test or server was run for them. Each appendix ends with what it did not verify, and the technical scope repeats the open items in its section 24. File and line references will drift as those repositories change.

## Files the build adds to this folder

`DECISIONS.md` (deviations and answered questions), `MEASUREMENTS.md` (results against the budgets), `UI_CHANGES.md` (every edit to the reused interface source).
