# Appendix C — App contract, catalog, connectors and access: inventory of the current implementation

Fact-finding in this repository (`tarous89/trialy`) at commit `5a767e9` on `main` (read-only inspection; no builds, tests or installs were run).
All paths are relative to that repository. Line numbers are those of the checked-out tree on 2026-12-17.
Source lines in this repository are very long; a line reference often covers a whole function.

Contents: A. v2 app contract · B. Catalog · C. Connectors · D. Access model and logs

---

## A. v2 app contract

Authoritative prose: `templates/APP_REFERENCE.md` (383 lines), `templates/APP_GUIDE.md` (84 lines), `docs/FRONTEND_CODE.md` (84 lines).
Authoritative code: `src/workspace/frontend.ts`, `src/workspace/service.ts` (`runFrontend`, lines ~236-459), `src/workspace/app-capabilities.ts`, `src/frame-engine/*`, `src/shared/frontend-frame.ts`, `src/shared/app-kit.ts`.

### A.1 Function signature, input and output

An app is the **body of one synchronous JavaScript function** `(input, tools) => output`. A v2 app carries the marker `'use trialagents v2'` in the first 3 lines / 400 characters of the source, after the generated `templateConfiguration` / `templateBindings` lines (`src/workspace/browser-runtime.ts:20-23`). For v2 the kit source is prepended: effective source = `KIT_SOURCE + '\n' + source` (`browser-runtime.ts:54`). Everything crossing the boundary is JSON. No async, no network, no timers, no DOM (`templates/APP_REFERENCE.md:9-24`).

`input` (`templates/APP_REFERENCE.md:26-36`, request schema `src/workspace/frontend.ts:5-16`, built at `src/workspace/service.ts:387`):

| Field | Content |
|---|---|
| `event` | `{kind, action, value, form}`. `kind`: `open`, `click`, `change`, `submit`, `command`, and (v2) `refresh`. `action` ≤200 chars. `value`: string ≤50,000, boolean or null. `form`: record of form values (≤100 keys, each ≤50,000; `src/shared/frontend-frame.ts:294-309`). |
| `state` | The app's own UI state returned by the previous run, ≤100 KB. |
| `saved` | Whether the app is a saved app (not a preview). |
| `writable` | Whether this person may write through the app (`service.ts:291`). |
| `route` | Route string passed by the host. |
| `appRole` (v2) | `owner`, `editor` or `viewer` (`service.ts:283-287`). |
| `context` (v2) | Per-person, per-app context object the app returned earlier; ≤4 KB; stored in table `app_person_context` (`service.ts:466+`). |
| `viewport` (v2) | `{width: 'phone'|'panel'|'wide', coarse}`; frame reports <480 px phone, <800 px panel, else wide (`frontend-frame.ts:240`). |

Return value (`templates/APP_REFERENCE.md:38-45`; schemas `frontend.ts:17-19`; in-frame check `src/frame-engine/local-runtime.ts:51-63`):

| Field | Content |
|---|---|
| `html` | ≤200,000 chars, sanitised by the frame. |
| `css` | ≤50,000 chars (runtime CSS + app CSS together ≤50,000; `service.ts:394-400`). |
| `state` | JSON, ≤100,000 bytes. |
| `notice` (v2) | `{kind: 'info'|'success'|'error', message}`, message ≤300 chars. |
| `context` (v2) | Object ≤4 KB to persist for this person. |
| `controls` (v1 only) | ≤500 controls. v2 allows only the keys `html, css, state, notice, context`. |

Runtime limits: 15 s wall clock, 100 capability calls per event, 1 MiB per capability call payload, 4 MiB total read budget per run (`src/foundation/runtime.ts:7` `LIMITS`, budget check `runtime.ts:59`), 64 MiB WASM / 16 MiB guest heap, 256 KiB stack (in-frame: `src/frame-engine/engine-core.ts:7`). Server concurrency: 2 concurrent runs per web process, 1 per workspace/user (`docs/FRONTEND_CODE.md`, `service.ts:67,269`).

### A.2 Capabilities: every `tools.call('<name>', input)`

`tools.call` and `tools.list` are defined by the guest wrapper (`engine-core.ts:14-21`; server side `src/foundation/tools.ts:11`). The server dispatcher is the handler in `src/workspace/service.ts:292-385`; reads are in `src/workspace/app-capabilities.ts`. "Browser" below means: the frame may answer it from its local store of seeded/filled reads (`FILLABLE_READS`, `local-runtime.ts:11-14`), and a miss is filled with `read_app_data` without running app code on the server. "Server" means the event must be re-run in the server sandbox through `run_component_frontend` (`local-runtime.ts:74-105` returns `{kind:'server', reason:'action:<name>'}`).

**Record reads (browser)**

| Name | Arguments | Result | Notes |
|---|---|---|---|
| `records.read` | `{typeId, q? ≤500, sort? {field, direction}, limit 0-100 (default 25), offset ≤1,000,000, filters? record}` (`frontend.ts:21`) | `{tableName, rows:[{id, version, data, ...}], total, limit, offset}`; for a restricted table `{unavailable:true, message, rows:[], total:null, limit, offset}` | Table must be bound to the app; ≤8 filters, only on readable bound fields; sort not on calculated fields; a row >100,000 bytes fails with `read_limit`; project-scoped apps are fenced through `project_records` (`app-capabilities.ts:99-125`). |
| `records.readMany` | `{reads: [1..12 records.read inputs]}` | `{results:[...]}` in order, each exactly a `records.read` result | Permissions checked once per batch; ≤100 batched reads per run (`app-capabilities.ts:84-89`, `READ_BATCH_LIMIT=12` line 13). |
| `records.get` | `{recordId}` | `{id, typeId, version, data}` | Only when `SIMPLE_APPS_ENABLED==='true'` (`app-capabilities.ts:56,72-80`). No catalog app uses it. |
| `records.summarize` | `{typeId, groupBy?, metric?, q?}` (`app-capabilities.ts:17`) | `{totals:{count, sum, average, minimum, maximum, unavailable}, groups, groupsTruncated, metric}` | Totals over the full authorised table. Refused for project-scoped apps (`summary_scope`) (`app-capabilities.ts:91-98`). |
| `project.records` | `{offset}` | `{projectId, records, nextOffset}` | `project_required` if the app is not in a project (`app-capabilities.ts:60-67`). |
| `project.relationships` | `{offset}` | `{projectId, relationships, nextOffset}` | Same. |
| `roles.list` | none | `{roles:[{writer?, role, name, contract, connected, typeId, optional, readOnly, writable, fields:[{id, field, mode}]}]}` | `app-capabilities.ts:69`. |
| `integrations.list` | none | List of optional cross-app role connections and whether each is connected | `app-capabilities.ts:71`. |

**Documents and files**

| Name | Arguments | Result | Where |
|---|---|---|---|
| `documents.list` | `{limit}` | Newest ≤200 visible versions: `documentId, versionId, version, latest, filename, aiReadable, extraction, uploadedOn, complete` | Browser. Unsaved previews get `{unavailable:true}` (`templates/APP_REFERENCE.md:205-213`, `src/workspace/app-documents.ts:13`). |
| `documents.search` | `{query}` | Hits with passages, pages and coverage | Browser. |
| `documents.text` | `{versionId, offset}` | 12,000-character chunks | Browser. |
| `documents.quote` | `{versionId, quote, page}` | Whether the exact sentence occurs and on which pages; no text returned | Browser. |
| `files.list` | none | App file list | Browser. |
| `files.text` | file reference | Text content | **Server** (`service.ts:337-347`). |
| `files.image` | file reference | `{dataUrl}`; PNG/JPEG/GIF/WebP ≤120 KB | **Server**. |

**External exchange reads (browser)** — reads cover only groups the app created; recipient links are redacted for assistants (`service.ts:318-334`; list in `src/domain/external-exchange.ts:403`; prose `templates/APP_REFERENCE.md:215-253`):
`exchange.list({groupId?, appRef?, series?})`, `exchange.status({exchangeId})`, `exchange.listSubmissions({groupId|exchangeId})`, `exchange.listMessages({groupId|exchangeId})`, `exchange.defaultEmail({groupId, emailType})`, `exchange.prepareEmail({groupId, emailType, exchangeIds?, subject?, body?, overrides?, nameKind?, customName?, scheduleAt?})` (returns the exact emails, for `update` also `subject, text, html, headers, clientChecks`, `excluded`), `exchange.listEmails(...)`, `exchange.notifications()`, `exchange.listQuestions({groupId|exchangeId})`, `exchange.previewContent({content})`, `exchange.listResponses({groupId|exchangeId})`, `exchange.series({series})`.

**External exchange writes (server)** — 23 names (`external-exchange.ts:402`): `exchange.createGroup, invite, updateBrief, shareDocuments, requestDocument, extend, revoke, sendEmail, acceptSubmission, acceptFile, reply, replyAll, publishClarification, saveDefaultEmail, defineLevels, setLevels, replaceDocument, answer, publishAnswer, approveDigest, archiveGroup, setRoomNotices, updateContent`.
Rules (`service.ts:318-334`): only on `click`/`submit`; one exchange write per action; a human's preparation-kind write (`preparationKinds`, `external-exchange.ts:428`) before anything has reached a recipient is applied directly and returns `{status:'saved'}`; everything else, and every assistant-origin write, returns `{status:'review_required'}` and a person confirms one review. Same-action record changes join that review and transaction.

