// What waits for the person (13.1): the approval footer's two lists. Pending app changes
// are the person's own unsaved changes to apps (list_pending_app_changes); waiting reviews
// are the other workspace changes an assistant prepared for them (list_waiting_reviews and
// the review page). Both read platform.previews; only the person who a preview was
// prepared for ever sees it. Sources `automation`, `code` and `run` went with automations
// and the code lab: only `workspace` remains.
import { fail, invalid, notFound, PlatformError } from '../db/errors.js'
import { confirmPreview, discardPreview, previewKindInfo } from '../previews/core.js'
import { runInWorkspace } from '../records/context.js'
import type { Context } from '../router/types.js'
import { APP_ROLE, ISO, ME, W } from './input.js'

type Json = Record<string, unknown>
export const SOURCES = ['automation', 'workspace', 'code', 'run'] as const
export type Source = typeof SOURCES[number]

// The change kinds that save an app: they wait in the app's own footer, never on the review page.
const APP_CHANGES = new Set(['save_component', 'create_tracker'])

type Waiting = {
  id: string; digest: string; kind: string; operation: Json; shown: Json | null; principal: string; appId: string | null
  expiresAt: string; preparedAt: string
  current: boolean        // the access and schema versions it was prepared against still hold
  app: { name: string; version: number; archived: boolean; role: string | null } | null
}

// Every preview of the caller that is still open, oldest first. `only` narrows it to one.
const waiting = (context: Context, only?: string): Promise<Waiting[]> =>
  runInWorkspace(context.db, context.session, context.workspaceId, {}, () => ({
    args: { preview: only ?? null },
    statements: [`with ${ME}, now_at as materialized (select (platform.request_workspace()->>'accessVersion')::bigint as access, (platform.request_workspace()->>'schemaVersion')::bigint as schema)
      select coalesce(json_agg(json_build_object('id', p.id, 'digest', p.digest, 'kind', p.kind, 'operation', p.operation, 'shown', p.impact, 'principal', p.principal, 'appId', p.app_id,
          'expiresAt', ${ISO('p.expires_at')}, 'preparedAt', ${ISO('p.created_at')},
          'current', p.access_version = (select access from now_at) and p.schema_version = (select schema from now_at),
          'app', (select json_build_object('name', a.name, 'version', a.version, 'archived', a.archived_at is not null, 'role', ${APP_ROLE})
            from platform.apps a where a.workspace_id = p.workspace_id and a.id = p.app_id and a.deleted_at is null)) order by p.created_at, p.id), '[]'::json) as r
      from platform.previews p
      where p.workspace_id = ${W} and p.user_id = platform.args()->>'user' and p.consumed_at is null and p.discarded_at is null and p.expires_at > now()
        and ((platform.args()->>'preview') is null or p.id = (platform.args()->>'preview')::uuid)`],
    read: results => results[0] as Waiting[],
  }))

const named = (value: unknown): string | null => (typeof value === 'string' && value.trim() ? value.trim().slice(0, 120) : null)
const assistantOf = (principal: string): string | null => (principal === 'person' ? null : principal)

// GET W/organization/pending-app-changes[?appId]
export async function pendingAppChanges(context: Context, appId?: string): Promise<Json> {
  const changes = (await waiting(context)).filter(p => APP_CHANGES.has(p.kind) && (!appId || p.appId === appId)).flatMap(p => {
    const content = p.operation.content as Json | undefined, setup = p.operation.setup as Json | undefined
    // A change to an app the person can no longer open is not shown; it cannot be approved either.
    if (p.appId && (!p.app || !p.app.role)) return []
    const expected = p.operation.expectedVersion
    const state = p.app && (p.app.archived || (typeof expected === 'number' && expected !== p.app.version)) ? { status: 'needs_preparing', reason: 'app_changed' }
      : !p.current ? { status: 'needs_preparing', reason: 'access_changed' } : { status: 'ready' }
    const review = p.shown?.appReview as { title?: string; changes?: string[] } | undefined
    return [{
      previewId: p.id, digest: p.digest, componentId: p.appId, name: p.app?.name ?? named(content?.name) ?? named(setup?.name),
      changeClass: !p.appId ? 'new' : p.principal === 'person' ? 'revision' : 'assistant',
      origin: p.principal === 'person' ? 'human' : 'ai', assistant: assistantOf(p.principal), ...state, preparedAt: p.preparedAt,
      ...(review ? { review: { title: review.title, changes: review.changes } } : {}),
    }]
  })
  return { workspaceId: context.workspaceId, changes }
}

