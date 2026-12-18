// The SQL expression of a field's value (6.3, 6.5). Stored columns are read directly; a
// lookup is a correlated sub-select on the indexed link; a list of links is read from its
// link table. Identifiers come from the catalog only.
import { hasColumn, isLinkList, linkTable, sqlType, type Catalog, type Column, type Table } from '../catalog/types.js'

export type Shape = 'scalar' | 'array' | 'links'
export type Expression = { sql: string; type: string; shape: Shape }

function lookup(catalog: Catalog, table: Table, column: Column, alias: string): Expression {
  const d = column.derivation as Extract<Column['derivation'], { kind: 'lookup' }>
  const via = table.byId.get(d.via)
  const target = via?.targetTableId ? catalog.tables.get(via.targetTableId) : undefined
  if (!via || !target) throw new Error(`lookup ${column.key} has no link`)
  const source = d.column ? target.byId.get(d.column) : undefined
  if (d.column && (!source || !hasColumn(source))) throw new Error(`lookup ${column.key} has no source column`)
  const value = source ? `s.${source.physical}` : 's.id'
  const type = source ? sqlType(source) : 'uuid'
  if (!via.multiple) {
    if (d.op === 'count') return { sql: `(case when ${alias}.${via.physical} is null then 0 else 1 end)`, type: 'bigint', shape: 'scalar' }
    return { sql: `(select ${value} from ${target.physical} s where s.id = ${alias}.${via.physical} and s._archived_at is null)`, type, shape: 'scalar' }
  }
  const from = `from ${linkTable(via)} l join ${target.physical} s on s.id = l.target_id where l.source_id = ${alias}.id and s._archived_at is null`
  switch (d.op) {
    case 'count': return { sql: `(select count(*) ${from})`, type: 'bigint', shape: 'scalar' }
    case 'sum': return { sql: `(select sum(${value}) ${from})`, type, shape: 'scalar' }
    case 'min': return { sql: `(select min(${value}) ${from})`, type, shape: 'scalar' }
    case 'max': return { sql: `(select max(${value}) ${from})`, type, shape: 'scalar' }
    case 'join': return { sql: `(select string_agg(${value}::text, ', ' order by l.position, l.target_id) ${from})`, type: 'text', shape: 'scalar' }
    default: return { sql: `(select (array_agg(${value} order by l.position, l.target_id))[1] ${from})`, type, shape: 'scalar' }
  }
}

export function expression(catalog: Catalog, table: Table, column: Column, alias = 't'): Expression {
  if (column.derivation?.kind === 'lookup') return lookup(catalog, table, column, alias)
  if (isLinkList(column)) {
    return { sql: `(select coalesce(json_agg(l.target_id order by l.position, l.target_id), '[]'::json) from ${linkTable(column)} l where l.source_id = ${alias}.id)`, type: 'uuid', shape: 'links' }
  }
  if (!hasColumn(column)) throw new Error(`field ${column.key} cannot be read yet`)
  const type = sqlType(column)
  return type.endsWith('[]') ? { sql: `${alias}.${column.physical}`, type: type.slice(0, -2), shape: 'array' } : { sql: `${alias}.${column.physical}`, type, shape: 'scalar' }
}

// Money is numeric(20,4) in the table and a number on the wire.
export const wire = (e: Expression): string => (e.shape === 'scalar' && e.type.startsWith('numeric') ? `${e.sql}::double precision` : e.sql)
