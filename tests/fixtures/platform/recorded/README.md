# Recorded answers of the current server

These files are step 1 of §14.3 of `docs/scopes/platform-rebuild-2026-12-17/TECHNICAL_SCOPE.md`: request/response pairs of the
server as it is **before** the rebuild, for every kept operation of the interface listed in `appendix-a-ui-operations.md`.
The new router is compared against them by keys and value types.

## How they were produced

```
APP_DESIGN_CHECKS=off node --no-wasm-code-gc --import tsx scripts/record-fixtures.ts
```

- Source commit: `bcc85e92106bbb37ce02920517e9ac6a40997223` (the recorder reads the working tree; the old server, its tests and migrations were not changed).
- The recorder builds the old Express application in-process (`baseApp`, `addApi`, `errors` of `src/server/app.ts`) on PGlite
  with every migration and `ops/runtime-role.sql`, as the restricted `trialy_runtime` role. Requests go through `supertest`;
  no port is opened and nothing outside the process is contacted.
- Operations are sent through `foundationClient` of `src/web/foundation-client.ts`, so method, path and body are exactly what
  the website sends. Endpoints the interface fetches directly are recorded under the name `METHOD /pattern`.
- Sign-in is replaced by a stand-in with the answers of the real session middleware: `401 unauthenticated` without a person,
  `403 csrf` when a request that is not a GET lacks the token.
- Environment set by the script itself: `SIMPLE_APPS_ENABLED=true`, `NODE_ENV=test`, `APP_DESIGN_CHECKS=off`,
  `APP_NOTIFICATION_EMAILS_ENABLED=false`. No key of any kind is needed. No payment key is set (checkout answers 503). The
  connector area generates a random storage key for its own run and removes it again.
- Development helpers: `FIXTURE_AREAS=access,logs` records only some areas (this README is then not rewritten);
  `FIXTURE_SUMMARY=1` prints one line per case.
- Identifiers and timestamps are new on every run; statuses, keys and value types are stable. Compare by shape, not by value.

## Scenario

Two organizations. "Helix Therapeutics": Olivia Owner (owner), Marco Member (editor limited to three tables), Carla Colleague
(editor of everything), an invited person. "Outsider Labs": Nadia Nonmember (owner; not a member of the first organization;
Olivia is a viewer there). Tables Companies, Contacts, Studies (every field kind) and Salaries (hidden from Marco), with
archived records; one stored document; two projects; a standard tracker, two code apps and an archived app; access rules,
an invitation and logged activity. All names and addresses are synthetic (`@example.invalid`).
Areas run in the order below and each one sees what the earlier ones changed.

## Files

Each file is an array of `{case, op, actor, method, path, input, status, response}` (`headers` when a case sends special ones,
`note` when the response was shortened).

| file | cases |
|---|---|
| `apps-home.json` | 65 |
| `database.json` | 79 |
| `access.json` | 98 |
| `logs.json` | 44 |
| `assistant-plumbing.json` | 26 |
| `previews-data.json` | 72 |
| `previews-workspace.json` | 86 |
| `previews-legacy.json` | 61 |
| `people-account.json` | 88 |
| `app-runtime.json` | 98 |
| `templates-install.json` | 76 |
| `documents.json` | 58 |
| `connectors.json` | 67 |
| `exchange.json` | 16 |
| **total** | **934** |

Statuses: 200 × 528, 201 × 23, 400 × 99, 401 × 10, 403 × 83, 404 × 120, 409 × 64, 410 × 3, 413 × 1, 500 × 1, 503 × 2.

Responses over 40 000 characters keep their structure, but every string longer than 200 characters is cut to its first 200
characters followed by `…(<length>)`; those entries carry a `note`. Responses that are not JSON (images, app code, downloads)
are recorded as `{contentType, length, cacheControl?}`.

