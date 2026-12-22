# Website changes · 19 December 2026

The Platform build reuses the existing website with a build-time flag. The regular website and panel keep their current behavior. Paths below are relative to the repository root.

| File | Change and reason |
|---|---|
| src/web/main.tsx | Send named calls and the remaining screen paths to the new transport. Use Intel sign-in, scope billing to the active workspace, skip old grant and telemetry calls, and remove legacy and MFA entry points in this build. |
| src/web/AccountEntry.tsx and src/shared/AssistantLinks.tsx | Load the marks and assistant icons from the staged asset directory. |
| src/web/Invitations.tsx | Keep the invitation in the browser fragment and session storage through sign-in. Send it only in the operation body. |
| src/web/AccountSecurity.tsx and src/web/Connections.tsx | Use Intel password changes and personal assistant limits. Do not query or revoke research connections as Platform connections. |
| src/web/Subscription.tsx | Render the active organization's usage and server-provided plans using the existing card styles. |
| src/shared/ui/WorkspaceShell.tsx, src/shared/LogsPanel.tsx and src/shared/AppDuplicateDialog.tsx | Remove the automation destination, log filter and duplicate option. |
| src/shared/AccessPanel.tsx and src/shared/AssistantLevels.tsx | Remove automation wording from the access search, sharing text and assistant description. |
| src/shared/CreationCenter.tsx | Explain current project visibility instead of offering a restriction the server cannot save. See B52. |
| app/web/ | The build flag, early reads, operation transport, password form and subscription cards. The deployed legacy start script is unchanged. |
| app/web/NativeApp.tsx, Documents.tsx and native.css | Show document controls, app email recipients and subject with Cancel, and connector operation notices outside app content. |
| app/web/Compat.tsx, src/frame-engine/local-runtime.ts and src/shared/frontend-frame.ts | Connect catalog apps to the document and connector APIs. Route outbound actions through the host. |
| src/shared/ConnectorsPanel.tsx and src/web/main.tsx | Use Platform connector reviews, sender configuration and preview operations. Pass the session CSRF token to the upload dialog. |
| src/web/RecipientExchange.tsx, RecipientRoom.tsx, PublicExchange.tsx and app/web/external.ts | Retain the exchange screens and carry link credentials in same-origin requests. Load the logo through the authenticated transport. |
| src/web/main.tsx, route-pages.ts and app/web/Shared.tsx | Add Shared with me, the app invitation and shared app entry points, and Report abuse. Keep external accounts outside the organization. |
| app/web/NativeApp.tsx, Compat.tsx, app/frames/sdk.ts and src/frame-engine/local-runtime.ts | Expose the declared exchange methods and display the review outside the app frame. Shared apps return to Shared with me. |

## Phase 6 — 19 December 2026

The assistant workspace opens Home, apps, the catalog, tables and records, documents, connectors, exchange, reviews and activity inside the conversation. Standard and catalog apps use the website renderers with a private host transport. Native apps offer a website link. Draft publication shows team access, connected tables and service permissions before approval. A limit notice has one link to the website's account settings. The signed-in website can reopen an assistant review using its workspace and preview ID. Its existing session and CSRF checks apply.

## Phase 7 — 20 December 2026

Database now opens Schema tools on demand. It shows app connections, estimated or exact counts, similar fields and tables, duplicate groups, merge and recovery controls, and a link back after a review. The calculation editor explains nulls, text and dates. Installation suggests compatible tables by template contract first, then field overlap. A review names affected rows, views, apps, expanded access and whether recovery can undo the entire merge. A large change shows an applying state.

## 22 December 2026

The Schema tools panel is gone from Database. Assistants plan merges, renames and archives, and Database still restores archived tables and fields. Undoing a merge had no other place, so Database lists recent merges for an organization owner while they can be undone and shows nothing otherwise.

View app draws the template's sample app at desktop size and scales it to fit, over the 1440×960 screenshot. Preview had stopped loading because the page's `frame-src` did not list the preview files and the site's `script-src` blocked their inline scripts. The page now allows `/platform-assets/catalog/`. Those files get their own policy with no network and no access to the site's origin. `tests/platform/web/preview.test.ts` runs all 16 through the real front door.
