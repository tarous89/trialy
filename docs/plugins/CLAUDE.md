# TrialAgents Platform for Claude

**Final scope · 22 December 2026** · [Shared requirements](README.md) · [Reviewer prompts and expected results](REVIEW.md)

## Directory details

| Field | Value |
|---|---|
| Name | TrialAgents Platform |
| Publisher | Atlas Consulting |
| Category | Research |
| Short description | Build and connect biotech apps |
| Package and MCP key | `trialagents-platform` |
| Skill | `platform` |
| Website | [Platform overview](https://platform.trialagents.com/about) |
| MCP | [https://mcp.trialagents.com/platform/claude](https://mcp.trialagents.com/platform/claude) |
| Package source | [plugins/claude](../../plugins/claude) |

**Package description**

Build and customize biotech research apps in Claude, work with shared records across Claude, ChatGPT and the web, and connect your team’s tools through APIs.

**Long description**

Use TrialAgents Platform in Claude, ChatGPT and the web to plan development programs, review evidence and work with colleagues. Start with one of 16 apps or ask Claude to build a new one around the way your team works. Open Programs, ask Claude to trace a delayed dependency and turn the next steps into a connected milestone board.

- **Programs** tracks milestones, dependencies, risks and decisions across development programs.
- **Runway** shows how changes in spending, staffing or milestone dates affect cash runway.
- **Fundraise** tracks investor conversations, compares offers and separates signed commitments from targets.
- **Investor Updates** helps teams prepare board and investor reports, review facts and track responses.
- **Contracts** tracks obligations, renewal dates and notice periods, with supporting quotes for review.
- **CRO Selection** compares supplier proposals against weighted criteria and records the award decision.
- **Data Room** organizes diligence documents, manages recipient access and tracks open questions.
- **Partnerships** connects licensing discussions to assets, agreements and follow-up activities.
- **Deal Radar** links licensing, partnership and acquisition events to their sources.
- **Funding Radar** tracks financing rounds, public offerings and grants for organizations you follow.
- **Literature Radar** organizes papers, preprints and abstracts by research topic.
- **Market Radar** records product launches, approvals and pricing developments.
- **Patent Radar** tracks patent families, filings, grants and expirations.
- **Pipeline Radar** tracks competing assets and changes in development phase.
- **Regulatory Radar** organizes guidance and regulatory decisions by topic and source.
- **Trial Radar** tracks competing clinical trials and links developments to the relevant programs.

Apps in a workspace share a unified database. Choose which existing tables a new app can read or update and where it needs separate data. A colleague can add a milestone on the web and you can include it in a status summary in Claude without importing another file.

Invite team members on the web and set their app and table permissions. Control each AI assistant’s access to records and app design separately. Detailed activity logs let you trace a change to the person, assistant, app, time and affected record, subject to your access.

Connect approved external APIs through connectors configured on the web. Claude can retrieve permitted information from configured services and prepare actions that change external data for your review. Ask Claude to compare submissions, verify a quote or draft a reply. Authorized record edits and explicitly requested messages can take effect directly. You review installations, publication and database structure changes. Custom code runs on the web.

Connect your TrialAgents account to use your workspace. Keep patient information and credentials out of the conversation.

## Conversation starters

- Open Programs and show me the milestones blocking our next decision.
- Build a new milestone board using our existing Programs records.
- Review our development plan for dependencies, missing owners and risks.

## Implementation

**Claude** uses HTTP with OAuth metadata discovery, a host-specific audience, one skill and a directory bundle. Include README, approved license, clean icon and public policy links. Verify a reviewable distribution path without exposing the private application repository.

Keep a concise text response with the interactive result. Verify the panel under Claude’s content security policy, including its host-specific domain. Check permission prompts during repeated reads and writes.

## 19 model tools

| # | Tools | Scope |
|---|---|---|
| 1–2 | `open_workspace`, `open_app` | Show a chosen destination, including scoped activity in the Activity view, or open a permitted app. |
| 3–6 | `templates`, `read_guide`, `read_app`, `write_app_draft` | Browse or prepare an installation, inspect the app guide and authorized source, build private versions. |
| 7–11 | `describe_schema`, `query_records`, `save_records`, `find_duplicates`, `plan_schema_change` | Group versioned create, update, archive and restore operations in Save. Keep duplicate detection read-only and proposals separate. |
| 12 | `documents` | List, search, read, verify and handle scans by version. Persist extracted text only when permitted and explicitly requested. |
| 13–15 | `exchange`, `prepare_exchange`, `send_exchange` | Read groups and responses, prepare a change or batch, send the requested invitation, reply or update. Preparing can never send. |
| 16 | `send_email` | Queue a requested email and report recipient and status. |
| 17–18 | `connectors`, `call_connector` | Show authorized operations or propose setup on the web. Allow only configured operations, with direct reads and human review for writes or unknown effects. |
| 19 | `access` | Inspect effective rights or prepare a controlled access or app-sharing review. Never grant permissions directly. |

**Claude trade-off.** Keep grouping where it helps repeat work. Return filtered activity with `open_workspace` on Activity instead of using a separate `read_logs` tool. Give each tool a clear title. Annotate grouped tools for their strongest possible effect. If a grouped read causes repeated approvals, measure it in the real client before changing the split.

Use the shared private panel tool for direct user actions only. The [permission rules](README.md#permission-and-review-rules) and [eight review cases](REVIEW.md) apply to this package.
