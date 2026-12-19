// POST W/import-check: an import is checked before anything is prepared. Every cell is
// read with the shared parser and checked like a save (records/validate.ts). Rows that
// repeat a declared key are reported: as duplicates when everything else matches too, as
// conflicts when other values differ. Nothing is merged, guessed or written; the person
// decides which rows to import. Data rows are numbered from 1 (the header is not a row).
import type { Database } from '../db/database.js'
import { fail } from '../db/errors.js'
import { resolveTable, type FieldAccess, type TableView } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import { isLinkList, uniqueColumns } from '../catalog/types.js'
import { compileQuery } from '../compiler/query.js'
import { prepare as checkValues } from '../records/validate.js'
import { NOTHING } from './common.js'
import { isObject, list, Problems, uuid, type Json } from './input.js'
import { runInWorkspace } from '../records/context.js'
import { uniqueCheck, type Candidate, type Taken } from './uniqueness.js'

type Issue = { field: string | null; row: number | null; code: string; message: string }
type Match = { row?: number; recordId?: string; key: string; differences: string[] }
type Report = { row: number; status: 'ready' | 'problem' | 'duplicate' | 'conflict'; data: Json | null; issues: Issue[]; matches?: Match[] }
type Checked = { reports: Report[]; candidates: Candidate[]; data: Map<number, Json> }

function parse(input: Json): { tableId: string; headers: string[]; rows: string[][] } {
  const unknown = Object.keys(input).find(key => !['typeId', 'headers', 'rows', 'workspaceId'].includes(key))
  const problems = new Problems()
  if (unknown) problems.add(unknown, 'Unrecognized key')
  const headers = list(problems, input.headers, 'headers', 1, 100)
  const rows = list(problems, input.rows, 'rows', 1, 200)
  if (headers.some(h => typeof h !== 'string' || h.length > 200)) problems.add('headers', 'expected text of up to 200 characters')
  if (rows.some(r => !Array.isArray(r) || r.length > 100 || r.some(c => typeof c !== 'string' || c.length > 50_000))) problems.add('rows', 'expected rows of up to 100 text values')
  problems.throwIfAny()
  return { tableId: uuid(input.typeId, 'typeId'), headers: (headers as string[]).map(h => h.replace(/^\uFEFF/, '').trim()), rows: rows as string[][] }
}

const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length)
const keyText = (v: unknown) => (typeof v === 'string' ? v.trim().toLowerCase() : v)

// The unique keys the import can fill completely, with the name they are reported under.
function declaredKeys(view: TableView, columns: FieldAccess[]) {
  return view.table.columns.filter(c => c.uniqueKey).map(c => uniqueColumns(view.table, c))
    .filter(parts => parts.every(part => columns.some(f => f.column.id === part.id)))
    .map(parts => ({ field: parts[0].key, keys: parts.map(p => view.fields.find(f => f.column.id === p.id)!.key), name: parts.map(p => p.label).join(' + ') }))
}

// Names of the fields filled by the import whose values differ from another row or record.
const differing = (columns: FieldAccess[], before: Json, after: Json): string[] =>
  columns.filter(f => f.key in after && JSON.stringify(blank(before[f.key]) ? null : before[f.key]) !== JSON.stringify(after[f.key])).map(f => f.column.label)

function checkRows(view: TableView, columns: FieldAccess[], headers: string[], rows: string[][]): Checked {
  const out: Checked = { reports: [], candidates: [], data: new Map() }
  rows.forEach((cells, index) => {
    const row = index + 1
    if (cells.length !== headers.length) {
      out.reports.push({ row, status: 'problem', data: null, issues: [{ field: null, row, code: 'column_count', message: `Row ${row} has ${cells.length} values for ${headers.length} columns` }] })
      return
    }
    const { prepared, issues } = checkValues(view, Object.fromEntries(columns.map((f, i) => [f.key, cells[i]])), false)
    if (issues.length) {
      const order = (issue: { field: string | null }) => { const at = columns.findIndex(f => f.key === issue.field); return at < 0 ? columns.length : at }
      out.reports.push({ row, status: 'problem', data: null, issues: issues.map(i => ({ field: i.field, row, code: i.code, message: i.message })).sort((a, b) => order(a) - order(b)) })
      return
    }
    const data: Json = {}
    for (const f of columns) {
      const stored = isLinkList(f.column) ? prepared.links[f.column.physical] : prepared.values[f.column.physical]
      if (!blank(stored)) data[f.key] = stored
    }
    out.data.set(row, data)
    out.candidates.push({ n: row, id: null, values: prepared.values })
    out.reports.push({ row, status: 'ready', data, issues: [] })
  })
  return out
}

