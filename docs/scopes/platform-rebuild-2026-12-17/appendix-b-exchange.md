# Appendix B — External exchange, sharing, intake, email and documents: inventory of the current implementation

Source: this repository (`tarous89/trialy`) at commit `5a767e9` on `main` (read only; nothing was run). All paths below are relative to that repository. Source lines are very long, so one `file:line` reference is often a whole function.

Primary sources read: `docs/product/EXTERNAL_EXCHANGE.md`, `CONTEXT.md:57-65`, migrations 001, 008, 013, 014, 032, 035, 046, 064–068, 076, 081, 094, 096, 097, `src/domain/{external-exchange,exchange-rooms,exchange-room-model,exchange-update-content,exchange,app-sharing,file-screening,rejections}.ts`, `src/app-services/{exchange-email,notifications,sharing,jobs}.ts`, `src/server/{external-exchange,external,invitations,app-services,workspace-foundation}.ts`, `src/workspace/service.ts`, `src/web/{RecipientExchange,RecipientRoom,PublicExchange,PublicApp}.tsx`, `src/worker/*`, `src/db/{originals,context}.ts`, `docs/scopes/NOTIFICATION_GUARDRAILS_2026-11-01.md`, `docs/scopes/platform-decisions-2026-11-19/5-external-data.md`, decisions X1–X4 (`docs/scopes/PLATFORM_DECISIONS_SNAPSHOT_2026-11-19.md:247-268`).

Behavioural specifications that exist as tests (not run): `tests/external-exchange.test.ts`, `tests/external-exchange-confirmation.test.ts`, `tests/exchange-rooms.test.ts`, `tests/exchange-updates.test.ts`, `tests/exchange.test.ts`, `tests/sharing-modes.test.ts`, `tests/intake-and-screening.test.ts`, `tests/app-services.test.ts`, `tests/notification-guardrails.test.ts`, `tests/visual/exchange-room.spec.cjs`, `tests/visual/exchange-update.spec.cjs`.

Findings a port should decide on are marked **Note**.

---

## 1. Tables

"Append-only" means a `BEFORE UPDATE OR DELETE` trigger raises (`protect_history()`, `migrations/001_core.sql:42`). "Guarded" means a custom trigger allows only named columns to change.

### 1.1 Per-recipient exchange (requests, rooms, updates)

