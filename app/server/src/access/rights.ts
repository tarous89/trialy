// What a caller may do with one table, worked out in process from the access snapshot and
// the catalog (9.1 rule 4, 8.2 "Access through other tables"). The compiler receives the
// result and nothing else about access.
import { notFound } from '../db/errors.js'
import { hasColumn, isLinkList, type Catalog, type Column, type Table } from '../catalog/types.js'
import type { AccessSnapshot, Level } from './snapshot.js'

export type FieldAccess = { key: string; column: Column; writable: boolean }
export type TableView = {
  table: Table
  fields: FieldAccess[]
  byKey: Map<string, FieldAccess>
  canWrite: boolean
  projectId: string | null          // set when the caller is an app with project scope
  readable: (tableId: string) => boolean
}
export type TableRef = string | { app: string; role: string }

const ROLE_LEVEL = { owner: 'edit', editor: 'edit', viewer: 'view' } as const
const lowerLevel = (a: Level, b: Level): Level => (a === 'view' || b === 'view' ? 'view' : 'edit')

// A column the caller cannot read through its source: a lookup whose source table is closed.
function sourceReadable(catalog: Catalog, table: Table, column: Column, readable: (tableId: string) => boolean): boolean {
  if (column.derivation?.kind === 'computed') return column.derivation.inputs.every(id=>{
    const input=table.byId.get(id)
    return input && !input.archived && sourceReadable(catalog,table,input,readable)
  })
  if (column.derivation?.kind !== 'lookup') return true
  const via = table.byId.get(column.derivation.via)
  return !!via?.targetTableId && readable(via.targetTableId) && !!catalog.tables.get(via.targetTableId)
}

const enterable = (column: Column) => !column.derivation && (hasColumn(column) || isLinkList(column))

export function resolveTable(catalog: Catalog, snapshot: AccessSnapshot, ref: TableRef): TableView {
  const readable = (tableId: string) => snapshot.tables.has(tableId)
  if (typeof ref === 'string') {
    const table = catalog.tables.get(ref) ?? catalog.tablesByKey.get(ref)
    const level = table && !table.archived ? snapshot.tables.get(table.id) : undefined
    if (!table || !level) return notFound('Table not found')
    const fields = table.columns.filter(c => sourceReadable(catalog, table, c, readable))
      .map(column => ({ key: column.key, column, writable: level === 'edit' && enterable(column) }))
    return { table, fields, byKey: new Map(fields.map(f => [f.key, f])), canWrite: level === 'edit' && !snapshot.archived, projectId: null, readable }
  }
  // Through an app: the lower of the table right and the app role, limited to the columns
  // and modes of the app's binding. Field keys are the binding's keys.
  const app = catalog.apps.get(ref.app)
  const role = snapshot.apps.get(ref.app)?.role
  const binding = app?.bindings.get(ref.role)
  const table = binding && catalog.tables.get(binding.tableId)
  const direct = table && !table.archived ? snapshot.tables.get(table.id) : undefined
  if (!app || app.archived || !role || !binding || !table || !direct) return notFound('Table not found')
  const level = lowerLevel(direct, ROLE_LEVEL[role])
  const bound: FieldAccess[] = binding.fields.size
    ? [...binding.fields].flatMap(([key, f]) => {
        const column = table.byId.get(f.columnId)
        return column && !column.archived ? [{ key, column, writable: level === 'edit' && f.mode === 'write' && enterable(column) }] : []
      })
    : table.columns.map(column => ({ key: column.key, column, writable: level === 'edit' && enterable(column) }))
  const fields = bound.filter(f => sourceReadable(catalog, table, f.column, readable))
  return { table, fields, byKey: new Map(fields.map(f => [f.key, f])), canWrite: level === 'edit' && !snapshot.archived,
    projectId: app.scope === 'project' ? app.projectId : null, readable }
}