Shortened (17): `database: history, first page`; `app-runtime: open the tracker from its address`; `app-runtime: open the tracker (colleague, a full member)`; `app-runtime: read the tracker with its first screen`; `app-runtime: render the tracker`; `app-runtime: render the tracker at a route, on a phone`; `app-runtime: render the tracker (colleague, a full member)`; `app-runtime: resolve a preview that still waits`; `app-runtime: render a preview`; `app-runtime: resolve a preview that was saved`; `templates-install: one template`; `templates-install: one template, exact version with function source`; `templates-install: read an installed app with its first screen, website frame`; `templates-install: prepare an update`; `connectors: directory for the connector editor`; `connectors: directory (colleague, a full member)`; `connectors: directory once a connector exists (colleague, a manager)`.

## Coverage: operations (appendix A §2)

105 of 112 CORE operations are recorded. AUTOMATION-ONLY operations are out of scope and not listed; EXCHANGE
operations are listed only where something was recorded.

| operation | area | class | result |
|---|---|---|---|
| `approve_waiting_review` | Assistant/widget plumbing | CORE | recorded (6 cases) |
| `approve_workspace_change` | App frame/runtime | CORE | recorded (3 cases) |
| `call_connector` | Connectors | CORE | recorded (8 cases) |
| `check_account_home` | Apps home | CORE | recorded (3 cases) |
| `check_component_access` | App frame/runtime | CORE | recorded (6 cases) |
| `check_import` | Database | CORE | recorded through its website endpoint `POST /api/workspaces/:w/import-check` (5 cases); the widget tool itself is not driven |
| `choose_integration_source` | App frame/runtime | CORE | recorded (5 cases) |
| `commit_change` | Database | CORE | recorded (29 cases) |
| `confirm_app_service_review` | Access | CORE | recorded (4 cases) |
| `confirm_connector_review` | Connectors | CORE | recorded (5 cases) |
| `confirm_data_access` | Templates & install | CORE | recorded (11 cases) |
| `confirm_workspace_change` | App frame/runtime | CORE | recorded (44 cases) |
| `connector_directory` | Connectors | CORE | recorded (5 cases) |
| `decide_app_access_request` | Access | CORE | recorded (4 cases) |
| `decline_waiting_review` | Assistant/widget plumbing | CORE | recorded (5 cases) |
| `delete_archived_item` | Apps home | CORE | recorded (9 cases) |
| `disable_connector` | Connectors | CORE | recorded (4 cases) |
| `discard_preview` | Database | CORE | recorded (7 cases) |
| `discard_workspace_preview` | App frame/runtime | CORE | recorded (6 cases) |
| `download_original` | Documents | CORE | recorded through its website endpoint `GET /api/workspaces/:w/documents/:versionId/download` (4 cases); the widget tool itself is not driven |
| `initialize_account` | Assistant/widget plumbing | CORE | recorded through its website endpoint `POST /api/account/initialize` (3 cases); the widget tool itself is not driven |
| `list_app_shares` | Access | CORE | recorded (4 cases) |
| `list_app_templates` | Templates & install | CORE | recorded (9 cases) |
| `list_archived_items` | Apps home | CORE | recorded (12 cases) |
| `list_collection_responses` | External exchange | EXCHANGE | recorded (3 cases) |
| `list_connectors` | Connectors | CORE | recorded (7 cases) |
| `list_cross_table_links` | Database | CORE | recorded (3 cases) |
| `list_documents` | Documents | CORE | recorded through its website endpoint `GET /api/workspaces/:w/documents` (10 cases); the widget tool itself is not driven |
| `list_exchange_messages` | External exchange | EXCHANGE | recorded (1 case) |
| `list_exchange_submissions` | External exchange | EXCHANGE | recorded (1 case) |
| `list_exchanges` | External exchange | EXCHANGE | recorded (4 cases) |
| `list_maintenance_scopes` | Apps home | CORE | recorded (4 cases) |
| `list_pending_app_changes` | App frame/runtime | CORE | recorded (5 cases) |
| `list_project_components` | Apps home | CORE | recorded (4 cases) |
| `list_project_records` | Apps home | CORE | recorded (4 cases) |
| `list_project_relationships` | Apps home | CORE | recorded (2 cases) |
| `list_project_sharing_members` | Access | CORE | recorded (3 cases) |
| `list_record_facts` | Database | CORE | recorded (5 cases) |
| `list_table_mappings` | Database | CORE | recorded (4 cases) |
| `list_tables` | Database | CORE | recorded through its website endpoint `GET /api/workspaces/:w/types` (4 cases); the widget tool itself is not driven |
| `list_tool_tables` | App frame/runtime | CORE | recorded (5 cases) |
| `list_views` | Database | CORE | recorded through its website endpoint `GET /api/workspaces/:w/views` (3 cases); the widget tool itself is not driven |
| `list_waiting_reviews` | Assistant/widget plumbing | CORE | recorded (7 cases) |
| `list_workspace_projects` | Apps home | CORE | recorded (5 cases) |
| `list_workspaces` | Assistant/widget plumbing | CORE | recorded through its website endpoint `GET /api/me` (5 cases); the widget tool itself is not driven |
| `move_tool` | Apps home | CORE | recorded (8 cases) |
| `open_app` | Assistant/widget plumbing | CORE | recorded through its website endpoint `GET /api/apps/resolve` (10 cases); the widget tool itself is not driven |
| `open_tracker_preview` | Assistant/widget plumbing | CORE | not recorded: it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only (guest drafts) |
| `open_workspace` | Assistant/widget plumbing | CORE | not recorded: it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only |
| `prepare_app_sharing` | Access | CORE | recorded (7 cases) |
| `prepare_app_update` | Templates & install | CORE | recorded (4 cases) |
| `prepare_change` | Database | CORE | recorded (45 cases) |
| `prepare_connector` | Connectors | CORE | recorded (8 cases) |
| `prepare_exchange_email` | External exchange | EXCHANGE | recorded (1 case) |
| `prepare_tool_layout` | App frame/runtime | CORE | recorded (5 cases) |
| `prepare_tool_template` | Templates & install | CORE | recorded (7 cases) |
| `prepare_workspace_change` | App frame/runtime | CORE | recorded (70 cases) |
| `preview_document_upload` | Documents | CORE | recorded (10 cases) |
| `propose_connector_response` | Connectors | CORE | recorded (7 cases) |
| `read_access_directory` | Access | CORE | recorded (3 cases) |
| `read_access_grid` | Access | CORE | recorded (11 cases) |
| `read_access_grid_draft` | Access | CORE | recorded (3 cases) |
| `read_account_home` | Apps home | CORE | recorded (7 cases) |
| `read_account_schema` | Database | CORE | recorded (5 cases) |
| `read_activity_changes` | Logs | CORE | recorded (16 cases) |
| `read_app_access_requests` | Access | CORE | recorded (3 cases) |
| `read_app_code` | App frame/runtime | CORE | recorded through its website endpoint `GET /api/workspaces/:w/apps/:appId/code/:digest` (5 cases); the widget tool itself is not driven |
| `read_app_data` | App frame/runtime | CORE | recorded (7 cases) |
| `read_app_installation` | Templates & install | CORE | recorded (5 cases) |
| `read_app_integration` | App frame/runtime | CORE | recorded (5 cases) |
| `read_app_log` | Logs | CORE | recorded (6 cases) |
| `read_app_members` | Access | CORE | recorded (4 cases) |
| `read_app_service_review` | Access | CORE | recorded (4 cases) |
| `read_app_template` | Templates & install | CORE | recorded (4 cases) |
| `read_app_template_cards` | Templates & install | CORE | not recorded: it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only |
| `read_app_template_guidance` | Assistant/widget plumbing | CORE | not recorded: the interface never calls it (appendix A: only named for the assistant); MCP tool without a website route |
| `read_app_template_media` | Templates & install | CORE | recorded through its website endpoint `GET /api/app-templates/:templateId/:version/screenshot` (2 cases); the widget tool itself is not driven |
| `read_app_update` | Templates & install | CORE | recorded (6 cases) |
| `read_assistant_levels` | Access | CORE | recorded (4 cases) |
| `read_component_history` | App frame/runtime | CORE | recorded (4 cases) |
| `read_connected_account` | Assistant/widget plumbing | CORE | not recorded: it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only |
| `read_connector` | Connectors | CORE | recorded (7 cases) |
| `read_connector_activity` | Connectors | CORE | recorded (4 cases) |
| `read_connector_review` | Connectors | CORE | recorded (4 cases) |
| `read_data_access` | Templates & install | CORE | recorded (9 cases) |
| `read_database_table` | Database | CORE | recorded (13 cases) |
| `read_document_text` | Documents | CORE | recorded through its website endpoint `GET /api/workspaces/:w/documents/:versionId/text` (8 cases); the widget tool itself is not driven |
| `read_effective_access` | Access | CORE | recorded (2 cases) |
| `read_exchange_email_default` | External exchange | EXCHANGE | recorded (3 cases) |
| `read_home_snapshots` | Apps home | CORE | recorded (5 cases) |
| `read_operational_status` | Apps home | CORE | recorded (2 cases) |
| `read_project_component` | App frame/runtime | CORE | recorded (9 cases) |
| `read_records` | Database | CORE | recorded through its website endpoint `GET /api/workspaces/:w/types/:typeId/records` (10 cases); the widget tool itself is not driven |
| `read_waiting_review` | Assistant/widget plumbing | CORE | recorded (8 cases) |
| `read_widget_part` | Assistant/widget plumbing | CORE | not recorded: it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only |
| `read_workspace_activity` | Logs | CORE | recorded (22 cases) |
| `read_workspace_schema` | Database | CORE | recorded (6 cases) |
| `record_versions` | Database | CORE | recorded through its website endpoint `GET /api/workspaces/:w/records/:id/versions` (5 cases); the widget tool itself is not driven |
| `reference_options` | Database | CORE | recorded (8 cases) |
| `reject_external` | External exchange | EXCHANGE | recorded (1 case) |
| `render_project_component` | App frame/runtime | CORE | recorded (6 cases) |
| `replace_connector_credential` | Connectors | CORE | recorded (6 cases) |
| `resolve_app_open` | App frame/runtime | CORE | recorded (4 cases) |
| `resolve_tracker_preview` | App frame/runtime | CORE | recorded (4 cases) |
| `revoke_app_share` | Access | CORE | recorded (4 cases) |
| `revoke_maintenance_scope` | Apps home | CORE | recorded (4 cases) |
| `run_component_frontend` | App frame/runtime | CORE | recorded (15 cases) |
| `run_tracker_preview` | App frame/runtime | CORE | not recorded: it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only (guest drafts) |
| `save_access_grid` | Access | CORE | recorded (8 cases) |
| `save_app_records` | App frame/runtime | CORE | recorded (12 cases) |
| `search_documents` | Documents | CORE | recorded through its website endpoint `GET /api/workspaces/:w/search` (7 cases); the widget tool itself is not driven |
| `set_app_context` | App frame/runtime | CORE | recorded (3 cases) |
| `set_app_role` | Access | CORE | recorded (8 cases) |
| `set_app_team_default` | Access | CORE | recorded (4 cases) |
| `set_assistant_maximum` | Access | CORE | recorded (4 cases) |
| `set_my_assistant_limit` | Access | CORE | recorded (3 cases) |
| `summarize_records` | Database | CORE | recorded through its website endpoint `GET /api/workspaces/:w/types/:typeId/aggregate` (5 cases); the widget tool itself is not driven |
| `tool_reference_options` | App frame/runtime | CORE | recorded (6 cases) |
| `undo_app_change` | App frame/runtime | CORE | recorded (5 cases) |

