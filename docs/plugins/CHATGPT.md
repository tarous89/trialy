# TrialAgents Platform for ChatGPT

**Final scope · 22 December 2026** · [Shared requirements](README.md) · [Reviewer prompts and expected results](REVIEW.md)

## Directory details

| Field | Value |
|---|---|
| Name | TrialAgents Platform |
| Publisher | Atlas Consulting |
| Category | Education & Research |
| Short description | Build and connect biotech apps |
| Package and MCP key | `trialagents-platform` |
| Skill | `platform` |
| Website | [Platform overview](https://platform.trialagents.com/about) |
| MCP | [https://mcp.trialagents.com/platform/chatgpt](https://mcp.trialagents.com/platform/chatgpt) |
| Package source | [plugins/chatgpt](../../plugins/chatgpt) |

**Package description**

Build biotech research apps in ChatGPT, connect them to a shared database and collaborate with your team across ChatGPT, Claude and the web.

**Long description**

Use TrialAgents Platform to run your biotech research and development work across ChatGPT, Claude and the web. Start with one of 16 apps, customize an existing app or describe a new one. Open Programs in ChatGPT to see what’s on track, which milestones have slipped and what those delays mean for the next decision.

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

Each workspace has a unified database. Connect a new milestone board to the table Programs already uses. When a teammate changes a due date on the web, the board and Programs both read that revised date. No copying or reconciling two lists.

Invite teammates on the web and choose who can view or edit individual apps and tables. Set separate limits for each AI assistant’s access to data and app design. Detailed activity logs show who changed a record, when it changed, which fields changed and whether an assistant acted for a team member.

Configure connectors on the web to link apps to external APIs. ChatGPT can show which services are available. Run external connector operations on the web. Ask ChatGPT to check a quotation against a document, add records or draft an app. Authorized record edits and explicitly requested emails can take effect directly. You review installations, publication and database structure changes. Custom code runs on the web.

Connect your TrialAgents account to use your workspace. Keep patient information and credentials out of the conversation.

## Conversation starters

- Open Pipeline Radar and summarize the competing assets we track.
- Create a milestone board connected to the table Programs already uses.
- Identify the biggest risks in our plan and cite the milestones behind them.

## Implementation

**ChatGPT** uses Streamable HTTP, OAuth, dynamic client registration and scope `mcp:tools`. Verify [authorization](https://intel.trialagents.com/oauth/platform/authorize), [token](https://intel.trialagents.com/oauth/platform/token) and [registration](https://intel.trialagents.com/oauth/register). Keep Interactive capability and one short onboarding skill.

Keep each model-callable operation explicit. The ChatGPT panel should render the requested destination on the first result and maintain a usable inline view if fullscreen is unavailable.

## 19 model tools

Each row is one public operation. Use precise schemas, plain-language titles, an effect statement, minimal outputs and explicit annotations. A table identifier or draft manifest is data for a named operation. Never accept a generic backend command or connector method.

| # | Tool | Intended behavior |
|---|---|---|
| 1 | `open_workspace` | Read accessible workspace summaries and present the requested screen. Return app IDs for the selected workspace. No implicit creation. |
| 2 | `open_app` | Read one allowed app or draft and present its view or exact website link. |
| 3 | `list_templates` | List approved templates and table requirements. |
| 4 | `prepare_template_install` | Save an installation proposal with table choices and access. A user installs it. |
| 5 | `read_guide` | Return the short app-building guide with supported formats and limits. |
| 6 | `read_app` | Read permitted source and manifest for a specified owned version. |
| 7 | `write_app_draft` | Save a new draft version and prepare its review. Never publish. |
| 8 | `describe_schema` | Read allowed tables, columns, compatible links and app bindings. |
| 9 | `query_records` | Retrieve filtered, paginated rows by table or app role. |
| 10 | `create_records` | Add requested records with a retry key. |
| 11 | `update_records` | Update specified fields using expected row versions and a retry key. |
| 12 | `find_duplicates` | Compare normalized values and report groups and truncation. No merge. |
| 13 | `plan_schema_change` | Save a typed change proposal with affected rows, views and apps. No execution. |
| 14 | `search_documents` | Return permitted versioned page snippets. |
| 15 | `verify_document_quote` | Check an exact quotation in a specified version and report the matched page and source. |
| 16 | `read_exchange_thread` | Read a permitted conversation and its replies. |
| 17 | `send_email` | Queue an explicitly requested email to specified recipients through a permitted sender. |
| 18 | `read_logs` | Read scoped activity by app, actor, resource or date. |
| 19 | `list_connectors` | Show available services and their declared effects. No execution. |

**Deliberate ChatGPT trade-off.** Direct archive and restore, app sharing, advanced Exchange actions, scan handling and access changes stay available via the relevant user interface or web handoff. Connector execution stays on the website unless an individually reviewed operation is added later. Never route a model request through the private panel tool to get around this boundary. Use the same rule for invitations and bulk publications. A normal requested email remains available. Do not use it to bypass a protected Exchange action.

Use the shared private panel tool for direct user actions only. The [permission rules](README.md#permission-and-review-rules) and [eight review cases](REVIEW.md) apply to this package.
