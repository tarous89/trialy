# Appendix A — Backend operations used by the interface: inventory of the current implementation

Source: this repository (`tarous89/trialy`), branch `main`, commit `5a767e9`. Read-only fact-finding; nothing in the repository was changed.

Conventions used in this file:

- Paths are relative to the repository root unless shortened to `web/…`, `shared/…`, `embed/…` (all under `src/`).
- Line numbers are real file line numbers. Source lines are very long, so many unrelated things share one line number.
- "Operation" means a name passed to the UI's `call(name, args)` function (or to a thin wrapper around it: `invoke(...)`, `callResult(...)`, `bridge.callServerTool({name})`, a ternary, an array or a variable).
- Every workspace operation also takes `workspaceId`; it is omitted from the input column.
- Classification: **CORE** = needed by the kept product; **EXCHANGE** = external exchange (rooms, updates, recipient pages, collection links); **AUTOMATION-ONLY** = exists only for automations, research runners, recipes, monitors, app actions, the code lab and app functions.
- "unverified" = the shape was not confirmed from the server code in the time available.
- Legacy names in the code: `tool` / `tracker` / `component` = app; `node` = project; `type` = table; `foundation` = code lab; `Trialy` = old product name.

## 1. Transport

The same React components run in two hosts. Each host injects its own `call(name, args, options)`; the components do not know which one they have.

**Website (browser session)**

1. `api(path, method, body, options)` at `src/web/main.tsx:88` is the only fetch helper: `fetch(path, {credentials:'same-origin', headers:{'Content-Type':'application/json','X-CSRF-Token':csrf, ...options.headers}, body: JSON})`. It accepts `options.signal` (abort) and `options.background`.
2. `call` is `foundationClient(api)` (`src/web/main.tsx:95`). `src/web/foundation-client.ts:9-132` is a table of 178 operation names, each mapped to `[path, method?, body?]`; line 133 throws `Unknown foundation action` for a name not in the table. So on the website every operation is a plain REST request. Path bases: `/api/workspaces/:w/organization` (most), `/foundation` (code lab), `/connectors`, `/app-services`, `/app-services/automations`, `/access-grid`, `/apps/:appId`, `/waiting-reviews`, plus account-level `/api/account/*` and `/api/app-templates/*`.
3. Auth is a server session cookie. Middleware `human` (`src/server/auth.ts:105`) answers 401 `unauthenticated` without a session; for every method other than GET/HEAD/OPTIONS it requires header `x-csrf-token` to equal the session's token, else 403 `csrf` ("Refresh and retry"). The token is delivered in the `GET /api/me` response (`{user, csrf, workspaces}`, `src/web/main.tsx:136`).
4. Error shape (`src/server/app.ts:154`): JSON `{error: <code>, message, details?}`. Validation errors are 400 `invalid_input`; unique-key conflicts 409 `conflict`; oversized bodies 413; anything else 500 `unavailable`. `api()` throws `Error(message)` carrying `{status, code}`. All `/api` responses are `Cache-Control: no-store`; JSON body limit 36 MB; each response carries `X-Request-ID`.
5. Start-up reads: `public/start.js` starts `GET /api/me` and `GET /api/account/home` before the script bundle loads; `src/shared/early-reads.ts` hands each result to the app once (15 s maximum age); `src/web/account-reads.ts` merges identical concurrent reads.

**Widget (ChatGPT / Claude plugin)**