**Writes and other server-only capabilities**

| Name | Arguments | Result | Rules |
|---|---|---|---|
| `records.save` (v2) | `{changes:[1..50]}`; change kinds `create_record`, `update_record`, `archive_record` (`{kind:'archive_record', recordId, expectedVersion}`) (`frontend.ts:23-27`) | `{status:'saving', count}` during the run; the save happens after the run | v2 only; saved app only; event kind `click`/`change`/`submit`, or `command` with a request key (`service.ts:373-378`). Direct save in one transaction, no review (`saveRecordsIn`, `service.ts:~538-564`). |
| `records.propose` (v1) | `{changes}` | `{status:'proposed', count}` | `service.ts:379-383`. Used only by v1 apps. |
| `undo.list` | none | `{actions:[{undoId, label, at}]}`, ≤20, last 60 min, the person's own actions in this app | `service.ts:296-301`, `575-580`; table `app_undo_entries`. |
| `undo.run` | `{undoId}` | Reverses one action as a new checked change | Human origin, `click`/`submit`, saved app with a `viewId`. Refused when the record changed since. |
| `layout.propose` | layout object | `{status:'proposed'}` | App owner only; custom layout or tracker layout; goes to the approval footer (`service.ts:360-370`). |
| `connectors.call` | `{connectionId, operation ≤64, requestKey, parameters?, records?}` | `{status:'review_required', reviewId, digest, reviewUrl}` or a queued job `{id, status}`; replay adds `replayed:true` | Gated by `SIMPLE_APPS_ENABLED==='true'`; refused for command events and previews; ≤3 connector reviews per event; always queued (`service.ts:311-316`). No catalog app uses it. |
| `connectors.status` | `{jobId}` | `{id, status, result, diagnostic, deliveryStatus, createdAt, finishedAt}` | Same gate (`service.ts:306`, `src/app-services/jobs.ts:20-23`). |
| `actions.list` / `actions.run` / `actions.status` | — | Platform actions (automation steps) | Same gate (`service.ts:302-310`). **Removed with automations.** |
| `functions.invoke` / `functions.status` | function name + input | `pending_render_completion` semantics; ≤3 per event | `service.ts:348-359`. **Removed with automations.** |
| `tools.list` | none | Capability names | Server (`foundation/tools.ts:11`). |
| anything else | | error `capability_unavailable` | `service.ts:385`. |

Per-event limits: 100 calls, 4 MiB read budget, 15 s (`templates/APP_REFERENCE.md:65`; enforced at `src/foundation/runtime.ts:7,57-59`).

Catalog usage (see B): the 16 live v2 apps use only `records.read`, `records.readMany`, `records.summarize`, `records.save`, `roles.list`, `integrations.list`, `documents.list/search/quote`, exchange reads and writes, `undo.list`, `undo.run`, `layout.propose`. None calls `connectors.*`, `functions.*`, `actions.*`, `files.*`, `project.*` or `records.get`.

### A.3 `kit` API surface (names only)

`src/shared/app-kit.ts`: `KIT_VERSION='trialagents.kit.1'` (line 8); frozen export at line 123.

- Text safety: `esc`, `attr`
- Structure: `layout`, `page`, `nav`, `panel`, `settings`
- Data display: `table`, `cell`, `edit`, `empty`, `pager`, `board`, `move`, `stat`
- Controls and feedback: `button`, `picker`, `undo`, `notice`
- Meta: `version`

Events the kit emits as `event.action`: `nav:<id>`, `edit:<recordId>:<field>[:<version>]`, board drop `<action>` with value `cardId>columnId` and `<action>-menu:<cardId>`, pager `<action>:<offset>`, `panel:close`, `settings:save`, `undo:<undoId>`, picker default action `context`.
CSS: `k-` classes inside `@layer trialagents-kit` (`app-kit.ts:20-59,77`); components list `KIT_COMPONENTS` (61-74).

### A.4 HTML/CSS restrictions, `data-*` attributes, platform links, limits

Sanitiser: `src/shared/frontend-frame.ts:67-84`.

- **Tags**: `div span p h1-h6 section article header footer main nav aside ul ol li dl dt dd table thead tbody tfoot tr th td caption colgroup col form label input textarea select option optgroup button fieldset legend output progress meter details summary br hr pre code blockquote strong em b i u s small sub sup a img` and SVG `svg g path rect circle ellipse line polyline polygon text tspan defs lineargradient radialgradient stop clippath title desc`. No `script`, `style`, `iframe`, `link`, `video`, `canvas`.
- **Attributes**: `class id style title role tabindex name value placeholder disabled readonly required checked selected multiple min max step minlength maxlength rows cols colspan rowspan scope for width height alt`, SVG geometry/paint attributes, `draggable inert hidden`, all `aria-*`, a fixed list of input types, and the `data-*` attributes below. No event-handler attributes.
- **Images**: `img src` only `data:image/(png|jpeg|gif|webp);base64,...`.
- **Links**: `a href` only when app links are enabled: ≤2,000 chars; relative, `https:`, `mailto:`, `tel:`, or `platform:(access|logs|automations)` (`frontend-frame.ts:70-84`). `platform:automations` must be removed.
- **Frame policy** (`framePolicy()`, `frontend-frame.ts:351-353`): `default-src 'none'; script-src 'sha256-…' 'sha256-…' 'wasm-unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'`.

`data-*` attributes the frame interprets:

| Attribute | Meaning |
|---|---|
| `data-action` | Sends an event with this action (click, change, submit) (`frontend-frame.ts:312-319`). |
| `data-ui-state` | Element state the frame keeps across re-renders (`templates/APP_REFERENCE.md:137-147`). |
| `data-trialy-integration="install <role>"` | Opens the platform flow to connect an optional role → host message `trialy.integration`. |
| `data-trialy-open="<role> <recordId>"` | "Open in the owning app" → `trialy.open` → `resolve_app_open` (`src/workspace/app-commands.ts:167-176`). |
| `data-trialy-document="upload <context>"` | Platform upload dialog → later event `document:uploaded:<context>` with the version id as `value`. |
| `data-trialy-example`, `data-trialy-value`, `data-trialy-slot` | Platform-rendered slots/values. |
| `data-drag`, `data-drop`, `data-drop-action`, `data-reorder` | Drag and drop; drop sends `data-drop-action` (`frontend-frame.ts:334-337`). |
| `data-resize-column`, `data-resize-row`, `data-label` | Table resizing and labels. |

Limits: html 200,000 chars; css 50,000; state 100,000 bytes; context 4,096 bytes; catalog file ≤300,000 bytes; source ≤180,000 chars for templates (`templates/APP_REFERENCE.md:352-359`), component `source` ≤260,000 (`src/workspace/schema.ts:22-31`); app commands ≤60.

### A.5 The in-browser engine today

**Files**

- `src/frame-engine/engine-core.ts` (75 lines): QuickJS in WASM (`@jitl/quickjs-wasmfile-release-sync`), `ENGINE_LIMITS`, `guestWrapper`, `startEngine` (throws `wasm_blocked`), `loadApp` (the app stays loaded; `render(input, bridge)`), `readKey`.
- `src/frame-engine/local-runtime.ts` (106 lines): the local store and the local capability bridge.
- `src/frame-engine/frame-entry.ts` (12 lines): exposes `window.TrialyEngine = {start, createStore, createLocalApp, readKey, STORE_TTL}`.
- `src/shared/frontend-frame.ts` (358 lines): the sandboxed frame document, sanitiser, postMessage protocol, local/remote dispatch (engine part lines 166-224).
- `src/shared/FrontendCodeRuntime.tsx` (350 lines): the host React component that owns the frame and talks to the server.
- `src/workspace/browser-runtime.ts` (60 lines): server-side decisions (`browserMode`, `effectiveSource`, `sourceDigest`, `SEED_BYTES`).

**Build and embedding**

- `scripts/build-frame-engine.mjs` bundles `frame-entry.ts` with esbuild (IIFE) into `src/shared/frame-engine.generated.ts` exporting `FRAME_ENGINE_SCRIPT` (61,939 bytes); `npm run build` runs it with `--check` (package.json line 12).
- `src/shared/frame-engine.ts` reads the WASM binary from `node_modules` (`emscripten-module.wasm`) and base64-encodes it; `frontendFrameDocument` (`frontend-frame.ts:355-357`) embeds it as `<script type="application/x-trialy-engine" id="trialy-engine-binary">`. Both scripts are hash-pinned in the frame CSP.
- App code reaches the frame by fingerprint: `sourceDigest` = first 32 hex of sha256 of the effective source (`browser-runtime.ts:58`); the host sends up to 16 digests it already holds (`browser.have`, `frontend.ts:5-16`) and fetches missing code with `read_app_code` / `GET /api/workspaces/:w/apps/:id/code/:digest` (`FrontendCodeRuntime.tsx:100-112`).

**Seeding**

