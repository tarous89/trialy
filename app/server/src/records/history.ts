// The history of one row, read from the workspace log (8.3, 10.3) and filtered to the
// fields the reader may see today. Physical column names in the log are translated to the
// reader's field keys, so history survives renames.
import type { Database } from '../db/database.js'
import { notFound } from '../db/errors.js'
import { resolveTable, type TableRef } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import { ARGS, intLiteral, isUuid, uuidLiteral, Values } from '../compiler/values.js'
import { runInWorkspace } from './context.js'

export type HistoryEntry = {
  seq: number; at: string; requestId: string | null; userId: string | null; principal: string; appId: string | null
  action: string; version: number | null
  changes: Record<string, [unknown, unknown] | { added?: string[]; removed?: string[] }>
}

export async function recordHistory(db: Database, session: Session, workspaceId: string, table: TableRef, rowId: string, limit = 100): Promise<HistoryEntry[]> {
  if (!isUuid(rowId)) notFound('Record not found')
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const view = resolveTable(catalog, access, table)
    const values = new Values(['h'])
    const row = values.scalar(rowId, 'uuid')
    const project = view.projectId
      ? ` and exists (select 1 from _project_rows pr where pr.project_id = ${uuidLiteral(view.projectId)} and pr.table_id = ${uuidLiteral(view.table.id)} and pr.row_id = ${row})`
      : ''
    return {
      statements: [`with ${ARGS} select json_build_object(
  'exists', exists (select 1 from ${view.table.physical} t where t.id = ${row}${project}),
  'entries', coalesce((select json_agg(x) from (select seq, at, request_id, user_id, principal, app_id, action, changes, detail from _audit
     where table_id = ${uuidLiteral(view.table.id)} and row_id = ${row} order by seq desc limit ${intLiteral(Math.min(Math.max(limit, 1), 500))}) x), '[]'::json)) as r`],
      args: { h: values.doc },
      read(results) {
        const { exists, entries } = results[0] as { exists: boolean; entries: Record<string, any>[] }
        if (!exists) return notFound('Record not found')
        const keyOf = new Map(view.fields.map(f => [f.column.physical, f.key]))
        return entries.map(e => ({
          seq: Number(e.seq), at: e.at, requestId: e.request_id, userId: e.user_id, principal: e.principal, appId: e.app_id, action: e.action,
          version: e.detail?.v ?? null,
          changes: Object.fromEntries(Object.entries(e.changes ?? {}).flatMap(([physical, change]) => (keyOf.has(physical) ? [[keyOf.get(physical)!, change]] : []))) as HistoryEntry['changes'],
        }))
      },
    }
  })
}
