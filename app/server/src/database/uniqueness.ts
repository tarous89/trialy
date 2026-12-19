// Unique keys, checked before a change is shown for review. The save itself checks them
// again in its own statement (8.2 step 6); this is the same comparison (catalog/types.ts
// `uniqueTerm`: text trimmed and without case, an empty value never a duplicate), asked
// early so that a person is told before confirming, and so that an import can name the
// record a row repeats.
import type { TableView } from '../access/rights.js'
import { sqlType, uniqueColumns, uniqueTerm, type Column } from '../catalog/types.js'
import { ARGS, keyLiteral, Values } from '../compiler/values.js'

// One change to check: its position in the request, the record it changes (null for a
// new one) and its prepared values by physical column name.
export type Candidate = { n: number; id: string | null; values: Record<string, unknown> }
export type Taken = { n: number; field: string; id: string }
export type UniqueCheck = { statement: string; args: Record<string, unknown>; read: (result: unknown) => Taken[] }

export function uniqueCheck(view: TableView, candidates: Candidate[], path: (string | number)[]): UniqueCheck | null {
  const { table } = view
  const T = table.physical
  const values = new Values(path)
  const selects: string[] = []
  for (const key of table.columns.filter(c => c.uniqueKey)) {
    const parts = uniqueColumns(table, key)
    const writing = candidates.filter(c => parts.some(part => part.physical in c.values))
    if (!writing.length) continue
    const doc = writing.map(c => ({ n: c.n, id: c.id, ...Object.fromEntries(parts.filter(p => p.physical in c.values).map(p => [p.physical, c.values[p.physical]])) }))
    // A change that leaves part of a combined key alone is compared with the stored value of that part.
    const incoming = (c: Column) => `coalesce(${uniqueTerm(c, 'c.')}, (select ${uniqueTerm(c, 'o.')} from ${T} o where o.id = c.id))`
    selects.push(`select c.n, ${keyLiteral(key.key)}::text as field, x.id
      from jsonb_to_recordset(${values.json(doc)}) as c(n int, id uuid${parts.map(p => `, ${p.physical} ${sqlType(p)}`).join('')})
      join ${T} x on x._archived_at is null and x.id is distinct from c.id and ${parts.map(p => `${uniqueTerm(p, 'x.')} = ${incoming(p)}`).join(' and ')}`)
  }
  if (!selects.length) return null
  return {
    statement: `with ${ARGS} select coalesce((select json_agg(u) from (${selects.join(' union all ')}) u), '[]'::json) as r`,
    args: values.doc,
    read: result => result as Taken[],
  }
}
