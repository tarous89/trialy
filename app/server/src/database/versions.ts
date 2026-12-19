// GET W/records/:id/versions: what a record held after each change, newest first. The
// workspace log stores what each change did (10.2), not whole records, so the earlier
// states are worked out by undoing the logged changes one request at a time, starting
// from the record as it is. Only fields the reader can see today take part.
import type { Database } from '../db/database.js'
import { notFound } from '../db/errors.js'
import type { Session } from '../access/snapshot.js'
import { ARGS, isUuid, Values } from '../compiler/values.js'
import { fieldOf } from './fields.js'
import { filled } from './common.js'
import { integer, Problems, type Json } from './input.js'
import { runInWorkspace } from '../records/context.js'
import { locate, type Located } from './locate.js'

const PAGE = 25
const LOG_ROWS = 2000   // the log rows of one record that are read; older states are not shown

type Entry = { seq: number; at: string; request_id: string | null; user_id: string | null; action: string; table_id: string; changes: Record<string, unknown> | null; detail: { v?: number } | null }
type Revision = { version: number; actorId: string | null; createdAt: string; state: 'draft' | 'archived'; data: Json }

// The log rows of one request belong to one version: the row change itself and, for a
// list of links, one row per list that changed.
function steps(entries: Entry[]): Entry[][] {
  const groups: Entry[][] = []
  for (const entry of entries) {
    const last = groups[groups.length - 1]
    if (last && entry.request_id && last[0].request_id === entry.request_id) last.push(entry)
    else groups.push([entry])
  }
  return groups
}

function revisions({ view, row }: Located, entries: Entry[]): Revision[] {
  const keyOf = new Map(view.fields.map(f => [f.column.physical, f.key]))
  const data: Json = { ...row.data }
  let archived = row.archived
  const out: Revision[] = []
  for (const group of steps(entries)) {
    const head = group.find(e => e.detail?.v !== undefined) ?? group[0]
    out.push({ version: head.detail?.v ?? row.version, actorId: head.user_id, createdAt: new Date(head.at).toISOString(), state: archived ? 'archived' : 'draft', data: structuredClone(filled(data)) })
    for (const entry of group) {
      if (entry.action === 'row.archive') archived = false
      if (entry.action === 'row.restore') archived = true
      for (const [physical, change] of Object.entries(entry.changes ?? {})) {
        const key = keyOf.get(physical)
        if (!key) continue
        if (Array.isArray(change)) { data[key] = change[0] ?? null; continue }
        // a list of links: what the change added is taken out again, what it removed is put back
        const { added = [], removed = [] } = change as { added?: string[]; removed?: string[] }
        const list = Array.isArray(data[key]) ? (data[key] as string[]) : []
        data[key] = [...list.filter(id => !added.includes(id)), ...removed]
      }
    }
  }
  return out
}

export async function recordVersions(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const problems = new Problems()
  const offset = integer(problems, input.offset, 'offset', 0, 1_000_000, 0)
  problems.throwIfAny()
  const recordId = isUuid(input.recordId) ? input.recordId.toLowerCase() : notFound('Record not found')
  return runInWorkspace(db, session, workspaceId, {}, open => {
    const found = locate(open, [recordId], ['rows'])
    const values = new Values(['log'])
    const log = `with ${ARGS} select coalesce(json_agg(x), '[]'::json) as r from (
      select seq, at, request_id, user_id, action, table_id, changes, detail from _audit
      where table_id = any(${values.array([...open.access.tables.keys()], 'uuid')}) and row_id = ${values.scalar(recordId, 'uuid')}
      order by seq desc limit ${LOG_ROWS}) x`
    return {
      args: { rows: found.args, log: values.doc }, statements: [...found.statements, log],
      read: results => {
        const located = found.read(results.slice(0, found.statements.length)).get(recordId)
        if (!located) return notFound('Record not found')
        const { view, row } = located
        const all = revisions(located, (results[found.statements.length] as Entry[]).filter(e => e.table_id === view.table.id))
        return {
          recordId, typeId: view.table.id, currentVersion: row.version, typeVersion: view.table.version,
          fields: view.fields.map(f => fieldOf(open.catalog, view.table, f.column)),
          offset, hasMore: all.length > offset + PAGE, revisions: all.slice(offset, offset + PAGE),
        }
      },
    }
  })
}
