// Fixed text of the README: what the recorder does not drive, and where the old server answered differently from
// appendix A. Kept apart from the generator so that the findings are easy to review and correct.

const MCP='it exists only as a tool of the assistant widget (MCP), with no website route; the recorder drives website routes only';
/** Operations of appendix A §2 that have no website route: recorded through the endpoint the website uses instead, or not at all. */
export const WIDGET_ONLY:Record<string,{via?:string;reason?:string}>={
 check_import:{via:'POST /api/workspaces/:w/import-check'},
 download_original:{via:'GET /api/workspaces/:w/documents/:versionId/download'},
 initialize_account:{via:'POST /api/account/initialize'},
 list_documents:{via:'GET /api/workspaces/:w/documents'},
 list_tables:{via:'GET /api/workspaces/:w/types'},
 list_views:{via:'GET /api/workspaces/:w/views'},
 list_workspaces:{via:'GET /api/me'},
 open_app:{via:'GET /api/apps/resolve'},
 read_app_code:{via:'GET /api/workspaces/:w/apps/:appId/code/:digest'},
 read_app_template_media:{via:'GET /api/app-templates/:templateId/:version/screenshot'},
 read_document_text:{via:'GET /api/workspaces/:w/documents/:versionId/text'},
 read_records:{via:'GET /api/workspaces/:w/types/:typeId/records'},
 record_versions:{via:'GET /api/workspaces/:w/records/:id/versions'},
 search_documents:{via:'GET /api/workspaces/:w/search'},
 summarize_records:{via:'GET /api/workspaces/:w/types/:typeId/aggregate'},
 open_tracker_preview:{reason:MCP+' (guest drafts)'},
 run_tracker_preview:{reason:MCP+' (guest drafts)'},
 open_workspace:{reason:MCP},
 read_app_template_cards:{reason:MCP},
 read_app_template_guidance:{reason:'the interface never calls it (appendix A: only named for the assistant); MCP tool without a website route'},
 read_connected_account:{reason:MCP},
 read_widget_part:{reason:MCP}
};

export const NOT_DRIVEN=[
 'MCP tools of the widget (the rows marked above): only website routes are driven. Where the website has its own endpoint for the same data, that endpoint is recorded instead.',
 'AUTOMATION-ONLY operations, kinds and endpoints: out of scope.',
 'Sign-in and account security (appendix A §3c), public and token pages (§3d: shared apps, public links, recipient pages) and frames, assets and page routes (§3e): they are mounted outside `addApi`, by the real session and page layers, which the stand-in session replaces. Driving them needs the real sign-in provider.',
 'External exchange: only the empty-state reads of the organization\'s own pages (`exchange.json`). No exchange, room or collection link is seeded; accept, extend, revoke, reply and send are not recorded.',
 'A successful outbound connector request: the old server\'s HTTP transport cannot be replaced without changing `src/server` (`addConnectorApi` is called without the injectable service), and the recorder is offline. Recorded instead: the request failing against a reserved `.invalid` host (`failed` for a read, `unknown` after a confirmed request with an effect), and one finished request inserted directly into `connector_invocations` (as `tests/connectors.test.ts` does) so that `propose_connector_response` answers.',
 'Background connector execution (`execution: background`) and its worker.',
 'Subscription checkout and billing portal with a payment provider: no payment key is set, so both answer 503; only that refusal and the read are recorded.',
 'Outgoing e-mail: notification e-mail is switched off; invitations and sharing are recorded up to the saved state, not the message.',
 'Document text extraction by the separate worker process: the queued jobs are run in-process with the worker\'s own `runOne`, at two points, so both `pending` and `ready` are recorded. PDF and office formats are not exercised (plain text only).',
 '`trialy-ui` apps cannot be saved through the interface any more (`legacy_format`); the one used for `run_component` and `edit_component_record` is inserted directly into `workspace_components`.',
 'The legacy `install_template` kind of `prepare_change` is recorded only as a refusal for an unknown template.',
 'Rate limits, upload size limits (36 MB) and time-outs.'
];