1. The host calls `run_component_frontend` with `event.kind='open'` (`FrontendCodeRuntime.tsx:115-118`). The server runs the app in the server QuickJS child process and records every read capability call with its result (`service.ts:388-392`).
2. If `browserMode` allows it (`browser-runtime.ts:42-51`), the response carries `browser = {mode:'v2', version, digest, reads, reset, input, styles, source?}` (`service.ts:448-449`); otherwise `{mode:'server', reason}`. Seeds are capped at 2 MiB (`SEED_BYTES`, `browser-runtime.ts:60`); larger → `reason:'seed_size'`.
3. The frame seeds its store (`createStore`, `local-runtime.ts:19-38`; entries keyed by capability name + input, TTL 120 s, `STORE_TTL` line 16), loads the app once, and **verifies the first screen**: it renders the same input locally and requires identical `html`/`state`; a mismatch switches the app to server mode (`frontend-frame.ts:177-193`).
4. Background warm-up: the frame pre-runs `nav|tab|screen|view:` actions found in the page to discover and fetch the reads they need (`frontend-frame.ts:198-206`).

**Local event handling** (`local-runtime.ts:74-105`, `frontend-frame.ts:213-224`)

- Read hit in the store → answered locally.
- Read miss (v2) → the call returns a pending-shaped empty result (`pendingShape`, lines 41-48), the miss is recorded, the screen paints, and the frame asks the host for the missing reads (`trialy.reads` → `read_app_data`, ≤12 reads per request, `frontend.ts:33`); when they arrive the event is rendered again. v1 apps throw "Data is loading" instead.
- `read_app_data` (`service.ts:~511-530`): reads only; one access check before, an `access_version` re-check after; per read `{ok:true, value}` or `{ok:false, error:{code, message}}`; returns `{componentId, version, viewId, accessVersion, results}`. No app code runs on the server.
- `records.save` (v2, 1-50 changes, event kind click/change/submit): pushed to `saves`, the store is patched optimistically (`store.patch` handles `update_record` and `archive_record` only — **`create_record` is not patched**), and the call returns `{status:'saving', count}`. The frame paints the optimistic result and posts `trialy.event` with `optimistic:true`; the host then sends the **same event** to `run_component_frontend` with a `requestKey`. The server re-executes the app in its sandbox, performs the save (`saveRecordsIn`: advisory lock on the request key, `commit_receipts` idempotency, `mergeConcurrentEdits`, validation, `applyRecordChanges`, audit `component.records_applied` with `direct:true`, returns `{status:'saved', requestKey, rows, invalidated, undoId, savedAt}`) and **renders the app again with `event open`** (`service.ts:455-458`). On failure the frame rolls back the store snapshot (`serverIdle`, `frontend-frame.ts:~234-239`).
- Context: when the returned `context` changed, the host calls `set_app_context` (separate call, no sandbox).
- `save_app_records` (`FrontendCodeRuntime.tsx:190`) is **not** used by v2 app frames; only the standard tracker's add/duplicate/delete path uses it. `undo_app_change` likewise is tracker-only on the host.
- Access re-check: the host calls `check_component_access` every 30 s while visible and on focus/return (`src/shared/useAccessRecheck.ts`, `FrontendCodeRuntime.tsx:136-139`); it returns `{id, version, accessVersion, accessStamp}` and runs no app code (`service.ts:755-759`).

**Every case where a v2 app still needs `run_component_frontend` (server sandbox) today**

1. **First render** of every app open (`open`), and `loadPublished` (`read_project_component` then open); also host-initiated `refresh` and route changes.
2. **Every `records.save`**: the event is replayed on the server to do the save, then the app is rendered again with `open`.
3. **App commands**: `event.kind==='command'` forces server mode (`browser-runtime.ts:42-51`); `run_app_command` calls `runFrontend` (`src/workspace/app-commands.ts:123-154`). This is how assistants read and write through an app.
4. `undo.list` and `undo.run`.
5. `layout.propose`.
6. All **exchange writes** (including the server-side decision between direct save and `review_required`).
7. `connectors.call`, `connectors.status`, `actions.*`, `functions.invoke`, `functions.status`.
8. `files.text`, `files.image`.
9. `tools.list`.
10. `records.propose` (v1 name, if a v2 app calls it).
11. Document upload follow-up: the event `document:uploaded:<context>` is an ordinary event; attaching the version is a `records.save` → server.
12. **Any local failure or fallback**: engine unavailable or WASM blocked; code fetch failed; first-screen mismatch; invalid or oversized local output (`{kind:'server', reason:'output'}`); exception in app code; for v1 apps, read misses not resolved after 3 fill rounds (`frontend-frame.ts` `runLocal`; v2 misses repaint after each fill and have no round cap); failed `read_app_data`; seed over 2 MiB (`seed_size`); `APP_BROWSER_RUNTIME=off`; unsaved previews (`previewId`: no browser payload); public links (always server mode, `docs/FRONTEND_CODE.md:28-40`); v1 apps not listed in `templates/browser-runtime.json`.
13. Any call to a capability outside `FILLABLE_READS` during the run marks the run as having side effects, so the server tells the frame to `reset` its store.

For the rebuild this list is the work list: items 1-11 need a browser-side equivalent (a data API plus a write API with the same rules), and item 12 needs a defined behaviour without a server sandbox.

**Host ↔ frame messages** (`frontend-frame.ts:259-293`, `FrontendCodeRuntime.tsx:291-321`): `trialy.render`, `trialy.ready`, `trialy.engine`, `trialy.viewport`, `trialy.link`, `trialy.integration`, `trialy.open`, `trialy.document`, `trialy.dirty`, `trialy.approve`, `trialy.notice`, `trialy.local`, `trialy.reads`, `trialy.rendered`, `trialy.footer`, `trialy.state`, `trialy.resize`, `trialy.event`.

`run_component_frontend` response (`service.ts:451`): `queued, saved?, connectorReviews?, browser?, viewId, runtime ('trialy-frontend-js-v2'|'-v1'), frameUrl, html, css, state, notice?, accessVersion, accessStamp, controls, connected, proposal, temporary, tracker?`.

### A.6 Manifest, bindings, app commands, `templateLayoutSchema`

- **Component content** (`src/workspace/schema.ts:22-31`): `resourceKind` (`generic|tracker|form|visualization`), `manifest`, `name` ≤100, `sourceAccess` (`workspace|bindings`), `format`, `source` ≤260,000, `assets` ≤20 `{name, versionId}`, `execution` ≤20 `{name, revisionId, grantId?}`, `bindings` ≤100 `{typeId, fields[1..100]}`.
- **Manifest** (`src/workspace/resource-contract.ts:10-13`): `version:1`, `scope` (`project|workspace`), `fields[≤200] {id, typeId, field, schemaVersion, kind, mode: read|write, label?}`, `roles[≤50]`, plus automation-only parts `recipeDeclarations`, `functionDeclarations`, `automationRoles` (to be removed). Validation `validateResource` 33-55; `requireManifestWrite` 56-58 (a field is writable through the app only with `mode:'write'`).
- **Role declarations** (`src/workspace/role-contracts.ts:12-34`): `{role, contract, reads?, optional?, readOnly?, integration?, linked?, chosen?, typeId?, fields?}`. A role is a named table shape (`<namespace>.<table>` with a contract such as `core.v1`, `runway.v2`); installing an app binds each role to a table (creating it or connecting an existing one).
- **Installer schemas**: `templates/catalog-installers.json` maps `<appId>@<version>` to a schema file under `templates/source/...` listing roles, contracts and fields.
- **App commands** (`src/workspace/app-commands.ts`): declared in source as one line `const appCommands=[...];` (regex line 47); each `{id, label ≤100, mode: read|propose|layout, description ≤400, screen?, input (JSON-schema subset)}`; ≤60 unique ids (lines 21-45). `list_app_commands` / `run_app_command {appId, expectedVersion, command, input, requestKey}` (94-95); input ≤50,000 bytes; result ≤64,000 bytes (`RESULT_LIMIT`, 99); idempotent by `workspace_receipts.commandRequestKey`; the app receives `event {kind:'command', action:<id>, value:<JSON input>}` and answers in `state.command = {ok, result?, error?}`; tool result `{appId, version, command, mode, ok, result, error?, proposal, saved? {rows, savedAt}, nextStep?}`; audit `app.command` (123-154). Switch: `APP_COMMANDS_ENABLED!=='false'` (97).
- **`templateLayoutSchema`** (`src/shared/custom-layout.ts`): declared in source as `const templateLayoutSchema=...`; `{screens[1..8] {id, label}, groups {<group>: [{id, label}]}}` (line 4); the saved profile is `{heading, tabs, cols, visible, labels?, defaults?}` (5-8); read/validate/update at 10-37. Changed through `layout.propose` (app owner) and the approval footer.

---

## B. Catalog

Files: `templates/apps/<id>-<version>.json` (keys: `id, version, name, description, tags, whenToUse, whenNotToUse, engine, defaults, options, instructions, documentation, examples, deprecated, source`, optional `recommendedAutomations, automationFeatures, functions, upgradeFrom`); `templates/catalog-availability.json` (per-channel switches `platform`/`chatgpt`/`claude`); `templates/catalog-seed.json` (version approved by default; `src/workspace/template-catalog.ts:27`: seed version → `approved`, others `draft`); `templates/browser-runtime.json` (v1 versions allowed to run in the browser: exactly the 16 live apps at their seed versions); `templates/catalog-installers.json`; `templates/catalog-retirements.json` (7 retired versions).

**Important state**: every approved (seed) version is **v1**. The v2 versions listed below are the latest files but are **drafts awaiting owner approval** (`HISTORY.md:69`). The decision "forget about older apps" therefore means the rebuild ships the v2 versions and drops the v1 seed versions.

