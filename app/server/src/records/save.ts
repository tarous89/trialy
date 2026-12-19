// The write path (8.2): validate, check access, send one statement for the whole save.
// A save applies completely or not at all. A version conflict takes the slow path: when
// nobody touched the fields being saved, the save is applied on the current version;
// otherwise the caller gets the newer values (409 stale_value).
import crypto from 'node:crypto'
import type { Database } from '../db/database.js'
import { fail, forbidden, invalid, notFound, PlatformError, STATE, stateOf } from '../db/errors.js'
import { resolveTable, type TableRef, type TableView } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import { uniqueColumns } from '../catalog/types.js'
import { compileSave, type Saved, type TableChanges } from '../compiler/save.js'
import { isUuid } from '../compiler/values.js'
import { runInWorkspace, type Context } from './context.js'
import { conflictState } from './conflict.js'
import { prepare, throwIssues } from './validate.js'

export type Change =
  | { kind: 'create_record'; table: TableRef; values: Record<string, unknown>; id?: string }
  | { kind: 'update_record'; table: TableRef; id: string; expectedVersion: number; values: Record<string, unknown> }
  | { kind: 'archive_record'; table: TableRef; id: string; expectedVersion: number }
  | { kind: 'restore_record'; table: TableRef; id: string; expectedVersion: number }
export type SaveResult = Saved & { dataRev: number; replayed?: boolean }

const MAX_CHANGES = 50

type Built = { groups: TableChanges[]; people: string[] }

function build(context: Context, changes: Change[]): Built {
  const groups = new Map<string, TableChanges>()
  const people: string[] = []
  const issues: Parameters<typeof throwIssues>[0] = []
  const seen = new Set<string>()
  changes.forEach((change, n) => {
    const ref = JSON.stringify(change.table)
    let group = groups.get(ref)
    if (!group) groups.set(ref, group = { view: resolveTable(context.catalog, context.access, change.table), creates: [], updates: [], archives: [], restores: [] })
    if (context.session.nativeVersion && !group.view.fields.some(f => f.writable)) forbidden('This app can only read this table')
    if (!group.view.canWrite) forbidden('You can view this table but not change it')
    const id = change.kind === 'create_record' ? change.id ?? crypto.randomUUID() : change.id
    if (!isUuid(id)) invalid('A record id is not valid')
    if (seen.has(id)) invalid('A save may change a record only once')
    seen.add(id)
    if (change.kind === 'archive_record' || change.kind === 'restore_record') {
      (change.kind === 'archive_record' ? group.archives : group.restores).push({ id, expected: version(change.expectedVersion) })
      return
    }
    const { prepared, issues: found } = prepare(group.view, change.values ?? {}, change.kind === 'update_record')
    issues.push(...found.map(issue => ({ ...issue, row: changes.length > 1 ? n + 1 : null })))
    people.push(...prepared.people)
    if (change.kind === 'create_record') group.creates.push({ id, values: prepared.values, links: prepared.links })
    else group.updates.push({ id, expected: version(change.expectedVersion), values: prepared.values, links: prepared.links })
  })
  throwIssues(issues)
  for (const group of groups.values()) refuseDuplicatesWithin(group)
  return { groups: [...groups.values()], people: [...new Set(people)] }
}

const version = (n: unknown): number => (Number.isInteger(n) && (n as number) >= 0 ? (n as number) : invalid('expectedVersion must be a whole number'))

// Two changes of one save that claim the same unique value never reach the database.
function refuseDuplicatesWithin(group: TableChanges): void {
  const { table } = group.view
  for (const key of table.columns.filter(c => c.uniqueKey)) {
    const parts = uniqueColumns(table, key)
    const taken = new Set<string>()
    for (const change of [...group.creates, ...group.updates]) {
      const values = parts.map(p => change.values[p.physical])
      if (values.some(v => v === undefined || v === null || v === '')) continue
      const text = JSON.stringify(values.map(v => (typeof v === 'string' ? v.trim().toLowerCase() : v)))
      if (taken.has(text)) fail(409, 'conflict', `${key.label} must be unique`, { field: fieldKey(group.view, key.id) })
      taken.add(text)
    }
  }
}

const fieldKey = (view: TableView, columnId: string) => view.fields.find(f => f.column.id === columnId)?.key ?? null

function keyOf(session: Session, workspaceId: string, changes: Change[], requestKey: string | undefined) {
  if (!requestKey) return undefined
  const scope = `${session.principal}:${session.appId ?? ''}`
  const digest = crypto.createHash('sha256').update(JSON.stringify([workspaceId, session.userId, scope, changes])).digest('hex')
  return { scope, key: requestKey, digest }
}