export const CONTRADICTIONS=[
 '`prepare_change` answers **201**, not 200. `discard_preview` returns `{status}`, not `{discarded}` (`discard_workspace_preview` does return `{discarded}`). `commit_change` returns `{status, previewId, objects, savedAt}`; committing an unknown or someone else\'s preview is `410 preview_expired`.',
 '`confirm_workspace_change` on a preview that creates an app is refused with `409 installation_required`: a new app is saved only through `read_app_installation` + `approve_workspace_change` with `installation{stepDigest, teamDefault, projectId?, connections?}`. The receipt is `{workspaceId, workspaceFoundation, status, id, version}` (plus `receipt`, `links` … by kind).',
 '`archive_record` is not a kind of its own on the server: it is a change inside `apply_component_records` / `save_app_records`.',
 '`move_tool`: moving an app out of every project (`projectId: null`) is refused (`400 project_required`), and `expectedVersion` is the Home placement version, not the app version. For a member with limited access it answers `404 tool_unavailable`.',
 '`delete_archived_item` takes singular kinds: `app`, `table`, `field`, `automation`.',
 '`read_app_service_review` returns the stored row in snake_case: `{id, workspace_id, user_id, kind, body, digest, expires_at, consumed_at, result, assistant}`; there is no `status` or `expiresAt`.',
 'Extra keys: `read_app_members` has `canGrant`; `read_assistant_levels` has `people` for owners; `read_database_table` has `canDelete`; `read_exchange_email_default` has `source`. `read_effective_access` returns fewer keys for a member than for an owner.',
 '`decline_waiting_review` returns `{status, source, reviewId}` and answers 200 even for an unknown review or one of another person. A later `approve_waiting_review` can be `409 access_changed` when the organization changed in between.',
 'A member whose table access is limited gets `403 workspace_scope` ("requires full workspace access") on nearly every organization and app operation, even with an editor role on the app; and `403 restricted_documents` on every document endpoint.',
 '`read_app_data` refuses the whole request (`403 capability_unavailable`) when any one of the reads is not a read capability; it does not answer per read.',
 '`POST /api/workspaces` without a body is `500 unavailable`, not a validation error. An unknown `POST /api/account/subscription/:action` is a 404 that is not JSON. `GET /api/workspaces/:w/members` is for owners only (403 for members).',
 '`list_maintenance_scopes` returns an array, and `list_project_components` an array of full snake_case rows, not an object.',
 'Hidden fields / column rules are retired: saving them answers `409 column_permissions_retired`.',
 'App sharing by e-mail or link is refused for an app whose code reads beyond its declared tables (`409 source_review`).',
 'App code by fingerprint (`GET …/apps/:appId/code/:digest`) exists only for apps that run in the browser frame (catalog apps); for the other apps it is 404.',
 '`preview_document_upload`: `documentId` and `expectedVersion` are accepted but have no effect. The preview summary drops them and the commit stores a separate new document at version 0, even for a stale version or an unknown document. A file type such as `application/x-msdownload` is accepted.',
 'Document review: `POST …/documents/:versionId/review` succeeds on a document without a reviewer, and acknowledgement succeeds before approval (it then returns `{id, versionId}` instead of the stored row).',
 '`GET …/search`: the highlighted passages contain the literal text `,StopSel=` where a highlight starts (for example `,StopSel=endpoint</b>`), seen on PGlite; `coverage` counts versions still waiting for extraction.',
 '`confirm_data_access` (catalog install) needs `install{templateId, version, digest, name, requestKey}`; without the last three it is `400 install_request`. Repeating the same request returns the saved receipt; the same request key with other choices is `409 receipt_conflict`. A member with limited access can read the installation popup (200) but the install is `409 data_access_changed`.',
 'Integrations: installing an app next to one that provides a role connects it at once, so `choose_integration_source` then answers `409 integration_decided`; a choice cannot be changed afterwards through this operation.',
 '`list_exchanges` answers 200 with empty groups for a person with no access to the organization (the other reads answer `404`); `list_collection_responses` is owner-only (`403 owner_required`).',
 'Connectors: `call_connector` takes `{connectionId, operation, appId, appVersion, requestKey, parameters, records}` (strict), not `values` / `recordIds`. `confirm_connector_review` returns `{id, version}` for a configuration and can be repeated with the same answer; a review is readable only by the person who prepared it (404 for others, including managers). A failed outbound request is still `200` with `status: failed` or `unknown`.'
];