const TITLES: Record<string, string> = {
  create_node: 'Create a project', rename_node: 'Rename a project', archive_node: 'Archive a project', archive_component: 'Archive an app', move_component: 'Move an app',
  create_collection_link: 'Share a form or live view', revoke_collection_link: 'Stop a shared link', send_exchange_email: 'Send an email',
}
function titleOf(operation: Json): string {
  const kind = String(operation.kind ?? 'change')
  const sentence = kind.replaceAll('_', ' ')
  const base = TITLES[kind] ?? sentence.charAt(0).toUpperCase() + sentence.slice(1)
  const name = named(operation.name) ?? named(operation.title)
  return name ? `${base}: ${name}` : base
}

// A review an assistant prepared outside an app, still valid for what it was prepared against.
const isReview = (p: Waiting): boolean => p.principal !== 'person' && !APP_CHANGES.has(p.kind) && p.current && previewKindInfo(p.kind)?.family === 'workspace'
const reviewRow = (p: Waiting): Json => ({
  source: 'workspace', reviewId: p.id, digest: p.digest, kind: p.kind, title: titleOf(p.operation), assistant: assistantOf(p.principal), expiresAt: p.expiresAt,
  // a kind the panel may not approve is approved on the website (13.2 item 3)
  approveWhere: previewKindInfo(p.kind)?.panel === false ? 'website' : 'here',
})

// GET W/waiting-reviews
export const waitingReviews = async (context: Context): Promise<Json[]> => (await waiting(context)).filter(isReview).map(reviewRow)

const GONE = 'This review is no longer waiting: it was saved, declined, expired or changed. Ask your assistant to prepare it again.'

// GET W/waiting-reviews/:source/:reviewId: what will be saved, exactly.
export async function readWaitingReview(context: Context, source: Source, reviewId: string): Promise<Json> {
  const found = source === 'workspace' ? (await waiting(context, reviewId)).find(isReview) : undefined
  if (!found) return notFound(GONE)
  return { ...reviewRow(found), details: { reviewState: 'ready', body: found.operation, fieldChanges: [], ...(found.shown ?? {}) } }
}

// POST W/waiting-reviews/:source/:reviewId/approve: the person's click, with the digest
// they saw. The change itself is confirmed by the preview core, with its checks (13.2).
export async function approveWaitingReview(context: Context, source: Source, reviewId: string, digest: unknown): Promise<Json> {
  if (typeof digest !== 'string' || digest.length !== 64) invalid('digest: Too small: expected string to have >=64 characters')
  if (source === 'automation') fail(400, 'automation_review', 'Approve automation reviews on their review page')
  const [found] = source === 'workspace' ? await waiting(context, reviewId) : []
  if (!found) return notFound('Review unavailable')
  if (APP_CHANGES.has(found.kind)) fail(409, 'app_change', 'Approve app changes in the approval footer of the app itself')
  if (found.digest !== digest) fail(409, 'preview_expired', 'Preview unavailable')
  const stale = (): never => fail(409, 'access_changed', 'Access or the tables changed since this was prepared; ask your assistant to prepare it again')
  if (!found.current) stale()
  // The digest binds the review to the principal that prepared it (13.1); the person
  // approves that exact review, so it is checked as prepared. The change is applied in
  // the person's own session, and the log records the channel of the click.
  const prepared: Context = { ...context, caller: { ...context.caller, principal: found.principal as Context['caller']['principal'] } }
  try {
    return await confirmPreview('workspace', prepared, { previewId: reviewId, digest, confirmed: true })
  } catch (error) {
    if (error instanceof PlatformError && error.code === 'preview_changed') stale()
    throw error
  }
}

// DELETE W/waiting-reviews/:source/:reviewId: removes an unsaved review, never anything
// saved. Declining what is already gone is the same answer, so a second click is harmless.
export async function declineWaitingReview(context: Context, source: Source, reviewId: string): Promise<Json> {
  if (source === 'workspace') await discardPreview('workspace', context, { previewId: reviewId })
  return { status: 'declined', source, reviewId }
}
