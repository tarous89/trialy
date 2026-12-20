// Creating workspace tables and columns (6.3, 6.4). The schema planner and the
// installer share these physical operations under the exclusive workspace lock.
// Every identifier here is generated (hex) or comes from the catalog; values travel as
// parameters.
import crypto from 'node:crypto'
import { invalid } from '../db/errors.js'
import type { SchemaChange } from './change.js'
import { sqlType, uniqueTerm, type Derivation, type FieldKind } from './types.js'

export type NewColumn = {
  key: string; label: string; kind: FieldKind
  multiple?: boolean; required?: boolean; uniqueKey?: boolean
  choices?: string[]; targetTableId?: string
  derivation?: Derivation; settings?: Record<string, unknown>
}
export type NewTable = { key: string; label: string; originAppId?: string | null; columns: NewColumn[] }

const KEY = /^[a-z][a-z0-9_]{0,63}$/
const MAX_COLUMNS = 100
const MAX_SEARCHABLE = 12
const hex = (bytes: number) => crypto.randomBytes(bytes).toString('hex')

type Stored = { id: string; physical: string; column: NewColumn }

function checkColumn(column: NewColumn): void {
  if (!KEY.test(column.key)) invalid(`"${column.key}" is not a valid field key`)
  if (column.kind === 'relationship' && !column.targetTableId) invalid(`Field "${column.key}" needs a table to link to`)
  if (column.uniqueKey && (column.multiple || column.derivation || !['text', 'number', 'money', 'date', 'select'].includes(column.kind))) {
    invalid(`Field "${column.key}" cannot be a unique key`)
  }
  if (column.derivation && column.kind === 'relationship') invalid(`Field "${column.key}" cannot be both a link and a calculation`)
}

const FORMULA = { sum: (a: string[]) => a.join(' + '), product: (a: string[]) => a.join(' * '),
  difference: (a: string[]) => a.join(' - '), ratio: (a: string[]) => `${a[0]} / nullif(${a[1]}, 0)` }

// The column definition inside create table or alter table add column; '' for a column
// that has no storage of its own (a multiple link, a lookup, an inlined calculation).
export function definition(change: SchemaChange, physicalOf: (columnId: string) => string, targetPhysical: (tableId: string) => string, c: Stored): string {
  const { column, physical } = c
  const d = column.derivation
  if (d?.kind === 'lookup' || (d?.kind === 'computed' && (d.sql === null || d.inline))) return ''
  if (d?.kind === 'formula') return `${physical} double precision generated always as (${FORMULA[d.op](d.columns.map(physicalOf))}) stored`
  if (d?.kind === 'computed') return `${physical} ${sqlType(column)} generated always as (${d.sql!.replace(/@(\d+)@/g, (_, n) => physicalOf(d.inputs[Number(n)]))}) stored`
  if (column.kind === 'relationship') {
    if (column.multiple) return ''
    return `${physical} uuid references ${change.schema}.${targetPhysical(column.targetTableId!)} on delete set null`
  }
  return `${physical} ${sqlType(column)}`
}

type Sibling = { physical: string; kind: FieldKind } | undefined
async function secondary(change: SchemaChange, table: { id: string; physical: string }, targetPhysical: (tableId: string) => string, c: Stored, sibling: (key: string) => Sibling): Promise<void> {
  const { tx, schema, role } = change
  const { column, physical } = c
  const t = `${schema}.${table.physical}`
  if (column.kind === 'relationship' && column.multiple) {
    const link = `${schema}.l_${physical.slice(2)}`
    await tx.unsafe(`
      create table ${link}(
        source_id uuid not null references ${t} on delete cascade,
        target_id uuid not null references ${schema}.${targetPhysical(column.targetTableId!)} on delete cascade,
        position integer not null default 0,
        primary key (source_id, target_id));
      create index on ${link}(target_id);
      grant delete on ${link} to ${role};
      create trigger audit_insert after insert on ${link} referencing new table as new_rows for each statement execute function platform.audit_links('${table.id}', '${physical}');
      create trigger audit_delete after delete on ${link} referencing old table as old_rows for each statement execute function platform.audit_links('${table.id}', '${physical}');`)
  } else if (column.kind === 'relationship') {
    await tx.unsafe(`create index on ${t}(${physical})`)
  } else if (column.multiple && !column.derivation) {
    await tx.unsafe(`create index on ${t} using gin (${physical})`)
  }
  if (column.uniqueKey) {
    const others = ((column.settings?.uniqueWith as string[] | undefined) ?? []).filter(k => k !== column.key).map(sibling).filter((s): s is NonNullable<Sibling> => !!s)
    const terms = [{ physical, kind: column.kind }, ...others].map(part => uniqueTerm(part))
    await tx.unsafe(`create unique index on ${t}(${terms.map(term => `(${term})`).join(', ')}) where _archived_at is null`)
  }
}