6. `src/embed/main.tsx:63` creates the MCP Apps bridge (`@modelcontextprotocol/ext-apps`), connected at line 242. `call(name, args, options)` (line 103) is `bridge.callServerTool({name, arguments})` followed by `unwrap` (line 97): on `result.isError` it throws with `structuredContent.error {status, code, details}`; otherwise it returns `structuredContent.result`. `callResult` (line 102) returns the whole tool result when `_meta` is needed.
7. `viewTool` (line 100) renames `confirm_workspace_change` to `approve_workspace_change` (a tool only the widget can call, so a person's click and an assistant call stay distinguishable). Direct bridge calls with no website equivalent: `read_widget_part` (106), `read_app_template_media` (116), `read_app_template_cards` (122), `read_connected_account` (151), `download_original` (256).
8. Server side: tools are served at `/mcp` (ChatGPT) and `/claude/mcp` (`src/server/local-oauth.ts:9`) with an OAuth bearer token; no CSRF. Wrapper `safe()` (`src/server/mcp.ts:72`) returns `{content:[text], structuredContent:{result}}` or `{isError:true, structuredContent:{error:{status, code, details}}}`; an unauthenticated call returns `_meta['mcp/www_authenticate']`. Tools marked "app-only" (`_meta.ui.visibility:['app']`) can be called by the widget but are hidden from the assistant.
9. Other bridge traffic: `bridge.ontoolresult` (241) routes the assistant's tool result to a screen; `updateModelContext` (197) tells the assistant what is on screen; `sendMessage` (178, 262) posts a follow-up prompt; `openLink`, `downloadFile`, `requestDisplayMode`.

**Common behaviour (both hosts)**

10. Busy indicator: `withWorkspaceActivity` (`src/shared/WorkspaceActivity.tsx:6`) counts foreground requests and shows the top progress bar after 150 ms. `workspaceRequestOptions` (`src/shared/workspace-request.ts:7-9`) forces background (no bar) for `check_component_access`, `check_account_home`, `read_home_snapshots` and `list_archived_items` with `summaryOnly`.
11. Revalidation: `useAccessRecheck` (`src/shared/useAccessRecheck.ts:4`) re-reads on window focus, on tab becoming visible, and every 30 s while visible, through `coordinatedRecheck` (`src/shared/coordinated-recheck.ts`: merges bursts, at least 1 s apart, never overlapping, abortable). Users: `GET /api/me` (`web/main.tsx:133`), `check_component_access` (`shared/FrontendCodeRuntime.tsx:136`, `shared/ComponentEditor.tsx:36`), `check_account_home` revision (`shared/useHomeData.ts:41`). There is no websocket or server push. The only other poll is `ChatGPTConnector.tsx` every 3 s while a runner is `connected_unverified` (automation content).
12. Prepare then confirm: almost every write is two calls. `prepare_*` returns a stored preview `{id, digest, …}` and saves nothing; the confirm call sends `{previewId | reviewId, digest (64 hex), confirmed:true}`. Pending previews have no expiry on the server.
13. Pending changes: `PendingChangesProvider` (`src/shared/PendingChanges.tsx`) reads `list_waiting_reviews` and `list_pending_app_changes` at mount, on the window event `trialy:pending-changes`, and on return to the tab. `withReviewRefresh` fires that event after `confirm_app_service_review`, `approve_waiting_review`, `decline_waiting_review`.
14. Direct saves and receipts: `save_app_records` (app grid edits, create, duplicate, delete) is the one write without a preview; it is idempotent by a client `requestKey` and returns `{status:'saved', requestKey, rows, invalidated, undoId, savedAt}`; the frame shows optimistic cell state between `trialy.save-start` and the receipt, and `undo_app_change` reverses it.
15. Client caches: `src/shared/app-code.ts` (app code by 32-hex digest, 8 kept in memory; website `GET /api/workspaces/:w/apps/:appId/code/:digest`, widget `read_app_code`); `src/shared/tracker-cache.ts` (page snapshots, 120 s, memory only); `src/shared/last-known.ts` (localStorage `trialy-last-known:v1`, names and kinds only, 7 days); `src/shared/frontend-reads.ts` (merges identical navigation reads); `src/shared/frontend-retry.ts` (retries `runtime_busy` up to twice, 250/750 ms plus jitter, navigation reads only).

**Public pages (no session; token in the URL fragment, kept in sessionStorage)**

16. Shared app link: `POST /public-app/call` body `{name, args}`, header `X-TrialAgents-Share`, `credentials:'omit'` (`src/web/PublicApp.tsx:16`). Server allow-list (`src/server/app-services.ts:25-41`): `open`, `run_component_frontend`, `check_component_access`, `read_project_component`, `list_tool_tables`, `tool_reference_options`, `prepare_workspace_change` (only `apply_component_records`, edit mode), `confirm_workspace_change`, `discard_workspace_preview`.
17. Recipient pages: `fetch('/external-exchange' + path)` with `X-Trialy-Exchange` and, after e-mail verification, `X-Trialy-Exchange-Session` (`src/web/RecipientExchange.tsx:25-26`, `src/web/RecipientRoom.tsx:29`); collection/data links: `/external-data?page=` with `X-Trialy-Link` (`src/web/PublicExchange.tsx:7`); workspace invitation: `/api/invitation` with `X-Trialy-Invitation` (`src/web/Invitations.tsx:19`).

Feature flag: `GET /api/config` returns `{frameUrl, simpleApps, brand, demo}`. With `simpleApps` off or `?legacy=1` the website shows older tabs (records, documents, activity, legacy automations) that use the direct REST endpoints in section 3.

## 2. Operations

167 distinct operation names are referenced by the UI (127 through a literal `call('…')`, about 40 more through wrappers, ternaries, arrays or a variable). One row each.

| operation | UI area | read / write | purpose | main input fields (besides `workspaceId`) | main response fields | website route (src/web/foundation-client.ts) | MCP tool (src/server/…) | UI call sites (under src/) | class | notes |
|---|---|---|---|---|---|---|---|---|---|---|
| `approve_waiting_review` | Assistant/widget plumbing | write | Approve one assistant-prepared review (sources automation, workspace, code, run) from the review page/footer | source, reviewId, digest, confirmed:true | delegates by source: workspace change receipt / code-lab save / run commit (unverified) | POST /api/workspaces/:w/waiting-reviews/:source/:reviewId/approve | tool @waiting-reviews.ts:32 | shared/PendingChanges.tsx:35; shared/WaitingReviewPage.tsx:22 | **CORE** | Sources `automation`, `code`, `run` disappear with automations and the code lab; only `workspace` remains |
| `approve_workspace_change` | App frame/runtime | write | Person's Save / Publish / Approve click on a pending app or workspace preview (view-only variant of confirm_workspace_change; the widget rewrites confirm_ to approve_) | previewId, digest(64), confirmed:true, installation? | save receipt from `WorkspaceFoundation.confirm` (component/receipt; exact keys unverified); UI reads `automationStatus`, `appId`, `component` | POST /api/workspaces/:w/organization/previews/:previewId/confirm | app-only tool @workspace-foundation.ts:164 | embed/main.tsx:100; shared/PendingChanges.tsx:82 | **CORE** | `installation.automations` choice is automation content |
| `archive_app_automation` | Automations | write | Archive one automation definition | kind, automationId, expectedVersion | unverified | POST /api/workspaces/:w/app-services/automations/definitions/:kind/:automationId/archive | none | shared/AutomationsPage.tsx:85 | **AUTOMATION-ONLY** |  |
| `call_connector` | Connectors | write | Run a connector operation as a test from the Data tab (may return a review for requests with effects) | connectionId, operation, appId, appVersion, values, recordIds (as sent by UI) | {id, status, result, replayed} or review {status, reviewId, digest, reviewUrl} | POST /api/workspaces/:w/connectors/call | none | shared/ConnectorsPanel.tsx:51 | **CORE** | Website only (no MCP tool of this name; assistant uses prepare_connector_call) |
| `cancel_app_automation_setup` | Automations | write | Cancel a pending recipe setup | setupId, revision | {id, status} | POST /api/workspaces/:w/app-services/automations/setups/:setupId/cancel | tool @automations.ts:66 | shared/AppAutomationFeatures.tsx:30 | **AUTOMATION-ONLY** |  |
| `cancel_code_run` | Automations | write | Stop a queued/running code-lab or app-function run | runId | {id, status, note} | POST /api/workspaces/:w/foundation/runs/:runId/cancel | tool @foundation-mcp.ts:17 | shared/ComponentEditor.tsx:61; shared/FoundationPanel.tsx:40 | **AUTOMATION-ONLY** | Code lab + ComponentEditor function runs |
| `check_account_home` | Apps home | read | Cheap revision check for Apps home (30 s / on return); changed revision triggers a reload | (none) | {revision} | GET /api/account/home/revision | app-only tool @workspace-foundation.ts:144 | shared/HomePanel.tsx:44; shared/workspace-request.ts:8 | **CORE** | Always background |
| `check_component_access` | App frame/runtime | read | Revalidate access/version of the open app without running code (30 s / on return) | componentId, viewId? | {id, version, accessVersion, accessStamp} | GET /api/workspaces/:w/organization/components/:componentId/access[?…] | app-only tool @workspace-foundation.ts:155 | shared/ComponentEditor.tsx:36; shared/FrontendCodeRuntime.tsx:136; shared/workspace-request.ts:8 | **CORE** | Always background; also allowed on /public-app/call |
| `check_import` | Database | read | Validate CSV rows against a table before preparing a bulk import | typeId, headers[], rows[][] | {typeId, tableName, columns, headerIssues, rows, summary} | — | tool @mcp.ts:112 | embed/main.tsx:283 | **CORE** | Widget name; website posts the same to REST `/import-check` |
| `choose_integration_source` | App frame/runtime | write | Integration dialog Save: keep own entries or read another app's table | appId, expectedVersion, role, source(own\|appId), confirmed:true | {...saved component receipt, role, source} | POST /api/workspaces/:w/integrations/choose | app-only tool @apps.ts:124 | shared/IntegrationDialog.tsx:27 | **CORE** |  |
| `commit_change` | Database | write | Commit a prepared data change (record/table/document/policy) by previewId + digest | previewId, digest(64), confirmed:true, review? (MCP only) | persisted result + audit receipt (unverified keys) | POST /api/previews/:previewId/commit | tool @mcp.ts:114 | embed/main.tsx:287; shared/ArchivedItems.tsx:49; shared/DatabaseCreateRow.tsx:9; shared/DatabasePanel.tsx:49; shared/DocumentUploadDialog.tsx:22; shared/FoundationPanel.tsx:42; shared/FrontendCodeRuntime.tsx:254 | **CORE** | No workspaceId in the web route (`/api/previews/:id/commit`) |
| `confirm_app_service_review` | Access | write | Confirm an app-services review: sharing (email invite / public link) on the website; automation setup, recipe, monitoring, action, control everywhere | reviewId, digest, confirmed:true (+ kind, review string in the widget) | sharing: {url?, email?, kind}; automations: {..., screen:"automations", displayIntent} | POST /api/workspaces/:w/app-services/reviews/:reviewId/confirm | app-only tool @automations.ts:99 | embed/Connectors.tsx:7; embed/main.tsx:269; shared/AppAutomationFeatures.tsx:8,17; shared/AppMonitoringPanel.tsx:8; shared/AppServicesPanel.tsx:24; shared/AutomationSettings.tsx:15,25; shared/AutomationsPage.tsx:85,147; shared/ChatGPTConnector.tsx:21; shared/PendingChanges.tsx:35 | **CORE** | Shared endpoint. Keep the `sharing` kind; kinds automation_setup / automation_recipe / automation_control / monitoring / action are automation. The MCP tool accepts only the automation kinds |
| `confirm_code_changes` | Automations | write | Save the proposed record changes of a code-lab run | runId, digest, confirmed:true | unverified | POST /api/workspaces/:w/foundation/runs/:runId/commit | tool @foundation-mcp.ts:18 | shared/FoundationPanel.tsx:41 | **AUTOMATION-ONLY** | Code lab |
| `confirm_connector_review` | Connectors | write | Confirm a connector config save or an external request review | reviewId, digest, confirmed:true | unverified | POST /api/workspaces/:w/connectors/reviews/:reviewId/confirm | none | shared/ConnectorsPanel.tsx:15 | **CORE** | Website only (widget opens `reviewUrl` on the website) |
| `confirm_data_access` | Templates & install | write | Install popup Add/Install: install a catalog template with chosen table connections, team access, project | install{templateId, version, digest?, name?, requestKey?, createNew?}, connections, access[], automations?, stepDigest, projectId?, teamDefault?, confirmed:true | installation receipt ({appId, component, automationStatus?, embedded?} as read by UI; unverified) | POST /api/workspaces/:w/data-access/confirm | app-only tool @apps.ts:122 | embed/main.tsx:186; shared/DataAccessStep.tsx:119 | **CORE** | `automations` (recipe choices) field is automation content |
| `confirm_execution_control` | Automations | write | Save a reviewed execution grant or code schedule | previewId, digest, confirmed:true | unverified | POST /api/workspaces/:w/foundation/approvals/:previewId/confirm | tool @foundation-mcp.ts:12 | shared/FoundationPanel.tsx:48,49 | **AUTOMATION-ONLY** | Code lab |
| `confirm_function` | Automations | write | Save a reviewed function | previewId, digest, confirmed:true | unverified | POST /api/workspaces/:w/foundation/functions/:previewId/save | tool @foundation-mcp.ts:21 | shared/FoundationPanel.tsx:39 | **AUTOMATION-ONLY** | Code lab |
| `confirm_workspace_change` | App frame/runtime | write | Commit a workspace preview (app save, layout, project ops, sharing ops, exchange ops, record edits from an app) | previewId, digest(64), confirmed:true | save receipt (unverified keys; UI reads `component`, `appId`, `status`) | POST /api/workspaces/:w/organization/previews/:previewId/confirm | tool @workspace-foundation.ts:161 | embed/main.tsx:100,259; shared/AppDuplicateDialog.tsx:13; shared/ArchivedItems.tsx:36; shared/ConnectorsPanel.tsx:57; shared/CreationCenter.tsx:31,32; shared/FrontendCodeRuntime.tsx:254; shared/HomePanel.tsx:93,94; shared/ProjectSettings.tsx:10; shared/ProjectsPanel.tsx:43; shared/ResourcesPanel.tsx:21; shared/StandaloneApp.tsx:72; shared/ToolLayout.tsx:44; web/PublicApp.tsx:24 | **CORE** | In the widget every call is rewritten to approve_workspace_change. Also allowed on /public-app/call |
| `connector_directory` | Connectors | read | Apps, tables and teammates selectable in the connector editor | (none) | {apps, tables, people, canCreate} | GET /api/workspaces/:w/connectors/directory | app-only tool @connectors.ts:34 | shared/ConnectorsPanel.tsx:30 | **CORE** |  |
| `control_app_monitoring` | Automations | write | Enable/disable a monitor | monitorId, expectedVersion, enabled | unverified | POST /api/workspaces/:w/app-services/monitoring/:monitorId/control | none | shared/AppMonitoringPanel.tsx:26 | **AUTOMATION-ONLY** |  |
| `control_automation_runner` | Automations | write | Enable/disable the ChatGPT/Claude background runner from its Connectors card | runnerId, expectedVersion, enabled, confirmed?, impactDigest? | unverified | POST /api/workspaces/:w/app-services/automations/:runnerId/control | app-only tool @automations.ts:72 | embed/Connectors.tsx:6; shared/ChatGPTConnector.tsx:20,27 | **AUTOMATION-ONLY** | Rendered inside the kept Connectors page |
| `decide_app_access_request` | Access | write | Approve/decline a person's request for app access | appId, requestId, approve | {result, tell, alreadyHandled?, decidedBy?} | POST /api/workspaces/:w/apps/:appId/access-requests/:requestId | none | shared/AppPeople.tsx:24 | **CORE** | Website only |
| `decline_waiting_review` | Assistant/widget plumbing | write | Decline/remove an unsaved assistant-prepared review | source, reviewId | {status, reviewId} | DELETE /api/workspaces/:w/waiting-reviews/:source/:reviewId | tool @waiting-reviews.ts:33 | shared/PendingChanges.tsx:35,68; shared/WaitingReviewPage.tsx:23 | **CORE** |  |
| `delete_archived_item` | Apps home | write | Permanently delete an archived app / table / field | kind, id, key?, confirmed:true | {status, kind, id, keeps?\|key?} | POST /api/workspaces/:w/organization/archived/delete | none | shared/ArchivedItems.tsx:53 | **CORE** | Website only |
| `detach_app_monitoring_task` | Automations | write | Detach the host assistant task from a monitor | monitorId, expectedVersion, hostTaskPaused:true | unverified | POST /api/workspaces/:w/app-services/monitoring/:monitorId/detach-task | none | shared/AppMonitoringPanel.tsx:26 | **AUTOMATION-ONLY** |  |
| `disable_connector` | Connectors | write | Disable or remove a connector | connectionId, expectedVersion, remove, confirmed:true | {id, version, enabled} | POST /api/workspaces/:w/connectors/:connectionId/disable | none | shared/ConnectorsPanel.tsx:56 | **CORE** | Website only |
| `discard_function_preview` | Automations | write | Discard a function preview | previewId | {id, discarded} | DELETE /api/workspaces/:w/foundation/functions/previews/:previewId | tool @foundation-mcp.ts:20 | shared/FoundationPanel.tsx:39 | **AUTOMATION-ONLY** | Code lab |
| `discard_preview` | Database | write | Discard a prepared data change | previewId | {discarded} | DELETE /api/previews/:previewId | tool @mcp.ts:115 | embed/main.tsx:287; shared/DatabaseCreateRow.tsx:10; shared/DatabasePanel.tsx:45; shared/DocumentUploadDialog.tsx:26; shared/FrontendCodeRuntime.tsx:343 | **CORE** |  |
| `discard_workspace_preview` | App frame/runtime | write | Discard a pending workspace/app preview | previewId, digest? | {discarded} | DELETE /api/workspaces/:w/organization/previews/:previewId | tool @workspace-foundation.ts:165 | embed/main.tsx:259; shared/AppUpdate.tsx:32; shared/ArchivedItems.tsx:35; shared/ConnectorsPanel.tsx:57; shared/CreationCenter.tsx:32; shared/CustomToolLayout.tsx:19; shared/FrontendCodeRuntime.tsx:342,343,345; shared/HomePanel.tsx:93,94; shared/PendingChanges.tsx:67; shared/ProjectSettings.tsx:16; shared/ProjectsPanel.tsx:43; shared/ResourcesPanel.tsx:21; shared/StandaloneApp.tsx:71; shared/ToolLayout.tsx:76; shared/TrackerDraft.tsx:33,33,40; web/PublicApp.tsx:24 | **CORE** | Also allowed on /public-app/call |
| `dismiss_automation_alert` | Automations | write | Dismiss an automation alert | alertId | unverified | POST /api/workspaces/:w/app-services/automations/alerts/:alertId/dismiss | none | shared/AutomationsPage.tsx:44 | **AUTOMATION-ONLY** |  |
| `download_original` | Documents | read | Fetch an original document for a user download inside the widget (bytes in result `_meta.file`) | versionId | _meta.file{filename, mime, base64} | — | app-only tool @mcp.ts:119 | embed/main.tsx:256 | **CORE** | Widget only (`bridge.callServerTool`); website uses GET `/documents/:versionId/download` |
| `initialize_account` | Assistant/widget plumbing | write (bootstrap) | Quiet account bootstrap in the widget: ensures a workspace exists, returns identity + workspaces | (none) | {authenticated, workspaces, interactiveDisplay, ...} (unverified) | — | tool @mcp.ts:94 | embed/main.tsx:172; embed/tracker-loading.ts:5 | **CORE** | Widget only; website uses POST /api/account/initialize |
| `inspect_code_run` | Automations | read | Read a run's status/result/proposed changes | runId | unverified | GET /api/workspaces/:w/foundation/runs/:runId | tool @foundation-mcp.ts:16 | shared/ComponentEditor.tsx:61,61; shared/FoundationPanel.tsx:19,20,40,52 | **AUTOMATION-ONLY** | Code lab + ComponentEditor function runs |
| `invoke_component_function` | Automations | write | Queue a function binding of a saved app (ComponentEditor "Run") | request{componentId, expectedVersion, binding, input, requestKey} | run {id, status} | POST /api/workspaces/:w/organization/functions/invoke | tool @workspace-foundation.ts:191 | shared/ComponentEditor.tsx:61 | **AUTOMATION-ONLY** | App functions; removed with automations/functions |
| `invoke_function` | Automations | write | Queue a saved function revision | invocation{revisionId, input, grantId?}, requestKey | run {id, status} | POST /api/workspaces/:w/foundation/invoke | tool @foundation-mcp.ts:25 | shared/FoundationPanel.tsx:43 | **AUTOMATION-ONLY** | Code lab |
| `list_app_automation_setups` | Automations | read | Pending recipe setups for an app | appId?, offset | {rows, nextOffset} | GET /api/workspaces/:w/app-services/automations/setups?… | tool @automations.ts:65 | shared/AppAutomationFeatures.tsx:28 | **AUTOMATION-ONLY** |  |
| `list_app_automations` | Automations | read | List automation definitions (research + actions) | filters (automationList shape) | unverified | GET /api/workspaces/:w/app-services/automations/definitions?… | tool @automations.ts:75 | shared/AutomationsPage.tsx:17 | **AUTOMATION-ONLY** |  |
| `list_app_monitoring` | Automations | read | Monitors of one app | appId, offset | unverified | GET /api/workspaces/:w/app-services/monitoring?… | tool @app-monitoring.ts:34 | shared/AppMonitoringPanel.tsx:22 | **AUTOMATION-ONLY** |  |
| `list_app_shares` | Access | read | Shares of one app (email invitations, public links) with state | appId | [{id, kind, email, mode, expires_at, revoked_at, accepted_at}] | GET /api/workspaces/:w/app-services/sharing/:appId | none | shared/AppServicesPanel.tsx:13 | **CORE** | Website only |
| `list_app_templates` | Templates & install | read | Paged template catalog with a catalog fingerprint (unchanged:true short-circuit) | query, offset, limit(≤50), catalog? | {templates[], nextOffset, catalog, unchanged?} | POST /api/app-templates/list | tool @apps.ts:128 | embed/main.tsx:251; shared/TemplateCatalog.tsx:26 | **CORE** | No workspaceId (web: POST /api/app-templates/list) |
| `list_archived_items` | Apps home | read | Archived apps / tables / fields (and automations) with restore/delete eligibility; summaryOnly returns a count | kind(apps\|automations\|tables\|fields), typeId?, templateId?, summaryOnly?, brief? | {kind, workspaceId, count, items, summaryOnly?, policy?} | GET /api/workspaces/:w/organization/archived?… | tool @workspace-foundation.ts:130 | shared/ArchivedItems.tsx:23,43; shared/workspace-request.ts:8 | **CORE** | kind `automations` is automation content; background when summaryOnly |
| `list_automation_alerts` | Automations | read | Open automation alerts | (none) | unverified | GET /api/workspaces/:w/app-services/automations/alerts | none | shared/AutomationsPage.tsx:42 | **AUTOMATION-ONLY** |  |
| `list_code_runs` | Automations | read | Recent code-lab runs | (none) | unverified | GET /api/workspaces/:w/foundation/runs | tool @foundation-mcp.ts:15 | shared/FoundationPanel.tsx:16 | **AUTOMATION-ONLY** | Code lab |
| `list_code_schedules` | Automations | read | Code-lab schedules | (none) | unverified | GET /api/workspaces/:w/foundation/schedules | tool @foundation-mcp.ts:29 | shared/FoundationPanel.tsx:16 | **AUTOMATION-ONLY** | Code lab |
| `list_collection_responses` | External exchange | read | Collection links ("Shared links": external forms / live views) and their unverified responses | offset | {links, responses, nextOffset, interpretation} | GET /api/workspaces/:w/organization/collection-responses?… | tool @workspace-foundation.ts:182 | shared/CollectionsPanel.tsx:7 | **EXCHANGE** |  |
| `list_connectors` | Connectors | read | Paged connector list | offset, query | {connections, total, offset} | GET /api/workspaces/:w/connectors?… | tool @connectors.ts:36 | shared/ConnectorsPanel.tsx:29 | **CORE** |  |
| `list_cross_table_links` | Database | read | Identity links of a record to records in other tables | recordId, offset | {recordId, links, nextOffset, interpretation} | GET /api/workspaces/:w/organization/records/:recordId/cross-table-links?… | tool @workspace-foundation.ts:168 | shared/CrossTableLinksPanel.tsx:6 | **CORE** | Legacy Projects panel |
| `list_documents` | Documents | read | Stored document versions with extraction status | (none) | rows[] (unverified keys) | — | tool @mcp.ts:120 | embed/main.tsx:210,262 | **CORE** | Widget name; website uses GET `/documents` |
| `list_exchange_messages` | External exchange | read | Threads/clarifications of exchanges | groupId?, exchangeId?, offset, markRead? (web query) | {messages, nextOffset} | GET /api/workspaces/:w/organization/exchanges/messages?… | tool @workspace-foundation.ts:173 | shared/ExchangesPanel.tsx:16 | **EXCHANGE** |  |
| `list_exchange_submissions` | External exchange | read | Versioned submissions received through exchanges | groupId?, exchangeId?, offset | {submissions, nextOffset, interpretation} | GET /api/workspaces/:w/organization/exchanges/submissions?… | tool @workspace-foundation.ts:172 | shared/ExchangesPanel.tsx:16 | **EXCHANGE** |  |
| `list_exchanges` | External exchange | read | Exchange groups with per-recipient status | groupId?, appId?, series?, offset | {groups, nextOffset, interpretation} | GET /api/workspaces/:w/organization/exchanges?… | tool @workspace-foundation.ts:171 | shared/ExchangesPanel.tsx:12 | **EXCHANGE** |  |
| `list_execution_grants` | Automations | read | Execution permissions for code | (none) | unverified | GET /api/workspaces/:w/foundation/grants | tool @foundation-mcp.ts:26 | shared/FoundationPanel.tsx:16 | **AUTOMATION-ONLY** | Code lab |
| `list_functions` | Automations | read | Saved functions | (none) | unverified | GET /api/workspaces/:w/foundation/functions | tool @foundation-mcp.ts:23 | shared/FoundationPanel.tsx:16 | **AUTOMATION-ONLY** | Code lab |
| `list_maintenance_scopes` | Apps home | read | Approved capture ("maintenance") scopes of projects | (none) | unverified | GET /api/workspaces/:w/organization/scopes | tool @workspace-foundation.ts:199 | shared/ProjectsPanel.tsx:30 | **CORE** | Legacy Projects panel |
| `list_pending_app_changes` | App frame/runtime | read | Pending app changes for the approval footer (new / revision / assistant) | appId? | {workspaceId, changes[{previewId, digest, componentId, name, changeClass, status, reason?, assistant?, review?}]} | GET /api/workspaces/:w/organization/pending-app-changes[?…] | tool @workspace-foundation.ts:159 | shared/PendingChanges.tsx:12,55 | **CORE** | Read at mount, on `trialy:pending-changes`, and on tab return (background) |
| `list_project_components` | Apps home | read | Saved apps (components) metadata, optionally per project / incl. archived | projectId?, includeArchived? | component rows[] (unverified keys) | GET /api/workspaces/:w/organization/components[?…] | tool @workspace-foundation.ts:184 | shared/AppAutomationFeatures.tsx:12; shared/AutomationsPage.tsx:60,131; shared/ProjectSettings.tsx:7; shared/ProjectsPanel.tsx:30; shared/ResourcesPanel.tsx:14 | **CORE** | Also called by automation pages |
| `list_project_records` | Apps home | read | Records linked to a project | projectId, offset | {projectId, records, nextOffset, shared} | GET /api/workspaces/:w/organization/projects/:projectId/records?… | tool @workspace-foundation.ts:183 | shared/ProjectRecordsPanel.tsx:11 | **CORE** | Legacy Projects panel |
| `list_project_relationships` | Apps home | read | Relationship fields between records of a project | projectId, offset | {projectId, relationships, nextOffset, interpretation} | GET /api/workspaces/:w/organization/projects/:projectId/relationships?… | tool @workspace-foundation.ts:170 | shared/ProjectRelationshipsPanel.tsx:5 | **CORE** | Legacy Projects panel |
| `list_project_sharing_members` | Access | read | Organization member names for the sharing editor | (none) | [{id, name}] | GET /api/workspaces/:w/organization/sharing-members | app-only tool @workspace-foundation.ts:166 | shared/ProjectSharing.tsx:5 | **CORE** |  |
| `list_record_facts` | Database | read | Candidate field values ("facts") of a record with history | recordId, offset | {recordId, recordVersion, currentValues, facts, nextOffset, interpretation} | GET /api/workspaces/:w/organization/records/:recordId/facts?… | tool @workspace-foundation.ts:169 | shared/ProjectRecordsPanel.tsx:12 | **CORE** | Legacy Projects panel |
| `list_table_mappings` | Database | read | Reviewed field mappings between tables | offset | unverified | GET /api/workspaces/:w/organization/table-mappings?… | tool @workspace-foundation.ts:167 | shared/TableMappingsPanel.tsx:6 | **CORE** | Legacy Projects panel |
| `list_tables` | Database | read | Table schemas (types) with inaccessible fields removed | (none) | types[] {id, name, version, fields[]} (unverified) | — | tool @mcp.ts:108 | embed/tracker-loading.ts:12 | **CORE** | Widget name; website uses GET `/types` |
| `list_tool_tables` | App frame/runtime | read | Tables/fields an app may create records in (record form) | componentId | unverified | GET /api/workspaces/:w/organization/components/:componentId/tables | app-only tool @workspace-foundation.ts:188 | shared/TrackerRecordForm.tsx:7 | **CORE** | Also allowed on /public-app/call |
| `list_unassigned_automations` | Automations | read | Automations without an app | (none) | unverified | GET /api/workspaces/:w/app-services/automations/unassigned | none | shared/AutomationsPage.tsx:59 | **AUTOMATION-ONLY** |  |
| `list_views` | Database | read | Saved views | (none) | views[] (unverified) | — | tool @mcp.ts:109 | embed/main.tsx:167,210 | **CORE** | Widget name; website uses GET `/views` |
| `list_waiting_reviews` | Assistant/widget plumbing | read | Assistant-prepared reviews waiting for the person (footer) | (none) | [{source, reviewId, digest, kind, title, assistant?, expiresAt, approveWhere?}] | GET /api/workspaces/:w/waiting-reviews | tool @waiting-reviews.ts:22 | shared/PendingChanges.tsx:54 | **CORE** | Failure is swallowed (lists none) |
| `list_workspace_projects` | Apps home | read | Projects ("nodes") of the workspace | (none) | {workspaceId, workspaceFoundation, nodes} | GET /api/workspaces/:w/organization | tool @workspace-foundation.ts:157 | shared/ProjectSettings.tsx:7; shared/ProjectsPanel.tsx:30; shared/ResourcesPanel.tsx:14; shared/WorkspaceNavigation.tsx:8 | **CORE** |  |
| `list_workspaces` | Assistant/widget plumbing | read | Workspaces the connected user may use | (none) | workspaces[] {id, name, role, ...} | — | tool @mcp.ts:106 | embed/main.tsx:246,252 | **CORE** | Widget only; website gets them from /api/me |
| `migrate_legacy_monitor` | Automations | write | Move an older monitor to the TrialAgents schedule | monitorId, expectedVersion, trigger? | {id, version, enabled, trigger, report, hostTaskNote} | POST /api/workspaces/:w/app-services/automations/legacy/:monitorId/migrate | tool @automations.ts:79 | shared/AutomationsPage.tsx:51 | **AUTOMATION-ONLY** |  |
| `move_app_automation` | Automations | write | Move an automation to its app | kind, automationId, expectedVersion | unverified | POST /api/workspaces/:w/app-services/automations/definitions/:kind/:automationId/move | none | shared/AutomationsPage.tsx:83 | **AUTOMATION-ONLY** |  |
| `move_tool` | Apps home | write | Move an app into/out of a project | toolId, source, projectId\|null, expectedVersion, confirmed:true | {status, toolId, projectId, version} | POST /api/workspaces/:w/organization/tools/move | tool @workspace-foundation.ts:143 | shared/HomePanel.tsx:88 | **CORE** | source enum includes `function` and `legacy` (automation leftovers) |
| `open_app` | Assistant/widget plumbing | read | Open a saved app or preview in the widget at a route (first screen comes in `_meta["trialagents/initialOutput"]`) | appId, workspaceId, source, route | {screen, component\|preview, workspaceId, route, ...} (unverified) | — | tool @apps.ts:132 | embed/main.tsx:188,219,250 | **CORE** | Widget only (website: GET /api/apps/resolve) |
| `open_tracker_preview` | Assistant/widget plumbing | read | Re-read a guest (not signed in) temporary tracker or its save receipt | handle{id, token} | {guestDraft, handle, status, bundle, digest, expiresAt, saveUrl} or {..., receipt} | — | tool @guest-drafts.ts:17 | shared/GuestPreview.tsx:10 | **CORE** | Widget only (guest drafts) |
| `open_workspace` | Assistant/widget plumbing | read (bootstraps account) | Open the workspace in the widget; bootstrap state | workspaceId? | {workspaces, types, templates, viewerId, ...} (unverified) | — | tool @mcp.ts:95 | embed/main.tsx:210,213 | **CORE** | Widget only |
| `pause_code_schedule` | Automations | write | Pause/resume a code schedule | scheduleId, paused | {id, paused} | POST /api/workspaces/:w/foundation/schedules/:scheduleId/pause | tool @foundation-mcp.ts:31 | shared/FoundationPanel.tsx:51 | **AUTOMATION-ONLY** | Code lab |
| `prepare_app_action` | Automations | write (prepares a review; nothing saved) | Prepare an app action (email / connector / function steps on manual, schedule, record-date or database triggers) | actionPreparation shape (actionId?, expectedVersion?, appId, config{trigger, steps, ...}) | {id, digest, body, status, reviewUrl} | POST /api/workspaces/:w/app-services/actions/prepare | tool @app-services.ts:63 | shared/AutomationsPage.tsx:146 | **AUTOMATION-ONLY** | Only reachable from AutomationsPage. Owner still wants apps to send email / call connectors: needs a new non-automation surface |
| `prepare_app_automation_control` | Automations | write (prepares a review; nothing saved) | Prepare enabling/disabling an automation | automationControl shape | unverified | POST /api/workspaces/:w/app-services/automations/definitions/prepare-control | tool @automations.ts:83 | shared/AutomationsPage.tsx:85 | **AUTOMATION-ONLY** |  |
| `prepare_app_automation_feature` | Automations | write (prepares a review; nothing saved) | Prepare a recipe (pre-built automation feature) for an app | recipePreparation shape | {id, kind, digest, body, status, reviewUrl, ...} | POST /api/workspaces/:w/app-services/automations/features/prepare | tool @automations.ts:69 | shared/AppAutomationFeatures.tsx:17 | **AUTOMATION-ONLY** |  |
| `prepare_app_monitoring` | Automations | write (prepares a review; nothing saved) | Prepare recurring research/monitoring for an app | monitoringChange shape | unverified | POST /api/workspaces/:w/app-services/monitoring/prepare | tool @app-monitoring.ts:33 | shared/AutomationSettings.tsx:25; shared/AutomationsPage.tsx:146 | **AUTOMATION-ONLY** |  |
| `prepare_app_sharing` | Access | write (prepares a review; nothing saved) | Prepare sharing an app with an email (invitation) or a public read-only link | appId, appVersion, kind(email\|public), email?, mode(view\|edit), days, reviewedSource:true | {id, digest, body, status, reviewUrl} | POST /api/workspaces/:w/app-services/sharing/prepare | tool @app-services.ts:69 | shared/AppServicesPanel.tsx:26 | **CORE** |  |
| `prepare_app_update` | Templates & install | write (prepares a review; nothing saved) | Prepare updating an installed app to a newer template version | componentId, expectedVersion, toVersion, toDigest | {preview, update} | POST /api/workspaces/:w/apps/:componentId/update | none | shared/AppUpdate.tsx:31 | **CORE** | Website only (MCP has begin_app_update) |
| `prepare_automation_setup` | Automations | write (prepares a review; nothing saved) | Prepare the shared runner setup (time zone) | preferences{timeZone} | {id, digest, body, status, reviewUrl} | POST /api/workspaces/:w/app-services/automations/prepare | tool @automations.ts:82 | shared/ChatGPTConnector.tsx:21 | **AUTOMATION-ONLY** | Called from the Connectors page runner card |
| `prepare_change` | Database | write (prepares a review; nothing saved) | Prepare a data change (record create/update, bulk, table create/update/migrate, view, document controls, policy, template) and return a preview | operation{kind, ...} | {id, digest, workspaceId, expiresAt, status, summary, review} | POST /api/workspaces/:w/previews | tool @mcp.ts:113 | embed/main.tsx:244,286; shared/ArchivedItems.tsx:49; shared/DatabaseCreateRow.tsx:9; shared/DatabasePanel.tsx:48 | **CORE** | Operation kinds used by UI: see 2b |
| `prepare_connector` | Connectors | write (prepares a review; nothing saved) | Prepare creating/revising a connector config (no credentials) | connectionId?, expectedVersion?, config | {status, reviewId, digest, reviewUrl} | POST /api/workspaces/:w/connectors/prepare | tool @connectors.ts:38 | shared/ConnectorsPanel.tsx:40 | **CORE** |  |
| `prepare_exchange_email` | External exchange | write (prepares a review; nothing saved) | Prepare an email batch to exchange recipients (subject/body/overrides/sender name/schedule) | groupId, emailType, exchangeIds?, subject?, body?, overrides?, message?, nameKind?, customName?, scheduleAt?, versionIds? | batch preview (unverified keys; then sent via prepare_workspace_change kind send_exchange_email) | POST /api/workspaces/:w/organization/exchanges/prepare-email | tool @workspace-foundation.ts:175 | shared/ExchangesPanel.tsx:39 | **EXCHANGE** |  |
| `prepare_execution_control` | Automations | write (prepares a review; nothing saved) | Prepare an execution grant or code schedule for review | kind(grant\|schedule), config | {id, digest, ...} (unverified) | POST /api/workspaces/:w/foundation/approvals | tool @foundation-mcp.ts:11 | shared/FoundationPanel.tsx:48,49 | **AUTOMATION-ONLY** | Code lab |
| `prepare_run_artifact` | Automations | write (prepares a review; nothing saved) | Preview saving a run result as a document | runId, filename, index? | unverified | POST /api/workspaces/:w/foundation/runs/:runId/artifact | tool @foundation-mcp.ts:22 | shared/FoundationPanel.tsx:41 | **AUTOMATION-ONLY** | Code lab |
| `prepare_tool_layout` | App frame/runtime | write (preview) | Prepare an app layout/settings change (tabs, columns, theme, new/extended tables) | componentId, expectedVersion, name, description, customLayout?, theme?, newTables, extendTables, tabs[] | workspace preview ({id, digest, ...}; unverified) | POST /api/workspaces/:w/organization/tool-layout | app-only tool @workspace-foundation.ts:141 | shared/CustomToolLayout.tsx:21; shared/ToolLayout.tsx:41 | **CORE** |  |
| `prepare_tool_template` | Templates & install | write (preview) | Prepare a standard tracker/form/dashboard from the built-in simple templates (CreationCenter) | trackerSetup: name, description, projectId, scope, resourceKind, pageSize, newTables, extendTables, tabs[], showExample, omitSource, ... | workspace preview (create_tracker) | POST /api/workspaces/:w/organization/tracker-template | app-only tool @workspace-foundation.ts:142 | shared/CreationCenter.tsx:28 | **CORE** |  |
| `prepare_workspace_change` | App frame/runtime | write (prepares a review; nothing saved) | Prepare any workspace-level change and return a preview (apps, projects, sharing, collection links, exchange actions, record edits from apps) | operation{kind, ...} | preview {id, digest, body, summary, ...} (unverified full keys) | POST /api/workspaces/:w/organization/previews | tool @workspace-foundation.ts:158 | shared/AppDuplicateDialog.tsx:11; shared/ArchivedItems.tsx:32; shared/CollectionsPanel.tsx:9,9; shared/ComponentEditor.tsx:33; shared/ComponentRuntime.tsx:10; shared/CreationCenter.tsx:28,31; shared/CrossTableLinksPanel.tsx:7,7,7; shared/ExchangesPanel.tsx:17; shared/HomePanel.tsx:93; shared/ProjectRecordsPanel.tsx:13; shared/ProjectSettings.tsx:9; shared/ProjectSharing.tsx:10; shared/ProjectsPanel.tsx:34; shared/ResourcesPanel.tsx:24; shared/TableMappingsPanel.tsx:7; shared/TrackerRecordForm.tsx:11 | **CORE** | Operation kinds used by UI: see 2b. Exchange kinds are EXCHANGE; `create_automation_template` and `copyAutomations` are automation |
| `preview_document_upload` | Documents | write | Prepare storing an uploaded original (base64) as a document version | filename, mime, base64(≤36 MB), ai?, documentId?, expectedVersion? | data-change preview {id, digest, summary, ...} | POST /api/workspaces/:w/documents/preview | app-only tool @mcp.ts:118 | embed/main.tsx:284; shared/DocumentUploadDialog.tsx:19 | **CORE** |  |
| `preview_function` | Automations | write | Prepare saving a function | function{name, source, contracts, capabilities, planningOnly, ...} | unverified | POST /api/workspaces/:w/foundation/functions/preview | tool @foundation-mcp.ts:19 | shared/FoundationPanel.tsx:37 | **AUTOMATION-ONLY** | Code lab |
| `propose_connector_response` | Connectors | write | Prepare saving a connector test result into a table via a mapping | invocationId, typeId, mapping | data-change preview (unverified) | POST /api/workspaces/:w/connectors/results/:invocationId/propose | none | shared/ConnectorsPanel.tsx:51 | **CORE** | Website only |
| `read_access_directory` | Access | read | Workspaces the person can manage/see in Access | (none) | {workspaces} | GET /api/account/access | app-only tool @workspace-foundation.ts:132 | shared/AccessPanel.tsx:26 | **CORE** | No workspaceId (web: GET /api/account/access) |
| `read_access_grid` | Access | read | Effective view/edit grid for projects, apps, tables per subject (person, all, chatgpt, claude) | subject? | {workspaceId, name, version, canManage, subject, people, restrictions, legacy, connections, rows, tools, message} | GET /api/workspaces/:w/access-grid[?…] | app-only tool @workspace-foundation.ts:133 | shared/AccessPanel.tsx:40,64 | **CORE** | Rows include kinds `workflow` / `automation` |
| `read_access_grid_draft` | Access | read | Read an assistant-prepared access change (review link `accessReview`) | reviewId | gridBatch {expectedVersion, changes[]} | GET /api/workspaces/:w/access-grid/reviews/:reviewId | none | shared/AccessPanel.tsx:27 | **CORE** | Website only |
| `read_account_home` | Apps home | read | Apps home: projects + apps across the account, paged/filterable | offset, limit, query, projectId, kind(all\|tracker\|form\|visualization\|automation), sort | {projects, resources, total, nextOffset, archivedApps, revision} | POST /api/account/home | tool @workspace-foundation.ts:147 | embed/main.tsx:166; shared/HomePanel.tsx:43 | **CORE** | kind `automation` filter is automation content. Website also issues it as GET (early read) |
| `read_account_schema` | Database | read | Database page: tables across authorized workspaces | offset, limit(≤25) | {tables[] (with workspaceId), nextOffset} | POST /api/account/schema | tool @workspace-foundation.ts:148 | shared/DatabasePanel.tsx:31 | **CORE** |  |
| `read_activity_changes` | Logs | read | Before/after values of one log event | eventId | unverified | GET /api/workspaces/:w/organization/activity/:eventId | app-only tool @workspace-foundation.ts:150 | shared/LogsPanel.tsx:16 | **CORE** |  |
| `read_app_access_requests` | Access | read | Open access requests for an app | appId | {appId, role, available, mine, requests?} | GET /api/workspaces/:w/apps/:appId/access-requests | none | shared/AppPeople.tsx:23 | **CORE** | Website only |
| `read_app_automation` | Automations | read | Read one automation definition | kind, automationId | unverified | GET /api/workspaces/:w/app-services/automations/definitions/:kind/:automationId | tool @automations.ts:76 | shared/AutomationsPage.tsx:92 | **AUTOMATION-ONLY** |  |
| `read_app_automation_feature_contexts` | Automations | read | Records selectable as context for a recipe | appId, key, offset | {rows, nextOffset} | GET /api/workspaces/:w/app-services/automations/features/contexts?… | tool @automations.ts:67 | shared/AppAutomationFeatures.tsx:16 | **AUTOMATION-ONLY** |  |
| `read_app_automation_features` | Automations | read | Recipes available for an app and their setup state | appId | {appId, recipes, setups, enabled, unavailable?} | GET /api/workspaces/:w/app-services/automations/features?… | tool @automations.ts:68 | shared/AppAutomationFeatures.tsx:13 | **AUTOMATION-ONLY** |  |
| `read_app_automation_options` | Automations | read | Editor options for automations of an app | appId | unverified | GET /api/workspaces/:w/app-services/automations/options?… | none | shared/AutomationSettings.tsx:23; shared/AutomationsPage.tsx:132 | **AUTOMATION-ONLY** | Website only |
| `read_app_code` | App frame/runtime | read | App code by fingerprint for the in-frame engine | appId, digest(32 hex) | {digest, code} | — | app-only tool @workspace-foundation.ts:187 | shared/FrontendCodeRuntime.tsx:104 | **CORE** | Widget only; website fetches GET `/apps/:appId/code/:digest` (browser-cached) |
| `read_app_data` | App frame/runtime | read | Fill a frame-rendered screen: up to 12 named reads without running app code | request{componentId, expectedVersion, viewId?, reads[{name, input}]} | {componentId, version, viewId, accessVersion, results[{ok, value\|error}]} | POST /api/workspaces/:w/organization/apps/data | app-only tool @workspace-foundation.ts:196 | shared/FrontendCodeRuntime.tsx:314 | **CORE** | Always background |
| `read_app_installation` | Templates & install | read | Installation popup content for a pending new app / impactful change | previewId | {previewId, previewDigest, ...step \| impact} | GET /api/workspaces/:w/organization/previews/:previewId/installation | app-only tool @workspace-foundation.ts:163 | shared/PendingChanges.tsx:85 | **CORE** | Step contains `automations` rows |
| `read_app_integration` | App frame/runtime | read | Integration dialog: own entries vs providing apps | appId, role | {appId, appName, version, role, name, source, chosen, own, providers, template} | POST /api/workspaces/:w/integrations/read | tool @apps.ts:123 | shared/IntegrationDialog.tsx:19 | **CORE** |  |
| `read_app_log` | Logs | read | Activity of one app (owner only) | appId, offset, limit | {appId, name, rows, nextOffset} | GET /api/workspaces/:w/apps/:appId/log?… | app-only tool @workspace-foundation.ts:137 | shared/AppActivity.tsx:14 | **CORE** | Rows include automation runs today |
| `read_app_members` | Access | read | People with a role on an app + team default | appId | {appId, name, role, teamDefault, canLower, canSetTeamDefault, people[]} | GET /api/workspaces/:w/apps/:appId/members | app-only tool @workspace-foundation.ts:136 | shared/AppPeople.tsx:21 | **CORE** |  |
| `read_app_monitor_runs` | Automations | read | Run history of a monitor | monitorId, offset | unverified | GET /api/workspaces/:w/app-services/monitoring/:monitorId/runs?… | tool @app-monitoring.ts:43 | shared/AppMonitoringPanel.tsx:24,25 | **AUTOMATION-ONLY** |  |
| `read_app_service_review` | Access | read | Read an app-services review (sharing on the website; automation kinds everywhere) | reviewId | {id, kind, digest, body, status, expiresAt, result, review?, preflight?, consumed_at?} | GET /api/workspaces/:w/app-services/reviews/:reviewId | tool @automations.ts:85 | embed/Connectors.tsx:7; embed/main.tsx:269; shared/AppServicesPanel.tsx:13 | **CORE** | Shared endpoint; see confirm_app_service_review |
| `read_app_template` | Templates & install | read | Read one template (version, schema, docs) | templateId, version?, includeFunctionSource | {...template, functions, functionUnavailable, guidance, configurationSchema} | POST /api/app-templates/read | tool @apps.ts:129 | embed/main.tsx:251 | **CORE** | Only named in the widget's arg-routing list (src/embed/main.tsx:251); no UI call site found |
| `read_app_template_cards` | Templates & install | read | Batch of ≤12 template card images for the widget gallery | items[{templateId, version}] | {count} + _meta.templateCards {"id@version": image} | — | app-only tool @apps.ts:113 | embed/main.tsx:122 | **CORE** | Widget only (`bridge.callServerTool`); MCP tool is `noauth` |
| `read_app_template_guidance` | Assistant/widget plumbing | read | Template authoring/usage guidance for the assistant | templateGuidanceRequest | unverified | — | tool @apps.ts:106 | shared/app-design.ts:41,41 | **CORE** | Not called by the UI; src/shared/app-design.ts:41 only names it for the assistant |
| `read_app_template_media` | Templates & install | read | One template screenshot / card / preview HTML for the widget | templateId, version, kind(screenshot\|card\|preview) | _meta.templateMedia (string) | — | app-only tool @apps.ts:108 | embed/main.tsx:116,251 | **CORE** | Widget only; website uses GET /api/app-templates/:id/:version/:kind |
| `read_app_update` | Templates & install | read | Is a newer template version available for this app | componentId | {available, reason?} or {available, componentId, expectedVersion, templateId, name, fromVersion, toVersion, toDigest, table} | GET /api/workspaces/:w/apps/:componentId/update | none | shared/AppUpdate.tsx:17 | **CORE** | Website only |
| `read_assistant_levels` | Access | read | What ChatGPT/Claude may do (Data, Apps: edit/view/blocked): org maximum, own limit, effective | (none) | {workspaceId, version, canSetMaximum, canSetMine, levels, assistants[{id, name, maximum, mine, effective}]} | GET /api/workspaces/:w/assistant-levels | app-only tool @workspace-foundation.ts:134 | shared/AssistantLevels.tsx:14 | **CORE** |  |
| `read_automation_connector` | Automations | read | State of the ChatGPT/Claude background runner + dependent automations | assistant(chatgpt\|claude)? | {...setup, assistant, canConfigure, canPrepare, effectiveEnabled, automations, impactDigest} | GET /api/workspaces/:w/app-services/automations/connector[?…] | tool @automations.ts:71 | shared/ChatGPTConnector.tsx:9,17,22,28; shared/ConnectorsPanel.tsx:26 | **AUTOMATION-ONLY** | Called by the kept Connectors page for its two runner cards |
| `read_automation_setup` | Automations | read | Shared runner setup state | assistant?, waitSeconds? | {state, canActivate, available, executionPreference, hostExecutionSettings, nextStep, verification} | GET /api/workspaces/:w/app-services/automations[?…] | tool @automations.ts:81 | shared/AutomationsPage.tsx:131,143 | **AUTOMATION-ONLY** |  |
| `read_component_history` | App frame/runtime | read | Read-only revision history of an app | componentId | unverified | GET /api/workspaces/:w/organization/components/:componentId/history | tool @workspace-foundation.ts:198 | shared/ComponentEditor.tsx:62 | **CORE** |  |
| `read_connected_account` | Assistant/widget plumbing | read | Signed-in identity for the widget sidebar (delivered in `_meta`) | (none) | {connected, viewerId} + _meta {accountIdentity{name,email}, appPlatform{enabled, origin}} | — | app-only tool @mcp.ts:89 | embed/main.tsx:151 | **CORE** | Widget only |
| `read_connector` | Connectors | read | One connector: safe config, operations, credential status | connectionId | {id, version, removed, canManage, credentialStatus, rotatedAt, config} | GET /api/workspaces/:w/connectors/:connectionId | tool @connectors.ts:37 | shared/ConnectorsPanel.tsx:31 | **CORE** |  |
| `read_connector_activity` | Connectors | read | Usage counters and receipts | connectionId, offset | {rows, totals, offset} | GET /api/workspaces/:w/connectors/:connectionId/activity?… | tool @connectors.ts:40 | shared/ConnectorsPanel.tsx:32 | **CORE** |  |
| `read_connector_review` | Connectors | read | Read a connector review (config or external request) | reviewId | {kind(config\|invoke), digest, body{config\|request}} | GET /api/workspaces/:w/connectors/reviews/:reviewId | none | shared/ConnectorsPanel.tsx:14 | **CORE** | Website only |
| `read_data_access` | Templates & install | read | Install popup step: project, team access, table connections, (automations) for a template | install{templateId, version, digest?, name?, requestKey?, createNew?} | {app, purpose, project, team, functions, needed, automations, automationRunners, automationRecipient, automationUnavailable, tables, access, digest, prepared} | POST /api/workspaces/:w/data-access/read | app-only tool @apps.ts:121 | shared/DataAccessStep.tsx:116 | **CORE** | automation* fields are automation content |
| `read_database_table` | Database | read | Browse one table: rows, search, sort, paging | typeId, projectId?, offset, limit(≤100), query, sortField?, descending | {table, canEdit, canDelete?, rows, total, nextOffset, schemaOnly} | POST /api/workspaces/:w/organization/database | tool @workspace-foundation.ts:152 | shared/DatabasePanel.tsx:39,53 | **CORE** |  |
| `read_document_text` | Documents | read | Extracted text of a document version, chunked | versionId, offset? | {documentId, versionId, version, filename, status, tables, tableStatus, offset, text, hasMore} | — | tool @mcp.ts:121 | embed/main.tsx:256,282 | **CORE** | Widget name; website uses GET `/documents/:versionId/text` |
| `read_effective_access` | Access | read | People/connections with effective permissions (CreationCenter custom project access) | (none) | {workspaceId, version, canManage, people, tables, projects, tools, rules, connections} | GET /api/workspaces/:w/effective-access | app-only tool @workspace-foundation.ts:138 | shared/CreationCenter.tsx:18 | **CORE** |  |
| `read_exchange_email_default` | External exchange | read | Default subject/body for an exchange email type | groupId?, emailType | {emailType, subject, body, platformDefault, placeholders} | GET /api/workspaces/:w/organization/exchanges/email-default?… | tool @workspace-foundation.ts:174 | shared/ExchangesPanel.tsx:16 | **EXCHANGE** |  |
| `read_function_revision` | Automations | read | Read a saved function revision | revisionId | unverified | GET /api/workspaces/:w/foundation/revisions/:revisionId | tool @foundation-mcp.ts:24 | shared/FoundationPanel.tsx:23 | **AUTOMATION-ONLY** | Code lab |
| `read_home_snapshots` | Apps home | read | Card miniatures (columns + ≤3 sample rows) for ≤40 apps | items[{workspaceId, id}] | {snapshots} | POST /api/account/home/snapshots | app-only tool @workspace-foundation.ts:146 | shared/HomePanel.tsx:62; shared/workspace-request.ts:8 | **CORE** | Always background; no workspaceId |
| `read_legacy_monitors` | Automations | read | Older monitors awaiting migration | (none) | {rows} | GET /api/workspaces/:w/app-services/automations/legacy | tool @automations.ts:78 | shared/AutomationsPage.tsx:49 | **AUTOMATION-ONLY** |  |
| `read_operational_status` | Apps home | read | Owner view: worker heartbeat, run/extraction counts | (none) | {checkedAt, database, worker, runs, extraction, originals, meaning} | GET /api/workspaces/:w/organization/operational-status | app-only tool @workspace-foundation.ts:156 | shared/ProjectsPanel.tsx:40 | **CORE** | Legacy Projects panel; `runs` is automation-flavoured |
| `read_project_component` | App frame/runtime | read | Read a saved app (component + optional first screen) | componentId, includeOutput?, browser{source, have[]}? | {workspaceId, workspaceFoundation:true, component, initialOutput?} | GET /api/workspaces/:w/organization/components/:componentId[?…] | tool @workspace-foundation.ts:185 | embed/main.tsx:259; embed/tracker-loading.ts:21; shared/AppDuplicateDialog.tsx:10; shared/AppServicesPanel.tsx:13; shared/AppUpdate.tsx:36; shared/CustomToolLayout.tsx:23; shared/FrontendCodeRuntime.tsx:129; shared/HomePanel.tsx:84,93,94; shared/ProjectsPanel.tsx:53,66; shared/ResourcesPanel.tsx:26,28; shared/ToolLayout.tsx:37,44; shared/TrackerDraft.tsx:39 | **CORE** | Also allowed on /public-app/call |
| `read_records` | Database | read | Read/search records of a table | typeId, state?, q?, viewId?, limit?, offset?, dateField?, dueBefore?, month? | {rows, total, limit, offset, month} | — | tool @mcp.ts:110 | embed/main.tsx:207 | **CORE** | Widget name; website uses GET `/types/:typeId/records` |
| `read_waiting_review` | Assistant/widget plumbing | read | Exact details of one waiting review | source, reviewId | {...item, details} | GET /api/workspaces/:w/waiting-reviews/:source/:reviewId | tool @waiting-reviews.ts:23 | shared/WaitingReviewPage.tsx:18 | **CORE** |  |
| `read_widget_part` | Assistant/widget plumbing | read | Second part of the widget bundle through the assistant when the origin script is blocked | file | _meta.widgetPart (JS text) + {file, integrity} | — | app-only tool @mcp.ts:84 | embed/late-part.tsx:8; embed/main.tsx:106 | **CORE** | Widget only |
| `read_workspace_activity` | Logs | read | Paged, filterable workspace log | offset, limit(≤200), query, category(all\|automation\|access\|deletion\|data\|configuration), outcome, actorId?, projectId?, appId?, resourceId?, since?, until?, before? | {total, rows, nextOffset, before, scope, apps, projects} | POST /api/workspaces/:w/organization/activity | tool @workspace-foundation.ts:151 | shared/LogsPanel.tsx:13,15 | **CORE** | category `automation` and run outcomes are automation content |
| `read_workspace_schema` | Database | read | Paged schema catalog of a workspace (no values) | offset, limit(≤25), typeId? | {workspaceId, tables, nextOffset, policy} | POST /api/workspaces/:w/organization/schema | tool @workspace-foundation.ts:153 | shared/FoundationPanel.tsx:34; shared/tool-templates.ts:21 | **CORE** |  |
| `record_versions` | Database | read | Revision history of a record | recordId, offset? | {recordId, typeId, currentVersion, typeVersion, fields, offset, hasMore, revisions} | — | tool @mcp.ts:117 | embed/main.tsx:255,281 | **CORE** | Widget name; website uses GET `/records/:recordId/versions` |
| `reference_options` | Database | read | Search targets for a reference field | typeId, field, query, offset | {options, hasMore, offset} | GET /api/workspaces/:w/types/:typeId/references/:field?… | tool @mcp.ts:107 | embed/main.tsx:245,255; shared/DatabaseCreateRow.tsx:10; shared/DatabasePanel.tsx:56 | **CORE** |  |
| `reject_external` | External exchange | write | Send an exchange submission back to the recipient with a reason | kind(exchange_submission), objectId, reason | {id, kind, rejected, reason} | POST /api/workspaces/:w/external-rejections/:kind/:objectId | none | shared/ExchangesPanel.tsx:28 | **EXCHANGE** | Website only |
| `render_project_component` | App frame/runtime | read | One live table block of an older `trialy-ui-v1` component | componentId, block, offset | {componentVersion, fields, editable, rows, ...} | GET /api/workspaces/:w/organization/components/:componentId/render?… | app-only tool @workspace-foundation.ts:190 | shared/ComponentRuntime.tsx:6 | **CORE** | Legacy runtime (ComponentRuntime) |
| `replace_connector_credential` | Connectors | write | Set/rotate a connector secret | connectionId, expectedVersion, secret | unverified | POST /api/workspaces/:w/connectors/:connectionId/credential | none | shared/ConnectorsPanel.tsx:50 | **CORE** | Website only |
| `resolve_app_open` | App frame/runtime | read | "Edit in app": where a value read from another app can be changed | appId, role, recordId? | {kind(app\|database), appName\|tableName, href} | POST /api/workspaces/:w/apps/open-source | app-only tool @apps.ts:127 | shared/FrontendCodeRuntime.tsx:301 | **CORE** |  |
| `resolve_tracker_preview` | App frame/runtime | read | Resolve a preview id: still a preview, already saved app, or unavailable | previewId | {workspaceId, screen, preview, initialOutput, saveStatus, previewStatus, preparedAt, displayStatus} / {…component, appUpdating} / unavailable | GET /api/workspaces/:w/organization/previews/:previewId/resolve | app-only tool @workspace-foundation.ts:131 | embed/tracker-loading.ts:8,21; shared/HomePanel.tsx:80 | **CORE** |  |
| `resolve_unassigned_automation` | Automations | write | Assign or archive an unassigned automation | kind, itemId, appId?, archive? | unverified | POST /api/workspaces/:w/app-services/automations/unassigned/:kind/:itemId | none | shared/AutomationsPage.tsx:62 | **AUTOMATION-ONLY** |  |
| `restore_app_automation` | Automations | write | Restore an archived automation | kind, automationId | unverified | POST /api/workspaces/:w/app-services/automations/definitions/:kind/:automationId/restore | none | shared/ArchivedItems.tsx:41 | **AUTOMATION-ONLY** | Called from the kept ArchivedItems component (src/shared/ArchivedItems.tsx:41) |
| `revoke_app_share` | Access | write | Revoke an app share | shareId | {revoked} | POST /api/workspaces/:w/app-services/sharing/:shareId/revoke | none | shared/AppServicesPanel.tsx:27 | **CORE** | Website only |
| `revoke_execution_grant` | Automations | write | Revoke an execution grant | grantId | {revoked} | DELETE /api/workspaces/:w/foundation/grants/:grantId | tool @foundation-mcp.ts:28 | shared/FoundationPanel.tsx:50 | **AUTOMATION-ONLY** | Code lab |
| `revoke_maintenance_scope` | Apps home | write | Stop a capture scope | scopeId | {revoked} | DELETE /api/workspaces/:w/organization/scopes/:scopeId | tool @workspace-foundation.ts:202 | shared/ProjectsPanel.tsx:54 | **CORE** | Legacy Projects panel |
| `run_code` | Automations | write | Queue a code-lab experiment | program, requestKey | {id, status} | POST /api/workspaces/:w/foundation/runs | tool @foundation-mcp.ts:14 | shared/FoundationPanel.tsx:36 | **AUTOMATION-ONLY** | Code lab |
| `run_component_frontend` | App frame/runtime | write | Render/advance an app screen: standard tracker via native renderer or custom code in the isolated engine; handles open/click/change/submit | request{componentId\|previewId, expectedVersion?, viewId?, route?, requestKey?, browser{source, have[]}?, viewport?, state, event{kind, action, value, form}} | {viewId, runtime, frameUrl, html, css, state, controls, connected, tracker?, browser?, proposal?, notice?, saved?, connectorReviews?, accessVersion, accessStamp, queued?, temporary?} | POST /api/workspaces/:w/organization/frontend/run | app-only tool @workspace-foundation.ts:197 | embed/main.tsx:259; embed/tracker-loading.ts:16; shared/FrontendCodeRuntime.tsx:117; shared/TrackerDraft.tsx:41 | **CORE** | Background; abortable; retried twice on `runtime_busy` for navigation reads only. Also allowed on /public-app/call |
| `run_tracker_preview` | App frame/runtime | read | Run a guest temporary tracker (no account data) | handle{id, token}, component(0-9), request | {html, css, state, controls, connected, temporary, frameUrl} | — | app-only tool @guest-drafts.ts:18 | shared/GuestPreview.tsx:23 | **CORE** | Widget only (guest drafts) |
| `save_access_grid` | Access | write | Save grouped access changes (owner session) or prepare them for review when called from an assistant host | batch{expectedVersion, changes[≤200]} | website: saved grid result; widget: {reviewId, reviewUrl} | POST /api/workspaces/:w/access-grid | app-only tool @workspace-foundation.ts:135 | shared/AccessPanel.tsx:64 | **CORE** |  |
| `save_app_records` | App frame/runtime | write | Direct one-step save from an app: create / update / archive records, idempotent by requestKey | request{componentId, expectedVersion, viewId?, requestKey, changes[≤50]} | {status:"saved", requestKey, rows, invalidated, undoId, savedAt, unchanged?, retried?} | POST /api/workspaces/:w/organization/apps/save | app-only tool @workspace-foundation.ts:192 | shared/FrontendCodeRuntime.tsx:190 | **CORE** | Background |
| `search_documents` | Documents | read | Full-text search across authorized documents | query | {hits, coverage} | — | tool @mcp.ts:122 | embed/main.tsx:256 | **CORE** | Widget name; website uses GET `/search?q=` |
| `set_app_context` | App frame/runtime | write | Remember the person's working context for a v2 app (≤4 KB) | request{componentId, context} | {saved:true} | POST /api/workspaces/:w/organization/apps/context | app-only tool @workspace-foundation.ts:195 | shared/FrontendCodeRuntime.tsx:309 | **CORE** | Background, errors ignored |
| `set_app_role` | Access | write | Set a person's role on an app | appId, userId, role | {appId, userId, name, role, previous, blockedTables, readOnlyTables} | POST /api/workspaces/:w/apps/:appId/members | none | shared/AppPeople.tsx:28 | **CORE** | Website only |
| `set_app_team_default` | Access | write | Set the team default role of an app | appId, role | {appId, teamDefault} | POST /api/workspaces/:w/apps/:appId/team-default | none | shared/AppPeople.tsx:36 | **CORE** | Website only |
| `set_assistant_maximum` | Access | write | Organization maximum level for an assistant (name passed as a variable) | assistant, data, apps | same shape as read_assistant_levels | POST /api/workspaces/:w/assistant-levels/organization | none | shared/AssistantLevels.tsx:12,36 | **CORE** | Website only; src/shared/AssistantLevels.tsx:17 `call(save, …)` |
| `set_my_assistant_limit` | Access | write | Person's own limit for an assistant (name passed as a variable) | assistant, data, apps | same shape as read_assistant_levels | POST /api/workspaces/:w/assistant-levels/mine | none | shared/AssistantLevels.tsx:12,52 | **CORE** | Website only |
| `summarize_records` | Database | read | Counts/aggregates over a table | typeId, groupBy?, metric?, + record query | {totals, groups, groupsTruncated, metric, scope} | — | tool @mcp.ts:111 | embed/main.tsx:208 | **CORE** | Widget name; website uses GET `/types/:typeId/aggregate` |
| `test_app_automation` | Automations | write | Run an isolated test of an automation | testInput shape | {id, status, testRun, message} | POST /api/workspaces/:w/app-services/automations/test | tool @automations.ts:70 | shared/AutomationsPage.tsx:75 | **AUTOMATION-ONLY** |  |
| `tool_reference_options` | App frame/runtime | read | Reference choices within an app's data scope | componentId, typeId, field, query, offset | {options, hasMore, offset} | GET /api/workspaces/:w/organization/components/:componentId/references/:typeId/:field?… | app-only tool @workspace-foundation.ts:189 | shared/TrackerRecordForm.tsx:11 | **CORE** | Also allowed on /public-app/call |
| `undo_app_change` | App frame/runtime | write | Undo the person's last add / duplicate / delete in the open app | request{componentId, viewId, undoId} | {status, undoId, label, rows, invalidated} | POST /api/workspaces/:w/organization/apps/undo | app-only tool @workspace-foundation.ts:194 | shared/FrontendCodeRuntime.tsx:238 | **CORE** | Background |

### 2a. Notes on the table

- **Website only (29 names, no MCP tool of that name):** archive_app_automation, call_connector, confirm_connector_review, control_app_monitoring, decide_app_access_request, delete_archived_item, detach_app_monitoring_task, disable_connector, dismiss_automation_alert, list_app_shares, list_automation_alerts, list_unassigned_automations, move_app_automation, prepare_app_update, propose_connector_response, read_access_grid_draft, read_app_access_requests, read_app_automation_options, read_app_update, read_connector_review, reject_external, replace_connector_credential, resolve_unassigned_automation, restore_app_automation, revoke_app_share, set_app_role, set_app_team_default, set_assistant_maximum, set_my_assistant_limit. In the widget these calls would fail as unknown tools. The connector ones are guarded by `!embedded` in `src/shared/ConnectorsPanel.tsx:40-53`; the guard was not checked call site by call site for the others.
- **Widget only (22 names, no website route in `foundation-client.ts`):** check_import, download_original, initialize_account, list_documents, list_tables, list_views, list_workspaces, open_app, open_tracker_preview, open_workspace, read_app_code, read_app_template_cards, read_app_template_guidance, read_app_template_media, read_connected_account, read_document_text, read_records, read_widget_part, record_versions, run_tracker_preview, search_documents, summarize_records. The website reaches the same data through the direct REST endpoints in section 3.
- **No operation the UI calls is without a server handler.** Every name has an MCP tool, a REST route, or both.
- `read_app_template` appears in the UI only inside an argument-routing array (`src/embed/main.tsx:251`); there is no call site. `read_app_template_guidance` is only named in text for the assistant (`src/shared/app-design.ts:41`).
- `read_app_service_review` / `confirm_app_service_review` are shared: on the website they serve **app sharing** reviews (keep) and automation reviews; the MCP tools accept only automation kinds (`automation_setup`, `automation_recipe`, `automation_control`, `monitoring`, `action`).
- `approve_waiting_review` / `decline_waiting_review` / `read_waiting_review` take a `source` of `automation`, `workspace`, `code` or `run`; only `workspace` survives the removal.
- `save_access_grid`: the website route saves directly; the MCP tool of the same name only prepares a review and returns `reviewUrl`.
- Judgment call to confirm with the owner: the **code lab** (`FoundationPanel`, shown under the title "Automations") and **app functions** (`run_code`, `list_code_runs`, `inspect_code_run`, `cancel_code_run`, `confirm_code_changes`, `prepare_run_artifact`, `list_functions`, `read_function_revision`, `preview_function`, `confirm_function`, `discard_function_preview`, `invoke_function`, `invoke_component_function`, `list_execution_grants`, `revoke_execution_grant`, `prepare_execution_control`, `confirm_execution_control`, `list_code_schedules`, `pause_code_schedule`) are classified AUTOMATION-ONLY. `invoke_component_function` is called from the app editor's "Run" button (`src/shared/ComponentEditor.tsx:61`), which is otherwise a kept page.
- `prepare_app_action` (an app step that sends e-mail or calls a connector) is reachable only from `AutomationsPage` (`src/shared/AutomationsPage.tsx:146`). The owner wants apps to keep sending e-mail and calling connectors, so that capability needs a home that is not the Automations page.

### 2b. Change kinds sent through the generic prepare operations

`prepare_workspace_change` (and the older `prepare_change` / `POST /previews`) carry an `operation.kind`. The backend must accept every kind the UI sends. Best-effort list with the sending file:

| kind | sent from | class |
|---|---|---|
| `save_component` | shared/ComponentEditor.tsx:58 | CORE |
| `copy_component` (has `copyAutomations` flag) | shared/AppDuplicateDialog.tsx:11; shared/ComponentEditor.tsx:63 | CORE |
| `archive_component` | shared/ArchivedItems.tsx:32; shared/ComponentEditor.tsx:64; shared/HomePanel.tsx:93; shared/ProjectSettings.tsx:14 | CORE |
| `move_component` | shared/ProjectsPanel.tsx:65 | CORE |
| `set_component_access`, `set_project_access` | shared/ProjectSharing.tsx:10 | CORE |
| `create_node`, `rename_node` | shared/CreationCenter.tsx:31; shared/ProjectsPanel.tsx:62 | CORE |
| `archive_node` | shared/ProjectSettings.tsx:15; shared/ProjectsPanel.tsx:51 | CORE |
| `save_scope` | shared/ProjectsPanel.tsx:60 | CORE |
| `apply_component_records` | shared/TrackerRecordForm.tsx:11 (also allowed on `/public-app/call`) | CORE |
| `edit_component_record` | shared/ComponentRuntime.tsx:10 | CORE |
| `archive_record` | shared/FrontendCodeRuntime.tsx:188 | CORE |
| `create_record`, `update_record` | web/main.tsx (legacy record form) | CORE (legacy) |
| `bulk_records` | shared/BulkImport.tsx:39; shared/WorkspaceViews.tsx:31 | CORE |
| `create_type`, `update_type` | web/main.tsx:216; embed/main.tsx:285 | CORE |
| `migrate_type` | shared/SchemaMigration.tsx:6 | CORE |
| `database_changes` | shared/DatabasePanel.tsx:47 | CORE |
| `restore_archived_schema` | shared/ArchivedItems.tsx:48 | CORE |
| `create_view`, `update_view` | shared/WorkspaceViews.tsx:13 | CORE |
| `document_controls` | shared/DocumentControls.tsx:4 | CORE |
| `prefer_record_fact`, `retract_record_fact` | shared/ProjectRecordsPanel.tsx:17 | CORE |
| `unlink_project_record` | shared/ProjectRecordsPanel.tsx:18 | CORE |
| `propagate_linked_values`, `unlink_cross_table_identity` | shared/CrossTableLinksPanel.tsx:7 | CORE |
| `revoke_table_mapping` | shared/TableMappingsPanel.tsx:7 | CORE |
| `install_template` | web/main.tsx:191 (legacy) | CORE (legacy) |
| `adopt_template`, `upgrade_template` | web/TemplateUpgrades.tsx:6 (dead file) | CORE (dead) |
| `set_workspace_policy` | web/WorkspacePolicy.tsx:6 (dead file) | CORE (dead) |
| `request_review` | web/ReviewInbox.tsx:8 (dead file) | CORE (dead) |
| `create_collection_link` | shared/ResourcesPanel.tsx:24 | EXCHANGE |
| `revoke_collection_link` | shared/CollectionsPanel.tsx:9; shared/HomePanel.tsx:93 | EXCHANGE |
| `accept_collection_response` | shared/CollectionsPanel.tsx:9 | EXCHANGE |
| `accept_exchange_file`, `accept_exchange_submission` | shared/ExchangesPanel.tsx:28 | EXCHANGE |
| `extend_exchange`, `revoke_exchange` | shared/ExchangesPanel.tsx:27 | EXCHANGE |
| `reply_exchange` | shared/ExchangesPanel.tsx:30 | EXCHANGE |
| `publish_exchange_clarification` | shared/ExchangesPanel.tsx:31 | EXCHANGE |
| `save_exchange_email_default` | shared/ExchangesPanel.tsx:37 | EXCHANGE |
| `send_exchange_email` | shared/ExchangesPanel.tsx:40 | EXCHANGE |
| `accept_submission` | web/ExchangeSettings.tsx:12 (dead file) | EXCHANGE (dead) |
| `create_automation_template` | shared/CreationCenter.tsx:28 | AUTOMATION-ONLY |
| `create_automation`, `remind_me` | web/main.tsx:219 (legacy form, no opener) | AUTOMATION-ONLY |

No UI code was found that sends a change kind creating an exchange (room or update); `ExchangesPanel` only manages existing ones. Creation appears to go through assistant tools; the exchange appendix is the reference for that flow.

### 2c. Website routes that exist in `foundation-client.ts` but that no UI code calls (33)

These are dead client routes; a rebuild need not serve them for the UI's sake (some are still used as assistant tools):

cancel_app_action_run, confirm_code_schedule, confirm_execution_grant, control_app_automation, disconnect_automation_runner, explain_effective_access, find_field_candidates, find_identity_candidates, install_app_template, list_app_actions, list_app_commands, list_app_undo, list_exchange_emails, list_exchange_notifications, list_execution_approvals, list_field_changes, list_pending_changes, list_workspace_previews, maintain_workspace_records, pause_app_action, prepare_record_backfill, read_app_action_runs, read_app_automation_history, read_app_monitoring, read_automation_agenda, read_record_evidence, read_shared_identity, read_template_installation, read_workspace_home, retry_automation_work, run_app_action, run_app_command, update_effective_access.

## 3. REST endpoints

Endpoints the UI fetches directly (not through the operation table). The website routes behind each operation are in the "website route" column of section 2 and are not repeated here. `:w` = workspace id; `W` = `/api/workspaces/:w`.

### 3a. Session API (cookie + CSRF, through `api()`)

| method | path | purpose | UI caller | class | notes |
|---|---|---|---|---|---|
| GET | `/api/me` | Signed-in user `{user{id,name,email,first_name,last_name}, csrf, workspaces}`; re-read on focus and every 30 s | web/main.tsx:136; web/Invitations.tsx:20; web/PublicApp.tsx:29; public/start.js | CORE | Source of the CSRF token |
| POST | `/api/account/initialize` | First-use account / workspace bootstrap | web/main.tsx:136 | CORE | Response unverified |
| GET | `/api/config` | Public configuration `{frameUrl, simpleApps, brand, demo}` | web/main.tsx:143 | CORE | No session needed |
| GET | `/api/apps/resolve` | Resolve an `/apps/:appId…` address to workspace + app | web/main.tsx:140; shared/StandaloneApp.tsx:38 | CORE | Request headers `X-App-Location`, `X-App-Browser` |
| GET | `/api/account/home` | Home list of apps and resources (first paint; started by `public/start.js`) | web/main.tsx:142 | CORE | Same data as `read_account_home` |
| POST | `/api/account/home` | Home list with filter / paging arguments | web/main.tsx:180 | CORE | |
| POST | `/api/telemetry/ux` | UX timing samples `{samples}` | web/main.tsx:87 | CORE | Background; optional |
| POST | `/api/account/profile` | Save first and last name | web/AccountProfile.tsx:4 | CORE | |
| GET | `/api/account/subscription` | Read plan / billing state | web/Subscription.tsx:4 | CORE | |
| POST | `/api/account/subscription/:action` | Start checkout or open the billing portal (`checkout`, `portal`) | web/Subscription.tsx:5 | CORE | Returns a redirect URL (unverified) |
| POST | `/api/support` | Send a support message `{subject, message}` | web/SupportForm.tsx:4 | CORE | |
| POST | `/api/workspaces` | Create a workspace `{name}` | web/main.tsx:215 | CORE | |
| GET | `/api/templates` | Old template list | web/main.tsx:158 | CORE | Legacy mode only |

### 3b. Per workspace (cookie + CSRF, through `api()`)

| method | path | purpose | UI caller | class | notes |
|---|---|---|---|---|---|
| GET | `W/types` | Tables and fields | web/useWorkspaceMetadata.ts:14; web/main.tsx:180 | CORE | Widget: `list_tables` |
| GET | `W/views` | Saved views | web/useWorkspaceMetadata.ts:14 | CORE | Widget: `list_views` |
| GET | `W/types/:typeId/records?…` | Records page with filter, sort, search | web/main.tsx:152,163 | CORE | Widget: `read_records` |
| GET | `W/types/:typeId/aggregate?…` | Grouped counts / sums | web/main.tsx:153 | CORE | Widget: `summarize_records` |
| GET | `W/types/:typeId/references/:field?q&offset` | Options for a reference field | web/main.tsx:168,188 | CORE | Same route as `reference_options` |
| GET | `W/records/:id/versions[?offset]` | Record version history | web/main.tsx:188,197,231 | CORE | Widget: `record_versions` |
| POST | `W/records/:id/state` | Submit / approve a record `{expectedVersion, state, meaning}` | web/main.tsx:231 | CORE | Legacy record form |
| GET | `W/documents` | Document list | web/main.tsx:156,159,162 | CORE | Widget: `list_documents` |
| POST | `W/documents/preview` | Upload preview `{filename, mime, base64, ai, documentId?, expectedVersion?}` | web/main.tsx:218 | CORE | Same route as `preview_document_upload` |
| GET | `W/documents/:versionId/text[?offset]` | Extracted document text, paged | web/main.tsx:192,194 | CORE | Widget: `read_document_text` |
| GET | `W/documents/:versionId/download` | Original file (link `href`) | web/main.tsx:192 | CORE | Widget: `download_original` |
| POST | `W/documents/:versionId/review` | Controlled-document review `{state, meaning, expectedVersion, confirmed}` | web/main.tsx:193 | CORE | |
| POST | `W/documents/:versionId/acknowledge` | Read-and-understood acknowledgement | web/main.tsx:193 | CORE | |
| GET | `W/search?q=` | Document search | web/main.tsx:192 | CORE | Widget: `search_documents` |
| POST | `W/import-check` | Validate a bulk import before preview | web/main.tsx:196 | CORE | Widget: `check_import` |
| POST | `W/previews` | Prepare a record / table change | web/main.tsx:164 | CORE | Same route as `prepare_change` |
| POST | `/api/previews/:id/commit` | Commit a preview `{digest, confirmed:true}` | web/main.tsx:233 | CORE | Same route as `commit_change` |
| DELETE | `/api/previews/:id` | Discard a preview | web/main.tsx:233 | CORE | Same route as `discard_preview` |
| GET | `W/history?offset&action` | Old audit list | web/main.tsx:156,159,198 | CORE | Legacy "activity" tab, which has no navigation entry |
| GET | `W/members` | Members and roles | web/main.tsx:155,156,159; web/Invitations.tsx:9 | CORE | |
| POST | `W/members` | Set a member's role, visible tables, hidden fields, assistant use | web/main.tsx:220; web/DatabaseAccess.tsx:8 | CORE | |
| GET | `W/members/:userId/removal` | What removing the person would affect (includes an automations count) | web/RemoveMember.tsx:13 | CORE | |
| DELETE | `W/members/:userId` | Remove a member | web/RemoveMember.tsx:16 | CORE | |
| POST | `W/members/:userId/organization-role` | Make owner / member | web/Invitations.tsx:11 | CORE | |
| GET | `W/invitations` | Pending invitations | web/Invitations.tsx:9 | CORE | |
| POST | `W/invitations` | Create an invitation `{label, role, accessRules, days:7, confirmed}` | web/Invitations.tsx:12 | CORE | |
| GET | `W/invitations/resources` | Apps / projects that can be granted in an invitation | web/Invitations.tsx:9 | CORE | |
| POST | `W/invitations/:id/revoke` | Revoke an invitation | web/Invitations.tsx:13 | CORE | |
| GET | `W/apps/:appId/access-requests` | Access requests for an app | shared/AppAccess.tsx:18 | CORE | Same route as `read_app_access_requests` |
| POST | `W/apps/:appId/access-requests` | Ask for access `{role}` | shared/AppAccess.tsx:19,30 | CORE | |
| GET | `W/apps/:appId/access-requests/:requestId` | One request | shared/AppAccess.tsx:41 | CORE | |
| POST | `W/apps/:appId/access-requests/:requestId` | Approve / decline `{approve}` | shared/AppAccess.tsx:43 | CORE | Same route as `decide_app_access_request` |
| GET | `W/apps/:appId/code/:digest` | App code by content digest (long-lived cache) | shared/app-code.ts:14,20 | CORE | Widget: `read_app_code` |
| GET | `W/grants` | Old automation permissions | web/main.tsx:156,159,221 | AUTOMATION-ONLY | Still fetched when the Settings tab opens |
| POST | `W/grants` | Save an old automation permission | web/main.tsx:221 | AUTOMATION-ONLY | Form has no opener |
| GET | `W/automations` | Old scheduled jobs | web/main.tsx:156,159 | AUTOMATION-ONLY | |
| GET | `W/runs` | Old job runs | web/main.tsx:156,159 | AUTOMATION-ONLY | |
| POST | `W/automations/:id/pause` | Pause / resume an old job | web/main.tsx:204; shared/StandaloneApp.tsx:79 | AUTOMATION-ONLY | |

### 3c. Sign-in and account security

| method | path | purpose | UI caller | class | notes |
|---|---|---|---|---|---|
| GET | `/auth/login[?returnTo=…\|?join=1]` | Server-rendered sign-in / sign-up (navigation, not fetch) | web/main.tsx:172-173,210; shared/StandaloneApp.tsx:58; web/Invitations.tsx:22; web/PublicApp.tsx:30; web/AccountSecurity.tsx:6 | CORE | |
| POST | `/auth/logout` | End the session | web/main.tsx:173,210 | CORE | |
| POST | `/auth/demo` | Start a demo session | web/main.tsx:172 | CORE | Only when `config.demo` |
| GET | `/auth/security` | Password / security state | web/AccountSecurity.tsx:5 | CORE | |
| POST | `/auth/security` | Change password or other security action `{action, currentPassword, newPassword?}` | web/AccountSecurity.tsx:6 | CORE | |
| GET | `/auth/mfa` | Two-step sign-in state | web/MfaSettings.tsx:4 | CORE | |
| POST | `/auth/mfa` | Enable / disable two-step sign-in `{action, password, code}` | web/MfaSettings.tsx:5 | CORE | |
| GET | `/auth/connections` | Connected assistants (ChatGPT / Claude authorisations) | web/Connections.tsx:6 | CORE | |
| POST | `/auth/connections/revoke` | Revoke an assistant connection `{family}` | web/Connections.tsx:7 | CORE | |

### 3d. Public and token pages (no session cookie needed unless stated)

| method | path | purpose | UI caller | class | notes |
|---|---|---|---|---|---|
| POST | `/public-app/call` | Shared-app link: `{name, args}` with header `X-TrialAgents-Share` | web/PublicApp.tsx:16 | CORE | Allow-list in section 1, item 16 |
| POST | `/api/app-invitation/accept` | Signed-in person accepts an app invitation `{token}` | web/PublicApp.tsx:30 | CORE | Session + CSRF |
| GET | `/api/invitation` | Read a workspace invitation (header `X-Trialy-Invitation`) | web/Invitations.tsx:19 | CORE | |
| POST | `/api/invitation` | Accept it `{confirmed:true}` | web/Invitations.tsx:21 | CORE | Session + CSRF |
| GET | `/external-data?page=` | Collection / shared-data link page (header `X-Trialy-Link`) | web/PublicExchange.tsx:7,12 | EXCHANGE | |
| POST | `/external-data?page=` | Submit a collection response | web/PublicExchange.tsx:13 | EXCHANGE | |
| GET | `/external-exchange` | Recipient page state (header `X-Trialy-Exchange`) | web/RecipientExchange.tsx:30 | EXCHANGE | |
| GET | `/external-exchange/returned` | State after a returned submission | web/RecipientExchange.tsx:34 | EXCHANGE | |
| POST | `/external-exchange/verify` | Send an e-mail verification code | web/RecipientExchange.tsx:50 | EXCHANGE | |
| POST | `/external-exchange/verify/confirm` | Confirm the code; returns the session value for `X-Trialy-Exchange-Session` | web/RecipientExchange.tsx:51 | EXCHANGE | |
| POST | `/external-exchange/acknowledge` | Acknowledge receipt / terms | web/RecipientExchange.tsx:64; web/RecipientRoom.tsx:53,55 | EXCHANGE | |
| POST | `/external-exchange/files` | Upload a file | web/RecipientExchange.tsx:42; web/RecipientRoom.tsx:38 | EXCHANGE | |
| DELETE | `/external-exchange/files/:id` | Remove an uploaded file | web/RecipientExchange.tsx:79 | EXCHANGE | |
| POST | `/external-exchange/draft` | Save a draft answer | web/RecipientExchange.tsx:80 | EXCHANGE | |
| POST | `/external-exchange/submit` | Submit the response | web/RecipientExchange.tsx:81 | EXCHANGE | |
| POST | `/external-exchange/messages` | Send a message / question | web/RecipientExchange.tsx:88 | EXCHANGE | |
| GET | `/external-exchange/documents/:versionId` | Download a shared document | web/RecipientExchange.tsx:41; web/RecipientRoom.tsx:30 | EXCHANGE | |
| GET | `/external-exchange/logo?…` | Sender logo (image) | web/RecipientExchange.tsx:46 | EXCHANGE | |
| POST | `/external-exchange/views` | Room: open a document view (returns a view id) | web/RecipientRoom.tsx:31 | EXCHANGE | |
| GET | `/external-exchange/view/:versionId` | Room: document content for the viewer | web/RecipientRoom.tsx:31 | EXCHANGE | |
| POST | `/external-exchange/views/:viewId` | Room: report seconds viewed `{seconds}` | web/RecipientRoom.tsx:34 | EXCHANGE | |
| GET | `/external-exchange/search?q=` | Room: search documents | web/RecipientRoom.tsx:37 | EXCHANGE | |
| POST | `/external-exchange/questions` | Room: ask a question | web/RecipientRoom.tsx:63 | EXCHANGE | |
| POST | `/external-exchange/asks` | Room: answer a request | web/RecipientRoom.tsx:87 | EXCHANGE | |

The server also serves `GET /external-exchange/messages`, `/exchange-content/…` and `/exchange-unsubscribe/…`; those are reached from e-mail links, not from UI code.

### 3e. Frames, assets and page routes

| method | path | purpose | UI caller | class | notes |
|---|---|---|---|---|---|
| GET | `/frontend/frame?v=…` | The isolated app frame document (iframe `src`, also prefetched) | web/main.tsx:99-102; shared/FrontendCodeRuntime.tsx:347 | CORE | Served with a sandboxing content-security policy; URL comes from `/api/config` |
| GET | `/widget-parts/<file>` | Lazy script parts of the widget (integrity-checked) | embed/late-part.tsx:34 | CORE | Fallback: tool `read_widget_part` |
| GET | `/template-cards/<channel>/<id>/<version>/<digest>.jpg` | Template card images | shared/template-gallery.ts:39; embed/main.tsx:127 | CORE | |
| GET | `/api/app-templates/:id/:version/{screenshot\|card\|preview}[?d=digest]` | Template screenshots / previews | shared/template-gallery.ts:37; shared/TemplateCatalog.tsx:59,66,82 | CORE | |
| GET | `/save-preview…` | Guest "save this preview" link (URL supplied by the server as `saveUrl`) | shared/GuestPreview.tsx:14 | CORE | |
| GET | `/apps/:appId…`, `/shared-app`, `/join-app`, `/join`, `/collect`, `/exchange` | Page routes that must return the single-page app | web/main.tsx:238 | CORE (`/collect`, `/exchange`: EXCHANGE) | |

### 3f. Endpoints used only by UI files that nothing imports (dead code)

| method | path | UI file | class |
|---|---|---|---|
| GET, POST | `W/access-rules` | web/AccessRules.tsx:5,7 (+ web/FolderAccess.tsx, imported only by it) | CORE (dead) |
| GET, POST | `W/exchange` | web/ExchangeSettings.tsx:8,11 | EXCHANGE (dead) |
| POST | `W/exchange/:id/revoke` | web/ExchangeSettings.tsx:12 | EXCHANGE (dead) |
| GET | `W/exchange/files/:id` | web/ExchangeSettings.tsx | EXCHANGE (dead) |
| POST | `W/exchange/files/:id/preview` | web/ExchangeSettings.tsx:12 | EXCHANGE (dead) |
| GET | `W/inbox` | web/ReviewInbox.tsx:4 | CORE (dead) |
| GET | `W/reviewers` | web/ReviewInbox.tsx:4 | CORE (dead) |
| POST | `W/reviews/:id/decision` | web/ReviewInbox.tsx:10 | CORE (dead) |
| POST | `W/inbox/:id/read` | web/ReviewInbox.tsx:12 | CORE (dead) |
| GET | `W/template-upgrades` | web/TemplateUpgrades.tsx:5 | CORE (dead) |

`src/web/WorkspacePolicy.tsx` is also unimported (it only sends the `set_workspace_policy` change kind).

## 4. Automation UI to remove

### 4a. Files that exist only for automations

| file | what it is |
|---|---|
| `src/shared/AutomationsPage.tsx` | The Automations page: list, detail, editor, test, alerts, unassigned items, legacy monitors |
| `src/shared/AutomationScheduleEditor.tsx` | Schedule / trigger editor |
| `src/shared/AutomationSettings.tsx` | `AutomationBoundary`, `AutomationSetupReview` |
| `src/shared/AppAutomationFeatures.tsx` | Recipe features and `RecipeApprovalReview` |
| `src/shared/AppMonitoringPanel.tsx` | Research monitor panel |
| `src/shared/RecipeChoices.tsx` | "Optional automations" choices; imported by `DataAccessStep.tsx` |
| `src/shared/ChatGPTConnector.tsx` | `AssistantConnector` runner cards (ChatGPT / Claude background research); imported by `ConnectorsPanel.tsx` |
| `src/shared/WorkerIcon.tsx` | Icon used only by `ChatGPTConnector` and `AutomationsPage` |
| `src/shared/FoundationPanel.tsx` | Code lab (title "Automations"): runs, functions, grants, schedules; imported by `StandaloneApp.tsx`, home screens and the late-page lists |
| `src/web/AutomationRecord.tsx` | Old automation form |
| `src/shared/schedules.ts` | Schedule helpers; not imported by UI code (shared with the server) |
| `src/shared/ui/setup-editor.css` | Automation editor styles; imported at `src/web/main.tsx:30` |

Also: automation selectors inside `src/shared/ui/design.css`, `src/shared/ui/data-access.css`, `src/shared/ui/app-pages.css`; lazy-page exports at `src/web/late-pages.ts:19,25,26` and `src/embed/late-pages.tsx:9`.

Routes: `?tab=automations` (with `appId`, `serviceApp`, `automationId`, `automationKind`, `automationMode`), `?tab=apps&serviceReview=<id>` when the review is an automation review, old `?tab=legacy-automations` and `?tab=code`.

Because "UI must stay exactly as is, just remove automations", every item in 4b is a visible change to a kept page and needs an explicit decision (remove the element, or keep it and have the backend return nothing).

### 4b. Automation content inside pages that stay

| file:line | what is shown / done |
|---|---|
| `src/shared/ui/WorkspaceShell.tsx:16,23` | `Destination` type and the sidebar entry "Automations" |
| `src/shared/ui/WorkspaceShell.tsx:30-33` | `resetAutomationRoute`; old "New" menu item "Automation" |
| `src/web/main.tsx:59,65,66,74` | Lazy imports of the automation pages |
| `src/web/main.tsx:90-91` | `waitingReviewPath`: reviews with source `automation` go to `?tab=apps&serviceReview=` |
| `src/web/main.tsx:110` | Tab allow-list contains `automations`, `legacy-automations`, `code` |
| `src/web/main.tsx:120-122` | `legacyAutomations` state |
| `src/web/main.tsx:156,159` | Loads `/automations`, `/runs`, `/grants` |
| `src/web/main.tsx:173` | Sidebar selection for the Automations tab |
| `src/web/main.tsx:177` | `AppServicesPanel` prop `onAutomations` |
| `src/web/main.tsx:180` | `HomePanel` prop `onLegacyAutomations` |
| `src/web/main.tsx:203` | Renders `AutomationsPage` |
| `src/web/main.tsx:204` | Old automations list with runs and pause |
| `src/web/main.tsx:214,219,227,236` | Old automation form and its preview text |
| `src/embed/main.tsx:42,54` | Lazy imports |
| `src/embed/main.tsx:137` | Handles the `platform:automations` app link |
| `src/embed/main.tsx:177,213` | `automationsRevision` refresh counter |
| `src/embed/main.tsx:183,191` | Install notice "App added. Automation setup continues in the background." |
| `src/embed/main.tsx:220-221` | Tool results that open the `automations` / `review` screens |
| `src/embed/main.tsx:248,264,267` | Automation review through `AppServicesPanel` |
| `src/embed/main.tsx:251` | Sidebar selection; notice button "View Automations" |
| `src/embed/main.tsx:252` | Guest text mentioning automations |
| `src/embed/main.tsx:262` | `onLegacyAutomations` |
| `src/embed/main.tsx:271-272` | Renders `AutomationsPage` |
| `src/embed/Connectors.tsx:6-7` | Argument shims for runner control and service reviews |
| `src/shared/ConnectorsPanel.tsx:25-26` | Reads `read_automation_connector` for `chatgpt` and `claude`; search text "background research" |
| `src/shared/ConnectorsPanel.tsx:41` | Renders the two `<AssistantConnector>` runner cards (`ty-assistant-connectors`) at the top of the Connectors page |
| `src/shared/DataAccessStep.tsx:1,6,26,30,48-50` | Install popup: "Optional automations" rows (`RecipeChoices`), recipient, runner choice, `automationNote` |
| `src/shared/DataAccessStep.tsx:59,68,73-75` | Change popup: automations added / removed rows |
| `src/shared/AppServicesPanel.tsx:1-6,8` | Imports and `triggerLabel` |
| `src/shared/AppServicesPanel.tsx:16,18,19` | Review screens for kinds `automation_setup`, `automation_recipe`, `monitoring`, and action ("Enable action") |
| `src/shared/AppServicesPanel.tsx:28` | "Automations" section with the button "Manage app automations" |
| `src/shared/LogsPanel.tsx:16` | Category filter option "Automations" and the run-outcome select (queued, running, skipped, no_update, partial, blocked, waiting…) |
| `src/shared/LogsPanel.tsx:19` | Labels for `automation.archived_with_app`, `automation.restored_disabled` |
| `src/shared/LogsPanel.tsx:27` | Automation icon and the "· automation" origin tag |
| `src/shared/ui/HomeView.tsx:9,10,29,31` | Home filter button for kind `automation` and its empty-state text |
| `src/shared/HomePanel.tsx:27,85` | `onLegacyAutomations`; source `function` opens the code lab screen |
| `src/shared/HomePanel.tsx:93,94` | Source `legacy`: "Existing scheduled job… Manage scheduled jobs"; delete / duplicate texts mentioning automations |
| `src/shared/StandaloneApp.tsx:32-33,59` | Install notice and "View Automations" |
| `src/shared/StandaloneApp.tsx:54-55` | Automation review redirect |
| `src/shared/StandaloneApp.tsx:66` | `FoundationPanel` for source `function` |
| `src/shared/StandaloneApp.tsx:68,77-79` | `LegacyApp`: pause through `/automations/:id/pause` |
| `src/shared/app-links.ts:6-7,27,44-49` | `platform:automations` link target |
| `src/shared/frontend-frame.ts:78` | Frame accepts `platform:(access\|logs\|automations)` links |
| `src/embed/AppNavigation.tsx:16` | App header link to Automations |
| `src/shared/app-route.ts:34` | Tab allow-list |
| `src/shared/ArchivedItems.tsx:5,6,11` | Archive kind `automations` |
| `src/shared/ArchivedItems.tsx:39-45` | `restore_app_automation` |
| `src/shared/ArchivedItems.tsx:55,72,74` | Texts about archived automations |
| `src/shared/AccessPanel.tsx:14,22,72` | Scope kinds `workflow` / `automation` |
| `src/shared/AccessPanel.tsx:88,94,102` | Texts mentioning automations |
| `src/shared/AppDuplicateDialog.tsx:5-13` | Checkbox "Include automations" (`copyAutomations`) |
| `src/shared/AppUpdate.tsx:24,27,42,44` | Update review rows about automations |
| `src/shared/ProjectSettings.tsx:14,15` | Archive texts mentioning automations |
| `src/web/RemoveMember.tsx:3,6,7` | Automations count in the removal impact |
| `src/shared/AssistantLevels.tsx:8` | Level description mentioning automations |
| `src/shared/CreationCenter.tsx:28,32,34`; `src/shared/tool-templates.ts:1,18,19`; `src/shared/creation.ts:7` | Automation templates (`due-report`, `quality-report`) in the old creation flow |
| `src/shared/TemplateCatalog.tsx:36` | Stores `automationStatus` in sessionStorage `trialy:automation-install:` after install |
| `src/shared/template-gallery.ts:14-21,27` | "Radar" templates whose summaries promise weekly / monthly research digests |
| `src/shared/PendingChanges.tsx:22-23,53`; `src/shared/WaitingReviewPage.tsx:11` | Waiting-review source `automation` |
| `src/shared/WorkspaceView.tsx:4` | `automationId` / `automationKind` in the view context sent to the assistant |
| `src/shared/ui/Icon.tsx:19` | Automation icon |
| `src/shared/schema.ts:59` | `create_automation` change kind |
| `src/shared/ComponentEditor.tsx:61` | "Run" button calling `invoke_component_function` |
| `src/web/ReviewInbox.tsx:12` | Dead file |

### 4c. Automation fields inside responses that kept pages read

A rebuilt backend should omit these or return them empty:

- `read_data_access`: `automations`, `automationRunners`, `automationRecipient`, `automationUnavailable`.
- `read_account_home`: items of kind `automation`; `move_tool` source `function` / `legacy`.
- `read_workspace_activity`: category `automation`, worker origin.
- `list_archived_items`: kind `automations`.
- Install / save receipt: `automationStatus`; `approve_workspace_change` input `installation.automations`.
- `read_app_update` / `prepare_app_update`: automation rows; `W/members/:userId/removal`: automations count.
- Template catalogue (`list_app_templates`, `read_app_template`): recipe / digest promises in the "radar" templates.

## 5. App frame protocol

The app runs in a sandboxed iframe: `src/shared/FrontendCodeRuntime.tsx:347` renders `<iframe sandbox="allow-scripts" (optionally + allow-popups allow-popups-to-escape-sandbox) referrerPolicy="no-referrer">` with `src={frameUrl}` on the website and in ChatGPT, or `srcDoc={platform.frameDocument}` in Claude. The frame script is `src/shared/frontend-frame.ts`. Every message is `{kind, channel, …}`; the channel value ties a frame to its host instance. The frame has no network access of its own: all data goes through the host.

### 5a. Frame to host

| kind | payload | host handling (FrontendCodeRuntime.tsx line) |
|---|---|---|
| `trialy.ready` | none | 291: reset and send `trialy.render` |
| `trialy.engine` | status `loaded` / `mismatch` / `unavailable` / `warm` | 293: engine state, fallbacks |
| `trialy.viewport` | `{width: phone\|panel\|wide, coarse}` | 294: stored and sent with the next request |
| `trialy.link` | `{href}` | 298-299: `platform:access` opens the Access panel; other links navigate |
| `trialy.integration` | `{role}` | 300: opens the integration dialog (`read_app_integration`, `choose_integration_source`) |
| `trialy.open` | `{role, recordId?}` | 301: `resolve_app_open` then navigate |
| `trialy.document` | `{action:'upload', context}` | 302: upload dialog (`preview_document_upload`, `commit_change`) |
| `trialy.dirty` | `{dirty}` | 303: unsaved-changes guard |
| `trialy.approve` | `{action: bound-batch \| tracker:create \| save-layout}` | 304: starts the save / approve flow |
| `trialy.notice` | `{message}` | 305: toast |
| `trialy.local` | `{html, css, state, ms, notice?, context?}` | 307-309: locally rendered step; a changed context calls `set_app_context` |
| `trialy.reads` | `{id, reads[up to 12], prefetch?}` | 311-316: `read_app_data`, answered with `trialy.reads-result` |
| `trialy.rendered` | none | 296, 317: timing sample |
| `trialy.footer` | `{footer}` | 318 |
| `trialy.state` | `{state}` | 319: remembered state; triggers prefetch |
| `trialy.resize` | `{height}` | 320: iframe height |
| `trialy.event` | `{event{kind, action, value, form}, state}` | 321: `run(event)` which calls `run_component_frontend` |

### 5b. Host to frame

| kind | payload | sent at (FrontendCodeRuntime.tsx) / handled at (frontend-frame.ts) |
|---|---|---|
| `trialy.render` | `{fresh, html (max 200,000 chars), css (max 50,000), controls, connected, state, tracker, navigationOnly, fill, browser?, verify?, appLinks, appOrigin, linkContext}` | 162 / 277 |
| `trialy.cache` | `{tracker}` | 158 / 262 |
| `trialy.save-start` | `{cells?}` | 166, 260 / 263 |
| `trialy.save-failed` | `{message}` | 229 / 265 |
| `trialy.save-idle` | `{blocked}` | 232, 281 / 275 |
| `trialy.server-idle` | `{failed}` | 232 / 274 |
| `trialy.reads-result` | `{id, results \| failed}` | 315-316 / 273 |
| `trialy.action` | `{action: save-edits \| discard-edits \| save-layout \| discard-layout}` | host toolbar / 276 |

### 5c. Backend operations the host calls for the frame

| operation | when (FrontendCodeRuntime.tsx line unless stated) |
|---|---|
| `run_component_frontend` | 117: open, click, change, submit, refresh, prefetch |
| `read_app_code` (widget) or `GET W/apps/:appId/code/:digest` (website) | 104: fetch code the server says the browser lacks |
| `read_project_component` | 129: app definition and version |
| `check_component_access` | 136: access re-check on focus and every 30 s |
| `save_app_records` | 190: direct row saves with `requestKey` |
| `undo_app_change` | 238 |
| `commit_change` / `confirm_workspace_change` (widget: `approve_workspace_change`) | 253-254: approve a prepared change or install |
| `resolve_app_open` | 301 |
| `set_app_context` | 309 |
| `read_app_data` | 314 |
| `discard_workspace_preview` / `discard_preview` | 342-345 |
| `list_tool_tables`, `tool_reference_options`, `prepare_workspace_change` | `src/shared/TrackerRecordForm.tsx` (record form opened from the frame) |
| `read_app_integration`, `choose_integration_source` | integration dialog |
| `preview_document_upload`, `commit_change`, `discard_preview` | document upload dialog |

Request shape (`frontendRequest`, `src/workspace/frontend.ts:5`): `{viewId?, componentId? | previewId?, expectedVersion?, route?, requestKey?, browser{source, have[up to 16 digests]}?, viewport{width, coarse}?, state, event{kind: open|click|change|submit|command|refresh, action, value, form}}`.

Error codes the host handles specifically: `runtime_busy`, `app_view_expired`, `app_view_incompatible`, `component_changed`, `manifest_stale`, `stale_value`, `stale_version`, `component_archived`, `temporary`.

## 6. Counts

**Operations (section 2): 167 distinct names**

| class | count |
|---|---|
| CORE | 112 |
| EXCHANGE | 7 |
| AUTOMATION-ONLY | 48 |

- 19 of the 48 AUTOMATION-ONLY names are the code lab and app functions (judgment call, see 2a); 29 are automations, monitors, recipes, runners, alerts and app actions.
- EXCHANGE is small because exchange writes travel as change kinds through the CORE operation `prepare_workspace_change` (section 2b: 11 live exchange kinds).
- 29 names are website-only, 22 widget-only, 116 available in both hosts.
- 33 further website routes exist in `foundation-client.ts` with no UI caller.

**REST endpoints (section 3, method + path pairs fetched by live UI code)**

| class | count |
|---|---|
| CORE | 68 |
| EXCHANGE | 22 |
| AUTOMATION-ONLY | 5 |
| total | 95 |

The six page routes in 3e are counted one each (4 CORE, 2 EXCHANGE). Several CORE rows duplicate a route already counted as an operation (noted "same route as …").

Dead-code endpoints (3f) are not included in those totals: 12 method + path pairs in 4 unimported files.
