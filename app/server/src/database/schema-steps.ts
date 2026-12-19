// The physical side of a table edit, run inside one schema change (catalog/change.ts: one
// transaction under the workspace's exclusive lock). Creating tables and columns is the
// catalog's own code (catalog/ddl.ts); what is here is the rest a table editor can ask
// for: labels and checks, archiving and restoring fields, unique keys, converting the
// values of one field into another. Archiving is a catalog flag only: the column and its
// values stay, so a restore brings everything back (11.2).
import crypto from 'node:crypto'
import { fail, notFound, stateOf } from '../db/errors.js'
import type { SchemaChange } from '../catalog/change.js'
import { hasColumn, sqlType, uniqueTerm, type Column } from '../catalog/types.js'
import type { InterfaceField } from './fields.js'
import { settingsFor } from './fields.js'

const MAX_SEARCHABLE = 12
type Json = Record<string, unknown>
export type TableRow = { id: string; physical: string; label: string; version: number; archived: boolean; searchable: string[] }

// Schema changes need an organization owner (11.3, decision D22). Asked inside the
// transaction of the change, so the answer cannot be out of date.
export async function requireOwner(change: SchemaChange): Promise<void> {
  const [row] = await change.tx.unsafe(`select m.role, w.archived_at is not null as archived from platform.workspaces w
    left join platform.org_members m on m.org_id = w.org_id and m.user_id = $2 where w.id = $1`, [change.workspaceId, change.actor.userId])
  if (row?.role !== 'owner') fail(403, 'owner_required', 'Only an organization owner can change tables')
  if (row.archived) fail(409, 'workspace_archived', 'This workspace is archived and cannot be changed.')
}

// The table as it is now, locked for this change and compared with the version reviewed.
export async function lockTable(change: SchemaChange, tableId: string, expectedVersion: number, includeArchived = false): Promise<TableRow> {
  const [row] = await change.tx.unsafe('select id, physical_name, label, version, archived_at is not null as archived, searchable from platform.tables where id = $1 and workspace_id = $2 for update', [tableId, change.workspaceId])
  if (!row || (row.archived && !includeArchived)) return notFound('Table not found')
  if (Number(row.version) !== expectedVersion) fail(409, 'stale_version', 'Table changed; preview again')
  return { id: String(row.id), physical: String(row.physical_name), label: String(row.label), version: Number(row.version), archived: !!row.archived, searchable: (row.searchable as string[]) ?? [] }
}

export async function requireFreeName(change: SchemaChange, name: string, exceptTableId?: string): Promise<void> {
  const [taken] = await change.tx.unsafe('select 1 from platform.tables where workspace_id = $1 and archived_at is null and lower(label) = lower($2) and id is distinct from $3 limit 1', [change.workspaceId, name, exceptTableId ?? null])
  if (taken) fail(409, 'conflict', 'This already exists. Refresh and choose a different name.')
}

// A key for a new table: the name in lower case with underscores, made unique in the workspace.
export async function tableKey(change: SchemaChange, name: string): Promise<string> {
  const slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 48)
  const base = /^[a-z]/.test(slug) ? slug : `t_${slug}`.replace(/_$/, '')
  const used = new Set((await change.tx.unsafe('select key from platform.tables where workspace_id = $1', [change.workspaceId])).map(r => String(r.key)))
  for (let n = 1; ; n++) { const key = n === 1 ? base : `${base}_${n}`; if (!used.has(key)) return key }
}

export const setTable = (change: SchemaChange, tableId: string, set: { label: string; concept?: string | null; version: number }): Promise<unknown> =>
  change.tx.unsafe(`update platform.tables set label = $2, version = $3${set.concept !== undefined ? ', concept = $4' : ''} where id = $1`,
    set.concept !== undefined ? [tableId, set.label, set.version, set.concept] : [tableId, set.label, set.version])

// ----- fields that stay ---------------------------------------------------------------------