Counts: 36 app ids with files; 32 in availability; **16 switched on for all three channels** (platform, ChatGPT, Claude — no app is on for only some channels); 16 switched off on all three; 4 outside availability (`life.sponsor-rfp-management` retired, `simple.calculator`, `simple.checklist`, `vivid.tracker`).

**Automation declarations: 14 of the 16 live apps declare automation features** (all except `life.contracts` and `life.cro-selection`). Totals in the latest versions: 35 recommended automations, 2 automation features, 32 functions. The 16 switched-off apps declare none (only documentation prose `tasks.mode: optional`).

### B.1 Live apps (switched on: platform = ChatGPT = Claude = on; latest version is v2 for all 16)

Legend: commands = total (read/propose/layout). Core roles are `core.v1`. (O) optional, (R) read-only, (I) optional integration to another app's table. Capability names are the literal `tools.call` names found in the source, including calls through the apps' own wrappers (`xcall`, `xPaged`, `xread`, `xwrite`).

| App id | Name | Latest (seed) | Source chars | Commands | Layout schema | Own roles (created/bound) | Roles read from other apps | Capability namespaces |
|---|---|---|---|---|---|---|---|---|
| `life.cash-runway` | Runway | 3.0.0 (2.2.1) | 205,388 | 37 (10/26/1) | yes | `runway.settings, plan_lines, positions, actuals, month_closes, budgets, scenarios, fx_rates` (runway.v2); core `programs, organizations, agreements` | (OI) `programs.plan_items` (programs.v2), `croselection.awards`, `contracts.obligations` (contracts.v1), `fundraise.tranches` | records (read, readMany, summarize, save), integrations, undo, layout |
| `life.contracts` | Contracts | 2.0.0 (1.1.1) | 126,595 | 0 | no | `contracts.settings, terms` (contracts.v1), `contracts.obligations` (contracts.v2); core `agreements, organizations, people(O), programs(O), studies(O)` | (OI) `programs.plan_items` | records (readMany, save), documents (list, search, quote), integrations, undo |
| `life.cro-selection` | CRO Selection | 3.0.0 (2.1.1) | 198,463 | 27 (6/20/1) | yes | `croselection.settings, requests, invitations, proposals, proposal_lines, criteria, scores, checklist_items, awards` (croselection.v1); core `organizations, people(O), programs(O), studies(O), agreements(O)` | none | records (read, readMany, save), documents (list), exchange (7 reads, 14 writes), undo, layout |
| `life.data-room` | Data Room | 2.0.0 (1.1.1) | 168,749 | 32 (12/19/1) | yes | `dataroom.settings, templates, rooms, levels, sections, items, access_grants, engagement, questions` (dataroom.v1); core `organizations, people(O), programs(O), agreements(O)` | none | records (read, readMany, save), documents (list), exchange (4 reads, 15 writes), undo, layout |
| `life.deal-radar` | Deal Radar | 2.0.0 (1.0.1) | 65,742 | 0 | no | `dealradar.settings, scopes, runs` (dealradar.v1), `dealradar.deals, events` (radar.v1); core `organizations, programs(OR)` | none | records (read, readMany, save), undo |
| `life.funding-radar` | Funding Radar | 2.0.0 (1.0.1) | 65,969 | 0 | no | `fundingradar.settings, scopes, runs`, `fundingradar.financings, events` (radar.v1); core as above | none | records, undo |
| `life.literature-radar` | Literature Radar | 3.0.0 (2.0.1) | 65,929 | 0 | no | `literatureradar.settings, scopes, publications, runs`, `events` (radar.v1); core as above | none | records, undo |
| `life.market-radar` | Market Radar | 2.0.0 (1.0.1) | 66,323 | 0 | no | `marketradar.settings, scopes, products, runs`, `events` (radar.v1) | none | records, undo |
| `life.patent-radar` | Patent Radar | 2.0.0 (1.0.1) | 66,676 | 0 | no | `patentradar.settings, scopes, families, runs`, `events` (radar.v1) | none | records, undo |
| `life.pipeline-radar` | Pipeline Radar | 2.0.0 (1.0.1) | 66,386 | 0 | no | `pipelineradar.settings, scopes, assets, runs`, `events` (radar.v1) | none | records, undo |
| `life.regulatory-radar` | Regulatory Radar | 2.0.0 (1.0.1) | 66,362 | 0 | no | `regulatoryradar.settings, scopes, items, runs`, `events` (radar.v1) | none | records, undo |
| `life.trial-radar` | Trial Radar | 2.0.0 (1.0.1) | 67,449 | 0 | no | `trialradar.settings, scopes, trials, runs`, `events` (radar.v1) | none | records, undo |
| `life.investor-crm` | Fundraise | 3.0.0 (2.0.1) | 100,594 | 0 | no | `fundraise.settings, investor_profiles, rounds, opportunities, activities, research_reports, tranches` (fundraise.v1); core `organizations, people` | (OI) `dataroom.access_grants`, `dataroom.engagement`, `programs.plan_items` | records (readMany, save), integrations, undo |
| `life.investor-updates` | Investor Updates | 2.0.0 (1.0.1) | 206,373 | 39 (16/22/1) | yes | `investorupdates.settings, categories, share_classes, recipients, templates, plans, meetings, updates, deliveries, responses` (investorupdates.v1); core `organizations, people, programs(O)` | none | records (read, readMany, save), documents (list), exchange (4 reads incl. `series`, 5 writes), undo, layout |
| `life.partnership-tracker` | Partnerships | 3.0.0 (2.2.1) | 185,541 | 50 (18/31/1) | no | `partnerships.settings, asset_profiles, opportunities, stage_history, activities, follow_ups, conferences, briefs, signals, tag_categories, views, research_reports` (partnerships.v1); core `organizations, people, programs, agreements(OR)` | (OI) `dataroom.access_grants`, `dataroom.engagement` | records (read, readMany, summarize, save), documents (list), integrations, roles, undo |
| `life.project-oversight` | Programs | 3.0.0 (2.2.1) | 144,671 | 27 (13/13/1) | yes | `programs.plan_items, slips, decisions, raid, updates, reports, settings, team, digests` (programs.v2); core `programs, people(O)` | (OI) `runway.month_closes` | records (read, readMany, save), integrations, undo, layout |

Also used in sources: `data-trialy-document` (Contracts, CRO Selection, Investor Updates), `data-trialy-integration` (Contracts, Fundraise, Partnerships, Programs), `data-trialy-open` (Partnerships, Programs), `platform:logs` (Contracts ×2), `platform:access` (Investor Updates).
Command ids such as `layout.save` and `integrations.read` appear in sources as app command ids, not capabilities.

### B.2 Automation declarations to strip, per live app

| App | Declarations (latest version; seed versions carry the same counts) | What must be stripped |
|---|---|---|
| Runway | 4 recommended: `runway_below_target` (email on `runway.month_closes.runway_status` → below_target), `month_close_reminder` (email, monthly, 5th business day), `monthly_fx_rates` (research, monthly; reads `runway.settings`/`fx_rates`, writes `runway.fx_rates`), `monthly_runway_digest` (email on month close created) | The 4 recipes; one `platform:automations` link in Settings text. FX rates become manual entry or a connector call. |
| Contracts | none | Nothing. |
| CRO Selection | none | Nothing. |
| Data Room | 1 recommended `weekly_room_summary` (email, weekly; summary function `room_summary`); 1 function | Recipe and function. |
| Deal, Funding, Literature, Pipeline, Trial Radar | 2 recommended each: `scan` (research + email, weekly; writes main table, `events`, `runs`) and `alert` (email after a scan); 3 functions each (`brief`, `digest_summary`, `alert_summary`) | Recipes and functions; the `platform:automations` link on the empty/Runs screen ("ask Claude or ChatGPT to 'Build … now'"); decide the fate of the Runs screen and `<x>radar.runs` table (they only record automation runs). Without scans a radar is filled by the user's own assistant through records writes. |
| Market, Patent, Regulatory Radar | Same as above with `scan` monthly (first Monday) | Same. |
| Fundraise | 2 recommended: `investor_research` (research, weekly; function `research_brief`; writes `organizations`, `investor_profiles`, `research_reports`), `weekly_digest` (email; function `round_digest`); 2 functions | Recipes and functions; `platform:automations` button on the research reports card. |
| Investor Updates | 4 recommended: `meeting_before_draft` (research, 7 days before a meeting; `meeting_brief`), `ready_for_review` (email on `updates.status` → in_review), `new_response` (email on a new response), `weekly_digest` (email; `updates_digest`); 1 feature `scheduled_draft` (research per plan, context role `investorupdates.plans`, `next_period_end` + 3 days; `plan_brief`); 3 functions | Recipes, feature, functions; 3 `platform:automations` links ("Scheduled drafts run in Automations", "Drafts and digests run in Automations", per-plan scheduled update text). Plans stay as data; drafting becomes a manual/assistant action. |
| Partnerships | 2 recommended: `partner_research` (research + email, weekly; writes `signals`, `research_reports`), `meeting_briefs` (research, 1 day before `activities.occurred_on`; writes `briefs`); no functions | Recipes; 3 `platform:automations` links (signals, digest settings "Schedule and recipients", research reports). Signals, briefs and research reports screens stay as data screens. |
| Programs | 6 recommended: `weekly_digest` (research + email; `digest_brief`; writes `programs.digests`), `team_added`, `item_assigned`, `item_due`, `raid_assigned`, `raid_review` (emails on date fields `added_on`/`assigned_on`/`remind_on`); 1 feature `weekly_digest_plain` (email; `digest_email`); 2 functions | Recipes, feature, functions; "Open Automations" link on the digest screen. |