## Coverage: change kinds (appendix A §2b)

Counted wherever the kind appears in a recorded input (the `operation` of a prepare call, or a change inside one).

| kind | class | result |
|---|---|---|
| `save_component` | CORE | recorded (10 cases) |
| `copy_component` | CORE | recorded (3 cases) |
| `archive_component` | CORE | recorded (4 cases) |
| `move_component` | CORE | recorded (2 cases) |
| `set_component_access` | CORE | recorded (3 cases) |
| `set_project_access` | CORE | recorded (3 cases) |
| `create_node` | CORE | recorded (6 cases) |
| `rename_node` | CORE | recorded (3 cases) |
| `archive_node` | CORE | recorded (2 cases) |
| `save_scope` | CORE | recorded (4 cases) |
| `apply_component_records` | CORE | recorded (7 cases) |
| `edit_component_record` | CORE | recorded (3 cases) |
| `archive_record` | CORE | recorded (2 cases) |
| `create_record` | CORE (legacy) | recorded (29 cases) |
| `update_record` | CORE (legacy) | recorded (10 cases) |
| `bulk_records` | CORE | recorded (3 cases) |
| `create_type` | CORE | recorded (4 cases) |
| `update_type` | CORE | recorded (3 cases) |
| `migrate_type` | CORE | recorded (3 cases) |
| `database_changes` | CORE | recorded (4 cases) |
| `restore_archived_schema` | CORE | recorded (2 cases) |
| `create_view` | CORE | recorded (2 cases) |
| `update_view` | CORE | recorded (1 case) |
| `document_controls` | CORE | recorded (3 cases) |
| `prefer_record_fact` | CORE | recorded (2 cases) |
| `retract_record_fact` | CORE | recorded (3 cases) |
| `unlink_project_record` | CORE | recorded (3 cases) |
| `propagate_linked_values` | CORE | recorded (2 cases) |
| `unlink_cross_table_identity` | CORE | recorded (2 cases) |
| `revoke_table_mapping` | CORE | recorded (2 cases) |
| `install_template` | CORE (legacy) | recorded (1 case) |
| `adopt_template` | CORE (dead) | recorded (1 case) |
| `upgrade_template` | CORE (dead) | recorded (1 case) |
| `set_workspace_policy` | CORE (dead) | recorded (1 case) |
| `request_review` | CORE (dead) | recorded (1 case) |

