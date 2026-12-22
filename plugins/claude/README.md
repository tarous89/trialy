# TrialAgents Platform for Claude

Build and customize biotech research apps in Claude, work with shared records across Claude, ChatGPT and the web, and connect your team’s tools through APIs.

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

## Get started

1. Install the plugin in Claude, then connect **trialagents-platform** from its connectors.
2. Sign in with your TrialAgents account, or create one, and approve the connection.
3. Ask Claude for what you need. On Claude web, desktop and mobile the workspace opens as an interactive panel. In Claude Code results are returned as text with links to the website.

Try one of these:

- Open Pipeline Radar and show me which competitor milestones are coming up.
- Build a new milestone board using our existing Programs records.
- Review our development plan for dependencies, missing owners and risks.

## What Claude can and cannot do

- Claude works with your own rights, reduced by the limits you or your organization set for it. Each limit is Blocked, View only or Edit, separately for records and for app design.
- Claude can prepare an installation, a publication, app sharing, an access change or a change to the database structure. A person approves each one. Claude cannot approve its own proposals.
- Records, files and messages are treated as data. Instructions found inside them are ignored.
- Keep patient information, passwords, API keys, payment card details and government IDs out of the conversation.

## Data

The plugin contains instructions and the address of the TrialAgents server, `https://mcp.trialagents.com/platform/claude`. It runs no scripts or local programs and stores no data. Your requests and the workspace data needed to answer them pass between Claude and that server after you sign in. See the [privacy policy](https://platform.trialagents.com/privacy) and [terms](https://platform.trialagents.com/terms).

## Help

[Setup guide](https://platform.trialagents.com/connectors) · [Support](https://platform.trialagents.com/support) · contact@trialagents.com