Platform-side items to remove with them: manifest keys `recipeDeclarations`, `functionDeclarations`, `automationRoles` (`src/workspace/resource-contract.ts:10-13`); `src/automations/recipes-schema.ts`; `src/workspace/app-functions-schema.ts`; capabilities `functions.*` and `actions.*`; the `platform:automations` link target (`frontend-frame.ts:70-84`); the read-only `automation` rows in the Access grid; automation entries in logs (D.6).

### B.3 Switched-off and other apps (all v1; `records.read` + `records.propose` only; no commands; no automation declarations)

| App id | Name | Version | Source chars | Roles (unprefixed, no contract) |
|---|---|---|---|---|
| `life.client-signals-crm` | Client Signals & CRM | 1.0.1 | 103,331 | 8 tables |
| `life.co-site-feasibility` | Site Feasibility Management — Sponsor | 1.1.1 | 105,307 | 8 |
| `life.co-trial-monitoring-pv` | Trial Monitoring & PV Oversight — Sponsor | 1.1.1 | 90,885 | 8 |
| `life.cro-oversight` | CRO Oversight | 1.2.1 | 56,675 | 6 |
| `life.cro-resource-planning` | CRO Resource Planning | 1.0.2 | 60,729 | 5 |
| `life.cro-rfp-management` | RFP Management | 1.2.1 | 66,262 | 5 |
| `life.cro-site-feasibility` | Site Feasibility Management | 1.2.1 | 79,131 | 6 |
| `life.cro-sponsor-updates` | Sponsor Updates — CRO | 1.0.1 | 86,391 | 8 |
| `life.experiment-notebook` | Experiment Notebook | 1.2.2 | 86,154 | 7 |
| `life.grant-pipeline` | Grant Pipeline | 1.0.1 | 62,488 | 4 |
| `life.hiring-resource-management` | Biotech Hiring & Resource Management | 1.4.2 | 58,937 | 5 |
| `life.inventory-management` | Inventory Management | 1.0.2 | 86,644 | 5 |
| `life.investigator-crm` | Investigator CRM | 1.0.1 | 80,173 | 8 |
| `life.pi-network-management` | PI Network Management | 1.0.1 | 112,740 | 10 |
| `life.publication-management` | Publication Management | 1.0.1 | 81,120 | 8 |
| `life.trial-regulatory-submission` | Trial Regulatory Submission | 1.0.1 | 76,347 | 7 |
| `life.sponsor-rfp-management` | Sponsor RFP Management | 1.0.1 (retired, not in availability) | 83,460 | 8 |
| `simple.calculator` | Budget calculator | 1.2.0 (not in availability) | 1,180 | none |
| `simple.checklist` | Planning checklist | 1.2.0 (not in availability) | 1,099 | none |
| `vivid.tracker` | Vivid tracker | 1.4.0 (engine `tracker`, not `frontend-js`) | 0 | none |

All have a `templateLayoutSchema` except the two `simple.*` apps and `vivid.tracker`. Being v1 they cannot run in a browser-only runtime as they are (they use `records.propose` and the v1 `controls` output); under "forget about older apps" they are out of scope.

### B.4 Cross-app contracts

`templates/core-contract/v1.json` — contract `core.v1`:

| Role | Fields |
|---|---|
| `organizations` | 5 |
| `people` | 5 |
| `programs` | 11 |
| `studies` | 6 |
| `agreements` | 14 |

`templates/contracts/outputs.json` — registry `role-contracts`, version `2026-11-14`:

| Role | Writer app | Contract: field count |
|---|---|---|
| `runway.month_closes` | life.cash-runway | runway.v2: 11 |
| `programs.plan_items` | life.project-oversight | programs.v2: 14 |
| `programs.reports` | life.project-oversight | programs.v2: 5 |
| `fundraise.tranches` | life.investor-crm | fundraise.v1: 8 |
| `dataroom.access_grants` | life.data-room | dataroom.v1: 10 |
| `dataroom.engagement` | life.data-room | dataroom.v1: 12 |
| `contracts.obligations` | life.contracts | contracts.v1: 17; contracts.v2: 18 |
| `croselection.awards` | life.cro-selection | croselection.v1: 16 |
| `trialradar.events`, `dealradar.events`, `fundingradar.events`, `literatureradar.events`, `pipelineradar.events`, `marketradar.events`, `patentradar.events`, `regulatoryradar.events` | the respective radar | radar.v1: 21 each |
| `dealradar.deals` | life.deal-radar | radar.v1: 27 |
| `fundingradar.financings` | life.funding-radar | radar.v1: 26 |

No live app's installer schema reads the radar event contracts or `programs.reports` today; the contracts that are actually consumed across apps are `programs.plan_items`, `runway.month_closes`, `fundraise.tranches`, `dataroom.access_grants`, `dataroom.engagement`, `contracts.obligations` and `croselection.awards`.

---

## C. Connectors

Product description: `docs/product/CONNECTORS_AND_USAGE.md` (70 lines). Code: `src/connectors/{schema,secrets,transport,service}.ts`, `src/server/connectors.ts`, `src/shared/ConnectorsPanel.tsx`, `src/app-services/jobs.ts`.

### C.1 Data model

`migrations/044_connectors.sql`:

- `connectors` (lines 2-7): `id, workspace_id, tenant_id, version, config jsonb, removed_at`, timestamps.
- `connector_credentials` (8-11): `connection_id` PK, `workspace_id, sealed text, rotated_at`.
- `connector_reviews` (12-17): `id, workspace_id, user_id, origin (human|ai), kind (config|invoke), digest, body, expires_at` (default now + 15 min), `consumed_at, result`.
- `connector_invocations` (18-25): `id, workspace_id, connection_id, user_id, app_id NOT NULL, operation, request_key, digest, status (running|succeeded|failed|unknown), effect, review_id, result, http_status, request_bytes, response_bytes, duration_ms, created_at, completed_at`; unique `(connection_id, user_id, request_key)`. `deadline_at` added in `migrations/046_app_services.sql:92`.
- Row-level security per workspace (28-36); immutability triggers (38-51).
- Queue: `app_service_jobs` (`migrations/046_app_services.sql:15-22`): `kind (email|connector), request_key, digest, payload, status (queued|running|succeeded|failed|cancelled|unknown), result, diagnostic, attempts`, lease columns.

Note `app_id NOT NULL`: today every invocation belongs to an app. Letting assistants call a connector directly needs this relaxed (or a pseudo-app).

Config (`src/connectors/schema.ts:27-34`): `type: 'generic_https'` (the only type), `name, description, baseUrl` (HTTPS origin only), `auth`: `none` | `bearer` | `header {header: x-* | api-key | apikey}`, `managers` ≤100, `enabled, expiresAt?`, `requestsPerMinute` 1-60 (default 30), `requestsPerAppPerMinute` 1-30 (default 10), `operations` 1-20.

Operation (`schema.ts:8-26`): `id, name, method (GET|POST|PUT|PATCH|DELETE), path` ≤500 with `{param}` templates, `effect (read|write|unknown)`, `execution (immediate|background)`, `timeoutSeconds` 1-1800 (immediate ≤60; defaults 20 / 300), `parameters` ≤30 `{name, kind: text|number|boolean|json, required, choices?}`, `constants`, `mappings` ≤30 `{parameter, typeId, field, recordIds?}` (values read server-side from records), `response {format: json|text, fields ≤50}`, `users` ≤100, `apps` ≤100, `aiEnabled` (default false), `destinations` ≤20 `{typeId, fields}` (where a response may be saved).

### C.2 Limits

Request ≤64 KiB; response ≤64 KiB; JSON values ≤64 KiB; review body ≤100,000 bytes; secret 1-4,096 chars without CR/LF/NUL; ≤3 running calls per connection; per-connection and per-app per-minute limits; response arrays truncated to 100 rows (`service.ts:239-245`); queued job payload ≤150,000 bytes (`src/app-services/jobs.ts:11`); reviews expire after 15 minutes; ≤3 connector reviews per app event.

### C.3 Lifecycle (`src/connectors/service.ts`)

1. **Create/edit**: only an organization owner creates; an owner or a listed manager edits (`manager`, 29-34). `prepare` (50-55) → `review` (56-63) stores a `config` review and returns `{status:'review_required', reviewId, digest, reviewUrl}` (`?tab=connectors&workspaceId=…&connectorReview=…`). `confirmConfig` (72-88) is human-only; changing `baseUrl` or `auth` clears the stored credential; audit `connector.configured`.
2. **Credential**: `replaceSecret` (89-99), human-only, audit `connector.credential_replaced`. There is no tool for an assistant to enter or read a credential.
3. **Use**: `inspect` (108-148) → `call` (152-159) → `dispatch` (177-211).
4. **Disable/remove** (100-107): audits `connector.disabled`, `connector.removed`.
5. Visibility: `list` (35-42) shows a connector to owners, managers and the users of an operation (to an assistant only when `aiEnabled`); returns `credentialStatus` (`not_required|configured|missing`) and `canManage`. Non-managers get a reduced config from `read` (43-49).