## Coverage: endpoints fetched directly (appendix A §3a, §3b)

| method | path | class | result |
|---|---|---|---|
| GET | `/api/me` | CORE | recorded (5 cases) |
| POST | `/api/account/initialize` | CORE | recorded (3 cases) |
| GET | `/api/config` | CORE | recorded (2 cases) |
| GET | `/api/apps/resolve` | CORE | recorded (10 cases) |
| GET | `/api/account/home` | CORE | recorded (6 cases) |
| POST | `/api/account/home` | CORE | recorded (8 cases) |
| POST | `/api/telemetry/ux` | CORE | recorded (2 cases) |
| POST | `/api/account/profile` | CORE | recorded (5 cases) |
| GET | `/api/account/subscription` | CORE | recorded (3 cases) |
| POST | `/api/account/subscription/:action` | CORE | recorded (4 cases) |
| POST | `/api/support` | CORE | recorded (2 cases) |
| POST | `/api/workspaces` | CORE | recorded (3 cases) |
| GET | `/api/templates` | CORE | recorded (1 case) |
| GET | `W/types` | CORE | recorded (4 cases) |
| GET | `W/views` | CORE | recorded (3 cases) |
| GET | `W/types/:typeId/records?…` | CORE | recorded (10 cases) |
| GET | `W/types/:typeId/aggregate?…` | CORE | recorded (5 cases) |
| GET | `W/types/:typeId/references/:field?q&offset` | CORE | recorded (9 cases) |
| GET | `W/records/:id/versions[?offset]` | CORE | recorded (5 cases) |
| POST | `W/records/:id/state` | CORE | recorded (5 cases) |
| GET | `W/documents` | CORE | recorded (10 cases) |
| POST | `W/documents/preview` | CORE | recorded (10 cases) |
| GET | `W/documents/:versionId/text[?offset]` | CORE | recorded (8 cases) |
| GET | `W/documents/:versionId/download` | CORE | recorded (4 cases) |
| POST | `W/documents/:versionId/review` | CORE | recorded (6 cases) |
| POST | `W/documents/:versionId/acknowledge` | CORE | recorded (6 cases) |
| GET | `W/search?q=` | CORE | recorded (7 cases) |
| POST | `W/import-check` | CORE | recorded (5 cases) |
| POST | `W/previews` | CORE | recorded (45 cases) |
| POST | `/api/previews/:id/commit` | CORE | recorded (29 cases) |
| DELETE | `/api/previews/:id` | CORE | recorded (7 cases) |
| GET | `W/history?offset&action` | CORE | recorded (4 cases) |
| GET | `W/members` | CORE | recorded (7 cases) |
| POST | `W/members` | CORE | recorded (9 cases) |
| GET | `W/members/:userId/removal` | CORE | recorded (5 cases) |
| DELETE | `W/members/:userId` | CORE | recorded (5 cases) |
| POST | `W/members/:userId/organization-role` | CORE | recorded (6 cases) |
| GET | `W/invitations` | CORE | recorded (4 cases) |
| POST | `W/invitations` | CORE | recorded (8 cases) |
| GET | `W/invitations/resources` | CORE | recorded (2 cases) |
| POST | `W/invitations/:id/revoke` | CORE | recorded (4 cases) |
| GET | `W/apps/:appId/access-requests` | CORE | recorded (4 cases) |
| POST | `W/apps/:appId/access-requests` | CORE | recorded (5 cases) |
| GET | `W/apps/:appId/access-requests/:requestId` | CORE | recorded (4 cases) |
| POST | `W/apps/:appId/access-requests/:requestId` | CORE | recorded (5 cases) |
| GET | `W/apps/:appId/code/:digest` | CORE | recorded (5 cases) |