| Table | Migration | Purpose and key columns | Mutability |
|---|---|---|---|
| `exchange_groups` | `064:9-18`; `+kind, levels, digest, notify_engagement, quiet_days` `065:8-14`; `+app_ref` `066:3`; `+content, series, series_name, image_token` `068:10-15`; `+notify_access_ending` `076:2`; `+mode` `096:20-40` | One "round" (RFP, room, update). `workspace_id`, `owner_id` → users, `app_id` → `workspace_components`, `app_ref` (app's own key), `kind` request\|room, `mode` collect\|disclose, brief (`title, summary, dates, sender_name, sender_company, logo_version_id, privacy_notice`), gate (`gate` none\|acknowledgement\|signed_document, `gate_text`, `gate_slot`), `verify_email`, `messages_after_deadline`, `documents` jsonb (array of `{versionId, documentId, filename, mime, byteSize, gate, title, section, order, level, viewOnly, toSign, addedAt, updatedAt, previous[]}`), response form (`type_id` → `entity_types`, `type_version`, `fields`, `questions`, `max_files` 0–10), `slots` jsonb, `email_defaults` jsonb, room fields (`levels` jsonb, `digest` jsonb, `notify_engagement`, `quiet_days`, `notify_access_ending`), update fields (`content` jsonb, `series`, `series_name`, `image_token` unique), `archived`, `version` (optimistic). | Mutable. Triggers: `exchange_groups_mode` derives `mode` and forces `verify_email` (`096:28-34`); check `exchange_groups_one_mode` (`096:36-40`); check `exchange_group_update_room` (`068:15`). |
| `exchanges` | `064:19-23`; `+levels` `065:16`; `expires_at` nullable `065:18` | One recipient's page. `group_id`, `record_id` → `records` (the app record it is bound to), `recipient_name`, `recipient_company`, `recipient_emails` jsonb (1–5), `token_hash` unique (sha256 of the link token), `link_token` (the raw token, stored in clear), `expires_at`, `revoked_at`, `levels` jsonb, `version`. | Mutable (`expires_at`, `revoked_at`, `levels`, `version`). |
| `exchange_verifications` | `064:25-29` | Email one-time codes and the session they produce. `exchange_id`, `email`, `code_hash`, `attempts`, `expires_at`, `session_hash` unique, `session_expires_at`, `verified_at`. | Mutable; never purged. |
| `exchange_drafts` | `064:30-32` | One saved draft per exchange (`exchange_id` PK, `data`). | Mutable; deleted on submit (`src/server/external-exchange.ts:210`). |
| `exchange_submissions` | `064:33-37` | Versioned submissions. `exchange_id`, `version`, `nonce`, `data`; unique `(exchange_id,version)` and `(exchange_id,nonce)`. | Append-only (`064:98`). |
| `exchange_files` | `064:38-42`; `+screening_status, screening_reason` `097:13-14` | Received files, bytes in `bytea`. `exchange_id`, `submission_id` (null while draft attachment), `slot` (null or requested-document key), `filename, mime, byte_size, checksum, bytes`, `removed_at`. | Guarded (`protect_exchange_file`, `064:105-110`, replaced `097:27-32`): only `submission_id` (once), `removed_at` (only before submission) and a first screening result may change; no delete. |
| `exchange_file_acceptances` | `064:44-47` | File → `document_versions.id` on acceptance, with `actor_id`. | Append-only (`064:100`). |
| `exchange_acceptances` | `064:48-51` | Submission → `records.id` on acceptance, with `actor_id`. | Append-only (`064:99`). |
| `exchange_messages` | `064:52-57` | Request-mode thread. `kind` private\|clarification, `author` recipient\|workspace, `exchange_id` (null for clarification), `question`, `body`, `author_id`, `source_message_id`. | Append-only (`064:101`). |
| `exchange_message_reads` | `064:59-62` | Read markers per reader (recipient\|workspace). | Append-only (`064:102`). |
| `exchange_events` | `064:63-66` | Per-exchange activity log, `kind` + `detail` jsonb. Kinds written today: `invited, opened, first_opened, verified, acknowledged, level_acknowledged, level_entry_recorded, levels_changed, downloaded, viewed, draft_saved, uploaded, submitted, message, question, answered, ask_response, accepted, file_accepted, extended, revoked, email_sent, reminder_approved, digest_sent, deadline_passed, access_ending, access_ended, hot, quiet, notified, unsubscribed`. This table is also the state machine: gates, "reached outside", digest cadence and notification dedupe are all computed from it. | Append-only (`064:103`). |
| `exchange_email_batches` | `064:68-74` | A prepared batch awaiting confirmation: `group_id, email_type, display_name, reply_to, sender_user_id, subject_template, body_template, overrides, rendered` (every email exactly as sent), `digest`, `scheduled_at`, `status` prepared\|confirmed\|sent\|cancelled, `confirmed_at/by`. | Guarded (`064:118-123`): only `status, confirmed_at, confirmed_by`. |
| `exchange_emails` | `064:75-81`; `+html, headers` `068:19-20` | The outbox and delivery record: `group_id, exchange_id, batch_id, email_type, to_email, from_name, reply_to, subject, text, html, headers`, `status` queued\|sent\|delivered\|bounced\|complained\|failed\|suppressed, `provider_id, attempts, diagnostic, available_at, sent_at`. | Guarded (`064:112-117`): only delivery columns. |
| `exchange_email_defaults` | `064:84-87` | Workspace default subject/body per email type, PK `(workspace_id,email_type)`. | Mutable (upsert/delete). |
| `exchange_sender_preferences` | `064:88-91` | Last display-name choice per `(workspace_id,user_id)`: `name_kind` organization\|person\|custom, `custom_name`. | Mutable. |
| `exchange_notifications` | `064:92-95` | In-app notifications for workspace members: `user_id, exchange_id, kind, title, read_at`. | Mutable (`read_at`). |
| `exchange_visits` | `065:21-24` | Last and previous visit per exchange (New/Updated badges). | Mutable. |
| `exchange_views` | `065:27-31` | Inline viewer sessions: `document_id, version_id, started_at, last_beat_at, seconds`. | Guarded (`065:33-38`): only `last_beat_at`, `seconds`, never decreasing. |
| `exchange_questions` | `065:41-44` | Room Q&A questions: `group_id, exchange_id, body, section, document_id`. | Append-only (`065:54`). |
| `exchange_answers` | `065:46-51` | Answers: `visibility` private\|room\|level, `level`, `question`, `body`, `author_id`, `supersedes`. | Append-only (`065:55`). |
| `exchange_tracked_tables` | `065:60-64`; roles extended `068:24-25` | Binding of a room to app tables: `group_id, role` access\|engagement\|delivery\|responses, `type_id` → `entity_types`, `fields` jsonb (`"*"` = whole row). | Append-only (`065:66`). |
| `exchange_tracked_records` | `065:67-71`; roles `068:26-27` | Which `records.id` the platform wrote for `(exchange_id, role, document_ref)`. | Mutable (insert-only in code). |
| `exchange_tracking_state` | `065:72-75` | Sync watermark per exchange (`synced_until`). | Mutable. |
| `exchange_ask_responses` | `068:30-36` | "I can help" clicks: `ask_key, ask_text, note, nonce`; unique `(exchange_id,nonce)`. | Append-only (`068:36`). |
| `exchange_unsubscribes` | `068:39-44` | One row per `(workspace_id, app_id, series, email)`. | Append-only (`068:44`). |
| `external_rejections` | `097:17-24` | A reviewer's rejection with reason: `object_kind` form_submission\|exchange_submission\|exchange_file\|submission_file, `object_id`, `reason`, `rejected_by`; unique `(object_kind,object_id)`. | Insert-only in code; no trigger. |

Columns added to core tables by the exchange feature: `workspace_access.external_send boolean` (`064:7`) — the "Send to people outside the workspace" right. Trigger added to the core `records` table: `protect_tracked_records` (`065:79-95`), see §7.

Row security: every table above has RLS. Workspace members go through `trialy_security.workspace_permission`; a recipient goes through `trialy_security.current_exchange()` and `exchange_permission()` keyed on the session setting `trialy.exchange_link` (token hash) (`064:129-154`, redefined `065:98-139`, `068:47-61`), with restrictive "exact" policies so a recipient sees only their own exchange, group, files, messages, events and the group's clarifications (`064:173-183`, `065:156-159`, `068:113`).

### 1.2 Public links, intake and legacy forms

| Table | Migration | Purpose | Mutability |
|---|---|---|---|
| `external_links` | `008:1-7`; `+questions` `013:8`; `+file_request` `014:1`; `+project_id` `034:1`; `+home_project_id` `037:7`; `+mode` `096:10-16`; `+intake` `097:5` | Anonymous link to a form or a live read-only view: `owner_id, token_hash, kind` form\|view, `mode` collect\|publish, `name, type_id, type_version, fields, view_id, view_version, questions, file_request, intake` review\|direct, `expires_at, revoked_at`. | Mutable (`revoked_at`). |
| `form_submissions` | `008:8-12` | One response: `link_id, type_id, nonce, data, provenance`; unique `(link_id,nonce)`. | Append-only (`008:17`). |
| `submission_acceptances` | `008:13-16`; `+intake` `097:7` | Submission → `records.id`, `actor_id`; `intake=true` when created by direct intake. | Append-only (`008:18`). |
| `submission_files` | `014:2-6`; `+screening_*` `097:11-12` | Files of a form response, bytes in `bytea`, `position`. | Guarded (`097:33-39`): only a first screening result. |
| `submission_file_acceptances` | `014:7-10` | File → `document_versions.id`. | Append-only (`014:12`). |
| `guest_drafts` | `032:2-12` | Anonymous (no-account) app drafts, 24 h expiry; not part of exchange, listed because it is the other unauthenticated store. | Mutable; swept (`src/domain/service.ts:33`). |

### 1.3 App sharing and team invitations

| Table | Migration | Purpose | Mutability |
|---|---|---|---|
| `app_shares` | `046:59-64`; `+mode` `096:43-54` | Share of one saved app: `app_id, app_version, owner_id, kind` email\|public, `mode` invite\|publish, `email, token_hash, principal_id` → users, `config` jsonb (bindings, sourceHash, mode view), `expires_at, revoked_at, accepted_at`. | Mutable. |
| `app_service_previews` | `046:26-30` | Generic review envelope; `kind='sharing'` holds a prepared share (also used by automations/monitoring reviews). | Guarded (`046:40`). |
| `workspace_invitations` | `013:1-7` (+`access_rules`, written at `src/server/invitations.ts:20`) | Team invitation link: `token_hash, label, role` editor\|viewer\|inspector, `allowed_types, expires_at, revoked_at, accepted_by/at`. | Mutable. |
| `memberships.kind` | `081:6-21` | `member` \| `guest` (arrived through an email app share) \| `public_link` (synthetic principal of a public app link). | — |

### 1.4 Email infrastructure shared with the rest of the platform

| Table | Migration | Purpose |
|---|---|---|
| `notification_events` | `046:31` | Provider delivery events (id, `provider_id`, `event_type`, `recipients`); inserted only by `trialy_security.ingest_notification_event` (`046:95`). No message body. |
| `notification_suppressions` | `046:32` | Global suppression list (`email` PK, `reason`); worker-only RLS (`046:52`). |
| `app_service_jobs` | `046:15-22` | Generic outbound job queue (`kind` email\|connector, `request_key` idempotency, lease columns, `provider_id`, `delivery_status`). Used for the app-share invitation email and access-request emails; otherwise an automations/connectors table. |
| `app_notification_*` (8 tables) | `051:2-42` | Batching and rate-limit ledger for automation emails to team members. Not used by exchange. |
| `automation_deliveries` | `094:9-15` | Automation delivery dedupe. Not used by exchange (migration 094 was in the reading list; it contains nothing exchange-related). |

---

## 2. Workspace-side operations

### 2.1 How a write is authorised and confirmed

Every workspace-side write is one of the zod-defined operations in `exchangeOperations` (`src/domain/external-exchange.ts:37-54`, room operations `src/domain/exchange-room-model.ts:22-32`), spliced into the generic `workspaceOperation` union (`src/workspace/schema.ts:5,47`). The path is:

1. **Prepare**: `prepare_workspace_change` (MCP, `src/server/workspace-foundation.ts:158`) or the app runtime (§7.6) calls `WorkspaceFoundation.preview` (`src/workspace/service.ts:1137`). For exchange operations it computes `exchangeReview(...)` (`src/domain/external-exchange.ts:119-214`; rooms `src/domain/exchange-rooms.ts:79-130`) and stores it inside the preview envelope whose sha256 is the preview digest (`src/workspace/service.ts:1148`). The review contains everything a person must see (recipients, every email as sent, the effect sentence).
2. **Confirm**: `WorkspaceFoundation.confirm(actor, workspace, previewId, digest)` (`src/workspace/service.ts:1193`):
   - `requireCurrentAction(a)` — actor is a person, or an assistant-origin actor carrying `actionConfirmed` set by an authenticated action endpoint (`src/domain/write-authorization.ts:9`).
   - takes the workspace lock `SELECT id FROM workspaces WHERE id=$1 FOR UPDATE` and replays a saved receipt if the same preview was already confirmed (`:1194`).
   - loads the preview by id + digest + same user, not expired (`:1195`).
   - `requireHuman(a)` for `send_exchange_email, publish_exchange_clarification, accept_exchange_submission, accept_exchange_file, reply_exchange, reply_exchanges` before anything else (`:1201`; same list as `PERSON_ONLY` in `src/domain/waiting-reviews.ts:25`, which marks these as approvable "on the website" only).
   - re-validates (`:1005`) and refuses with `stale_version` if the freshly computed review differs from the stored one (`:1214`).
   - `commitExchangeOperation` (`src/domain/external-exchange.ts:217-290`), which itself calls `requireCurrentAction` and `requireHuman` for the wider list at `:219-220`; then applies the app's carried record changes in the same transaction (`src/workspace/service.ts:1285-1287`).
3. **Person-only rule in the domain** (`src/domain/external-exchange.ts:219-220`): `requireHuman` (`src/domain/write-authorization.ts:5`, i.e. `actor.origin==='human'`) for `send_exchange_email, publish_exchange_clarification, accept_exchange_submission, accept_exchange_file, reply_exchange, reply_exchanges, revoke_exchange, update_exchange_content`, every room operation, and `invite_exchange` when the group is a room.

Authority checks used below:
- `exchangeAuthority(tx, actor, workspace, appId, write)` (`src/domain/external-exchange.ts:73-78`): `access()`; for writes a non-owner needs `workspace_access.external_send`; when the group belongs to an app the actor needs the app's tool policy, the app must exist, not be archived for writes, and the actor needs app write for writes.
- `reviewAuthority` (`:67-72`): owner or editor of the app (tool `grant.write`), or workspace owner/editor when the group has no app — used for accepting and rejecting what comes in (X2/D34).

"Quiet" = applied on a person's own click inside an app with no separate review dialog (still preview+confirm internally, still audit-logged), allowed only for preparation nobody outside has seen (`src/workspace/service.ts:330-332`, `preparationKinds` `src/domain/external-exchange.ts:428`, `exchangeReachedOutside` `:424-426`).

### 2.2 Write operations

"Assistant may confirm?" is what the code enforces: *No* = `requireHuman`; *Only with actionConfirmed* = passes `requireCurrentAction` for an assistant-origin actor only when a person triggered the confirm endpoint. Assistants may always *prepare* (draft) any of them.

| Operation (app runtime name) | Purpose | Authority | Assistant may confirm? | Review / commit |
|---|---|---|---|---|
| `create_exchange_group` (`exchange.createGroup`) | Create a request, room or update room: brief, documents, form, slots, gate, levels, tracked tables, content, series, email defaults. Derives `mode`; forces email verification for confidential documents. | `exchangeAuthority` write | Only with actionConfirmed. Quiet for a person in an app (always). | `external-exchange.ts:120-141` / `:223-231` |
| `invite_exchange` (`exchange.invite`) | One private link per recipient (≤100 per call, ≤5 emails each), optional bound record, days (requests 1–90, required; rooms optional 1–730), room levels. Sends nothing. | `exchangeAuthority` write; bound record needs `typeAccess` | Requests: only with actionConfirmed; rooms: No (`:220`). Quiet for a person in an app. | `:183-196` / `:232-236` |
| `update_exchange_brief` (`exchange.updateBrief`) | Change title, summary, dates, sender, privacy notice, gate, verification, messages-after-deadline. `expectedVersion`. | write | Only with actionConfirmed. Quiet until the group reached outside. | `:197` / `:241-245` |
| `share_exchange_documents` (`exchange.shareDocuments`) | Add / re-place / remove shared documents, set logo, set the document to sign. Documents must be visible to the actor (`documentRows`). | write | Only with actionConfirmed. Quiet until reached outside. | `:198-206` / `:246` |
| `request_exchange_document` (`exchange.requestDocument`) | Add a named upload slot. | write | Only with actionConfirmed. Quiet until reached outside. | `:207` / `:247` |
| `extend_exchange` (`exchange.extend`) | Move one recipient's deadline / room end date (≤90 / ≤730 days ahead); optional "extended" email. | write | Only with actionConfirmed (not in the person-only list, even with `notify`). Quiet only without `notify` and before reaching outside. | `:209-210` / `:248` |
| `revoke_exchange` (`exchange.revoke`) | Stop one link at once, reason required; optional notice email. Keeps everything received. | write | No | `:211-213` / `:249` |
| `accept_exchange_submission` (`exchange.acceptSubmission`) | Turn a submission into a new record or an update of the bound record, with reviewed values. Refused if already accepted or rejected. | `reviewAuthority` + must see every field of the table (`:147`) | No | `:144-152` / `:250-255` |
| `accept_exchange_file` (`exchange.acceptFile`) | Save a received file as a platform document (`ai` flag chosen); unlocks the signed-document gate or a room level; optional access-changed email. Screening must have passed. | `reviewAuthority` | No | `:153-161` / `:256-263` |
| `reply_exchange` (`exchange.reply`) | Private message to one recipient, optional notice email. | write | No | `:162` / `:264-268` |
| `reply_exchanges` (`exchange.replyAll`) | One private message to each of ≤100 recipients (one app at a time, `:393`). | write | No | `:163-167` / `:269-274` |
| `publish_exchange_clarification` (`exchange.publishClarification`) | Clarification/addendum to every live recipient of a request group, asker anonymised, optional email to each. | write | No | `:168-173` / `:275-281` |
| `save_exchange_email_default` (`exchange.saveDefaultEmail`) | Save or remove the workspace default text for one email type. | write (no app) | Only with actionConfirmed | `:143` / `:282-286` |
| `send_exchange_email` (`exchange.sendEmail`) | Confirm a prepared batch (`batchId` + `digest`): queue it now, or approve it for its `scheduledAt`. | write | No | `:142` / `:287-289`, `src/app-services/exchange-email.ts:198-209` |
| `update_exchange_content` (`exchange.updateContent`) | Replace the sanitised content of an update room. | write | No (code). The scope text says it is reviewed only once people have seen the room; the app path makes it quiet before that (`preparationKinds`). | `:175-179` / `:237-240` |
| `define_exchange_levels` (`exchange.defineLevels`) | Set the ordered levels and entry step of each. | write, room | No | `exchange-rooms.ts:110-117` / `:152` |
| `set_exchange_levels` (`exchange.setLevels`) | Change the levels one person holds; optionally record an entry step as met (`entered` + note); optional access-changed email. | write, room | No | `:80-87` / `:134-137` |
| `replace_exchange_document` (`exchange.replaceDocument`) | Swap a shared document for a newer version of the same document, keeping place and level. | write, room | No | `:118-123` / `:153-158` |
| `answer_exchange_question` (`exchange.answer`) | Private answer to the asker; `supersedes` for corrections; optional email. | write | No | `:88-93` / `:138-142` |
| `publish_exchange_answer` (`exchange.publishAnswer`) | Answer to the room or one level, asker anonymised; refuses if the referenced document is above some recipient's level; optional emails. | write, room | No | `:98-108` / `:146-151` |
| `approve_exchange_digest` (`exchange.approveDigest`) | Approve (or stop, with `text:null`) the automatic daily "documents updated" digest text and display name. | write, room | No | `:124-129` / `:159-161` |
| `archive_exchange_group` (`exchange.archiveGroup`) | Archive or restore a group: every link stops, tracked tables stop updating. | write | No | `:95` / `:145` |
| `set_exchange_room_notices` (`exchange.setRoomNotices`) | Switch the workspace's 7-day access-ending reminder on/off. | write, room | No | `:97` / `:144` |

Operations may carry `records` (the app's own record changes) which are validated and committed with them (`src/domain/external-exchange.ts:34-36`, `src/workspace/service.ts:64,1005,1285-1287`).

### 2.3 Other workspace-side writes (not in `exchangeOperations`)

| Entry point | Purpose | Who | Reference |
|---|---|---|---|
| `prepare_exchange_email` MCP tool, `POST /api/workspaces/:w/exchanges/prepare-email`, `exchange.prepareEmail` | Render and store a batch (`exchange_email_batches`, status `prepared`); remembers the sender-name choice. Sends nothing. | Person or assistant with `exchangeAuthority` write | `src/domain/external-exchange.ts:356-358`, `src/app-services/exchange-email.ts:172-197`, `src/server/workspace-foundation.ts:70,175` |
| `POST /api/workspaces/:w/external-rejections/:kind/:objectId` | Reject a form submission, exchange submission or exchange file with a reason the sender sees. | Person only (`requireHuman`), `reviewAuthority` | `src/server/external.ts:21`, `src/domain/rejections.ts:17-34` |
| `list_exchange_messages` with `markRead` / `exchange.listMessages` | Marks recipient messages read for the workspace. | Person only (`a.origin==='human'`) | `src/domain/external-exchange.ts:332` |
| `list_exchange_notifications` with `markRead` | Marks own in-app notifications read. | Person only | `:374` |
| `create_collection_link`, `revoke_collection_link`, `accept_collection_response` (reviewed workspace operations) | Public form / live view links and their responses (§4). | Link create/revoke: owner; accept: person, owner or workspace editor (`src/domain/service.ts:176`) | `src/workspace/service.ts:900-909,1288-1290`, `src/domain/exchange.ts:14-36` |
| `POST/GET /api/workspaces/:w/exchange`, `…/:linkId/revoke`, `…/files/:fileId`, `…/files/:fileId/preview` | Older owner-only REST for the same public links and their files. | Human workspace owner | `src/server/external.ts:19-30` |
| `prepare_app_sharing`, `POST …/app-services/sharing/prepare`, `…/reviews/:id/confirm`, `…/sharing/:shareId/revoke` | App shares (§4). | Prepare: app owner (assistant may prepare); confirm and revoke: person only | `src/app-services/sharing.ts:21-36`, `src/server/app-services.ts:48-52,69` |
| `AppRoles.setRole`, `setTeamDefault` | App roles for team members and guests. | Person only | `src/domain/app-sharing.ts:49-92` |
| Team invitations `POST /api/workspaces/:w/invitations`, `/revoke`, `POST /api/invitation` | Create / revoke / accept a team invitation link. | Human owner; accept by any signed-in person | `src/server/invitations.ts:16-36` |

### 2.4 Read operations

All check `exchangeAuthority(..., false)` per group and silently skip groups the caller cannot read. Every MCP tool result passes through `redactExchangeLinks` (`src/server/workspace-foundation.ts:129`; `src/app-services/exchange-email.ts:251-256`), and app-runtime reads made by an assistant are redacted too (`src/workspace/service.ts:320,490`): recipient links, unsubscribe links and image addresses become placeholders.

| MCP tool / REST (`src/server/workspace-foundation.ts`) / app name | Returns | Domain function |
|---|---|---|
| `list_exchanges` `:171` / `GET …/exchanges` `:60` / `exchange.list`, `exchange.status` | Groups with each recipient's status; link URL only for people | `listExchanges` `external-exchange.ts:313-319`, `exchangeStatus` `:293-306`, `roomStatus` `exchange-rooms.ts:165-175` |
| `list_exchange_submissions` `:172` / `…/exchanges/submissions` `:61` / `exchange.listSubmissions` | Versioned submissions + file metadata; assistants see values only after acceptance | `:320-327` |
| `list_exchange_messages` `:173` / `…/messages` `:62` / `exchange.listMessages` | Threads and clarifications | `:328-335` |
| `read_exchange_email_default` `:174` / `…/email-default` `:64` / `exchange.defaultEmail` | Resolved default + platform default + placeholders | `:352-355` |
| `list_exchange_emails` `:176` / `…/emails` `:63` / `exchange.listEmails` | Delivery status without bodies | `:359-363` |
| `list_exchange_questions` `:177` / `…/questions` `:65` / `exchange.listQuestions` | Room questions and answers | `exchange-rooms.ts:177-184` |
| `preview_exchange_content` `:178` / `POST …/preview-content` `:68` / `exchange.previewContent` | Sanitised content as page + email, nothing saved | `external-exchange.ts:108-113` |
| `list_exchange_responses` `:179` / `…/responses` `:66` / `exchange.listResponses` | "I can help" responses with responder | `:337-342` |
| `list_exchange_series` `:180` / `…/series` `:67` / `exchange.series` | Updates of a series and unsubscribed addresses | `:344-351` |
| `list_exchange_notifications` `:181` / `…/notifications` `:69` / `exchange.notifications` | Own in-app notifications | `:372-376` |
| `list_collection_responses` `:182` / `…/collection-responses` `:71` | Public-form responses for review | `src/workspace/service.ts:893` |

Workspace UI that drives these (UI must stay): `src/shared/ExchangesPanel.tsx`, `src/shared/CollectionsPanel.tsx`, `src/shared/AppServicesPanel.tsx`, `src/shared/WaitingReviewPage.tsx`, `src/web/ExchangeSettings.tsx`, the Access grid row "Send to people outside the workspace" (`src/domain/access-grid.ts:60,77`, `src/shared/AccessPanel.tsx:98`).

---

## 3. Recipient-side surface

Registered by `addExternalExchange` (`src/server/external-exchange.ts:27`, mounted `src/server/app.ts:72`). The page is the SPA route `/exchange` (`src/web/main.tsx:238`) rendered by `src/web/RecipientExchange.tsx` (request mode) and `src/web/RecipientRoom.tsx` (room and update mode), styles `src/web/exchange.css`.

### 3.1 Routes

All `/external-exchange/*` routes require header `X-Trialy-Exchange: <token>`; routes marked V also require a verified session when the group has `verify_email` (`requireVerified`, `:57`); O = refused after a request's deadline (`requireOpen`, `:56`); R = room only; Q = request only.

| Method and path | Purpose | Flags | Line |
|---|---|---|---|
| `GET /external-exchange` | The whole page model. Unverified: only title, sender, deadline, privacy notice. Otherwise logs `opened` (at most hourly; `first_opened` once for rooms), updates the visit, returns request model (`model`, `:60-69`) or room model (`roomModel`, `:85-97`; update content `:99-105`). | — | `:106` |
| `GET /external-exchange/returned` | Items a reviewer rejected, with reason and `retry:true`. | V | `:108-111` |
| `POST /external-exchange/verify` | Request a 6-digit code to one of the invited addresses. | — | `:112-121` |
| `POST /external-exchange/verify/confirm` | Exchange code for a session token. | — | `:122-129` |
| `POST /external-exchange/acknowledge` | Accept the group gate text, or (with `level`) a level's click-through text; records name, email, text. | V | `:130-137` |
| `GET /external-exchange/logo` | Sender logo bytes. | — (no verification) | `:139` |
| `GET /external-exchange/documents/:versionId` | Download a shared document; logs `downloaded`; refuses locked, view-only, or (rooms) documents outside open levels. | V | `:140-147` |
| `GET /external-exchange/view/:versionId` | Inline bytes for PDF/PNG/JPEG/GIF/WebP with a sandbox CSP. | V R | `:152-153` |
| `POST /external-exchange/views` | Start (or continue within 30 min) a viewer session; logs `viewed`. | V R | `:155-158` |
| `POST /external-exchange/views/:viewId` | Heartbeat: adds ≤30 s and never more than elapsed time. | V R | `:160-162` |
| `GET /external-exchange/search?q=` | Search titles, file names, sections and visible answers (metadata only, not document text). | V R | `:164-166` |
| `POST /external-exchange/asks` | "I can help" with optional note; `nonce` idempotent. | V R | `:169-173` |
| `POST /external-exchange/questions` | Ask a question, optionally about a visible section or document. Refused for update rooms. | V R | `:174-177` |
| `POST /external-exchange/draft` | Save the response draft. | V O | `:180-185` |
| `POST /external-exchange/files` | Upload a file (base64 JSON) as a draft attachment or into a slot. | V O | `:186-197` |
| `DELETE /external-exchange/files/:fileId` | Remove an unsubmitted draft attachment (soft). | V O | `:198` |
| `POST /external-exchange/submit` | Submit a new version (`nonce` idempotent, `confirmed:true`); attaches draft files; deletes the draft. | V O | `:199-212` |
| `GET /external-exchange/messages` | Thread + clarifications; marks workspace messages read. | V Q | `:213` |
| `POST /external-exchange/messages` | Send a private message (after the deadline only if the group allows). | V Q | `:214-219` |
| `GET /exchange-content/:imageToken/:versionId` | Update images: no recipient identity, nothing recorded, `Cache-Control: private, max-age=3600`. | token in path | `:30-33` |
| `GET /exchange-unsubscribe/:emailId` | Confirmation page (never unsubscribes on GET). | email id is the capability | `:42` |
| `POST /exchange-unsubscribe/:emailId` | One-click unsubscribe (RFC 8058). Works after revocation or archival. | — | `:43`, SQL `068:91-106` |

### 3.2 How a recipient is identified and verified today

- **Link token.** 32 random bytes, base64url (43 characters), created at invite (`src/domain/external-exchange.ts:234`). The link is `<public url>/exchange#<token>` (`src/app-services/exchange-email.ts:63`): the token is in the URL **fragment**, so it is not sent to the server by the browser's navigation. The page reads `location.hash` (`src/web/RecipientExchange.tsx:17`) and sends it on every call as header `X-Trialy-Exchange` (`:26`). The server stores sha256 as `exchanges.token_hash` **and the raw token** as `exchanges.link_token` (`064:22`); the raw copy is used to rebuild links for emails (`exchange-email.ts:95`), for the workspace list shown to people (`external-exchange.ts:316`) and for the series archive (`068:71`, `src/server/external-exchange.ts:101`).
- **Database capability.** Middleware puts the token hash in the request's database context (`src/server/external-exchange.ts:44`), which becomes the session setting `trialy.exchange_link` (`src/db/context.ts:8-10`). `trialy_security.current_exchange()` resolves it and requires: not revoked, group not archived, workspace not archived, app not archived or deleted, room not past its end date, **and the group owner still holding tenant role `owner`** (`065:98-104`).
  **Note:** that last join (`m.user_id=g.owner_id AND m.role='owner'`) means a group created by a non-owner member who holds the external-send right would resolve to no exchange under row security, although `exchangeAuthority` lets such a member create groups. Not verified at runtime; check before porting.
- **Email verification (optional per group, forced for confidential documents).** `POST /verify` accepts only an address in `recipient_emails` (`:115`); at most 5 codes per exchange per hour (`emailLimits.verificationHourly`, `exchange-email.ts:118`; check `:116`); 6-digit code from `randomInt`, stored as sha256(`verificationId:code`), valid 15 minutes (`:117-118`); the code email is queued in `exchange_emails` as type `verification` (`:119`). `POST /verify/confirm`: at most 5 wrong attempts per code (`:125-126`); on success a 32-byte session token is returned, stored hashed in `exchange_verifications.session_hash`, valid **7 days** (`:127`); event `verified` logged.
  **Note:** the response includes the code itself when `NODE_ENV==='test'` or `EXCHANGE_EXPOSE_CODES==='true'` (`:120`).
- **Session.** No cookie. The page keeps the session token in `sessionStorage` (per tab; `RecipientExchange.tsx:19,51`) and sends it as `X-Trialy-Exchange-Session`. The server accepts it while `session_expires_at>now()` for that exchange (`:51`). Closing the tab means verifying again.
- **Rate limits.** `express-rate-limit` 240 requests per 15 minutes per client on `/external-exchange`, `/exchange-content` and `/exchange-unsubscribe` (one shared limiter, `:28,30,42-44`), on top of the global per-minute limiter (`src/server/app.ts:54`). Responses carry `Cache-Control: no-store` and `Referrer-Policy: no-referrer` (`:44`).
- **Expiry.** Requests: deadline 1–90 days (extendable); after it the page stays readable, writes stop except messages when `messages_after_deadline` (`065:106-120`). Rooms: optional end date 1–730 days; after it the link is unavailable (no read-only page). Revocation, group archival, app archival/deletion and workspace archival make the link unavailable at once; all content is kept.

**Accounts.** No concept of an external person having a TrialAgents account exists for exchanges: the scope lists "Recipient accounts or portals" as out of scope (`docs/product/EXTERNAL_EXCHANGE.md:90`) and the page shows "No TrialAgents account" (`:78`). A recipient is a row in `exchanges` (name, company, 1–5 email addresses), not a `users` row; the audit trail records recipient actions under the group owner's user id with origin `external` (`src/domain/external-exchange.ts:89`). The only places where an outside person gets an account today are outside exchange: (a) an **email app share** — the invitee signs in or creates a TrialAgents account with the invited address and `accept_app_share` gives them a tenant membership (role viewer, kind `guest`), workspace access and one app rule (`046:69-87`, `src/app-services/sharing.ts:32,39-43`, `081:6-21`); (b) a **team invitation link** (`src/server/invitations.ts:26-36`); (c) a **public app link**, which creates a synthetic user `public-app|<shareId>` with membership kind `public_link` (`src/app-services/sharing.ts:26`). Decision X1 says external access must not grant organization membership (`PLATFORM_DECISIONS_SNAPSHOT_2026-11-19.md:251`); (a) and (c) still create membership rows.

### 3.3 Gates and levels

- **Group gate** (`exchange_groups.gate`; `gateState`, `src/domain/exchange-room-model.ts:110-115`): `none`; `acknowledgement` — documents (other than the one to sign) are locked until an `acknowledged` event exists (name, email, text logged; the email must equal the verified email, `src/server/external-exchange.ts:132,135-136`); `signed_document` — locked until a file uploaded into `gate_slot` has an `exchange_file_acceptances` row.
- **Levels in rooms** (`exchange_groups.levels`, ≤10, ordered; `exchanges.levels` = keys held). Entry step per level: `none`, `click_through` (event `level_acknowledged`), `signed_document` (accepted file in the level's slot), or recorded by the workspace (`level_entry_recorded`). Decided in one place in code, `levelStates`/`roomView` (`exchange-room-model.ts:63-94`), and mirrored in SQL `exchange_level_open` / `exchange_document` (`067:3-14`, `065:135-139`).
- A document at a level not held is **absent**; at a held but unopened level it is **counted, not named** (except the document to sign); sections holding only locked documents are omitted (`exchange-room-model.ts:82-93`). The same view feeds the index, search, "what changed", visible answers (`:103-108`), the digest and room emails.

### 3.4 What a recipient can read and write

Read: brief, sender name/company/logo, privacy notice, own recipient name/company, deadline, gate state, shared documents (subject to gates/levels), the response form's selected fields and questions (taken from the live `entity_types` row through the owner's permissions, `:65,179`), own draft, own submissions and files (metadata), slots and their status, own messages and the group's clarifications, own questions and answers addressed to them, update content, own "I can help" responses, earlier updates of the same series sent to one of their addresses, rejected items with reasons.

Write: verification requests, acknowledgements, draft, submissions, files, removal of unsubmitted draft files, private messages (requests), questions (rooms without content), ask responses (update rooms), viewer sessions/heartbeats, visit and access events. Row security allows nothing else (`068:54-59`): in a room only `exchange_questions`, `exchange_files`, `exchange_ask_responses` plus the event tables.

### 3.5 Limits

| Limit | Value | Reference |
|---|---|---|
| File size | 25 MB each (`MAX_FILE`), non-empty; sent as base64 JSON (global JSON body limit 36 MB, `src/server/app.ts:54`) | `src/server/external-exchange.ts:24,187-188` |
| File types | Screened on arrival with the 25 MB cap (§8.4); refused files are not stored | `:194` |
| Draft attachments | `max_files` per group, 0–10 (default 10; 0 for rooms) | `:191`, `064:16` |
| Total stored per exchange | 500 MB including removed files | `:192` |
| Form data | ≤100,000 bytes JSON; values ≤50,000 chars; arrays ≤100 | `:178,181,200` |
| Message / question / ask note | 10,000 / 5,000 / 2,000 chars | `:215,174,169` |
| Deadline | requests 1–90 days; rooms 1–730 days or none | `src/domain/external-exchange.ts:194,210`, `exchange-room-model.ts:18` |
| Recipients | ≤100 per invite call; 1–5 emails each | `external-exchange.ts:33,39` |
| Group size | ≤200 documents, ≤20 slots, ≤10 levels, ≤20 dates, ≤100 form fields | `:29,32` |
| Verification | 5 codes/hour, 5 attempts/code, 15 min code, 7 day session | §3.2 |
| Viewer | viewable inline: PDF, PNG, JPEG, GIF, WebP; ≤30 s per heartbeat; session reuse 30 min | `exchange-room-model.ts:61`, `src/server/external-exchange.ts:156,162` |
| Update content | ≤80,000 chars sanitised HTML; images PNG/JPEG/GIF platform documents | `src/domain/exchange-update-content.ts:27` |

---

## 4. Sharing modes and public links

Decision X1 (`PLATFORM_DECISIONS_SNAPSHOT_2026-11-19.md:247-251`) and migration `096_sharing_modes.sql`: every way of sharing outside the team has exactly one purpose, stored in a `mode` column that is derived by trigger and checked against the configuration.

| Mode | Meaning | Rows that carry it |
|---|---|---|
| **publish** | Prepared, read-only content for anyone holding the link. | `external_links` kind `view` (`096:16`); `app_shares` kind `public` (`096:54`) |
| **collect** | A private submission page per respondent. | `external_links` kind `form`; `exchange_groups` kind `request` with a form, questions or slots (`096:21,30`) |
| **disclose** | Selected documents or updates for named recipients. | `exchange_groups` kind `room`; document-only requests |
| **invite** | Not external sharing: a teammate/guest invitation. | `app_shares` kind `email` |

Rules enforced: a room is always disclose; collect requires kind request; disclose on a request means no form, questions or slots (`096:36-40`; mirrored `src/domain/external-exchange.ts:115-118,138`); documents behind a gate always force `verify_email=true` (`096:31`, `external-exchange.ts:139-140`); public app links are read-only — existing public edit links were converted (`096:44-48`) and the schema refuses `public`+`edit` (`src/app-services/sharing.ts:16-18`).

### 4.1 Form and view links (`external_links`) and `/external-data`

- **Create**: reviewed operation `create_collection_link` → `createExchange` (`src/domain/exchange.ts:29-36`; `src/workspace/service.ts:909,1288`); owner only (`exchange.ts:16`); `kind` form\|view, name, table, distinct permitted simple fields (forms must include every required field), optional questions, optional file request (1–3 files), view id for `view`, `days` 1–90, optional project for forms, `intake` review\|direct (forms only). Returns `/collect#<token>` once; only the hash is stored (unlike exchanges). Revoke: `revoke_collection_link` (`workspace/service.ts:1289`) or `POST /api/workspaces/:w/exchange/:linkId/revoke` (`src/server/external.ts:28`).
- **Public API** `/external-data` (`src/server/external.ts:31-64`): header `X-Trialy-Link`; 60 requests per 15 minutes; context settings `trialy.public_link` and `trialy.submission_nonce` (`:32`, RLS `035:31,55,58,79`). Every request re-checks the link as its owner: not revoked or expired, owner still owner, project active, workspace not archived, table version and view version unchanged, fields still visible (`linkFor`, `:33`).
  - `GET /external-data?page=` — form definition, or for a `view` link 50 live rows per page of the saved view limited to the selected fields (`:34`). Page: `src/web/PublicExchange.tsx` at `/collect`.
  - `POST /external-data` — one submission: `nonce` (idempotent; a retry must match data and files), `confirmed:true`, data ≤100 KB, ≤3 files of ≤5 MiB each, screened (`:36-37`); takes the workspace lock (`:38`); capacity 1,000 responses and 100 MB of files per link (`trialy_security.form_capacity`, `035:99-106`); platform validation with uniqueness switched off (`:45`).
- **Direct intake** (migration 097, decision X2/D33): when `intake='direct'` and the response has no files, the record is created immediately as the link's owner under authorization `{kind:'approval', context:'external_intake'}` and `submission_acceptances.intake=true`; a duplicate-value failure silently leaves the response for review (`src/server/external.ts:49-61`). Every file and everything else goes to a reviewer.
- **Review**: `list_collection_responses`, `accept_collection_response` (person; owner or workspace editor; `src/domain/service.ts:176,540`), files through `…/exchange/files/:fileId/preview` → `submission_file_acceptances` (`src/server/external.ts:29-30`, `src/domain/service.ts:596`), rejection through `external_rejections`.

### 4.2 Request and room exchanges

See §1.1, §2, §3. Tables `exchange_*`. One group = one mode.

### 4.3 App shares (`app_shares`) and `/public-app/call`

- **Prepare** (`AppSharing.prepare`, `src/app-services/sharing.ts:22-23`): app owner only; the app must use `sourceAccess` bindings and have no restricted audience on itself or its parent projects (`:21`); `kind` email\|public, `days` 1–365 (default 30), `reviewedSource:true`. Stores an `app_service_previews` row (`kind='sharing'`) with bindings and the source hash.
- **Confirm** (`:25-34`): person only; re-checks ownership and that the source is unchanged.
  - `public`: creates a synthetic user + tenant membership + viewer workspace access + a tool rule (`:26-29`); link `/shared-app#<token>`.
  - `email`: link `/join-app#<token>`, invitation email queued as an `app_service_jobs` email job with request key `share:<id>` (`:32`); the recipient signs in or signs up with that exact address and calls `POST /api/app-invitation/accept` (`src/server/app-services.ts:24`; `sharing.ts:39-43`; SQL `046:69-87`).
- **Revoke** (`:36`): sets `revoked_at` and removes the principal's tool rule.
- **`POST /public-app/call`** (`src/server/app-services.ts:25-40`): header `X-TrialAgents-Share`; 60 requests per minute; resolves the share (`sharing.token`, `publicContext`, `sharing.ts:37-38`), re-validates the owner's right to share, then runs as the synthetic principal with `accessToolId` = the app. Allowed names: `open`, `run_component_frontend`, `check_component_access`, `read_project_component`, `list_tool_tables`, `tool_reference_options`. The `prepare_workspace_change` / `confirm_workspace_change` / `discard_workspace_preview` branches require `config.mode==='edit'`, which can no longer exist (`096:54`) — dead code. Page: `src/web/PublicApp.tsx` at `/shared-app`; the token is moved from the fragment into `sessionStorage` (`PublicApp.tsx:12`).

### 4.4 Team invitations (`workspace_invitations`)

Owner creates a link with a role, optional table list and access rules, 1–30 days (`src/server/invitations.ts:16-21`); no email is sent by the platform. A signed-in person opens it with header `X-Trialy-Invitation` and accepts, becoming a tenant member with workspace access (`:23-36`). Not external sharing; listed because the scope calls the verification "the same mechanism as team invitations".

---

## 5. Email

### 5.1 Types

Exchange emails (`EMAIL_TYPES`, `src/app-services/exchange-email.ts:20-25`; platform default texts `:32-47`):

| Type | Group kind | Trigger |
|---|---|---|
| `invitation` | request | Person-confirmed batch |
| `reminder` | request | Person-confirmed batch, usually with `scheduleAt` (pre-approved) |
| `clarification` | request | `publish_exchange_clarification` with `notify` |
| `message` | request | `reply_exchange(s)` with `notify` |
| `extended` | both | `extend_exchange` with `notify` |
| `revoked` | request | `revoke_exchange` with `notify` (no link in the email) |
| `access_granted` | room | Person-confirmed batch (the room invitation) |
| `access_changed` | room | `set_exchange_levels` with `notify`; `accept_exchange_file` with `notify` when a level opens |
| `documents_updated` | room | Person-confirmed batch ("Notify parties", optional `versionIds`), or the automatic daily digest with pre-approved text |
| `question_answered` | room | `answer_exchange_question` with `notify` |
| `answer_published` | room | `publish_exchange_answer` with `notify` |
| `access_ending` | room | Person-confirmed batch only. Nothing sends this to parties automatically; the 7-day sweep only notifies the workspace. |
| `access_revoked` | room | `revoke_exchange` with `notify` (no link) |
| `update` | room with content | Person-confirmed batch; HTML + plain text |

System types outside `EMAIL_TYPES`, stored in the same outbox: `verification` (the one-time code; `src/server/external-exchange.ts:119`) and `workspace_notification` (to workspace members; `src/domain/external-exchange.ts:370`).

Other platform emails (not exchange): app-share invitation and app access-request emails via `app_service_jobs` (`src/app-services/sharing.ts:32`, `src/domain/access-requests.ts:40`); automation notifications and automation test emails (`src/app-services/notifications.ts:203`, `src/automations/testing.ts:65`); support requests (`src/worker/support.ts`). These are sent from `notifications@trialagents.com` as "<App> via TrialAgents" (`src/app-services/jobs.ts:71`), not from `no-reply@`.

### 5.2 Templates and defaults

- Placeholders `{recipient_name} {recipient_company} {sender_name} {sender_company} {title} {deadline} {link} {message} {levels} {documents}` (`:29`); `fill` leaves unknown placeholders untouched (`:49`).
- Resolution order: workspace default (`exchange_email_defaults`) → app default (`exchange_groups.email_defaults[type]`) → platform default (`resolveDefault`, `:100-105`).
- `renderEmail` (`:58-62`): subject cleaned and cut to 200 chars; if the body does not contain the link it is appended as "Your page: <link>" (except `revoked` / `access_revoked`, `:98`); a fixed footer naming sender, company, the Reply-To address and a report-abuse link is always appended (`:54-56`). **Note:** the footer links to `<origin>/report-abuse`; no server route or page for it was found in `src/` (it falls through to the SPA).
- `update` email (`renderUpdateEmail`, `:82-90`): editable intro, sanitised content, "I can help" links (`/exchange?ask=<key>#<token>`, `:65`), "View online", confidentiality line, footer, unsubscribe; one 600 px table layout plus a plain-text part; checks for Gmail, Outlook and Apple Mail (`updateEmailHtml`, `checkEmailClients`, `src/domain/exchange-update-content.ts:268-331`).
- Batch preparation (`prepareExchangeEmail`, `:172-197`): batch subject/body, per-recipient overrides, optional `message`, `scheduleAt` (future, before every selected deadline), `versionIds` for `documents_updated`; one rendered email per recipient **address**; result stored with a sha256 `digest` of the envelope; the review shows exactly what is stored.

### 5.3 Sender identity

- From address is always `no-reply@trialagents.com` (`:18`); display name = name part + fixed suffix " at TrialAgents" (`displayName`, `:52`; name part ≤60 chars, sanitised).
- Name part: organization (tenant name, default), the sender's first name, or a custom text; the last choice is remembered per user and workspace (`senderIdentity` `:106-114`, `rememberSender` `:115-117`).
- Reply-To: the sending user's own email (`:113`).
- Which user is "the sender": batches and room notices use the **acting person** (`:153,181`); the simple notices queued by `queueExchangeNotice` (clarification, message, extended, revoked) use the **group owner** (`:138`); the automatic digest uses the user who approved it (`digest.senderUserId`, `src/domain/exchange-rooms.ts:258`).
- Verification email: display name from the sender company, no Reply-To (`src/server/external-exchange.ts:119`). Workspace notification: from name "TrialAgents", no Reply-To (`src/domain/external-exchange.ts:370`).
- SPF/DKIM/DMARC for `trialagents.com` and the provider webhook are configured outside the code (`CONTEXT.md:61`).

### 5.4 Provider (Resend)

- One transport: `resendEmail` (`src/app-services/jobs.ts:38-43`): `POST https://api.resend.com/emails`, bearer `APP_NOTIFICATION_RESEND_API_KEY` or `RESEND_API_KEY`, header `Idempotency-Key`. 4xx other than 429 is permanent. Payload fields used: `from, to, subject, text, html, reply_to, headers` (`:37`).
- Exchange delivery (`deliverExchangeEmails`, `src/app-services/exchange-email.ts:224-239`): claims one queued row with `FOR UPDATE SKIP LOCKED`, increments `attempts`, pushes `available_at` 2 minutes ahead as a lease; re-checks the suppression list and the series unsubscribe; gives up after more than 6 attempts or 23 hours; 20 s timeout; on success `status='sent'`, `provider_id`; on failure back to `queued` with backoff `min(300 s, 2^attempts s)`, or `failed` / `suppressed`.

### 5.5 Idempotency

- Provider key = the `exchange_emails.id` (`:232`), so retries of one row never produce a second email.
- Batch emails get their id at preparation (`:188`) and keep it when queued (`:210`), so footer and unsubscribe links in the reviewed text match the sent row.
- A batch can be confirmed once: status must be `prepared` and the digest must match (`:198-201`); the workspace confirm replays a stored receipt for the same preview (`src/workspace/service.ts:1192-1194`).
- A scheduled batch is claimed `FOR UPDATE` in status `confirmed` and set to `sent` in the same transaction (`:215-218`).

### 5.6 Suppression, limits, unsubscribe

- **Suppression list**: `notification_suppressions`, global across the platform. Checked when queueing (only if the connection may read it; web connections skip the check, `:119-120,132`) and always by the worker before sending (`:228`). Bounces, complaints and provider-suppressed events add addresses (`:244`; also `src/app-services/jobs.ts:98`).
- **Limits** (`emailLimits`, `:118`; `assertEmailBudget`, `:122-126`): 200 exchange emails per workspace per rolling 24 h (`EXCHANGE_EMAIL_DAILY_LIMIT`), 20 per recipient address per workspace per 24 h (`EXCHANGE_EMAIL_RECIPIENT_DAILY_LIMIT`), counted over all `exchange_emails` rows except suppressed ones. The whole batch fails with 429 before anything is queued. Applied in `queueExchangeNotice`, `queueNotices` and `confirmExchangeBatch`. Not applied when a scheduled batch is finally queued, to verification codes (own limit 5/hour) or to workspace notifications — these still count towards later checks.
- **Unsubscribe** (series groups only): header `List-Unsubscribe` + `List-Unsubscribe-Post: List-Unsubscribe=One-Click` and a footer link on every email of a series group (`:71,191`, update `:85-89`). Recorded per workspace, app, series and address (`068:91-106`). Honoured three times: excluded at preparation and listed under `excluded` (`:187`), stored as `suppressed` with diagnostic `unsubscribed` at queue time (`:130-133`), re-checked before delivery (`:229`). Nobody in the workspace can unsubscribe someone. Verification and workspace-notification emails are never series mail (`:129`).
- No open tracking; update images are served from an address that names no recipient (`:67`).

### 5.7 Delivery-status webhook

- Route: `POST /notifications/webhook` with a raw JSON body up to 128 KB (`src/server/app-services.ts:23`; raw body captured in `src/server/app.ts:54`).
- Signature (`receiveDeliveryEvent`, `src/app-services/jobs.ts:88-95`): Svix scheme — headers `svix-id`, `svix-timestamp` (within 300 s), `svix-signature`; HMAC-SHA256 over `id.timestamp.body` with `RESEND_WEBHOOK_SECRET` (prefix `whsec_`, base64); constant-time comparison of `v1` signatures; 503 when the secret is not configured.
- Accepted event types: `email.sent, delivered, bounced, complained, failed, delivery_delayed, suppressed`; stored through `trialy_security.ingest_notification_event` (deduplicated by event id) in `notification_events`.
- Applied by the worker: `applyExchangeDeliveryEvents` maps the highest-priority event per `provider_id` onto `exchange_emails.status` (`:241-245`); `applyDeliveryEvents` does the same for `app_service_jobs.delivery_status` (`jobs.ts:96-99`). The webhook is shared: one route, one event table, two consumers.

### 5.8 Sent in the request versus queued

Nothing is sent to the provider inside a web request. Every exchange email — including the verification code — is inserted into `exchange_emails` with status `queued` in the confirming transaction and sent by the worker loop (§6). A code therefore arrives only as fast as the worker's next pass. Pre-approved reminders stay in `exchange_email_batches` (status `confirmed`) until due. App-share invitations and access-request emails are queued in `app_service_jobs`.

---

## 6. Background work exchange depends on

### 6.1 Where it runs

One worker process (`src/worker/index.ts`). Its main loop (`:38`) runs every pass in order and sleeps 2 seconds only when nothing was processed (5 seconds after an error). The exchange block is one `isolatedAutomationStep(...)` call (`:38`): a try/catch wrapper imported from `src/automations/worker.ts:106`; if any step throws, the remaining steps are skipped for that pass and `exchange_automation_background_unavailable` is logged. There is no separate interval, cron or queue technology: everything is polled from Postgres.

Order inside the block: `runScheduledExchangeBatches` → `sweepExchangeDeadlines` → `sweepExchangeRooms` → `syncExchangeTracking` → `runExchangeDigests` → `dispatchExchangeNotifications` → up to 20 × `deliverExchangeEmails(resendEmail)` → `applyExchangeDeliveryEvents`.

**None of these use the automations subsystem.** `src/automations/*`, `src/foundation/*`, `src/app-services/service.ts`, and the tables `automations`, `app_actions`, `automation_*`, `app_notification_*` contain no reference to exchange. What exchange shares with that area is listed in §6.3.

### 6.2 Jobs

| Behaviour | Function | Cadence and batch | Detail | Uses automations? |
|---|---|---|---|---|
| **Outbox sending** | `deliverExchangeEmails` `src/app-services/exchange-email.ts:224-239` | Every pass, up to 20 emails | One row at a time, lease 2 min, retry with backoff up to 6 attempts / 23 h; re-checks suppression and unsubscribe. Sends all types including verification codes and workspace notifications. | No |
| **Pre-approved (scheduled) reminders** | `runScheduledExchangeBatches` `:212-222` | Every pass, ≤20 batches | Batches with `status='confirmed'` and `scheduled_at<=now()`; drops recipients revoked, ended or archived since approval; queues the saved text; writes audit `exchange.reminder_sent` with origin `worker` and the approver as actor. The approval itself was logged as event `reminder_approved` (`src/domain/external-exchange.ts:288`). | No |
| **Deadline-passed notice** | `sweepExchangeDeadlines` `src/domain/external-exchange.ts:384-388` | Every pass, ≤100 | Request groups: one `deadline_passed` event per exchange whose deadline passed within the last 7 days. | No |
| **Access ending (rooms)** | `sweepExchangeRooms` `src/domain/exchange-rooms.ts:268` | Every pass, ≤100 | When `notify_access_ending`: one `access_ending` event when an end date is within 7 days; re-armed after an extension. Workspace notification only; no email to the party. | No |
| **Access ended (rooms)** | `:269` | Every pass, ≤100 | One `access_ended` event within 30 days after the end date. Feeds tracked status only; no notification. The actual stop is enforced at read time by SQL (`065:101`), not by this job. | No |
| **Hot / quiet party** | `:270-275` | Every pass, ≤100 each | Only when `notify_engagement`. Hot: ≥5 viewer sessions in 7 days, or ≥3 above the first level; at most once per 7 days. Quiet: no open for `quiet_days` (1–365, default 10). | No |
| **Tracked tables sync** | `syncExchangeTracking` / `trackExchange` `:192-240` | Every pass, ≤50 exchanges | For rooms with bound tables whose latest activity is newer than `exchange_tracking_state.synced_until`: writes access status / last seen, engagement rows, delivery facts and "I can help" response records into the app's tables (§7.2). Stops for archived groups or archived/deleted apps. | No |
| **Room digest** | `runExchangeDigests` `:251-263` | Every pass, ≤100 exchanges; per person at most once per 20 hours | Only rooms with an approved digest; only when the person has new or updated documents at open levels since their last digest / documents-updated email / digest approval / invitation (`:72-73`); queues one `documents_updated` email with the approved text; logs `digest_sent`; a 429 from the daily limit is swallowed and retried on a later pass. | No |
| **Notifications to workspace members** | `dispatchExchangeNotifications` `src/domain/external-exchange.ts:378-382` → `notifyWorkspace` `:365-371` | Every pass, ≤100 events | Turns recipient-side events into notifications exactly once (marker event `notified`): `submitted`, recipient `message`, `uploaded` into a slot, `deadline_passed`, `first_opened`, `question`, `access_ending`, `hot`, `quiet`, `ask_response`, `unsubscribed`. For the group owner and every member with `external_send` who is not an inspector: one `exchange_notifications` row and one `workspace_notification` email (queue errors are swallowed). | No |
| **Delivery status** | `applyExchangeDeliveryEvents` `src/app-services/exchange-email.ts:241-245` | Every pass | Applies webhook events to `exchange_emails`; adds bounces/complaints to the suppression list. | No (shares `notification_events`) |
| **Text extraction of accepted files** | `runOne(db, isolatedExtract)` `src/worker/processor.ts:18-37`, `src/worker/index.ts:38` | Every pass, one job | `jobs` rows of kind `extract`, created when an accepted exchange file becomes a document (§8). | No |
| **App-share invitation / access-request email** | `processServiceJob` `src/app-services/jobs.ts:44-87`, three loops at `src/worker/index.ts:35` (1 s idle poll, the first loop email-only) | Continuous | `app_service_jobs` email jobs; `authorizeJob` re-checks the invitation is still pending (`src/app-services/sharing.ts:45`). | Shares the queue with automations and connectors |
| **Purge / expiry** | — | — | There is no purge of exchange data: nothing deletes verifications, sessions, events, files or emails. Link expiry is evaluated at read time. The hourly maintenance (`src/worker/maintenance.ts:2-8`) only clears OAuth data and web sessions; `guest_drafts` and previews are swept on writes (`src/domain/service.ts:33`). | — |

Access-ending switch: the reviewed operation `set_exchange_room_notices` only flips `exchange_groups.notify_access_ending`; the sweep above reads it (`exchange-rooms.ts:268`).

### 6.3 What the exchange jobs share with automation-era code (must be kept or relocated when automations go)

1. `isolatedAutomationStep` (`src/automations/worker.ts:106`) — the wrapper around the exchange block.
2. `resendEmail` and type `EmailTransport` live in `src/app-services/jobs.ts:37-43`, next to the connector/automation job processor.
3. `receiveDeliveryEvent` (`jobs.ts:88-95`) and the route `/notifications/webhook` are registered in `addPublicAppServices` (`src/server/app-services.ts:21-23`), the same module that mounts the automation API (`:44`).
4. `notification_events` and `notification_suppressions` were created by migration 046 together with `app_actions` / `app_service_jobs`.
5. The worker loop, `worker_health` heartbeat and worker database role (`trialy_security.worker()` is used by RLS on `exchange_notifications`, `064:195-197`, and `notification_suppressions`).

---

## 7. Couplings to the core

Each item is a seam a port has to re-implement on the new data model.

### 7.1 Generic `entity_types` (table definitions)

| Where | What it does |
|---|---|
| `exchange_groups.type_id`, `type_version`, `fields`, `questions` (`064:15`) | The response form is a selection of fields of one generic table, pinned to the table's version. |
| `src/domain/external-exchange.ts:95-102` (`formReview`) | Reads the table through `typeAccess` + `visibleFields`; only simple fields (no document, relationship, person, derived); every required field must be included; question logic from `src/shared/questions.ts`. |
| `src/server/external-exchange.ts:65,179` | The recipient page reads the live table definition **as the group owner** and refuses with `form_changed` when `type.version !== type_version`. |
| `src/server/external-exchange.ts:206` | Submission values validated with `Service.validateData` (uniqueness switched off). |
| `src/domain/external-exchange.ts:147` | Acceptance requires the reviewer to see every field of the table. |
| `src/domain/exchange-rooms.ts:40-59` (`trackingReview`) | Bound tables must contain specific field keys with compatible kinds and select options (`status`, `last_seen_on`, `document_ref`, `view_count`, `read_count`, `ask_key`, `responded_on`, option `tracked`, …; constants `src/domain/exchange-room-model.ts:37-45`). |
| `src/domain/exchange-rooms.ts:204-206` | The tracking sync reads `entity_types.fields` directly and filters values through `checkValue` (`src/shared/validation.ts`). |
| RLS `exchange_type_read` on `entity_types` (`064:188`) | Lets a recipient's connection read table definitions of that workspace. |
| `src/domain/exchange.ts:17-27`, `src/server/external.ts:33` | Public form/view links read the table and (for views) `saved_views` as the link owner, pinned to both versions. |

### 7.2 Generic `records`

| Where | What it does |
|---|---|
| `exchanges.record_id` → `records` (`064:21`) | Each exchange can be bound to one app record (the invitation, the access grant, the delivery row). Checked at invite (`src/domain/external-exchange.ts:184`); for rooms it must be a row of the bound access/delivery table (`:187-191`). |
| `exchange_acceptances.record_id`, `submission_acceptances.record_id` | Link accepted submissions to the records they created or updated. |
| `src/domain/external-exchange.ts:148-151,251-254` | Acceptance goes through the generic write path: `Service.validate` → `Service.preview` → `Service.commit` (`src/domain/service.ts:142,328,391`) as `create_record` or `update_record` with `expectedVersion`. |
| `src/workspace/service.ts:64,1005,1132,1202,1285-1287` | Record changes carried by an exchange operation become `apply_component_records` for the same app, validated and applied in the same transaction, with the actor's `accessToolId` set to the app. |
| `src/domain/exchange-rooms.ts:201-240` (`trackExchange`) | **Direct SQL writes** to `records` (`INSERT` / `UPDATE data, version`) and `revisions` (snapshot with `source:'tracked'`), bypassing the service layer and writing **no `audit_events` row**; sets session settings `trialy.tracked_write='on'` and `trialy.write_authorization` (`:203,239`). Roles: access (status invited\|active\|revoked\|expired, `last_seen_on`), engagement (one row per person and document), delivery (status queued\|sent\|bounced\|read\|revoked, dates, read count), responses (one row per "I can help", with context copied from the delivery record and initial `status:'new'`). |
| Trigger `protect_tracked_records` on `records` (`065:79-95`) | Refuses any insert/update of tracked fields unless `trialy.tracked_write='on'` and the origin is neither `human` nor `ai`. A core-table trigger owned by exchange. |
| `assertUntracked` (`src/domain/exchange-room-model.ts:48-55`), called from the core record service at `src/domain/service.ts:156,224,225,459` | Friendly refusal of the same writes before the trigger fires. The generic record service imports from the exchange module. |
| `src/server/external.ts:55-58` | Direct intake creates a record through `Service.applyRecordChanges` and optionally a `project_records` row. |
| `src/server/external.ts:34` | A `view` link lists records with `Service.records(owner, …, {viewId, limit:50})`. |

### 7.3 Documents (`document_versions`, `document_payloads`)

| Where | What it does |
|---|---|
| `src/domain/external-exchange.ts:91-94` (`documentRows`) | A document can be shared only if the **acting user** can see it: resolved through `Service.documents(actor, workspace)` (`src/domain/data-service.ts:120-126`), i.e. document scope, folder access, per-document access and the AI flag. Returns `versionId, documentId, filename, mime, byteSize`, which are **copied into `exchange_groups.documents` JSON**. |
| `exchange_groups.logo_version_id` → `document_versions` (`064:12`); `exchange_views.version_id`; `exchange_file_acceptances.version_id` | Foreign keys into document versions. |
| `src/server/external-exchange.ts:139,144,150` | Recipient download, inline view and logo read `document_versions JOIN document_payloads` directly and verify the sha256 checksum. |
| RLS `exchange_document_read` on `document_versions` (`064:189`) with `trialy_security.exchange_document` (`065:135-139`); `payload_read` on `document_payloads` follows version visibility (`035:89`) | What lets a recipient's connection read exactly the shared versions at their open levels. |
| `trialy_security.exchange_content_image` (`068:81-86`) | Security-definer read of image bytes for update content by image token. |
| `src/domain/external-exchange.ts:105` (`contentReview`) | Reads `document_payloads.bytes` of content images to measure and validate them. |
| `src/domain/exchange-rooms.ts:118-123` | Replacing a document compares `document_versions.version` of the same `document_id`. |
| `src/domain/external-exchange.ts:256-260` | Accepting a file: `Service.previewFile` + `Service.commit` (`src/domain/service.ts:345,391,590-594`) creates a new document version, payload, `extractions` row and an `extract` job; then `exchange_file_acceptances`. |
| `src/domain/exchange-rooms.ts:233` | Tracking joins `document_versions` to map downloads to documents. |

### 7.4 `audit_events`

| Where | What it does |
|---|---|
| `logExchange` `src/domain/external-exchange.ts:86-90` | Every exchange event is written twice: `exchange_events` and a direct `INSERT INTO audit_events` with action `exchange.<kind>`. Actor = the acting user, or for recipient actions the **group owner's user id** with origin `external`. Needs `workspaces.tenant_id`. |
| `audit(tx, actor, policy, action, …)` (`src/domain/evidence.ts:6`) | Used for group-level changes: `exchange.group_created, content_updated, brief_updated, documents_shared, document_requested, clarification, email_default_saved` (`external-exchange.ts:230-285`), `exchange.room_notices_set, group_archived, group_restored, answer_published, levels_defined, document_replaced, digest_approved, digest_stopped` (`exchange-rooms.ts:144-161`), `external_link.created/revoked`, `external.rejected`, `app.shared`, `app.role_changed`, `invitation.*`. |
| `src/app-services/exchange-email.ts:219` | Worker writes `exchange.reminder_sent` directly with origin `worker`. |
| SQL `trialy_security.exchange_unsubscribe` (`068:103`) | Writes `exchange.unsubscribed` with origin `external` from inside the database. |
| RLS `exchange_audit_insert` (`064:190`) | Lets a recipient's connection insert audit rows for its workspace. |
| Authorization detail | The `authorization` object of the confirmed review is embedded in event details and audit `after_value` throughout. |

### 7.5 Workspace access and permissions

| Where | What it does |
|---|---|
| `access(db, actor, workspace, write)` (`src/domain/permissions.ts:7`) | Called at the start of every workspace-side function; the returned policy `p` supplies `role`, `workspace_role`, `tenant_id`, `name`, `permission_rules`, `access_version`. |
| `workspace_access.external_send` (`064:7`) | "Send to people outside the workspace": owners always; members when granted; never inspectors (`src/domain/access-management.ts:73`). Read at `src/domain/external-exchange.ts:75`; shown and changed through the Access grid (`src/domain/access-grid.ts:13,60,77`); also selects who receives workspace notifications (`external-exchange.ts:367`). |
| `toolPolicy` (`src/domain/effective-access.ts:33`) | App-level read/write grant; used by `exchangeAuthority` and `reviewAuthority` (`external-exchange.ts:69,76`). |
| `typeAccess`, `visibleFields`, `projectData` (`src/domain/permissions.ts:27-35`) | Field-level projection for forms and for submissions shown to the workspace (`external-exchange.ts:97,147,323`); assistants see submission values only after acceptance (`:323`). |
| Assistant rules | `actor.origin` (`human` \| `ai` \| `worker`), `actor.assistant`, `actor.actionConfirmed`; link redaction for `ai` (§2.4); unaccepted files never readable by AI (they live in `exchange_files`, outside documents). |
| Row-security functions | `trialy_security.workspace_permission(workspace_id[, write])`, `actor_id()`, `worker()`, `app_role()`, `set_app_role()`; settings `trialy.exchange_link`, `trialy.public_link`, `trialy.submission_nonce`, `trialy.app_share`, `trialy.tool_id`, `trialy.origin` (`src/db/context.ts:3-10`). |
| Recipient reads of core tables | RLS policies give a recipient's connection read access to `workspaces`, `workspace_access`, `workspace_nodes`, `entity_types` of that workspace (`064:185-188`); a recipient may insert only `verification` rows into the outbox (`exact_exchange_email`, `064:192`). |
| `memberships` | `current_exchange()` joins the group owner's tenant membership with role `owner` (`065:100`, see the note in §3.2). App shares insert `memberships` and `workspace_access` rows and edit `workspaces.permission_rules` / `access_version` (`src/app-services/sharing.ts:26-29,36`; `046:79-83`). |
| App roles | `requireAppOwner`, `appRole` (`src/domain/app-roles.ts:14,19`) gate sharing; `roleRule` builds the tool rule with per-table field bindings (`src/domain/app-sharing.ts:22-27`). |

### 7.6 App / component bindings and the app runtime

| Where | What it does |
|---|---|
| `exchange_groups.app_id` → `workspace_components` (`064:11`) | Ownership of a group by a saved app. `exchangeOperationApp` (`src/domain/external-exchange.ts:390-401`) resolves it for every operation so a running app can touch only its own groups. |
| `exchange_groups.app_ref` (`066:3`, index `(workspace_id, app_id, app_ref)`) | The app's own lookup key (e.g. `request:<record id>:rfp`), filter in `listExchanges` (`:314`). |
| `exchange_groups.series` (`068:11`) | Series key scoped by `app_id` for the archive and unsubscribes. |
| Archive coupling | `workspace_components.archived` / `deleted_at` are read inside `current_exchange()` (`065:102`), `exchange_series_items` (`068:69,76`), `exchange_content_image` (`068:85`), the tracking sync (`exchange-rooms.ts:196`) and the digest (`:253`); `exchangeAuthority` refuses writes for archived apps (`external-exchange.ts:76`). Archiving an app therefore stops links, tracking and digests without touching exchange rows. |
| `tools.call('exchange.*')` in the app runtime (`src/workspace/service.ts:317-334`) | Reads (`appExchangeReads`, `external-exchange.ts:403`) → `appExchangeRead` (`:405-420`), scoped to the app's groups, redacted for assistants. Writes (`appExchangeWrites`, `:402`) → only from a `click` or `submit` event (`:322`), one per action (`:323`), `appId` forced to the running app (`:324`), ownership checked (`:325`), no inline `records` (`:326`). Quiet path for people (`:330-332`); otherwise returns `review_required` and the proposal is turned into a workspace preview together with the action's record changes (`:428-441`). |
| `read_app_data` batch reads (`src/workspace/service.ts:478-490`) | The browser runtime may fill exchange reads through the same function. |
| Tracked tables | `exchange_tracked_tables.type_id` binds app tables by role; rows written as source `tracked` (§7.2). |
| Workspace operation union | `exchangeOperations` are part of `workspaceOperation` (`src/workspace/schema.ts:47`); the generic preview/confirm/receipt tables (`workspace_previews`, `workspace_receipts`) carry them. |
| Waiting reviews | `src/domain/waiting-reviews.ts:3,25,60` labels the six person-only kinds as "approve on the website". |
| App sharing | `app_shares.app_id/app_version`, `workspace_components.bindings`, `manifest`, `source_access`, `allowed_users`, `team_default_role`, and `WorkspaceFoundation.component/readComponent/runFrontendRequest/toolTables/toolReferences/checkComponentAccess` for `/public-app/call` (`src/server/app-services.ts:25-40`). |

### 7.7 The workspace lock

| Where | Lock |
|---|---|
| `src/workspace/service.ts:1194` | Every confirmed exchange operation runs under `SELECT id FROM workspaces WHERE id=$1 FOR UPDATE` (exclusive per workspace), including email queueing. |
| `src/workspace/service.ts:431` | App-runtime actions with an exchange proposal take `FOR UPDATE` (plain record saves take `FOR SHARE`). |
| `src/server/external.ts:26,28,38` | Creating/revoking a public link and every public form submission take the exclusive lock. |
| `src/domain/app-sharing.ts:52,86`, `src/app-services/jobs.ts:14` | Role changes and enqueueing an `app_service_jobs` row take it. |
| Not taken | Recipient routes (`src/server/external-exchange.ts`), `prepare_exchange_email`, rejections, and all worker exchange jobs take **no** workspace lock; they rely on row locks (`FOR UPDATE` on a verification, viewer session, email or batch row) and unique constraints (nonce, version). |

### 7.8 Other shared pieces

- `src/shared/public-url.ts` (`appPublicUrl`, `PLATFORM_ORIGIN`) for every link; one hard-coded `https://platform.trialagents.com/report-abuse` (`src/server/external-exchange.ts:119`).
- `users` (sender name/email), `tenants.name` (organization display name) (`src/app-services/exchange-email.ts:107-108`).
- `Service` adapter pattern: exchange code wraps a transaction connection as a `Database` to call the generic service inside the same transaction (`external-exchange.ts:23`).
- `src/shared/questions.ts`, `src/shared/formulas.ts` (`derived`), `src/shared/validation.ts` (`checkValue`).

---

## 8. Documents

### 8.1 Storage

- `document_versions` (`001:22-26`): `id, document_id, workspace_id, filename, mime, byte_size, checksum (sha256), version, ai_enabled, linked_record_id, created_by`; unique `(document_id, version)`; append-only (`001:45`).
- `document_payloads` (`001:27`): `version_id` PK, `bytes bytea`; append-only (`001:46`). All originals are stored in Postgres; the `OriginalStore` interface (`src/db/originals.ts:5-12`) has one implementation, `PostgresOriginalStore`, written in the same transaction as the metadata.
- Related: `extractions` (`001:28-32`), `jobs` (`001:50-55`), `document_controls` (`004:5`; review status, folder, reviewer, expiry), `document_access` (`006:3`; per-document allowed users and AI flag), `folder_access` (migration 012).
- Files received from outside are **not** documents until accepted: they sit in `exchange_files.bytes` / `submission_files.bytes`.

### 8.2 Size limits and versioning

- Platform documents: 25 MB (`maxFileBytes`, `src/domain/data-service.ts:12`, `src/domain/service.ts:32,346`); filename ≤250, MIME ≤150 chars; uploaded as base64 JSON through `POST /api/workspaces/:w/documents/preview` then the generic commit (`src/server/app.ts:124-127`); global JSON body limit 36 MB (`app.ts:54`).
- Versioning: a new version of an existing document is `expectedVersion+1` under the same `document_id`; a first upload is version 0 (`src/domain/service.ts:590-592`). A new version of a controlled document moves its control from approved to in review (`:595`).
- Every read verifies the checksum (`src/domain/data-service.ts:129`, `src/server/external-exchange.ts:144`).

### 8.3 Text extraction and search

- On every committed document version: an `extractions` row (status pending) and a `jobs` row `kind='extract'` (`src/domain/service.ts:593-594`).
- Worker `runOne` (`src/worker/processor.ts:18-37`): lease 5 minutes, at most 2 attempts, result `ready` \| `partial` \| `unavailable`; runs the extractor in a forked child (`src/worker/isolated.ts:4-10`: 128 MB heap, 120 s timeout, killed as a process group).
- Extractors (`src/worker/processor.ts:9-17`): UTF-8 for text/CSV/Markdown/JSON (CSV also yields a table preview); `mammoth` for `.docx`; `office.py` via `python3` for `.xlsx`/`.pptx` (`src/worker/office.ts:9-12`; limits 128 MB address space, 45 s CPU, 5,000 entries, 50 MB expanded, `src/worker/office.py:4-5,12`); `pdftotext -layout` for the first 200 pages with tentative layout tables (`src/worker/pdf.ts:12-18`), falling back to OCR when a PDF has no text; OCR = `pdftoppm` (first 20 pages) + `tesseract -l eng`, always marked partial (`src/worker/ocr.ts:7-19`); PNG/JPEG/TIFF go straight to OCR. Other types: `unsupported_format`.
- Search (`src/domain/data-service.ts:137-142`): Postgres full text, configuration `simple`, `plainto_tsquery`, GIN index on a generated `tsvector` (`001:31-32`), `ts_headline` passages and up to 5 page-level hits, over the documents the caller may see; coverage counts for pending/partial/unavailable. Text reading in 12,000-character pages (`:131-136`). Apps use `documents.list/search/text/quote` (`src/workspace/app-documents.ts:13`).

### 8.4 Screening of incoming files (X2/D35)

`screenFile` (`src/domain/file-screening.ts:34-60`): refuses empty files, files over the cap, blocked extensions (executables, scripts, installers, macro-enabled Office formats, `:13`), executable magic numbers, unknown extensions, content that does not match the extension, encrypted ZIP entries, OOXML without `[Content_Types].xml` or containing `vbaProject.bin`, archives containing blocked names, legacy Office files with VBA or encryption markers, encrypted PDFs. Accepted: PDF, PNG, JPEG, GIF, WebP, text/CSV/Markdown/TSV/JSON/XML/RTF, DOCX/XLSX/PPTX, DOC/XLS/PPT, ODT/ODS/ODP, ZIP (`:11-12`). It is not a malware scan (`:7`).
- On arrival: `requireScreened` — exchange uploads with a 25 MB cap (`src/server/external-exchange.ts:194`), public-form uploads with the 5 MB default (`src/server/external.ts:37`); a refused file is not stored and the sender gets 422 with `retry:true`.
- Before open/accept: `ensureScreened` screens files stored before screening existed and refuses failed ones (`file-screening.ts:66-71`; used at `src/domain/external-exchange.ts:155`, `src/server/external.ts:29-30`).

### 8.5 What exchange relies on

| Capability | Used by exchange? |
|---|---|
| `document_versions` + `document_payloads` reads with checksum | Yes — shared documents, logo, update images, inline viewer |
| Document visibility of the acting user (`Service.documents`) | Yes — to decide what may be shared |
| Version numbers of one `document_id` | Yes — `replace_exchange_document` |
| `Service.previewFile` / `commit` (new document version) | Yes — `accept_exchange_file`; `ai` flag chosen at acceptance |
| Extraction pipeline and full-text search | Indirectly only: accepted files become searchable documents. The recipient page never reads extracted text; room search covers titles, file names, sections and answers only. |
| File screening | Yes — every recipient upload and before acceptance |
| `document_controls`, `document_access`, `folder_access` | Only through the visibility check when sharing; **not re-checked afterwards** — once a version id is in `exchange_groups.documents` the recipient reads it by row security on the group, whatever later happens to the document's access rules. |

---

## 9. Automation dependencies to drop

Nothing in the exchange, intake or sharing code calls the automations subsystem, and no exchange behaviour is triggered by an automation. What has to be untangled when automations are removed:

1. **Worker wrapper.** `isolatedAutomationStep` (`src/automations/worker.ts:106`) wraps the exchange block in `src/worker/index.ts:38`; move the helper. The same loop also runs `runAutomation`, `dispatchSchedules`, `runFoundation`, `dispatchAppActions`, `processAppAction`, `dispatchNotificationBatch`, `reconcileRecipeSetups`, `automationTick`, `deliverAutomationEvent` (`:35-38`), which go.
2. **`src/app-services/notifications.ts` is entirely automation email** to registered team members: it imports `../automations/summary.js` and `../automations/run-data.js` (`:2,14`), works on `app_actions` and the `app_notification_*` ledger (migration 051), and contains the run-completed digest path (`authorizeSummaryRun`, `:141-146`; summary handling `:153`). Exchange does not import it. The guardrails in `docs/scopes/NOTIFICATION_GUARDRAILS_2026-11-01.md` (2-minute settling, one email per recipient per rolling hour, 15 per account per day) apply to these emails only, not to exchange emails.
3. **`src/app-services/jobs.ts`** mixes what stays and what goes. Keep: `resendEmail`, `EmailTransport`, `receiveDeliveryEvent`, `notification_events`, `notification_suppressions`, and the `app_service_jobs` email path for app-share invitations (`payload.invitation`, `:32`) and access requests (`payload.accessRequest`, `:31`). Drop: branches for `payload.test`, `payload.notification`, `payload.action` (`:27-29,52,67-68,79,85`) and `reserveNotification`. Connector jobs share the same table and processor.
4. **`src/server/app-services.ts`** registers `/notifications/webhook` and `/public-app/call` (`:23,25`) in the same module as the automation, monitoring and action APIs (`:43-58`); the shared review-confirm route (`:52`) dispatches sharing confirmation alongside automation kinds.
5. **`submission_acceptances.intake`** (`097:6-7`) exists only so that a record created by direct intake never starts an assistant run; its only reader is `src/automations/worker.ts:50-52`. Without automations it is an unused fact.
6. **`automation_deliveries`** (`094:9-15`) and `copy_review_required` (`094:4-5`) are automation-only; migration 094 has no exchange content.
7. **Dead branches**: `prepare_workspace_change` / `confirm_workspace_change` in `/public-app/call` (`src/server/app-services.ts:36-37`) depend on public `edit` mode, removed by migration 096.
8. **App-level features described in docs, not in exchange code**: Data Room's "weekly room summary" install recommendation (`CONTEXT.md:5`), Investor Updates' four install recommendations and `scheduled_draft` feature (`CONTEXT.md:45`), Partnerships' research worker and run-completed digest email to members (`CONTEXT.md:35,61`). These are automations that sit beside exchange in those apps; they never send to people outside.

Scheduled behaviours that are **not** automations and that "identical behaviour" therefore still requires a background worker for: the outbox, pre-approved reminders (`scheduleAt`), the pre-approved daily room digest, deadline-passed and access-ending workspace notifications, hot/quiet notifications, the tracked-table sync, delivery-status application, and text extraction of accepted files (§6.2). If "no background work" were the goal, the two that send email to outside parties on a timer are the scheduled reminder batch and the room digest; both are sent only with text a person approved in advance.
