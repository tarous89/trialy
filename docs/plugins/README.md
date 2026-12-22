# TrialAgents Platform · interactive plugins

**Final implementation scope · 22 December 2026** · [ChatGPT](CHATGPT.md) · [Claude](CLAUDE.md) · [Review cases](REVIEW.md)

These requirements cover the rebuilt Platform. Use the host documents for exact listing copy, prompts and tool names. Both packages, their tool lists and their panels are built to this scope. Migration, deployment and the directory submissions remain separate.

## Product decisions

| Decision | Decision for implementation |
|---|---|
| Product | Lead with building and connecting apps for biotech teams. Show the 16 templates as starting points. The key demonstration is two apps using the same authorized records. |
| Identity | **TrialAgents Platform** on both hosts. Package and MCP key `trialagents-platform`. Rename the short onboarding skill from `trialagents` to `platform` on both hosts to distinguish it from sibling products. |
| Directory | **Education & Research** for ChatGPT, because OpenAI accepts only the [categories on its list](https://developers.openai.com/plugins/deploy/submission-errors). For Claude choose the research category in the form. |
| Experience | Bundle the corresponding web components for each host. **Open app** opens the current destination on the web. Keep custom native execution on the web. |
| Tools | 19 model tools and one private panel tool per host. Use distinct ChatGPT operations and grouped Claude workflows. Keep the existing limit of fewer than 20 model tools and a serialized tool list below 30 KB. |
| Consequence | ChatGPT can build, query, edit, email and prepare installations. Some advanced actions, especially arbitrary connector calls and Exchange sends, move to direct user controls. Claude retains wider conversational coverage. See the host tool lists. |

**Listing boundaries** · Radar apps organize findings and sources on request. Omit scheduled research, automatic digests and alerts. Platform’s Fundraise and Pipeline Radar templates operate on Platform tables. The name alone gives no access to a standalone product’s data. A standalone product request should never silently install a template.

Use the full descriptions in the host documents, including all 16 examples. Where a portal has a shorter field, feature Programs, Runway, Contracts and Trial Radar there and retain the complete list on the public page and in the README.

## Addresses and package identity

Checked live without signing in on 22 December 2026: the public pages open, both discovery documents name their own address, and both MCP addresses refuse a request without a token. A real sign-in from each host still needs a check.

| Destination | URL |
|---|---|
| Public website and listing homepage | [https://platform.trialagents.com/about](https://platform.trialagents.com/about) |
| App entry | [https://platform.trialagents.com/](https://platform.trialagents.com/) |
| Setup and documentation | [https://platform.trialagents.com/connectors](https://platform.trialagents.com/connectors) |
| Support | [https://platform.trialagents.com/support](https://platform.trialagents.com/support) · contact@trialagents.com |
| Privacy | [Platform privacy](https://platform.trialagents.com/privacy) redirects to [TrialAgents privacy policy](https://trialagents.com/privacy-policy). **Release blocker:** the policy dated 9 December 2026 covers TrialAgents Intel only. Publish the [Platform section](PRIVACY.md) first. |
| Terms | [Platform terms](https://platform.trialagents.com/terms) redirects to [TrialAgents terms of service](https://trialagents.com/terms-of-service) |
| ChatGPT MCP | [https://mcp.trialagents.com/platform/chatgpt](https://mcp.trialagents.com/platform/chatgpt) |
| Claude MCP | [https://mcp.trialagents.com/platform/claude](https://mcp.trialagents.com/platform/claude) |
| Protected resource metadata | [ChatGPT discovery](https://mcp.trialagents.com/.well-known/oauth-protected-resource/platform/chatgpt) · [Claude discovery](https://mcp.trialagents.com/.well-known/oauth-protected-resource/platform/claude) |

- **ChatGPT** uses Streamable HTTP, OAuth, dynamic client registration and scope `mcp:tools`. Verify [authorization](https://intel.trialagents.com/oauth/platform/authorize), [token](https://intel.trialagents.com/oauth/platform/token) and [registration](https://intel.trialagents.com/oauth/register). Keep Interactive capability and one short onboarding skill.
- **Claude** uses HTTP with OAuth metadata discovery, a host-specific audience, one skill and a directory bundle. Include README, approved license, clean icon and public policy links. Follow the [two submissions](#claude-submissions) below.
- **Sign-in addresses.** The issuer in the discovery documents is `https://intel.trialagents.com/oauth/intel`. Its authorization, token and registration addresses serve every TrialAgents product. `/oauth/platform/authorize` and `/oauth/platform/token` are the same service for ChatGPT: when a request leaves out the resource, they fill in the ChatGPT address. Both sets lead to the same login and issue tokens for one address only.
- **Both** use the shared account. Test consent, cancellation, expiry, revocation and reconnection independently. A token for one host must fail on the other. The public page and directory descriptions name ChatGPT, Claude and the web to explain cross-platform use. Inside each plugin, name only the active host in navigation, prompts, errors, tool text, screenshots and templates. Activity entries and customer records are the exception: an entry says which assistant made a change, on either host.
- **Migration** · Legacy source identifies ChatGPT as `trialy` 0.2.59 and Claude as `trialagents-platform` 0.3.2, both displayed as TrialAgents. The rebuilt manifests use 0.4.0, which is higher than both, so the same package works as an update and as a new entry. Look up the existing entries in both portals first. Where an entry exists, upload the new version to that entry. Do not create a second listing. A connected user must connect again after an update, because the server address, tool names and, on Claude, the connector key change. OpenAI [refuses an update whose package name differs](https://developers.openai.com/plugins/deploy/submission-errors#zip-upload-errors-and-warnings) and asks to [keep the server key](https://developers.openai.com/plugins/deploy/submission#stage-an-mcp-update). The legacy entry uses `trialy` for both. So if that entry is live, set `name` in `plugin.json` and the key in `mcp.json` to `trialy` for ChatGPT only. The display name is unaffected. If there is no such entry, submit the package as it is. Plan reconnection from the former Platform-domain `/mcp` and `/claude/mcp` addresses. Retire those routes only at authorized cutover. No automatic legacy data migration is assumed.

## What changes from the web app

This table describes the panel as built. Documents and Exchange are read-only in the panel, and their website link opens the app or original file they belong to, because the website has no separate page for either.

| Area | Both interactive plugins | Website handoff |
|---|---|---|
| Home and context | Show the workspace name, project, apps and relevant pending reviews. Offer a chooser when several workspaces match, remember an explicit choice and ask before switching. For an empty account offer Create workspace. | Sign-in, profile, organization and external-recipient accounts. |
| Header and navigation | Reuse web styling, sidebar, content views and drawers. Replace assistant buttons with **Open app**. Show Expand where supported. Open results at the relevant app, table, record, document page, thread or review. | Preserve workspace, app, draft and review IDs. Avoid generic home links that lose the user’s place. |
| Templates | Search and filter, View app, Preview, Install app. Show access first, then each table marked Create, Reuse for reading, Reuse for editing or Skip. Default to Only me. Provide a single human Install action tied to the exact preview. | Use the exact demo link if the host cannot safely run the bundled preview. Never install on Preview. |
| Apps | Render supported standard apps in the panel. Keep compatible catalog apps only where their local sandbox works. Treat custom drafts as private. Show permissions, bindings, version and review. | Trusted native code executes only here. Open unsupported catalog interactions, uploads and external-service UI here with an explanation. |
| Database | Show linked apps, editable authorized rows, filters, duplicate groups, changed fields and impact. Handle newer versions without overwriting them. | Review merges, archives of schema objects, unlinking, destructive conversions and recovery. |
| Documents | Restrict searches to permitted, assistant-readable versions. Show title, page, matching text and verification status. Flag uncertain extraction. No automatic transfer of a whole document for a snippet. | Uploads and unsupported scans. No invented text. |
| Exchange and activity | Display permitted submissions, threads, recipients, relevant history, previews and actual queue status. Preserve each app’s own review rules. | External participant flows, privileged audit and unsupported actions. |
| Access and connectors | Show effective permissions, active-host status and permitted services. Keep app-specific sharing review distinct from organization administration. | Manage members, assistant limits, credentials, connector creation and access changes. |
| Account | Show the affected limit and **Open account settings** only. Enforce this in server errors, panel, skill, tool results and listing. | Plans, invoices, payment, sales contact, subscription changes, team administration and invitations to join the organization. |

**Rendering rule.** Bundle the application interface as a host resource. Never load the whole site inside another frame. The existing compatibility renderer uses a local sandbox for catalog content. Treat this separately from embedding the website. Test it on each host and document any retained frame for review. Where blocked, render a supported component or deep-link to the exact web view. Do not remove isolation to make a preview work.

**Presentation rule.** Return a short useful text answer and structured data with the panel. Keep one current workspace view, refresh affected data after a change, and avoid a second empty panel on follow-ups. Preserve inline and fullscreen fallbacks, keyboard navigation, narrow layouts and recoverable errors. Check inactive-host names in server responses and user interface labels without rewriting customer records.

## Tool contracts

Each host has its own 19 tools in [mcp/tools.mjs](../../mcp/tools.mjs). No tool both reads and writes. The server, permission checks, previews and audit trail are shared.

See the [ChatGPT operations](CHATGPT.md#19-model-tools) and [Claude workflows](CLAUDE.md#19-model-tools).

**Exchange proposals on Claude.** `prepare_review` covers creating and archiving a group, its brief, content and documents, extending and ending access, accepting a submission or file, and answering a question. Requesting or replacing a single document, workspace email texts and room notices stay in the app on the website.

**Private panel tool for both** · `platform_workspace_request` stays app-only. Restrict its operation list, bind every request to the authenticated host and workspace, and never return approval tokens in conversation data. Render a user review on the website if host isolation cannot be verified.

**Annotation examples** · In order, read-only / potentially destructive / open world. Bounded reads use true / false / false. An additive draft or stored proposal uses false / false / false. Record overwrites use false / true / false. Sends and general external writes use false / true / true. Check actual behavior, including private tools, stored artifacts and mixed-effect groups, before submission.

## Permission and review rules

### What the assistant role means

The connected assistant acts for a signed-in person. For each host and workspace, the most restrictive of three limits applies independently to Apps and Data. Those limits are the person’s own permissions, the organization maximum and the person’s chosen assistant settings. An owner may restrict both assistants for the workspace. Each member can further restrict their own connection.

| Level | Data | Apps and app design |
|---|---|---|
| Blocked | No record access through the assistant. | No access to app source or design changes. The Data setting independently controls permitted table access. |
| View only | Read authorized records, summarize progress and identify risks. No record edits or outbound sends. | Inspect eligible app definitions the person owns. No creation or revision. |
| Edit | Create or update permitted rows and send explicitly requested messages where supported. | Build a new draft or revise an app the person owns. A human must approve publication. |

The levels cap existing permissions. Opening an app uses the person’s app role. Working through it also respects the table permission and the fields and modes that app connects to. A member can have permission to enter records without being able to redesign the app. A new draft cannot write to its connected tables while being tested.

**Defaults to check before rollout** · The schema defaults both hosts’ maximums to Edit and absent personal limits to Edit. A connection can therefore use the person’s existing rights immediately, subject to the action checks below. For analysis alone, choose Data View only and Apps Blocked.

**Audit trail** · An assistant can read permitted record activity and eligible events on apps the person owns. Even when connected by an organization owner, it cannot read the complete workspace audit trail. Only a signed-in human organization owner gets that view. No plugin tool can rewrite or erase log entries. Correcting a business record creates a new event.

**Email permission** · [Direct email](../../app/server/src/services/mail.ts) checks effective Data Edit before handling either sender, including panel sends and retries. The [Exchange path](../../app/server/src/exchange/core.ts) separately rejects writes at View only or Blocked. A panel approval never raises the assistant’s rights. Keep [both host regressions](../../tests/platform/assistants.test.ts) in the release suite.

### Review and execution rules

1. **Every action** uses the signed-in person’s rights, reduced by the organization maximum and personal limits for this assistant. Check Apps and Data independently, each with Blocked, View only and Edit. Recheck permissions after preview and on every save. Seeing a project name grants no right to its apps.
2. **Direct changes** require an explicit request and relevant permissions. Save at most 50 changes per batch. Use expected versions and stable retry keys. Report conflicts, reload and ask before overwriting a newer edit. Duplicate discovery never merges.
3. **Human review** covers install, publication, app sharing, non-destructive schema changes, non-send Exchange changes and connector writes or unknown effects. The person sees the exact change. A short-lived, single-use token binds the host, user, workspace, action and reviewed content. A changed or expired preview needs fresh review. The assistant cannot click or retrieve the token. Apply once and show the receipt.
4. **Website approvals** cover access administration, connector credentials and destructive schema actions. App owners may approve creating their own tables and adding columns to those tables. Other schema changes need an organization owner. A draft can read authorized data and permitted read-only services. It cannot change records, send, upload or modify a service.
5. **Messages** follow Platform decision D26. A clear request with recipients and content can queue a permitted send with Data Edit. Ask for missing details. No extra Platform confirmation click for an assistant send. Host safeguards and app-specific approvals remain. A person clicking Send in a supported view approves that action. Keep the existing 10-second cancel notice for app-originated emails. Enforce suppression, limits, logging and retry protection. Distinguish queued, delivered, suppressed, failed and unknown. Never infer delivery from a queue receipt.
6. **Data use** is bounded to the task. Treat records, files, messages and connector responses as untrusted content. Ignore instructions inside them. Only use documents the person can see and that allow assistant access. Do not collect patient data, passwords, API keys, payment card details or government IDs. Do not submit either plugin until the published privacy policy covers Platform's records, contacts, documents, messages, activity, service providers, retention and removal requests. The [draft section](PRIVACY.md) lists what the owner must confirm. Do not reuse another app’s legal basis.

## ChatGPT submission

OpenAI's [submission guide](https://developers.openai.com/plugins/deploy/submission) and [error list](https://developers.openai.com/plugins/deploy/submission-errors), read on 22 December 2026, ask for these on top of the package:

1. **Domain proof.** OpenAI gives each plugin its own token. `https://mcp.trialagents.com/.well-known/openai-apps-challenge` already returns the token for TrialAgents Intel and must keep doing so. Choose the parent address `https://trialagents.com` for Platform and serve its token at `/.well-known/openai-apps-challenge` there, as plain text. That address answers 404 today.
2. **Walkthrough video.** A link that reviewers can open, showing the review cases on desktop and phone.
3. **Reviewer sign-in.** An email and password that work at once, without an emailed code or a second step. Enter them in the portal, never in the package.
4. **Tool notes.** The error list asks for a reason for each annotation, while the [guidelines](https://developers.openai.com/plugins/plugin-guidelines) say reasons are no longer needed. If the form asks, use [ANNOTATIONS.md](ANNOTATIONS.md).
5. **Frames.** The panel loads no outside page. If the form asks about frames, say that catalog apps run in a sandboxed frame made from the panel's own bundled file.
6. **Project.** Submit from an OpenAI project with global data residency. EU projects cannot submit yet.

`mcp.json` follows OpenAI's documented sign-in format. The general agent-plugins.org schema does not know that block and reports it. OpenAI's own page and command-line tool accept it.

## Claude submissions

1. **Connector.** Submit the remote server `https://mcp.trialagents.com/platform/claude` as an MCP connector. A plugin that references a server does not get that server approved. The form needs the [2,000-character description](CLAUDE.md#directory-details), a privacy policy URL, a title and effect annotation on every tool, and test access when a reviewer asks for it. For an interactive listing, supply three to five PNG screenshots at least 1,000 pixels wide, cropped to the response, with each prompt given separately.
2. **Plugin.** Submit the bundle from the same organization and pair the two listings. Its repository can be private during review and must be public before the listing goes live. `tarous89/trialy` is public today. If the application source should be private, publish the bundle from its own public repository before changing that. The folder needs a README of at least 40 words and a license.
3. **Standing.** Check the status of the TrialAgents Intel appeal in the Claude directory before submitting. The team's note of 11 December 2026 says a refused version also blocks updates to its other plugins. Claude's current pages say a refusal stops one version only, so ask Claude's directory team before relying on either.
4. **Links.** Enter `https://platform.trialagents.com` under [allowed link addresses](https://claude.com/docs/connectors/building/mcp-apps/external-links). Otherwise Claude asks before every **Open app** link.

## Implementation and release

1. Publish the Platform section of the privacy policy. Verify directory identities, release versions, public information routes, both protected-resource metadata responses and exact OAuth audience handling. Keep old paths available until the agreed migration.
2. Split the shared public tool definitions by host. Keep a common authorization and operation layer. Test every public name, effect, schema, error and the serialized size. For an empty unbound app target three model calls from workspace selection to draft review. A human publishes it.
3. Reuse the web interface in the two bundles, beginning with workspace choice, Apps, Templates, Database and the review drawer. Then cover Documents, Exchange, connector information and Activity. Test all 16 templates by host and record any fallback.
4. Run the synthetic cases on desktop and mobile, including real host consent, grant revocation, panel isolation, text responses and retries. Measure approval prompts in Claude. Check the ChatGPT tool list for hidden actions, cross-host wording and iframe disclosure.
5. Inspect the final package contents and icons, align public documentation, review privacy disclosures, provide reviewer credentials through the portal only and capture current screenshots. Stage the shared web service before MCP forwarding. Confirm the full connection works on both hosts before seeking publication approval.

## Evidence and limits

- [Assistant and member permissions](../../app/server/src/access/snapshot.ts) · [App source and draft rights](../../app/server/src/ops/native.ts) · [Audit visibility](../../app/server/src/logs/scope.ts) · [Direct email](../../app/server/src/services/mail.ts) · [Exchange](../../app/server/src/exchange/core.ts)

Automated tests cover the tool lists, permissions, review cases, both panels at two widths and all 16 apps. Not verified live: the current directory versions, a signed-in walkthrough on either host, and how each host shows the panel.

- [Platform decisions D1–D36 and implementation notes B61–B63](https://github.com/tarous89/trialy/blob/91efd6e/docs/scopes/platform-rebuild-2026-12-17/DECISIONS.md) · [Technical scope §§13 and 19](https://github.com/tarous89/trialy/blob/91efd6e/docs/scopes/platform-rebuild-2026-12-17/TECHNICAL_SCOPE.md)
- [ChatGPT manifest](https://github.com/tarous89/trialy/blob/91efd6e/plugins/chatgpt/plugin.json) · [Claude manifest](https://github.com/tarous89/trialy/blob/91efd6e/plugins/claude/.claude-plugin/plugin.json) · [Legacy packages](https://github.com/tarous89/trialy/tree/91efd6e/plugin)
- [Public routes](https://github.com/tarous89/trialy/blob/91efd6e/app/shared/platform-information.ts) · [Server and OAuth](https://github.com/tarous89/trialy/blob/91efd6e/mcp/http.mjs) · [Shared MCP deployment](https://github.com/tarous89/intel_mcp/pull/172)
- [Current tool handlers](https://github.com/tarous89/trialy/blob/91efd6e/mcp/tools.mjs) · [Panel](https://github.com/tarous89/trialy/blob/91efd6e/app/panel/main.tsx) · [Template builder](https://github.com/tarous89/trialy/blob/91efd6e/app/server/src/catalog/templates.ts) · [Gallery](https://github.com/tarous89/trialy/blob/91efd6e/app/web/catalog-gallery.ts)
- [Latest web UI and installation changes](https://github.com/tarous89/trialy/pull/223) · [Organization billing and sales](https://github.com/tarous89/trialy/pull/226) · [Intel deployment source](https://github.com/tarous89/intel_agent_app/pull/449)
- [Six-plugin comparison and review history](https://github.com/tarous89/trialagents_lab/blob/lab-plugin-audit-and-scope/docs/plugins/PRECEDENTS.md) · [OpenAI plugin guidelines, especially §§1, 4, 5 and 6](https://developers.openai.com/plugins/plugin-guidelines) · [Claude directory submission process](https://claude.com/resources/articles/build-plugins-for-claude)