## Not recorded, and why

- MCP tools of the widget (the rows marked above): only website routes are driven. Where the website has its own endpoint for the same data, that endpoint is recorded instead.
- AUTOMATION-ONLY operations, kinds and endpoints: out of scope.
- Sign-in and account security (appendix A §3c), public and token pages (§3d: shared apps, public links, recipient pages) and frames, assets and page routes (§3e): they are mounted outside `addApi`, by the real session and page layers, which the stand-in session replaces. Driving them needs the real sign-in provider.
- External exchange: only the empty-state reads of the organization's own pages (`exchange.json`). No exchange, room or collection link is seeded; accept, extend, revoke, reply and send are not recorded.
- A successful outbound connector request: the old server's HTTP transport cannot be replaced without changing `src/server` (`addConnectorApi` is called without the injectable service), and the recorder is offline. Recorded instead: the request failing against a reserved `.invalid` host (`failed` for a read, `unknown` after a confirmed request with an effect), and one finished request inserted directly into `connector_invocations` (as `tests/connectors.test.ts` does) so that `propose_connector_response` answers.
- Background connector execution (`execution: background`) and its worker.
- Subscription checkout and billing portal with a payment provider: no payment key is set, so both answer 503; only that refusal and the read are recorded.
- Outgoing e-mail: notification e-mail is switched off; invitations and sharing are recorded up to the saved state, not the message.
- Document text extraction by the separate worker process: the queued jobs are run in-process with the worker's own `runOne`, at two points, so both `pending` and `ready` are recorded. PDF and office formats are not exercised (plain text only).
- `trialy-ui` apps cannot be saved through the interface any more (`legacy_format`); the one used for `run_component` and `edit_component_record` is inserted directly into `workspace_components`.
- The legacy `install_template` kind of `prepare_change` is recorded only as a refusal for an unknown template.
- Rate limits, upload size limits (36 MB) and time-outs.