// Database refusals of a save, in the interface's terms. Constraint errors carry no value.
function translate(error: unknown, context: Context, changes: Change[]): never {
  const state = stateOf(error)
  const message = (error as Error).message
  if (state === STATE.unique) {
    const view = resolveTable(context.catalog, context.access, changes[0].table)
    const label = [...context.catalog.tables.values()].flatMap(t => t.columns).find(c => c.key === message)?.label ?? 'This value'
    fail(409, 'conflict', `${label} must be unique`, { field: view.byKey.has(message) ? message : null })
  }
  if (state === '23505') fail(409, 'conflict', 'A value must be unique and is already used')
  if (state === '23503') fail(400, 'invalid_reference', 'Related record is unavailable')
  if (state === STATE.person) fail(400, 'invalid_reference', 'Person is not a member of this organisation')
  if (state === STATE.keyReused) fail(409, 'key_reused', 'This request key was used for a different change')
  throw error
}

export async function save(db: Database, session: Session, workspaceId: string, changes: Change[], options: { requestKey?: string; strictVersion?: boolean } = {}): Promise<SaveResult> {
  if (!Array.isArray(changes) || !changes.length || changes.length > MAX_CHANGES) invalid(`A save holds 1 to ${MAX_CHANGES} changes`)
  const requestKey = keyOf(session, workspaceId, changes, options.requestKey)
  let attempt = changes
  for (let round = 0; ; round++) {
    let last: Context | undefined
    try {
      return await runInWorkspace(db, session, workspaceId, { write: true, requestKey }, context => {
        last = context
        const built = build(context, attempt)
        const places = built.groups.flatMap(g => g.view.table.columns.filter(f=>f.kind==='document').flatMap(f=>
          [...g.creates,...g.updates].filter(r=>Object.hasOwn(r.values,f.physical)).map(r=>({
            table:g.view.table.id,row:r.id,field:f.physical,versions:[r.values[f.physical]].flat().filter(Boolean)
          }))))
        if(places.length&&context.access.assistant?.data==='blocked')forbidden()
        const compiled = compileSave(built.groups, ['s'], !!requestKey, built.people)
        return {
          statements: [
            ...(requestKey ? ['select to_json(platform.claim_request_key()) as r'] : []),
            ...(places.length ? ['select platform.attach_documents() as r'] : []), compiled.statement],
          args: { s: compiled.args, ...(places.length && {places,documentTables:[...context.access.tables.keys()]}) },
          // begin_request read the revisions before this save raised one per table written
          read: (results, rev) => { const saved = results[results.length - 1] as Saved; return { ...saved, dataRev: rev + Object.keys(saved.revs ?? {}).length } },
        }
      })
    } catch (error) {
      if (error instanceof PlatformError || !last) throw error
      const state = stateOf(error)
      if (state === STATE.replay) return replay(db, session, workspaceId, requestKey!)
      if (state !== STATE.rows) translate(error, last, attempt)
      // The slow path: what happened to the rows since the versions this save was based on.
      if (options.strictVersion) fail(409, 'stale_value', 'A record changed after this save.')
      const conflict = await conflictState(db, session, workspaceId, attempt)
      const rebased = round === 0 ? conflict.rebased : null
      if (!rebased) {
        if (conflict.missing) notFound('Record not found')
        throw new PlatformError(409, 'stale_value', 'The record changed. Review the newer values and try again.', { records: conflict.newer })
      }
      attempt = rebased
    }
  }
}

// A repeated keyed write returns what the first one stored: ids and versions, no values.
async function replay(db: Database, session: Session, workspaceId: string, key: { scope: string; key: string }): Promise<SaveResult> {
  return runInWorkspace(db, session, workspaceId, {}, () => ({
    statements: [`select coalesce(result, '{}'::jsonb) as r from platform.request_keys
      where workspace_id = (platform.visible_workspaces())[1] and user_id = current_setting('platform.user')
        and scope = (platform.args() #>> '{k,scope}') and key = (platform.args() #>> '{k,key}')`],
    args: { k: { scope: key.scope, key: key.key } },
    read: (results, rev) => {
      const stored = (results[0] ?? {}) as { rows?: Saved['rows']; undoId?: string }
      return { ...(stored.undoId && {undoId:stored.undoId}), n: stored.rows?.length ?? 0, rows: stored.rows ?? [], revs: {}, dataRev: rev, replayed: true }
    },
  }))
}
