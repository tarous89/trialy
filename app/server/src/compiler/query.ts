// The structured query (8.1) compiled to SQL. One page is one statement; its count is a
// second statement in the same work message. Values are read from the request's
// arguments; the text holds identifiers from the catalog, keys, and the page size.
import { invalid } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import type { TableView } from '../access/rights.js'
import { expression, Joins, wire } from './columns.js'
import { compileFilter, type Filter } from './filter.js'
import { ARGS, intLiteral, isUuid, uuidLiteral, Values } from './values.js'

export type Sort = { field: string; direction: 'asc' | 'desc' }
export type Query = {
  select?: string[]; filter?: Filter[]; search?: string; sort?: Sort[]
  limit?: number; offset?: number; after?: string
  archived?: 'active' | 'archived' | 'all'; count?: boolean
  ids?: string[]                       // only these rows (up to 100)
}
export type Row = { id: string; version: number; data: Record<string, unknown>; createdAt: string; updatedAt: string; archived: boolean }
export type Page = { rows: Row[]; total?: number; next?: string }
export type Compiled<T> = { statements: string[]; args: Record<string, unknown>; read: (results: unknown[]) => T }

const LIMITS = { filters: 8, sorts: 3, search: 500, limit: 100, offset: 1_000_000 }

type Key = { sql: string; type: string; desc: boolean }

// The conditions every statement on a table shares: live or archived rows, the caller's
// project, the filters and the search term.
export function conditions(catalog: Catalog, view: TableView, query: Pick<Query, 'filter' | 'search' | 'archived' | 'ids'>, values: Values, alias = 't', joins?: Joins): string[] {
  const where: string[] = []
  if (query.ids) {
    if (query.ids.length > 100 || !query.ids.every(isUuid)) invalid('ids must be up to 100 record ids')
    where.push(`${alias}.id = any(${values.array(query.ids, 'uuid')})`)
  }
  const state = query.archived ?? 'active'
  if (state === 'active') where.push(`${alias}._archived_at is null`)
  else if (state === 'archived') where.push(`${alias}._archived_at is not null`)
  if (view.projectId) {
    where.push(`exists (select 1 from _project_rows pr where pr.project_id = ${uuidLiteral(view.projectId)} and pr.table_id = ${uuidLiteral(view.table.id)} and pr.row_id = ${alias}.id)`)
  }
  if ((query.filter?.length ?? 0) > LIMITS.filters) invalid(`A query has at most ${LIMITS.filters} filters`)
  for (const filter of query.filter ?? []) where.push(compileFilter(catalog, view, filter, values, alias, joins))
  const term = query.search?.trim()
  if (term) {
    if (term.length > LIMITS.search) invalid(`A search term has at most ${LIMITS.search} characters`)
    // _search holds stored columns of this row only, so search cannot reach another table.
    const pattern = '%' + term.toLowerCase().replace(/[\\%_]/g, c => '\\' + c) + '%'
    where.push(`${alias}._search like ${values.scalar(pattern, 'text')}`)
  }
  return where
}

function sortKeys(catalog: Catalog, view: TableView, sort: Sort[] | undefined, joins: Joins): Key[] {
  if ((sort?.length ?? 0) > LIMITS.sorts) invalid(`A query has at most ${LIMITS.sorts} sort fields`)
  const keys: Key[] = (sort ?? []).map(s => {
    const access = view.byKey.get(s.field)
    if (!access) return invalid(`Unknown field "${s.field}"`, { field: s.field })
    const e = expression(catalog, view.table, access.column, 't', joins)
    if (e.shape !== 'scalar') return invalid(`"${s.field}" holds a list and cannot be sorted by`, { field: s.field })
    return { sql: e.sql, type: e.type, desc: s.direction === 'desc' }
  })
  if (!keys.length) keys.push({ sql: 't._updated_at', type: 'timestamptz', desc: true })
  keys.push({ sql: 't.id', type: 'uuid', desc: false })
  return keys
}