## Where the old server differs from appendix A

- `prepare_change` answers **201**, not 200. `discard_preview` returns `{status}`, not `{discarded}` (`discard_workspace_preview` does return `{discarded}`). `commit_change` returns `{status, previewId, objects, savedAt}`; committing an unknown or someone else's preview is `410 preview_expired`.
- `confirm_workspace_change` on a preview that creates an app is refused with `409 installation_required`: a new app is saved only through `read_app_installation` + `approve_workspace_change` with `installation{stepDigest, teamDefault, projectId?, connections?}`. The receipt is `{workspaceId, workspaceFoundation, status, id, version}` (plus `receipt`, `links` … by kind).
- `archive_record` is not a kind of its own on the server: it is a change inside `apply_component_records` / `save_app_records`.
- `move_tool`: moving an app out of every project (`projectId: null`) is refused (`400 project_required`), and `expectedVersion` is the Home placement version, not the app version. For a member with limited access it answers `404 tool_unavailable`.
- `delete_archived_item` takes singular kinds: `app`, `table`, `field`, `automation`.
- `read_app_service_review` returns the stored row in snake_case: `{id, workspace_id, user_id, kind, body, digest, expires_at, consumed_at, result, assistant}`; there is no `status` or `expiresAt`.
- Extra keys: `read_app_members` has `canGrant`; `read_assistant_levels` has `people` for owners; `read_database_table` has `canDelete`; `read_exchange_email_default` has `source`. `read_effective_access` returns fewer keys for a member than for an owner.
- `decline_waiting_review` returns `{status, source, reviewId}` and answers 200 even for an unknown review or one of another person. A later `approve_waiting_review` can be `409 access_changed` when the organization changed in between.
- A member whose table access is limited gets `403 workspace_scope` ("requires full workspace access") on nearly every organization and app operation, even with an editor role on the app; and `403 restricted_documents` on every document endpoint.
- `read_app_data` refuses the whole request (`403 capability_unavailable`) when any one of the reads is not a read capability; it does not answer per read.
- `POST /api/workspaces` without a body is `500 unavailable`, not a validation error. An unknown `POST /api/account/subscription/:action` is a 404 that is not JSON. `GET /api/workspaces/:w/members` is for owners only (403 for members).
- `list_maintenance_scopes` returns an array, and `list_project_components` an array of full snake_case rows, not an object.
- Hidden fields / column rules are retired: saving them answers `409 column_permissions_retired`.
- App sharing by e-mail or link is refused for an app whose code reads beyond its declared tables (`409 source_review`).
- App code by fingerprint (`GET …/apps/:appId/code/:digest`) exists only for apps that run in the browser frame (catalog apps); for the other apps it is 404.
- `preview_document_upload`: `documentId` and `expectedVersion` are accepted but have no effect. The preview summary drops them and the commit stores a separate new document at version 0, even for a stale version or an unknown document. A file type such as `application/x-msdownload` is accepted.
- Document review: `POST …/documents/:versionId/review` succeeds on a document without a reviewer, and acknowledgement succeeds before approval (it then returns `{id, versionId}` instead of the stored row).
- `GET …/search`: the highlighted passages contain the literal text `,StopSel=` where a highlight starts (for example `,StopSel=endpoint</b>`), seen on PGlite; `coverage` counts versions still waiting for extraction.
- `confirm_data_access` (catalog install) needs `install{templateId, version, digest, name, requestKey}`; without the last three it is `400 install_request`. Repeating the same request returns the saved receipt; the same request key with other choices is `409 receipt_conflict`. A member with limited access can read the installation popup (200) but the install is `409 data_access_changed`.
- Integrations: installing an app next to one that provides a role connects it at once, so `choose_integration_source` then answers `409 integration_decided`; a choice cannot be changed afterwards through this operation.
- `list_exchanges` answers 200 with empty groups for a person with no access to the organization (the other reads answer `404`); `list_collection_responses` is owner-only (`403 owner_required`).
- Connectors: `call_connector` takes `{connectionId, operation, appId, appVersion, requestKey, parameters, records}` (strict), not `values` / `recordIds`. `confirm_connector_review` returns `{id, version}` for a configuration and can be repeated with the same answer; a review is readable only by the person who prepared it (404 for others, including managers). A failed outbound request is still `200` with `status: failed` or `unknown`.
