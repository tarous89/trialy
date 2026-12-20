// Finding records by id alone. The older record operations (update_record, record
// versions) name a record without its table, and no index maps a row to its table, so
// the engine's by-id query is sent once for every table the caller can read: one flight,
// one primary-key probe per table.
import { resolveTable, type TableView } from '../access/rights.js'
import { compileQuery, type Row } from '../compiler/query.js'
import type { Context } from '../records/context.js'

export type Located = { view: TableView; row: Row }
export type Lookup = { statements: string[]; args: unknown[]; read: (results: unknown[]) => Map<string, Located> }

const CHUNK = 100   // the engine reads up to 100 ids in one query

// `tables`: the ids of the tables to look in; every readable table when not given.
export function locate(open: Pick<Context, 'catalog' | 'access'>, ids: string[], path: (string | number)[], tables?: string[]): Lookup {
  const views = (tables ?? [...open.access.tables.keys()])
    .filter(id => { const table = open.catalog.tables.get(id); return !!table && !table.archived && open.access.tables.has(id) })
    .map(id => resolveTable(open.catalog, open.access, id))
  const unique = [...new Set(ids)]
  const chunks = Array.from({ length: Math.ceil(unique.length / CHUNK) }, (_, n) => unique.slice(n * CHUNK, (n + 1) * CHUNK))
  const parts = views.flatMap(view => chunks.map(chunk => ({ view, chunk }))).map(({ view, chunk }, n) =>
    ({ view, compiled: compileQuery(open.catalog, view, { ids: chunk, archived: 'all', limit: CHUNK }, [...path, n]) }))
  return {
    statements: parts.map(p => p.compiled.statements[0]),
    args: parts.map(p => p.compiled.args),
    read(results) {
      const found = new Map<string, Located>()
      parts.forEach((part, n) => { for (const row of part.compiled.read([results[n]]).rows) found.set(row.id, { view: part.view, row }) })
      return found
    },
  }
}