// Repeats inside the file, then repeats of saved records, each with what differs.
function addMatches(view: TableView, columns: FieldAccess[], checked: Checked, taken: Taken[], saved: Map<string, Json>): void {
  const keys = declaredKeys(view, columns)
  const seen = new Map<string, number>()
  for (const report of checked.reports) {
    const data = checked.data.get(report.row)
    if (!data) continue
    const matches: Match[] = []
    for (const key of keys) {
      if (key.keys.some(k => blank(data[k]))) continue
      const id = key.field + ':' + JSON.stringify(key.keys.map(k => keyText(data[k])))
      const earlier = seen.get(id)
      if (earlier !== undefined) matches.push({ row: earlier, key: key.name, differences: differing(columns, checked.data.get(earlier)!, data) })
      else seen.set(id, report.row)
      for (const t of taken.filter(t => t.n === report.row && t.field === key.field)) matches.push({ recordId: t.id, key: key.name, differences: differing(columns, saved.get(t.id) ?? {}, data) })
    }
    if (!matches.length) continue
    report.status = matches.some(m => m.differences.length) ? 'conflict' : 'duplicate'
    report.matches = matches
  }
}

export async function checkImport(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const { tableId, headers, rows } = parse(isObject(input) ? input : {})
  type First = { done: Json } | { finish: (saved: Map<string, Json>) => Json; ids: string[] }
  const first = await runInWorkspace<First>(db, session, workspaceId, {}, open => {
    const view = resolveTable(open.catalog, open.access, tableId)
    if (!view.canWrite) fail(403, 'field_read_only', 'This table is read-only')
    // Columns: by key or by name, each matching exactly one field that can be filled in.
    const fields = view.fields.filter(f => f.writable)
    const matched = headers.map(h => { const hits = fields.filter(f => f.key === h || f.column.label.toLowerCase() === h.toLowerCase()); return hits.length === 1 ? hits[0] : null })
    const headerIssues: Issue[] = headers.flatMap((h, i) => (matched[i] ? [] : [{ field: null, row: null, code: 'unknown_column', message: `Column "${h}" matches no field you can import into` }]))
    const filled = matched.filter((f): f is FieldAccess => !!f)
    if (new Set(filled.map(f => f.key)).size !== filled.length) headerIssues.push({ field: null, row: null, code: 'duplicate_column', message: 'Two columns fill the same field' })
    const answer = (reports: Report[], total: number): Json => {
      const count = (status: Report['status']) => reports.filter(r => r.status === status).length
      return {
        typeId: view.table.id, tableName: view.table.label, columns: headers.map((header, i) => ({ header, field: matched[i]?.key ?? null })), headerIssues, rows: reports,
        summary: { ready: count('ready'), problem: count('problem'), duplicate: count('duplicate'), conflict: count('conflict'), total },
      }
    }
    if (headerIssues.length) return { args: {}, statements: [NOTHING], read: () => ({ done: answer([], rows.length) }) }
    const checked = checkRows(view, filled, headers, rows)
    const unique = uniqueCheck(view, checked.candidates, ['unique'])
    return {
      args: { unique: unique?.args ?? {} }, statements: [unique?.statement ?? NOTHING],
      read: results => {
        const taken = unique ? unique.read(results[0]) : []
        const finish = (saved: Map<string, Json>) => { addMatches(view, filled, checked, taken, saved); return answer(checked.reports, checked.reports.length) }
        return taken.length ? { finish, ids: [...new Set(taken.map(t => t.id))] } : { done: finish(new Map()) }
      },
    }
  })
  if ('done' in first) return first.done
  // Rows that repeat saved records: those records are read, to say what differs.
  const { finish, ids } = first
  return runInWorkspace(db, session, workspaceId, {}, open => {
    const compiled = compileQuery(open.catalog, resolveTable(open.catalog, open.access, tableId), { ids: ids.slice(0, 100), limit: 100 }, ['q'])
    return { args: { q: compiled.args }, statements: compiled.statements, read: results => finish(new Map(compiled.read(results).rows.map(row => [row.id, row.data]))) }
  })
}
