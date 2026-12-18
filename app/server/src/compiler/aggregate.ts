// Totals and groups of the structured query (8.1): one statement, at most 1,000 groups.
import { invalid } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import type { TableView } from '../access/rights.js'
import { expression, wire } from './columns.js'
import { conditions, type Compiled, type Query } from './query.js'
import { ARGS, Values } from './values.js'

export type Metric = { op: 'count' | 'sum' | 'avg' | 'min' | 'max'; field?: string }
export type Aggregate = Pick<Query, 'filter' | 'search' | 'archived'> & { groupBy?: string; metrics: Metric[] }
export type Groups = { groups: { key: unknown; values: (number | string | null)[] }[] }

const NUMERIC = new Set(['double precision', 'numeric(20,4)', 'bigint'])
const MAX_GROUPS = 1000

export function compileAggregate(catalog: Catalog, view: TableView, aggregate: Aggregate, path: (string | number)[]): Compiled<Groups> {
  const values = new Values(path)
  if (!aggregate.metrics?.length || aggregate.metrics.length > 8) invalid('An aggregate needs 1 to 8 metrics')
  const field = (key: string) => {
    const access = view.byKey.get(key)
    if (!access) return invalid(`Unknown field "${key}"`, { field: key })
    const e = expression(catalog, view.table, access.column)
    if (e.shape !== 'scalar') return invalid(`"${key}" holds a list and cannot be used here`, { field: key })
    return e
  }
  const metrics = aggregate.metrics.map((m, n) => {
    if (m.op === 'count' && !m.field) return `count(*) as m${n}`
    if (!m.field) return invalid(`The metric "${m.op}" needs a field`)
    const e = field(m.field)
    if ((m.op === 'sum' || m.op === 'avg') && !NUMERIC.has(e.type)) return invalid(`"${m.field}" is not a number`, { field: m.field })
    if (!['count', 'sum', 'avg', 'min', 'max'].includes(m.op)) return invalid(`Unknown metric "${String(m.op)}"`)
    return `${m.op}(${e.sql})${m.op === 'count' ? '' : NUMERIC.has(e.type) ? '::double precision' : ''} as m${n}`
  })
  const group = aggregate.groupBy ? field(aggregate.groupBy) : null
  const where = conditions(catalog, view, aggregate, values)
  const names = aggregate.metrics.map((_, n) => `g.m${n}`).join(', ')
  const statement = `with ${ARGS}, g as (
  select ${group ? wire(group) : 'null'} as key, ${metrics.join(', ')}
  from ${view.table.physical} t where ${where.length ? where.join(' and ') : 'true'}
  ${group ? `group by 1 order by 1 limit ${MAX_GROUPS}` : ''})
select json_build_object('groups', coalesce((select json_agg(json_build_object('key', g.key, 'values', json_build_array(${names}))) from g), '[]'::json)) as r`
  return { statements: [statement], args: values.doc, read: results => results[0] as Groups }
}