// Keyset paging: rows after the cursor in the sort order. PostgreSQL sorts an empty value
// last when ascending and first when descending; the comparison follows that.
function afterCursor(keys: Key[], cursor: string, values: Values): string {
  let at: unknown[]
  try { at = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) } catch { return invalid('The cursor is not valid') }
  if (!Array.isArray(at) || at.length !== keys.length) return invalid('The cursor does not belong to this query')
  const v = keys.map((k, i) => values.scalar(at[i], k.type))
  const beyond = (k: Key, x: string) => (k.desc ? `(${k.sql} < ${x} or (${k.sql} is not null and ${x} is null))` : `(${k.sql} > ${x} or (${k.sql} is null and ${x} is not null))`)
  const alternatives = keys.map((k, i) => [...keys.slice(0, i).map((p, j) => `${p.sql} is not distinct from ${v[j]}`), beyond(k, v[i])].join(' and '))
  return `(${alternatives.map(a => `(${a})`).join(' or ')})`
}

export function compileQuery(catalog: Catalog, view: TableView, query: Query, path: (string | number)[]): Compiled<Page> {
  const values = new Values(path)
  const limit = query.limit ?? 25
  const offset = query.offset ?? 0
  if (!Number.isInteger(limit) || limit < 0 || limit > LIMITS.limit) invalid(`limit must be between 0 and ${LIMITS.limit}`)
  if (!Number.isInteger(offset) || offset < 0 || offset > LIMITS.offset) invalid(`offset must be between 0 and ${LIMITS.offset}`)
  const selected = query.select
    ? query.select.map(key => view.byKey.get(key) ?? invalid(`Unknown field "${key}"`, { field: key }))
    : view.fields
  const joins = new Joins()
  const where = conditions(catalog, view, query, values, 't', joins)
  const condition = where.length ? where.join(' and ') : 'true'
  const statements: string[] = []
  const keys = sortKeys(catalog, view, query.sort, joins)
  const from = `${view.table.physical} t${joins.sql}`

  if (limit > 0) {
    const data = selected.length
      ? `(select to_json(d) from (select ${selected.map(f => `${wire(expression(catalog, view.table, f.column))} as "${f.key}"`).join(', ')}) d)`
      : `'{}'::json`
    const paged = query.after ? `${condition} and ${afterCursor(keys, query.after, values)}` : condition
    // The page's rows are chosen first, by id and sort key; their fields (which may hold
    // lookups) are then built for those rows only, never for the rows the sort discards.
    const order = keys.map(k => `${k.sql}${k.desc ? ' desc' : ''}`).join(', ')
    statements.push(`with ${ARGS}, pick as (
  select t.id${keys.map((k, n) => `, ${k.sql} as k${n}`).join('')} from ${from} where ${paged}
  order by ${order} limit ${intLiteral(limit)}${offset ? ` offset ${intLiteral(offset)}` : ''}),
page as (
  select t.id, t._version as version, ${data} as data, t._created_at as "createdAt", t._updated_at as "updatedAt", t._archived_at is not null as archived,
    json_build_array(${keys.map((_, n) => `pick.k${n}`).join(', ')}) as k
  from pick join ${view.table.physical} t on t.id = pick.id
  order by ${keys.map((k, n) => `pick.k${n}${k.desc ? ' desc' : ''}`).join(', ')})
select json_build_object('rows', coalesce((select json_agg(p) from page p), '[]'::json)) as r`)
  }
  const counted = query.count ?? false
  if (counted || limit === 0) statements.push(`with ${ARGS} select json_build_object('total', (select count(*) from ${from} where ${condition})) as r`)

  return {
    statements, args: values.doc,
    read(results) {
      const page: Page = { rows: [] }
      if (limit > 0) {
        const rows = (results[0] as { rows: (Row & { k: unknown[] })[] }).rows
        if (rows.length === limit) page.next = Buffer.from(JSON.stringify(rows[rows.length - 1].k)).toString('base64url')
        page.rows = rows.map(({ k: _k, ...row }) => row)
      }
      if (counted || limit === 0) page.total = Number((results[limit > 0 ? 1 : 0] as { total: number }).total)
      return page
    },
  }
}