// What may change on a field in place: its label, whether it is required, its options and
// the settings carried with it.
export async function updateColumn(change: SchemaChange, column: Column, f: InterfaceField, position: number): Promise<void> {
  const settings = settingsFor(f)
  await change.tx.unsafe('update platform.columns set label = $2, required = $3, choices = $4::jsonb, settings = $5::jsonb, position = $6 where id = $1',
    [column.id, f.name, f.required, f.options ? JSON.stringify(f.options) : null, settings ? JSON.stringify(settings) : null, position])
}

export async function setUnique(change: SchemaChange, table: TableRow, column: Column, parts: Column[] | null): Promise<void> {
  const t = `${change.schema}.${table.physical}`
  // the index whose first term is this column is the column's own key
  const own = await change.tx.unsafe(`select indexrelid::regclass::text as name from pg_index
    where indrelid = $1::regclass and indisunique and not indisprimary and pg_get_indexdef(indexrelid, 1, true) like '%' || $2 || '%'`, [t, column.physical])
  for (const index of own) await change.tx.unsafe(`drop index ${index.name}`)
  if (parts) {
    try {
      await change.tx.unsafe(`create unique index on ${t}(${parts.map(p => `(${uniqueTerm(p)})`).join(', ')}) where _archived_at is null`)
    } catch (error) {
      if (stateOf(error) === '23505') fail(409, 'duplicate_value', `${column.label} has values that are used more than once`)
      throw error
    }
  }
  await change.tx.unsafe('update platform.columns set unique_key = $2 where id = $1', [column.id, !!parts])
}

// ----- fields that leave and come back ------------------------------------------------------

// `renameTo`: a field that is replaced under its own key gives the key up.
export async function archiveColumn(change: SchemaChange, column: Column, renameTo?: string): Promise<void> {
  await change.tx.unsafe('update platform.columns set archived_at = now(), key = coalesce($2, key) where id = $1', [column.id, renameTo ?? null])
}
export const retiredKey = (key: string): string => `${key.slice(0, 50)}_was_${crypto.randomBytes(3).toString('hex')}`

export const restoreColumns = (change: SchemaChange, ids: string[]): Promise<unknown> =>
  change.tx.unsafe('update platform.columns set archived_at = null where id = any($1::uuid[])', [`{${ids.join(',')}}`])
export const restoreTable = (change: SchemaChange, tableId: string): Promise<unknown> =>
  change.tx.unsafe('update platform.tables set archived_at = null where id = $1', [tableId])

// The search column holds live text fields only (6.4): an archived field leaves it, a
// restored one returns while there is room. The column is generated, so it is rebuilt.
export async function resetSearch(change: SchemaChange, table: TableRow, leaving: Column[], returning: Column[]): Promise<void> {
  const joins = (c: Column) => (c.kind === 'text' || c.kind === 'select') && !c.multiple && !c.derivation
  const kept = table.searchable.filter(id => !leaving.some(c => c.id === id))
  const next = [...kept, ...returning.filter(c => joins(c) && !kept.includes(c.id)).slice(0, Math.max(0, MAX_SEARCHABLE - kept.length)).map(c => c.id)]
  if (next.join() === table.searchable.join()) return
  const rows = await change.tx.unsafe('select id, physical_name from platform.columns where id = any($1::uuid[])', [`{${next.join(',')}}`])
  const physicals = next.map(id => String(rows.find(r => r.id === id)!.physical_name))
  const expression = physicals.length ? `lower(${physicals.map(p => `coalesce(${p}, '')`).join(" || ' ' || ")})` : `''::text`
  const t = `${change.schema}.${table.physical}`
  await change.tx.unsafe('update platform.tables set searchable = $1::uuid[] where id = $2', [`{${next.join(',')}}`, table.id])
  await change.tx.unsafe(`alter table ${t} drop column _search;
    alter table ${t} add column _search text generated always as (${expression}) stored;
    create index on ${t} using gin (_search gin_trgm_ops)`)
  table.searchable = next
}

// ----- conversions ----------------------------------------------------------------------------