const searchExpression = (physicals: string[]) =>
  physicals.length ? `lower(${physicals.map(p => `coalesce(${p}, '')`).join(" || ' ' || ")})` : `''::text`

export async function rebuildSearch(change: SchemaChange, tablePhysical: string, physicals: string[], exists: boolean): Promise<void> {
  const t = `${change.schema}.${tablePhysical}`
  if (exists) await change.tx.unsafe(`alter table ${t} drop column _search`)
  await change.tx.unsafe(`alter table ${t} add column _search text generated always as (${searchExpression(physicals)}) stored;
    create index on ${t} using gin (_search gin_trgm_ops)`)
}

const searchableByDefault = (c: NewColumn) => (c.kind === 'text' || c.kind === 'select') && !c.multiple && !c.derivation

async function insertColumns(change: SchemaChange, tableId: string, stored: Stored[], firstPosition: number): Promise<void> {
  for (const [n, { id, physical, column }] of stored.entries()) {
    await change.tx.unsafe(`insert into platform.columns(id, workspace_id, table_id, key, label, physical_name, kind, multiple, required, unique_key, choices, target_table_id, derivation, settings, position)
      values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, $12, $13::jsonb, $14::jsonb, $15)`,
      [id, change.workspaceId, tableId, column.key, column.label, physical, column.kind, column.multiple ?? false, column.required ?? false, column.uniqueKey ?? false,
        column.choices ? JSON.stringify(column.choices) : null, column.targetTableId ?? null, column.derivation ? JSON.stringify(column.derivation) : null,
        column.settings ? JSON.stringify(column.settings) : null, firstPosition + n])
  }
}

async function targets(change: SchemaChange, own?: { id: string; physical: string }): Promise<(tableId: string) => string> {
  const rows = await change.tx.unsafe('select id, physical_name from platform.tables where workspace_id = $1', [change.workspaceId])
  const map = new Map(rows.map(r => [String(r.id), String(r.physical_name)]))
  if (own) map.set(own.id, own.physical)
  return tableId => map.get(tableId) ?? invalid('The linked table does not exist')
}

export async function createTable(change: SchemaChange, input: NewTable): Promise<{ id: string; columnIds: Record<string, string> }> {
  if (!KEY.test(input.key)) invalid(`"${input.key}" is not a valid table key`)
  if (input.columns.length > MAX_COLUMNS) invalid(`A table has at most ${MAX_COLUMNS} fields`)
  if (new Set(input.columns.map(c => c.key)).size !== input.columns.length) invalid('Duplicate field keys')
  input.columns.forEach(checkColumn)
  const { tx, schema } = change
  const table = { id: crypto.randomUUID(), physical: `t_${hex(8)}` }
  const stored: Stored[] = input.columns.map(column => ({ id: crypto.randomUUID(), physical: `c_${hex(6)}`, column }))
  const physicalOf = (columnId: string) => stored.find(s => s.id === columnId)?.physical ?? invalid('A formula refers to an unknown field')
  const targetPhysical = await targets(change, table)
  const searchable = stored.filter(s => searchableByDefault(s.column)).slice(0, MAX_SEARCHABLE)
  await tx.unsafe('insert into platform.tables(id, workspace_id, key, label, physical_name, origin_app_id, searchable) values ($1, $2, $3, $4, $5, $6, $7::uuid[])',
    [table.id, change.workspaceId, input.key, input.label, table.physical, input.originAppId ?? null, `{${searchable.map(s => s.id).join(',')}}`])
  await insertColumns(change, table.id, stored, 0)
  const t = `${schema}.${table.physical}`
  const definitions = stored.map(s => definition(change, physicalOf, targetPhysical, s)).filter(Boolean)
  await tx.unsafe(`
    create table ${t}(
      id uuid primary key default gen_random_uuid(),
      _version integer not null default 1,
      _created_at timestamptz not null default now(),
      _updated_at timestamptz not null default now(),
      _created_by text, _updated_by text, _archived_at timestamptz${definitions.map(d => ',\n      ' + d).join('')});
    create index on ${t}(_updated_at desc, id) where _archived_at is null;
    create trigger audit_insert after insert on ${t} referencing new table as new_rows for each statement execute function platform.audit_rows('${table.id}');
    create trigger audit_update after update on ${t} referencing old table as old_rows new table as new_rows for each statement execute function platform.audit_rows('${table.id}');
    create trigger audit_delete after delete on ${t} referencing old table as old_rows for each statement execute function platform.audit_rows('${table.id}');
    insert into ${schema}._rev(table_id) values ('${table.id}');`)
  await rebuildSearch(change, table.physical, searchable.map(s => s.physical), false)
  const sibling = (key: string): Sibling => { const s = stored.find(x => x.column.key === key); return s && { physical: s.physical, kind: s.column.kind } }
  for (const s of stored) await secondary(change, table, targetPhysical, s, sibling)
  return { id: table.id, columnIds: Object.fromEntries(stored.map(s => [s.column.key, s.id])) }
}

