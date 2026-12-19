// Small pieces the Database modules share.
import type { Database } from '../db/database.js'
import { fail, PlatformError } from '../db/errors.js'
import type { Session } from '../access/snapshot.js'
import { openContext, runInWorkspace as run, type Options, type Work } from '../records/context.js'
import type { Context as RouterContext } from '../router/types.js'
import type { Context as Open } from '../records/context.js'

export const ISO = (column: string) => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
export const W = "(platform.args()->>'workspace')::uuid"

// A flight that reads nothing still validates the access and schema versions the
// operation was worked out from (7.1); this is its one statement.
export const NOTHING = 'select to_json(1) as r'

// Record data as the screens read it: a field with no value has no key.
export const filled = (data: Record<string, unknown>): Record<string, unknown> => Object.fromEntries(Object.entries(data).filter(([, value]) => value !== null && value !== undefined))

// How a confirmed preview is recorded in the log (decision B39).
export const approvedBy = (context: RouterContext, previewId: string): Record<string, unknown> =>
  ({ kind: 'approval', preview: previewId, channel: context.caller.channel, ...(context.approval ? { token: context.approval.tokenId } : {}) })

// Changing the shape of the database needs an organization owner (11.3, decision D22).
export function ownerOnly(open: Pick<Open, 'access'>): void {
  if (open.access.orgRole !== 'owner') fail(403, 'owner_required', 'Only an organization owner can change tables')
  if (open.access.archived) fail(409, 'workspace_archived', 'This workspace is archived and cannot be changed.')
}

// runInWorkspace for operations that can refuse while they build their statements (an
// invalid field, a stale version). Such a refusal is worked out from the cached snapshot
// and catalog before any flight has validated them, and the runner looks again only for
// 403 and 404; here the other refusals are checked against fresh copies too, once.
export async function runInWorkspace<T>(db: Database, session: Session, workspaceId: string, options: Options, build: (context: Open) => Work<T>): Promise<T> {
  let unvalidated = false
  const attempt = () => run<T>(db, session, workspaceId, options, context => {
    try { return build(context) } catch (error) {
      unvalidated = error instanceof PlatformError && error.status !== 403 && error.status !== 404
      throw error
    }
  })
  try { return await attempt() } catch (error) {
    if (!unvalidated) throw error
    await openContext(db, session, workspaceId, { access: true, catalog: true })
    return attempt()
  }
}