export type Conversion = 'copy' | 'text' | 'number' | 'boolean'
const NUMBER = /^[+-]?\d+(\.\d+)?$/
const YES = ['true', 'yes', 'y', '1'], NO = ['false', 'no', 'n', '0']
type Shape = Pick<Column, 'kind' | 'multiple'>
const numeric = (c: Shape) => c.kind === 'number' || c.kind === 'money'
const textual = (c: Shape) => sqlType(c) === 'text'

// Whether values of `from` can be written to `to` this way at all.
export function convertible(from: Column, to: Shape, how: Conversion): boolean {
  if (!hasColumn(from) || from.multiple || to.multiple || to.kind === 'relationship') return false
  if (how === 'copy') return sqlType(from) === sqlType(to)
  if (how === 'text') return textual(to) && ['text', 'select', 'number', 'money', 'date', 'boolean'].includes(from.kind)
  if (how === 'number') return numeric(to) && (numeric(from) || from.kind === 'text')
  return to.kind === 'boolean' && (from.kind === 'boolean' || from.kind === 'text')
}

// One value converted for the review; `ok: false` when the value does not convert.
export function convertValue(value: unknown, how: Conversion): { ok: boolean; value: unknown } {
  if (value === null || value === undefined || value === '') return { ok: true, value: null }
  if (how === 'copy') return { ok: true, value }
  if (how === 'text') return { ok: true, value: String(value) }
  if (how === 'number') {
    if (typeof value === 'number') return { ok: true, value }
    return NUMBER.test(String(value).trim()) ? { ok: true, value: Number(String(value).trim()) } : { ok: false, value: null }
  }
  if (typeof value === 'boolean') return { ok: true, value }
  const word = String(value).trim().toLowerCase()
  return YES.includes(word) ? { ok: true, value: true } : NO.includes(word) ? { ok: true, value: false } : { ok: false, value: null }
}

// The same conversions in SQL. A value that does not convert becomes empty; the review
// refuses the migration before that can happen to a value it has seen.
function converted(from: Column, to: Shape, how: Conversion): string {
  const s = `t.${from.physical}`
  if (how === 'copy') return s
  if (how === 'text') return from.kind === 'money' ? `(${s}::double precision)::text` : `${s}::text`
  if (how === 'number') return from.kind === 'text' ? `case when btrim(${s}) ~ '^[+-]?[0-9]+([.][0-9]+)?$' then btrim(${s})::${sqlType(to)} end` : `${s}::${sqlType(to)}`
  if (from.kind === 'boolean') return s
  const list = (words: string[]) => words.map(w => `'${w}'`).join(', ')
  return `case when lower(btrim(${s})) in (${list(YES)}) then true when lower(btrim(${s})) in (${list(NO)}) then false end`
}

// Fills the destination columns from their sources in one statement. Each row it changes
// gets a new version and a log row, like any other edit.
export async function convert(change: SchemaChange, table: TableRow, steps: { from: Column; to: Shape & { physical: string }; how: Conversion }[]): Promise<{ id: string; version: number }[]> {
  if (!steps.length) return []
  const t = `${change.schema}.${table.physical}`
  const rows = await change.tx.unsafe(`update ${t} t set ${steps.map(s => `${s.to.physical} = ${converted(s.from, s.to, s.how)}`).join(', ')},
      _version = t._version + 1, _updated_at = now(), _updated_by = $1
    where ${steps.map(s => `t.${s.from.physical} is not null`).join(' or ')} returning t.id, t._version as version`, [change.actor.userId])
  await change.tx.unsafe(`update ${change.schema}._rev set rev = rev + 1 where table_id = $1`, [table.id])
  return rows.map(r => ({ id: String(r.id), version: Number(r.version) }))
}

// One log row per schema change (10.2). Inside a schema change the search path is not the
// workspace's, so the row is written to the workspace's log by name.
export async function logChange(change: SchemaChange, action: string, tableId: string, detail: Json, how: Json): Promise<void> {
  await change.tx.unsafe(`insert into ${change.schema}._audit(request_id, user_id, principal, action, table_id, detail, "authorization") values ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)`,
    [change.actor.requestId ?? null, change.actor.userId, change.actor.principal, action, tableId, JSON.stringify(detail), JSON.stringify(how)])
}