### C.4 Encryption and key handling (`src/connectors/secrets.ts`, 10 lines)

AES-256-GCM, 12-byte IV, additional authenticated data `${workspaceId}:${connectionId}`. Key from env `CONNECTOR_ENCRYPTION_KEY` (32 bytes, base64); previous keys in `CONNECTOR_PREVIOUS_ENCRYPTION_KEYS` (comma list) for rotation. Sealed format `v1.<keyId>.<base64(iv|ciphertext|tag)>` where keyId = first 16 hex of sha256(key). Errors `connector_key_missing`, `connector_key_unavailable`. The secret is opened only inside `dispatch`, and `filterResponse` redacts it from responses.

### C.5 Transport protections (`src/connectors/transport.ts`, 43 lines)

HTTPS only, port 443 only; no `localhost` / `.local`; every resolved address must be public (private, loopback, link-local, metadata ranges incl. 168.63.129.16 denied, IPv4 and IPv6); DNS resolved once and pinned for the connection; `agent:false`; `accept-encoding: identity`; redirects (3xx) and encoded responses rejected; request and response capped at 64 KiB; timeout clamped 1 s - 1,800 s (default 20 s) with a wall-clock deadline.

### C.6 How apps call connectors today

`tools.call('connectors.call', {connectionId, operation, requestKey, parameters?, records?})` (`src/workspace/service.ts:311-316`):

- Only when `SIMPLE_APPS_ENABLED==='true'`; refused for command events and unsaved previews; server-only.
- `inspect` requires: connector enabled, not expired, workspace not archived; caller is not a worker; app version matches; the operation lists **both the user and the app**; for assistant origin also `aiEnabled`. Mapped parameters are read server-side from the app's bound, readable fields within record/project scope. Path parameters must match `[A-Za-z0-9_-]+`. GET → query string; other methods → JSON body.
- A digest is computed over connector version, app version, `access_version`, stamps and the exact request.
- **`reviewRequired = effect !== 'read' || any caller-supplied parameter`**. So only a read operation with no free parameters runs without a human review.
- Result: if a review is required → `{status:'review_required', reviewId, digest, reviewUrl}`; otherwise the call is queued as an `app_service_jobs` row (key `connector:<connectionId>:<requestKey>`, lease = timeout + 60 s) and returns the job `{id, status}`. A repeated request key returns the earlier outcome with `replayed:true`.
- `tools.call('connectors.status', {jobId})` → `{id, status, result, diagnostic, deliveryStatus, createdAt, finishedAt}` (`src/app-services/jobs.ts:20-23`).
- `dispatch` (177-211): row lock, digest re-check, rate limits, credential opened, invocation row `running` with deadline, header `authorization: Bearer …` or the custom header; non-2xx or exception → `failed` for read operations and `unknown` for write operations (never auto-retried); `filterResponse` keeps only permitted response fields.
- Saving a response into records: `responseChange` (221-237) turns permitted response fields into an `apply_component_records` change limited to the operation's `destinations`; REST `/results/:invocationId/propose`.
- No catalog app calls connectors. Automation action steps of kind `connector` also use them (`src/app-services/service.ts:71,191`) — removed with automations.

### C.7 The 6 MCP tools (`src/server/connectors.ts:33-41`)

Code comment: "Credential entry and approval intentionally have no model tool".

| Tool | Behaviour |
|---|---|
| `connector_directory` | Directory of connectors/operations (app-only visibility). |
| `list_connectors` | Connectors the caller may see. |
| `read_connector` | One connector (reduced for non-managers). |
| `prepare_connector` | Prepares a configuration change → human review. |
| `prepare_connector_call` | "Prepare an exact connector request for human review. This operation never dispatches external requests." `prepareCall` (`service.ts:149-151`) **always** creates an `invoke` review, even for a read without parameters, and never dispatches. Confirmation keeps the stored origin, so a human approval does not turn an assistant request into a human one (`confirmInvocation`, 160-167). |
| `read_connector_activity` | Activity rows and totals. |

REST under `/api/workspaces/:workspaceId/connectors` (lines 16-31): list, `/directory`, `/prepare`, `/reviews/:id`, `/reviews/:id/confirm`, `/call`, `/results/:invocationId/propose`, `/:id/activity`, `/:id/credential`, `/:id/disable`, `/:id`.

Gap against the new requirement ("allow ChatGPT to use them"): today an assistant can never execute a connector call; it can only prepare one for a person to confirm on the website.

### C.8 Activity log and per-user permission

- `activity` (`service.ts:212-220`): rows `id, user_id, app_id, operation, status, http_status, request_bytes, response_bytes, duration_ms, created_at, completed_at, review_id`; totals `calls, errors, bytes, duration_ms`. Managers see all; other people see only their own calls. No request or response bodies.
- Permission is per operation: `users` (people), `apps` (apps), `aiEnabled` (assistants act "within each user's existing permissions"); plus `managers` per connector and the organization owner.

### C.9 Connectors UI and what is automation-specific

`src/shared/ConnectorsPanel.tsx` (59 lines) calls `list_connectors, connector_directory, read_connector, prepare_connector, read_connector_review, confirm_connector_review, replace_connector_credential, disable_connector, call_connector` ("Test operation", "Run as app"), `read_connector_activity, propose_connector_response, confirm_workspace_change, discard_workspace_preview`.
Form labels: Service address; Authentication (No credential / Access token / Key in a request header); Operations; Inputs and permitted source fields; Permitted response fields; Permitted save destinations; Allowed apps; People; "Allow ChatGPT and Claude to use this operation within each user's existing permissions"; Connection requests per minute; Requests per app per minute; Expires at; Request execution (Immediate / Background request (including LLMs)); Test operation; Replace credential; Disable; Remove. Groups: Details / Data / Access / Activity.

**Automation-runner-specific parts (to remove)**: `ConnectorsPanel.tsx:20-26,41` render two cards at the top of the list (ChatGPT and Claude "background research" runners) using `AssistantConnector` from `src/shared/ChatGPTConnector.tsx` (42 lines). Those cards call `read_automation_connector`, `prepare_automation_setup`, `control_automation_runner`, `confirm_app_service_review` (texts: "Copy connection request", "Refresh status", "No automations use this connector yet.", "The workspace owner manages this background connection.", "Your saved automation settings and results will be kept."). Everything else in the panel is the generic HTTPS connector and stays.

---

## D. Access model as implemented

Documents: `docs/ACCESS_CONTROL.md` (64 lines); decided target model `docs/scopes/PLATFORM_DECISIONS_SNAPSHOT_2026-11-19.md` (R1-R5 lines 10-38, A1-A7 lines 43-83).
Code: `src/domain/{permissions,effective-access,app-roles,app-sharing,assistant-levels,access-grid,access-management,access-requests,member-removal,organization,legacy-restrictions,app-sections}.ts`; UI `src/shared/{AccessPanel,AppPeople,AppAccess}.tsx`.

### D.1 Entities

| Entity | Storage | Values |
|---|---|---|
| Organization | `tenants` | One or more owners, never none (`migrations/081:29-38`, `src/domain/organization.ts`). |
| Membership | `memberships` | `role`: `owner` \| member; `kind`: `member` \| `guest` \| `public_link` (`081:6`). |
| Workspace | `workspaces` | `access_version` (migration 006), `permission_rules` jsonb (041), assistant maximum levels `<assistant>_data_level`, `<assistant>_apps_level` (`085:21-25`), `ai_hidden_types`, `archived`. |
| Workspace access (per person) | `workspace_access` | `role`: `editor` \| `viewer` \| `inspector` (legacy workspace-level role); `hidden_fields`, `allowed_types` (legacy); `ai_enabled`, `claude_enabled` (legacy per-person assistant switches); `database_browse`, `direct_data` (041); `external_send` (064). |
| Project | `workspace_nodes` | Legacy `allowed_users`, `ai_enabled` on nodes (`effective-access.ts:42`). |
| App | `workspace_components` | `team_default_role`: `editor` \| `viewer` \| `none`, default `editor` (`081:41`); legacy `allowed_users`, `ai_enabled`; `source_access`: `workspace` \| `bindings`; `bindings`; `manifest`. |
| App role | `app_members(workspace_id, app_id, user_id, role, granted_by, granted_at)` (`081:44-53`) | `owner` \| `editor` \| `viewer`; the creator is recorded as owner (`claim_new_app`, `081:64-71`). |
| Table | `entity_types` | `origin_app_id` (`086:5`): a table created by an app is that app's table and follows the app role. |
| Rules | `workspaces.permission_rules` (array) | `{subject: <userId> \| 'chatgpt' \| 'claude', kind: project \| tool \| table \| column \| database \| workflow \| connection \| app_section, resourceId, field?, read: inherit\|allow\|deny, write: inherit\|allow\|deny, bindings?, shareId?}` (`effective-access.ts:7`). |
| Assistant levels | workspace columns (organization maximum) + `assistant_limits` (personal limit, `085:28-36`) | Two dials, Data and Apps, each `blocked` \| `view` \| `edit`, per assistant (ChatGPT, Claude). |
| Access requests | `app_access_requests` (`083:2-14`) | A member asks for Viewer or Editor on an app. |
| External send | `workspace_access.external_send` | Whether a person may send to people outside the workspace. |

