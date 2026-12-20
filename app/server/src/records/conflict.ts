// The slow path of a save that met a version conflict (8.2 step 5). One flight reads the
// current rows and, from the log, the fields changed since the version each change was
// based on. A change whose fields nobody touched is rebased onto the current version.
import type { Database } from '../db/database.js'
import { resolveTable, type TableView } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import { isLinkList } from '../catalog/types.js'
import { compileQuery, type Page } from '../compiler/query.js'
import { ARGS, uuidLiteral, Values } from '../compiler/values.js'
import { runInWorkspace } from './context.js'
import type { Change } from './save.js'

type Existing = Exclude<Change, { kind: 'create_record' }>
export type Conflict = {
  missing: boolean                                   // a row is gone, archived, or outside the caller's reach
  rebased: Change[] | null                           // the same save on current versions, when that is safe
  newer: { id: string; version: number; fields: Record<string, unknown> }[]   // what others changed, per record
}

// The physical names of the fields changed on each row after the given version.
function changedSince(view: TableView, expected: { id: string; expected: number }[], values: Values): string {
  const table = uuidLiteral(view.table.id)
  return `with ${ARGS}, c as (select * from jsonb_to_recordset(${values.json(expected)}) as c(id uuid, expected int)),
  base as (select c.id, (select b.seq from _audit b where b.table_id = ${table} and b.row_id = c.id and (b.detail ->> 'v')::int <= c.expected order by b.seq desc limit 1) as seq from c),
  later as (select a.row_id, k.key from base join _audit a on a.table_id = ${table} and a.row_id = base.id and a.seq > coalesce(base.seq, 0)
      and a.request_id is distinct from (select b.request_id from _audit b where b.seq = base.seq),
    lateral jsonb_object_keys(coalesce(a.changes, '{}'::jsonb)) k(key))
select coalesce((select json_object_agg(row_id, keys) from (select row_id, json_agg(distinct key) as keys from later group by row_id) x), '{}'::json) as r`
}

export async function conflictState(db: Database, session: Session, workspaceId: string, changes: Change[]): Promise<Conflict> {
  const existing = changes.filter((c): c is Existing => c.kind !== 'create_record')
  const refs = [...new Set(existing.map(c => JSON.stringify(c.table)))]
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const parts = refs.map((ref, n) => {
      const view = resolveTable(catalog, access, JSON.parse(ref))
      const mine = existing.filter(c => JSON.stringify(c.table) === ref)
      const rows = compileQuery(catalog, view, { ids: mine.map(c => c.id), archived: 'all', limit: 100 }, ['c', n, 'rows'])
      const since = new Values(['c', n, 'since'])
      return { view, mine, statements: [rows.statements[0], changedSince(view, mine.map(c => ({ id: c.id, expected: c.expectedVersion })), since)],
        args: { rows: rows.args, since: since.doc }, readRows: rows.read }
    })
    return {
      statements: parts.flatMap(p => p.statements),
      args: { c: parts.map(p => p.args) },
      read(results): Conflict {
        const conflict: Conflict = { missing: false, rebased: [], newer: [] }
        const current = new Map<string, number>()
        parts.forEach((part, n) => {
          const page = part.readRows([results[n * 2]]) as Page
          const touched = results[n * 2 + 1] as Record<string, string[]>
          for (const change of part.mine) {
            const row = page.rows.find(r => r.id === change.id)
            const wrongState = row && (change.kind === 'restore_record' ? !row.archived : row.archived)
            if (!row || wrongState) { conflict.missing = true; conflict.rebased = null; continue }
            current.set(change.id, row.version)
            if (row.version === change.expectedVersion) continue
            const others = new Set(touched[change.id] ?? [])
            const wanted = change.kind === 'update_record'
              ? Object.keys(change.values).map(key => part.view.byKey.get(key)).filter(f => f && others.has(f.column.physical)).map(f => f!.key)
              : [...others].map(physical => part.view.fields.find(f => f.column.physical === physical && !isLinkList(f.column))?.key).filter((k): k is string => !!k)
            // Archiving or restoring a record that changed at all is not rebased: the person decided on an older state.
            if (wanted.length || (change.kind !== 'update_record' && others.size)) {
              conflict.rebased = null
              conflict.newer.push({ id: row.id, version: row.version, fields: Object.fromEntries(wanted.map(key => [key, row.data[key]])) })
            }
          }
        })
        if (conflict.rebased) conflict.rebased = changes.map(c => (c.kind === 'create_record' ? c : { ...c, expectedVersion: current.get(c.id) ?? c.expectedVersion }))
        return conflict
      },
    }
  })
}
