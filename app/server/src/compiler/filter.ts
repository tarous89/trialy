// Filters of the structured query (8.1). Each becomes one boolean SQL expression whose
// values are read from the request's arguments.
import { invalid } from '../db/errors.js'
import { linkTable, type Catalog } from '../catalog/types.js'
import type { TableView } from '../access/rights.js'
import { expression, type Joins } from './columns.js'
import { isUuid, type Values } from './values.js'

export const FILTER_OPS = ['equals', 'not_equals', 'contains', 'empty', 'not_empty', 'in', 'gt', 'gte', 'lt', 'lte', 'between'] as const
export type FilterOp = typeof FILTER_OPS[number]
export type Filter = { field: string; op: FilterOp; value?: unknown }

const COMPARE = { gt: '>', gte: '>=', lt: '<', lte: '<=' } as const
const ORDERED = new Set(['double precision', 'numeric(20,4)', 'date', 'text', 'bigint'])

function checkValue(type: string, value: unknown, field: string): void {
  const ok = type === 'uuid' ? isUuid(value)
    : type === 'boolean' ? typeof value === 'boolean'
    : type === 'date' ? typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)
    : type === 'text' ? typeof value === 'string' && value.length <= 500
    : typeof value === 'number' && Number.isFinite(value)
  if (!ok) invalid(`The filter on "${field}" has a value of the wrong kind`, { field })
}

export function compileFilter(catalog: Catalog, view: TableView, filter: Filter, values: Values, alias = 't', joins?: Joins): string {
  const access = view.byKey.get(filter.field)
  if (!access) return invalid(`Unknown field "${filter.field}"`, { field: filter.field })
  if (!FILTER_OPS.includes(filter.op)) return invalid(`Unknown filter operator "${String(filter.op)}"`)
  const { column } = access
  const e = expression(catalog, view.table, column, alias, joins)
  const one = (value: unknown) => { checkValue(e.type, value, filter.field); return values.scalar(value, e.type) }
  const many = (value: unknown) => {
    if (!Array.isArray(value) || value.length === 0 || value.length > 100) return invalid(`The filter on "${filter.field}" needs a list of 1 to 100 values`)
    value.forEach(v => checkValue(e.type, v, filter.field))
    return values.array(value, e.type)
  }
  const unsupported = () => invalid(`"${filter.op}" cannot be used on "${filter.field}"`, { field: filter.field })

  if (e.shape === 'links') {
    const linked = (condition: string) => `exists (select 1 from ${linkTable(column)} l where l.source_id = ${alias}.id${condition})`
    switch (filter.op) {
      case 'equals': return linked(` and l.target_id = ${one(filter.value)}`)
      case 'not_equals': return `not ${linked(` and l.target_id = ${one(filter.value)}`)}`
      case 'in': return linked(` and l.target_id = any(${many(filter.value)})`)
      case 'empty': return `not ${linked('')}`
      case 'not_empty': return linked('')
      default: return unsupported()
    }
  }
  if (e.shape === 'array') {
    switch (filter.op) {
      case 'equals': return `${e.sql} @> array[${one(filter.value)}]`
      case 'not_equals': return `not coalesce(${e.sql} @> array[${one(filter.value)}], false)`
      case 'in': return `${e.sql} && ${many(filter.value)}`
      case 'empty': return `coalesce(cardinality(${e.sql}), 0) = 0`
      case 'not_empty': return `cardinality(${e.sql}) > 0`
      case 'contains':
        if (e.type !== 'text') return unsupported()
        return `exists (select 1 from unnest(${e.sql}) x where strpos(lower(x), lower(${one(filter.value)})) > 0)`
      default: return unsupported()
    }
  }
  switch (filter.op) {
    case 'equals': return filter.value === null || filter.value === undefined ? `${e.sql} is null` : `${e.sql} = ${one(filter.value)}`
    case 'not_equals': return filter.value === null || filter.value === undefined ? `${e.sql} is not null` : `${e.sql} is distinct from ${one(filter.value)}`
    case 'in': return `${e.sql} = any(${many(filter.value)})`
    case 'empty': return e.type === 'text' ? `coalesce(${e.sql}, '') = ''` : `${e.sql} is null`
    case 'not_empty': return e.type === 'text' ? `coalesce(${e.sql}, '') <> ''` : `${e.sql} is not null`
    case 'contains':
      if (e.type !== 'text') return invalid('Contains requires a text field and text value', { field: filter.field })
      return `strpos(lower(${e.sql}), lower(${one(filter.value)})) > 0`
    case 'between': {
      if (!ORDERED.has(e.type)) return unsupported()
      if (!Array.isArray(filter.value) || filter.value.length !== 2) return invalid(`The filter on "${filter.field}" needs two values`)
      return `${e.sql} between ${one(filter.value[0])} and ${one(filter.value[1])}`
    }
    default:
      if (!ORDERED.has(e.type)) return unsupported()
      return `${e.sql} ${COMPARE[filter.op]} ${one(filter.value)}`
  }
}