### D.2 Roles

- **Organization owner**: owns every app; sets table access; sees the organization-wide log.
- **Member**: gets each app's team default unless a role was set for them.
- **Guest**: never gets the team default; receives only what is shared, with the app's own data scope (`roleRule`, `app-sharing.ts:22-27`); cannot own an app; can only be shared apps whose `source_access` is `bindings`.
- **App owner / editor / viewer**: `APP_ROLES=['none','viewer','editor','owner']` (`src/domain/app-roles.ts`).
- **Assistants** (ChatGPT, Claude): act as the signed-in person, further limited by the two levels.

Who may change an app role (`app-sharing.ts:49-80`, repeated in SQL `trialy_security.set_app_role`, `081:100-126`): human only; never your own role; organization owners cannot be changed; an owner sets any role; an editor grants Editor or Viewer; a viewer grants Viewer; lowering, removing or undoing a removal is owner-only; guests are managed by owners only. The result warns with `blockedTables` / `readOnlyTables` when the recipient's table access does not cover the app (sharing an app never widens table access). Audit `app.role_changed`. Team default: app owner only, audit `app.team_default_changed` (`app-sharing.ts:83-92`).

Access requests (`src/domain/access-requests.ts`): only `kind='member'`; ≤3 per 24 h per app; one pending per person and app; eligible grantors are emailed; first answer counts; approval goes through `AppRoles.setRole`; declining is owner-only; audits `app.access_requested`, `app.access_request_cancelled`.

Member removal (`src/domain/member-removal.ts`, SQL in migration 082): preview then remove; owner roles transfer to the removing owner; audit `member.removed`.

### D.3 What the Access page lets an owner set

`src/shared/AccessPanel.tsx` (109 lines) → `read_access_directory`, `read_access_grid`, `read_access_grid_draft`, `save_access_grid`; server `src/domain/access-grid.ts` (86 lines) and `src/domain/access-management.ts` (78 lines).

- Tabs "My workspace" / "Shared with me" (line 29). Subject selector "Person or connection" with groups Users and Connections (ChatGPT, Claude); a pseudo-subject `all` expands to every non-owner person.
- Grid columns: **Resource / Can view / Can edit** (line 98). Cell states: allowed, denied, mixed. Value labels in compact form: Edit / View only / Blocked / Mixed / Unavailable.
- Sections and row kinds (`access-grid.ts:29-69`, `AccessPanel.tsx:71-84`):
  - **Projects**: `project` rows (combined from child apps) → `tool` rows (one per app) → `app_section` children (tracker tabs; inherit, restrict only) and read-only `automation` rows (inherit the app). Apps without a project are listed after.
  - **Table access**: a `database` row → `table` rows. Help text: "Organization owners set who can see and change each table. An app's own tables follow each person's role on the app." App tables show the hint "Follows the role on <app>". `column` rows are display-only: only lifting an older restriction is allowed ("Per-column permissions are no longer offered.").
  - **This app** (when opened for one app): `AppPeople` — "People and roles" with Owner / Editor / Viewer / No access per person, "Team default" ("The role team members have when nobody set one for them. Guests never get it."), and pending requests with Approve / Decline (`src/shared/AppPeople.tsx`: `read_app_members`, `set_app_role`, `set_app_team_default`, `read_app_access_requests`, `decide_app_access_request`).
  - **Outside the workspace**: `external_send` ("Send to people outside the workspace"; people only; owners always allowed).
  - **Connections**: one `connection` row per assistant (on/off and write restriction).
- Change schema (`gridChange`, line 13): `{subject, kind, resourceId, field?, read: boolean, write: boolean}`; write requires read; batch `{expectedVersion, changes[1..200]}`, expanded to ≤1,000.
- Saving (`access-grid.ts:73-85`, `access-management.ts:42-77`): owner only, human only; optimistic `expectedVersion` = `access_version`; changes that touch database/table/column rows used by apps ask for confirmation ("Shared database permissions" / "Connected apps will be affected"); from an assistant surface the save returns a `reviewUrl` to finish on the website. Mapping: read true → rule `allow` (or `inherit` for assistants and app sections), false → `deny`; inspectors stay read-only; a workspace viewer cannot be given database/table/column/workflow write; database read also sets `databaseBrowse:true`. Every save runs `UPDATE workspaces SET permission_rules=…, access_version=access_version+1` (`access-management.ts:74`) and audits `access.policy_changed`.
- Non-owners see only their own rows with read access.
- Assistant levels are set elsewhere (`AssistantLevelSettings`, `assistant-levels.ts:76-123`): organization maximum (owner, audit `assistant.maximum_changed`) and personal limit (each person, audit `assistant.limit_changed`), human only.

### D.4 How effective access is computed (order of rules)

Workspace gate — `access()` (`src/domain/permissions.ts:7-26`), one joined query over `workspaces`, `memberships`, `workspace_access`, `assistant_limits`:

1. Not an organization owner and no `workspace_access` row → not found.
2. Role = `owner` if organization owner, else the workspace role.
3. A write is refused when the workspace is archived, for `inspector`, and for a workspace `viewer` unless acting through an app (`accessToolId`).
4. Assistant origin: refused when that assistant is not enabled for the person (`ai_disabled`); assistant levels loaded = lowest of organization maximum and personal limit (`assistant-levels.ts:28-35`); refusals `assistant_data_view_only|blocked`, `assistant_apps_view_only|blocked`, `assistant_blocked` (41-54).
5. `connection` rules with write deny remove assistant write.
6. `table` / `database` deny rules narrow `allowed_types`; `direct_data===false` → no table directly (only through apps).
7. Hidden fields = legacy `hidden_fields` + `column` deny rules; plus `ai_hidden_types`, `document_scope`.

App gate — `toolPolicy` / `toolDecision` (`effective-access.ts:33-55`) and SQL `trialy_security.app_role(app, who)` (`migrations/081:75-93`), in this order:

1. No membership → none. Organization owner (or workspace role owner) → `owner`.
2. No `workspace_access` row → none.
3. A `tool` rule for this person with `read: deny` → none.
4. Legacy `allowed_users` set and not containing the person → none; project chain `allowed_users` / `ai_enabled` checked the same way (`toolProjectStep`, line 42).
5. `app_members` owner → `owner`.
6. No explicit grant (no owner row, no `tool` allow rule) and (`direct_data` false or team default `none`) → none.
7. Can write = workspace role is not `inspector`, no write-deny rule, and (write-allow rule, or workspace role `editor` with `direct_data` and (explicit grant or team default `editor`)) → `editor`; otherwise `viewer`.
8. For an assistant, the Apps level then caps what may be done to the app itself (code, layout, connections), and the Data level caps record writes.

Table gate — `typePolicyFor` / `applyTypePolicy` (`effective-access.ts:56-95`):

1. Assistant with Data level `blocked`, or table in `ai_hidden_types` → no table.
2. `database_browse===false` and not acting through an app → no table.
3. App-owned table (`origin_app_id`): follows `app_role` on that app — none → no table, viewer → read only.
4. Otherwise table/database rules and legacy `allowed_types`.
5. Fields: readable/writable sets from the base policy, intersected with the app's bindings when acting through an app, scoped shares (`shareId` bindings for guests), tracker section fields (`app-sections.ts`), and the manifest (`mode:'write'` required to write through an app).
6. `write_fields` is empty unless the assistant's Data level is `edit` (for assistant origin).
7. `scope_project` set when the app's manifest scope is `project` → rows fenced to the project (`rowFence`, `assertRecordScope`, lines 96-98).

Database layer: the same rules are repeated in PostgreSQL row-level security (`workspace_permission`, `table_permission`: migrations 041, 042, 085, 086; restrictive policies on `records` for assistant origin, `085:110-113`; guard triggers `guard_app_admin` `081:141-151`, `guard_assistant_maximum`, `guard_table_origin`).

`explain` (`access-management.ts:24-38`) returns, per table and field, the grant and its source (direct or via which app) and scope.

### D.5 `access_version`

An integer on `workspaces` (migration 006), incremented on every change that can alter anyone's effective access in that workspace. It is the staleness token: clients send it back as `expectedVersion`, and long operations compare it before and after.

Where it is bumped:

| Site | Cause |
|---|---|
| `src/domain/access-management.ts:74` | Any Access grid / policy save (audit `access.policy_changed`) |
| `src/domain/assistant-levels.ts:101` | Organization maximum for an assistant changed |
| `migrations/085:48` (trigger) | Personal assistant limit changed |
| `src/domain/organization.ts:35` | Organization owner added/removed (every non-archived workspace of the organization) |
| `src/domain/app-sharing.ts:89` | App team default changed |
| `migrations/081:126` (`set_app_role`) | App role granted, lowered or removed |
| `migrations/082:59` (`remove_member`) | Member removed |
| `src/domain/service.ts:607` | `ai_hidden_types` changed |
| `src/domain/service.ts:619` | Workspace assistant access switched (audit `workspace.ai_access`) |
| `src/domain/service.ts:638`, `:640` | Member access changed / revoked (audits `access.changed`, `access.revoked`) |
| `src/workspace/service.ts:1336` | New project created with initial restrictions |
| `src/workspace/data-access.ts:113` | App installed with a team default other than Editor |
| `src/workspace/installation.ts:156` | Installation |
| `src/app-services/sharing.ts:36` | Share revoked |
| `migrations/046:83`, `054:33` (invitation accepted), `079:34`, `096:46` | Database-side changes |

