// The catalog snapshot: the description of a workspace's tables, columns and app bindings
// that the compiler works from (8.1). Loaded in one flight, cached by schema version.

export type FieldKind = 'text' | 'number' | 'money' | 'date' | 'boolean' | 'select' | 'relationship' | 'person' | 'document' | 'table' | 'field'

export type Derivation =
  | { kind: 'formula'; op: 'sum' | 'product' | 'difference' | 'ratio'; columns: string[] }             // column ids of the same row
  | { kind: 'lookup'; via: string; column: string | null; op: 'value' | 'first' | 'sum' | 'count' | 'min' | 'max' | 'join' }
  | { kind: 'computed'; inputs: string[]; sql: string | null; body: string }                             // translated in phase 7

export type Column = {
  id: string
  tableId: string
  key: string
  label: string
  physical: string
  kind: FieldKind
  multiple: boolean
  required: boolean
  uniqueKey: boolean
  choices: string[] | null
  targetTableId: string | null
  derivation: Derivation | null
  settings: Record<string, unknown> | null
  position: number
  archived: boolean
}

export type Table = {
  id: string
  key: string
  label: string
  physical: string
  originAppId: string | null
  searchable: string[]
  archived: boolean
  version: number
  columns: Column[]                    // live columns, in position order
  byId: Map<string, Column>            // every column, archived ones included (history)
  byKey: Map<string, Column>           // live columns
}

export type Binding = { role: string; tableId: string; fields: Map<string, { columnId: string; mode: 'read' | 'write' }> }
export type AppEntry = { id: string; name: string; projectId: string | null; scope: 'workspace' | 'project'; archived: boolean; bindings: Map<string, Binding> }

export type Catalog = {
  workspaceId: string
  schemaVersion: number
  tables: Map<string, Table>
  tablesByKey: Map<string, Table>
  apps: Map<string, AppEntry>
}

// A multiple relationship lives in a link table named after its column (6.3).
export const linkTable = (column: Column): string => 'l_' + column.physical.slice(2)

export const isStored = (column: Column): boolean =>
  !column.derivation || column.derivation.kind === 'formula' || (column.derivation.kind === 'computed' && column.derivation.sql !== null && column.derivation.inputs.length === 0)

// The PostgreSQL type of a column's value (6.3). A field that holds a list (the interface
// allows one for text, numbers, choices, people and documents) is an array of that type; a
// list of links is a link table and has no column.
export function sqlType(column: { kind: FieldKind; multiple?: boolean }): string {
  const base = column.kind === 'number' ? 'double precision' : column.kind === 'money' ? 'numeric(20,4)' : column.kind === 'date' ? 'date'
    : column.kind === 'boolean' ? 'boolean' : column.kind === 'relationship' || column.kind === 'document' ? 'uuid' : 'text'
  return column.multiple && column.kind !== 'relationship' ? base + '[]' : base
}

// A list of links has no column of its own; a lookup and an inlined calculation have none either.
export const hasColumn = (column: Column): boolean => isStored(column) && !(column.kind === 'relationship' && column.multiple)
export const isLinkList = (column: Column): boolean => column.kind === 'relationship' && column.multiple && !column.derivation

// How a value takes part in a unique key (8.2 step 6): text is compared trimmed and without
// case, as the interface has always done; an empty value is never a duplicate.
export const uniqueTerm = (column: Pick<Column, 'kind' | 'physical'>, alias = ''): string =>
  column.kind === 'text' || column.kind === 'select' ? `lower(btrim(${alias}${column.physical}))` : `${alias}${column.physical}`

// The fields of a unique key: the field itself and those it declares in settings.uniqueWith.
export function uniqueColumns(table: Pick<Table, 'byKey'>, column: Column): Column[] {
  const others = Array.isArray(column.settings?.uniqueWith) ? (column.settings!.uniqueWith as string[]) : []
  return [column, ...others.filter(k => k !== column.key).map(k => table.byKey.get(k)).filter((c): c is Column => !!c && hasColumn(c))]
}
