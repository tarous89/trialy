// Who may read what of the workspace log (10.3, Appendix C §D.7, decision A7), worked out
// from the access snapshot and compiled into one predicate over `_audit e`.
//
// - An organization owner, signed in as a person, reads the whole log.
// - Everyone else reads: row changes in tables they can read today (and, when the change
//   was made through an app, only if they can open that app), and what happened to the
//   apps they own. An owner's assistant is in this group (10.3).
// - Access, project and other workspace-level events belong to the full view only.
import type { Catalog, Table } from '../catalog/types.js'
import type { AccessSnapshot } from '../access/snapshot.js'
import { uuidLiteral } from '../compiler/values.js'

export type LogScope = {
  full: boolean
  visible: string                              // predicate over `_audit e`; holds ids only
  readable: (tableId: string | null) => boolean
  fields: (tableId: string) => Map<string, string>   // physical column name -> today's label
}

export const FULL_SCOPE = 'Workspace audit metadata'
export const LIMITED_SCOPE = 'Permitted resource activity and your execution statuses'

export const ROW_EVENT = "e.action like 'row.%'"
export const uuidArray = (ids: Iterable<string>): string => {
  const list = [...ids].map(uuidLiteral)
  return list.length ? `array[${list.join(', ')}]` : "'{}'::uuid[]"
}

export function logScope(catalog: Catalog, access: AccessSnapshot): LogScope {
  const full = access.orgRole === 'owner' && access.principal === 'person'
  const readable = (tableId: string | null) => !!tableId && (full ? catalog.tables.has(tableId) : access.tables.has(tableId))
  // The full view names archived columns too; everyone else sees the fields of today.
  const fields = (tableId: string) => {
    const table: Table | undefined = catalog.tables.get(tableId)
    if (!table || !readable(tableId)) return new Map<string, string>()
    const live = table.columns.map(c => [c.physical, c.label] as const)
    const archived = full ? [...table.byId.values()].filter(c => c.archived).map(c => [c.physical, c.label] as const) : []
    return new Map([...live, ...archived])
  }
  if (full) return { full, visible: 'true', readable, fields }

  const tables = uuidArray(access.tables.keys())
  const open = uuidArray(access.apps.keys())
  // An assistant whose Apps level is blocked reaches no app, so it reads no app's log.
  const owned = uuidArray(access.assistant?.apps === 'blocked' ? [] : [...access.apps].filter(([, app]) => app.role === 'owner').map(([id]) => id))
  const rows = `(${ROW_EVENT} and e.table_id = any(${tables}) and (e.app_id is null or e.app_id = any(${open})))`
  const apps = `(not ${ROW_EVENT} and e.app_id = any(${owned}))`
  return { full, visible: `(${rows} or ${apps})`, readable, fields }
}