export async function addColumns(change: SchemaChange, tableId: string, columns: NewColumn[]): Promise<Record<string, string>> {
  columns.forEach(checkColumn)
  const { tx, schema } = change
  const [row] = await tx.unsafe('select physical_name, searchable from platform.tables where id = $1 and workspace_id = $2 and archived_at is null', [tableId, change.workspaceId])
  if (!row) invalid('The table does not exist')
  const table = { id: tableId, physical: String(row.physical_name) }
  const existing = await tx.unsafe('select id, key, kind, physical_name, position from platform.columns where table_id = $1', [tableId])
  if (existing.length + columns.length > MAX_COLUMNS) invalid(`A table has at most ${MAX_COLUMNS} fields`)
  if (columns.some(c => existing.some(e => e.key === c.key))) invalid('A field with this key already exists')
  const stored: Stored[] = columns.map(column => ({ id: crypto.randomUUID(), physical: `c_${hex(6)}`, column }))
  const physicalOf = (columnId: string) => stored.find(s => s.id === columnId)?.physical
    ?? (existing.find(e => e.id === columnId)?.physical_name as string | undefined) ?? invalid('A formula refers to an unknown field')
  const targetPhysical = await targets(change)
  await insertColumns(change, tableId, stored, existing.reduce((max, e) => Math.max(max, Number(e.position) + 1), 0))
  const sibling = (key: string): Sibling => {
    const s = stored.find(x => x.column.key === key)
    if (s) return { physical: s.physical, kind: s.column.kind }
    const e = existing.find(x => x.key === key)
    return e && { physical: String(e.physical_name), kind: e.kind as FieldKind }
  }
  for (const s of stored) {
    const d = definition(change, physicalOf, targetPhysical, s)
    if (d) await tx.unsafe(`alter table ${schema}.${table.physical} add column ${d}`)
    await secondary(change, table, targetPhysical, s, sibling)
  }
  // New text and choice fields join the search column while there is room (6.4).
  const current = (row.searchable as string[]) ?? []
  const added = stored.filter(s => searchableByDefault(s.column)).slice(0, Math.max(0, MAX_SEARCHABLE - current.length))
  if (added.length) {
    const ids = [...current, ...added.map(s => s.id)]
    await tx.unsafe('update platform.tables set searchable = $1::uuid[] where id = $2', [`{${ids.join(',')}}`, tableId])
    await rebuildSearch(change, table.physical, ids.map(physicalOf), true)
  }
  await tx.unsafe('update platform.tables set version = version + 1 where id = $1', [tableId])
  return Object.fromEntries(stored.map(s => [s.column.key, s.id]))
}

const MAX_INDEXES = 8

// A B-tree index over stored columns of the live rows (6.4): only by an explicit step, at
// most eight per table. Recorded in the table's settings so the schema tools can list it.
export async function addIndex(change: SchemaChange, tableId: string, keys: string[]): Promise<void> {
  const { tx, schema } = change
  if (!keys.length || keys.length > 4 || new Set(keys).size !== keys.length) invalid('An index has one to four different fields')
  const [row] = await tx.unsafe('select physical_name, indexes from platform.tables where id = $1 and workspace_id = $2 and archived_at is null', [tableId, change.workspaceId])
  if (!row) invalid('The table does not exist')
  const existing = (row.indexes as string[][] | null) ?? []
  if (existing.some(index => index.join() === keys.join())) return
  if (existing.length >= MAX_INDEXES) invalid(`A table has at most ${MAX_INDEXES} indexes`)
  const columns = await tx.unsafe('select key, kind, multiple, physical_name, derivation from platform.columns where table_id = $1 and archived_at is null', [tableId])
  const physicals = keys.map(key => {
    const c = columns.find(x => x.key === key)
    const d = c?.derivation as Derivation | null
    if (!c || c.multiple || d?.kind === 'lookup' || (d?.kind === 'computed' && (d.sql === null || d.inline))) return invalid(`Field "${key}" cannot be indexed`)
    return String(c.physical_name)
  })
  await tx.unsafe(`create index on ${schema}.${row.physical_name}(${physicals.join(', ')}, id) where _archived_at is null`)
  await tx.unsafe('update platform.tables set indexes = $1::jsonb, version = version + 1 where id = $2', [JSON.stringify([...existing, keys]), tableId])
}