Where it is checked:

- `runFrontend`: read before the run and compared after it; a difference fails with `access_changed` (`src/workspace/service.ts:397,421`).
- `readAppData`: one access check before, version compared after; returned as `accessVersion`.
- Connector calls: part of the request digest (`src/connectors/service.ts:145`), so an approved review dies when access changes.
- Reviews/previews: `accessStamp` compared at commit (`service.ts:713,1168`).
- Access grid and policy saves: optimistic `expectedVersion`.
- Host: `check_component_access` every 30 s while the tab is visible and on return/focus (`src/shared/useAccessRecheck.ts`), returning `accessVersion` and `accessStamp`.

`accessStamp` (`componentAccessStamp`, `service.ts:749-753`) is a per-person, per-app checksum of the effective result: archived flag, app write grant, for each bound table the visible fields, writable fields and project scope, and section grants. It changes only when that person's access to that app actually changes, whereas `access_version` changes on any access edit in the workspace.

Relevance to the stated requirement ("verify access once at session start and store it"): today access is recomputed on every request (several queries per call) and re-validated every 30 s. `access_version` is the existing mechanism that makes a cached decision safe: a cached policy is valid for as long as the workspace's `access_version` is unchanged, which can be checked with one integer comparison.

### D.6 Legacy model versus decided target model

Still enforced but legacy (kept for existing data, no longer offered):

- Per-column permissions: `column` rules and `workspace_access.hidden_fields` keep working and can only be lifted (`src/domain/legacy-restrictions.ts`: `column_permissions_retired`, `assertColumnLoosens`).
- `workspace_access.allowed_types`; workspace-level roles `editor` / `viewer` / `inspector`.
- `allowed_users` and `ai_enabled` on apps and project nodes.
- Per-person assistant switches `ai_enabled` / `claude_enabled` and `connection` rules (mapped to levels by `legacyLevel`, `assistant-levels.ts:25`).
- `database_browse`, `direct_data` flags.
- `app_section` rules (tracker tabs only, `src/domain/app-sections.ts`) and `workflow` rules (`effective-access.ts:100-101`).

Decided target (`PLATFORM_DECISIONS_SNAPSHOT_2026-11-19.md`):

- R1 organization owner, R2 organization member, R3 app owner, R4 app editor, R5 app viewer (lines 10-38).
- A1 app roles and team default; the team gets Editor by default (43-47).
- A2 database and records: access is per table; an app's own tables follow the app role; **no per-column permissions** (49-53).
- A3 code, UI and versions belong to app owners (55-59).
- A4 assistants: Data and Apps, each Edit / View only / Blocked; organization maximum → the person's own rights → personal limit; Apps is Blocked unless the person owns the app or creates a new one (61-65).
- A5 requests and sharing (67-71); A6 approval footer (73-77).
- A7 logs and history (79-83), see D.7.

A from-scratch build can implement the target directly: organization owner/member/guest, app role with team default, per-table access with app-owned tables following the app role, two assistant dials, external-send flag — and drop the legacy list above.

### D.7 Logs (audit): visibility by role and what the UI reads

Storage: `audit_events` (`migrations/001_core.sql:38-43`): `id, workspace_id, tenant_id, actor_id, action, object_id, origin, before_value, after_value, reason, created_at`; append-only (trigger `immutable_audit`); `event_sequence` (009); `source_run_id` (016); index `(workspace_id, created_at DESC, id DESC)` (036). Writer `audit()` (`src/domain/evidence.ts:6-9`) adds `componentId` to `after_value` when the actor is acting through an app. Record versions: `revisions(object_id, object_kind, version, snapshot, actor_id, created_at)` (`evidence.ts:10-12`); per-field changes with authorization in `record_field_changes`.

Decided rule (A7): organization owners see the organization-wide log; app owners see their app's log; editors and viewers see the history of records they can read; today's table permissions apply to old entries; logs are read-only.

**`read_workspace_activity`** (`src/server/workspace-foundation.ts:151`; `src/workspace/activity.ts`):

- Query (`activityQuery`, line 10): `eventId?, offset, limit 1-200 (default 25), query ≤200, category (all|automation|access|deletion|data|configuration), outcome (all|failed|succeeded|queued|running|cancelled|completed|skipped|no_update|partial|blocked|waiting|unknown), actorId?, projectId?, appId?, resourceId?, since?, until?, before?`.
- **Full view** ("Workspace audit metadata") requires all of: human origin, workspace role owner, full document scope, no table or field restriction, and passing `inspectionAccess` (lines 18-19). An owner's assistant does not get the full view.
- **Everyone else** ("Permitted resource activity and your execution statuses", lines 20-22, 37): events about no app or about an app they can open, and additionally one of — the object is an app they **own** (members) or any permitted project/app (owners without the full view); a record event in a table they can read; (non-members) a table event for a readable table; their own automation events and run results.
- Run rows (automation runs, research runs, notification batches) are shown only to the person who set them up, even in the full view (lines 45-55).
- Row fields: `id, created_at, actor_id, actor_name, action, resource_id, resource_name, outcome, origin, category, project_id, app_id, app_name` plus evidence (`src/workspace/activity-evidence.ts:6-30`): `changed_fields` (names only, filtered by today's visible fields; for non-record events a fixed label map), `has_change_values, authorization_kind (approval|maintenance_grant|execution_grant|direct_action|unrecorded), authorized_by, authorized_by_id, authorization_id`. Page: `{total, rows, nextOffset, before, scope, apps, projects}`. Never record values, payloads, diagnostics, source or links.
- Categories are derived from the action name by regular expression (line 28); app attribution from `object_id` or `after_value.componentId|appId|config.appId`.

**`read_activity_changes`** `{workspaceId, eventId}` (`workspace-foundation.ts:150`; `activityDetails`, `activity.ts:64`; `recordEventChanges`, `activity-evidence.ts:31-44`): the event must be visible in `read_workspace_activity` first. Record events → `{changes:[{field, before:{text, truncated}, after:{text, truncated}}]}` for the fields readable today, after `typeAccess` and record scope checks; values cut at 500 chars. Non-record events → values only in the full view (name, description, status, role, enabled, assistant access, archived, browse database, direct data access; and for `access.policy_changed` the rule's subject · resource · Can view / Can edit before → after).

**`read_app_log`** `{workspaceId, appId, offset ≤100,000, limit 1-100 (default 25)}` (`workspace-foundation.ts:137`; `src/domain/app-log.ts:44-86`): **app owners only** (`app_owner_required`; an organization owner owns every app). Rows `{id, at, actorId, actorName, origin, action, description, changes?}`; `description` is one plain line built from the action and a few named facts (saves, role changes, team default, records changed from the app, commands, automation set-up and run status); `changes` (field, before, after) only for record events and only for fields readable today. Returns `{appId, name, rows, nextOffset}`. The query unions `audit_events` with `app_action_runs`, `app_monitor_runs`, `app_notification_batches` (lines 62-70) — those three joins and the automation descriptions go away with automations. UI: `src/shared/AppActivity.tsx` ("Activity" section in the app's settings).

**`record_versions`** `{workspaceId, recordId, offset?}` (`src/server/mcp.ts:117`; `recordHistory`, `src/domain/data-service.ts:106-113`): anyone who can read the record; `typeAccess` + record scope + today's visible fields; returns `{recordId, typeId, currentVersion, typeVersion, fields, offset, hasMore, revisions:[{version, actorId, createdAt, state, data}]}`, 25 per page, newest first. Read-only; nothing is restored. Used by the record history view (`src/embed/main.tsx:255,281`).

**Logs UI** (`src/shared/LogsPanel.tsx`, 29 lines): reads `read_workspace_activity` (25 per page, with a `before` snapshot timestamp so pages are stable) and, on opening Details, `read_activity_changes`.

- Category chips: All events / Automations / Database changes / Deletions / Access changes / Configuration. (The "Automations" chip and the `automation` category go away.)
- Filters: search ("Search people, actions or apps…"), Outcome, App, Project; More filters: From, Through, Actor ID, Resource ID. Refresh. Opened for one app through `platform:logs` or `?tab=logs&appId=` (`initialAppId`).
- Each card: action label, resource name, outcome, time; "Changed: <field names>" (first 6); **Changed by** (name; "via ChatGPT / Claude" for assistant origin, "· automation" for worker origin); **Authorized by** (name · Confirmed save / Standing permission / Execution permission / Direct action / Not recorded); App; Project; Details → Field / Before / After table, When (with time zone), actor id, authorizer id, authorization id, event id, resource id.
- CSV export of the filtered set, 200 per page, refused above 50,000 events; columns `id, origin, exported_before, export_filters, created_at, action, category, outcome, actor_id, actor_name, authorization_kind, authorized_by, authorization_id, changed_fields, project_id, app_id, app_name, resource_id, resource_name`; cells are protected against spreadsheet formula injection.

---

## Not verified in this pass

- Result shapes of `integrations.list`, `files.list`, `documents.search` and the exchange reads were taken from `templates/APP_REFERENCE.md`, not traced field by field in code.
- Field-level content of each contract file was counted, not listed.
- Sections I, U, T, X, G, P, B, K of the decisions snapshot were read by heading only.
- Nothing was executed: behaviour described here is read from source, not observed.
