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

**Connector description** · 2,000 characters at most

The connector form is shorter than the plugin README. Use this text there. It keeps all 16 apps.

> Use TrialAgents Platform to plan development programs, review evidence and work with colleagues. Start with one of 16 apps or ask Claude to build one.
>
> - **Programs** tracks milestones, dependencies, risks and decisions across development programs.
> - **Runway** shows how changes in spending, staffing or milestone dates affect cash runway.
> - **Fundraise** tracks investor conversations, compares offers and separates signed commitments from targets.
> - **Investor Updates** helps teams prepare board and investor reports, review facts and track responses.
> - **Contracts** tracks obligations, renewal dates and notice periods, with supporting quotes for review.
> - **CRO Selection** compares supplier proposals against weighted criteria and records the award decision.
> - **Data Room** organizes diligence documents, manages recipient access and tracks open questions.
> - **Partnerships** connects licensing discussions to assets, agreements and follow-up activities.
> - **Deal Radar** links licensing, partnership and acquisition events to their sources.
> - **Funding Radar** tracks financing rounds, public offerings and grants for organizations you follow.
> - **Literature Radar** organizes papers, preprints and abstracts by research topic.
> - **Market Radar** records product launches, approvals and pricing developments.
> - **Patent Radar** tracks patent families, filings, grants and expirations.
> - **Pipeline Radar** tracks competing assets and changes in development phase.
> - **Regulatory Radar** organizes guidance and regulatory decisions by topic and source.
> - **Trial Radar** tracks competing clinical trials and links developments to the relevant programs.
>
> Apps share one database. Set app and table permissions and Claude's access on the web. You review installations, publication and database structure changes. Requires a TrialAgents account.

## Conversation starters

- Open Pipeline Radar and show me which competitor milestones are coming up.
- Build a new milestone board using our existing Programs records.
- Review our development plan for dependencies, missing owners and risks.

## Implementation

**Claude** uses HTTP with OAuth metadata discovery, a host-specific audience, one skill and a directory bundle. Include README, approved license, clean icon and public policy links. Follow the [two submissions](README.md#claude-submissions) for the connector and the plugin.

Keep a concise text response with the interactive result. Verify the panel under Claude’s content security policy, including its host-specific domain. Check permission prompts during repeated reads and writes.

## 19 model tools

No tool both reads and writes. Anthropic requires those operations in separate tools and does not accept a description or annotation as a substitute.

| # | Tool | Effect | Scope |
|---|---|---|---|
| 1 | `open_workspace` | Read | Show a chosen destination, including scoped activity in the Activity view and the person's effective rights. |
| 2 | `open_app` | Read | Open a permitted app or draft. |
| 3 | `list_templates` | Read | List approved templates and table requirements. |
| 4 | `read_guide` | Read | Return the short app-building guide. |
| 5 | `read_app` | Read | Return the source and manifest of an owned version. |
| 6 | `write_app_draft` | Write | Save a private draft and prepare its publication review. Never publish. |
| 7 | `describe_schema` | Read | Read allowed tables, columns, links and app bindings. |
| 8 | `query_records` | Read | Retrieve filtered, paginated rows. |
| 9 | `save_records` | Write, destructive | Create, update, archive and restore rows, with expected versions and a retry key. |
| 10 | `find_duplicates` | Read | Report duplicate groups. No merge. |
| 11 | `plan_schema_change` | Write | Save a change proposal. No execution. |
| 12 | `documents` | Read | List, search and read permitted versions, return a scan for reading and verify a quote. |
| 13 | `save_document_text` | Write | Store the text read from a scan, when permitted and explicitly requested. |
| 14 | `exchange` | Read | Read groups, threads and responses. |
| 15 | `send_exchange` | Write, destructive, open world | Create the requested invitation, or send the requested reply or update. Creating an invitation emails nobody. Its email follows through `prepare_review`. |
| 16 | `send_email` | Write, destructive, open world | Queue a requested email and report recipient and status. |
| 17 | `connectors` | Read | List permitted services and their declared effects. Setup takes place on the web. |
| 18 | `read_connector` | Read, open world | Run a permitted operation declared as a read, or fetch its background result. Refuse a write or unknown effect. |
| 19 | `prepare_review` | Write | Save one proposal for a person to approve: template installation, Exchange change or email batch, connector write, app sharing or access change. Never executes, sends or grants anything. |

**Claude trade-off.** Group operations only where their effects agree. `prepare_review` accepts a fixed list of proposal kinds, each with its own schema. All of them store a proposal and nothing else. Return activity and effective rights with `open_workspace` instead of adding tools. Give each tool a clear title. Measure approval prompts in the real client before changing the split.

Use the shared private panel tool for direct user actions only. The [permission rules](README.md#permission-and-review-rules) and [eight review cases](REVIEW.md) apply to this package.
