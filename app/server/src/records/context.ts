// Runs one workspace operation: finds the caller's access snapshot and the catalog (both
// cached, both validated by begin_request in the same flight as the work), sends the
// request and handles the refusals of section 7.1: stale versions and a stale catalog are
// reloaded and retried once; a schema change in progress is retried from outside the pool.
import crypto from 'node:crypto'
import type { Database } from '../db/database.js'
import { fail, notFound, PlatformError, STALE_CATALOG_STATES, STATE, stateOf } from '../db/errors.js'
import { loadCatalog } from '../catalog/load.js'
import type { Catalog } from '../catalog/types.js'
import { loadSnapshot, type AccessSnapshot, type Session } from '../access/snapshot.js'

export type Context = { db: Database; session: Session; workspaceId: string; catalog: Catalog; access: AccessSnapshot }
export type Work<T> = { statements: string[]; args: Record<string, unknown>; read: (results: unknown[], rev: number) => T }
export type Options = { write?: boolean; budgetMs?: number; requestKey?: { scope: string; key: string; digest: string } }

const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

export async function openContext(db: Database, session: Session, workspaceId: string, fresh: { access?: boolean; catalog?: boolean } = {}): Promise<Context> {
  if (!UUID.test(workspaceId)) notFound('Workspace not found')
  try {
    const access = await loadSnapshot(db, workspaceId, session, fresh.access)
    if (!access) return notFound('Workspace not found')
    const catalog = await loadCatalog(db, workspaceId, session, fresh.catalog)
    return { db, session, workspaceId, catalog, access }
  } catch (error) {
    if (stateOf(error) === STATE.noWorkspace) notFound('Workspace not found')
    throw error
  }
}

async function send<T>(context: Context, options: Options, work: Work<T>): Promise<T> {
  const { session, access, catalog } = context
  const native = session.nativeVersion
  const role = native && session.appId ? access.apps.get(session.appId)?.role : undefined
  if (native && !role) return notFound('App not found')
  const { rev, results } = await context.db.request({
    workspace: context.workspaceId, user: session.userId, principal: session.principal, app: session.appId ?? null,
    request: session.requestId ?? crypto.randomUUID(), accessVersion: access.accessVersion, schemaVersion: catalog.schemaVersion,
    write: options.write ?? false, budgetMs: options.budgetMs, requestKey: options.requestKey, ...work.args, ...(session.linkId?{link:session.linkId}:{}), ...(session.shareId?{share:session.shareId}:{}),
    ...(native && { nativeVersion: native, nativeOwner: role === 'owner' }),
  }, native ? ['select platform.check_native() as r', ...work.statements] : work.statements)
  if (native) results.shift()
  return work.read(results, rev)
}

// build is called again after a reload, because the statements depend on the catalog and
// on what the caller may reach.
export async function runInWorkspace<T>(db: Database, session: Session, workspaceId: string, options: Options, build: (context: Context) => Work<T>): Promise<T> {
  let context = await openContext(db, session, workspaceId)
  let reloaded = false
  let waited = 0
  for (;;) {
    let sent = false
    try {
      const work = build(context)
      sent = true
      return await send(context, options, work)
    } catch (error) {
      // A refusal worked out from the cached snapshot or catalog never reached the database,
      // so nothing has validated them: look again before refusing. That holds for every
      // refusal decided before the flight (a conflict or an unknown field as much as "no
      // access"), and for "no access" and "not found" in general.
      const unvalidated = !sent || (error instanceof PlatformError && (error.status === 403 || error.status === 404))
      if (error instanceof PlatformError && unvalidated && !reloaded) {
        reloaded = true
        context = await openContext(db, session, workspaceId, { access: true, catalog: true })
        continue
      }
      const state = stateOf(error)
      if (state === STATE.schemaChange && waited < 3) { waited++; await pause(100 + Math.random() * 300); continue }
      if (state === STATE.schemaChange) fail(503, 'busy', 'The workspace is being updated. Try again in a moment.', { retryable: true })
      if (state === STATE.deadline || state === '57014') fail(503, 'busy', 'The request took too long. Try again.', { retryable: true })
      if (state === STATE.archived) fail(409, 'workspace_archived', 'This workspace is archived and cannot be changed.')
      if (state === STATE.noWorkspace) notFound('Workspace not found')
      const stale = state === STATE.stale || (state !== undefined && STALE_CATALOG_STATES.has(state))
      if (!stale) throw error
      // PV001 carries the current versions: only what is stale is loaded again.
      const [, accessNow, schemaNow] = /stale (\d+) (\d+)/.exec((error as Error).message) ?? []
      const accessStale = state === STATE.stale && Number(accessNow) !== context.access.accessVersion
      const catalogStale = state !== STATE.stale || Number(schemaNow) !== context.catalog.schemaVersion
      if (reloaded) fail(409, accessStale ? 'access_changed' : 'schema_changed', accessStale ? 'Your access changed. Reload and try again.' : 'The tables changed. Reload and try again.')
      reloaded = true
      context = await openContext(db, session, workspaceId, { access: accessStale, catalog: catalogStale })
    }
  }
}

export const isPlatformError = (error: unknown): error is PlatformError => error instanceof PlatformError
