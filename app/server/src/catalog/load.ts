// Loads the catalog of one workspace in one flight and keeps it by (workspace, schema
// version) within a byte budget (12.5: 24 MiB, least recently used).
import { ByteCache } from '../db/lru.js'
import type { Database } from '../db/database.js'
import type { AppEntry, Binding, Catalog, Column, Table } from './types.js'

const cache = new ByteCache<Catalog>(24 * 1024 * 1024)
const latest = new Map<string, number>()   // workspace -> the newest schema version seen

const CATALOG_SQL = `select json_build_object(
  'workspace', platform.request_workspace(),
  'tables', coalesce((select json_agg(t) from (select id, key, label, physical_name, origin_app_id, indexes, searchable, archived_at is not null as archived, version
     from platform.tables where workspace_id = (platform.visible_workspaces())[1] and deleted_at is null) t), '[]'::json),
  'columns', coalesce((select json_agg(c order by c.position, c.key) from (select id, table_id, key, label, physical_name, kind, multiple, required, unique_key, choices,
       target_table_id, derivation, settings, aliases, position, archived_at is not null as archived
     from platform.columns where workspace_id = (platform.visible_workspaces())[1] and deleted_at is null) c), '[]'::json),
  'apps', coalesce((select json_agg(a) from (select id, name, project_id, scope, archived_at is not null as archived
     from platform.apps where workspace_id = (platform.visible_workspaces())[1] and deleted_at is null) a), '[]'::json),
  'bindings', coalesce((select json_agg(b order by b.binding_order) from (select app_id, role, table_id, binding_order from platform.app_bindings where workspace_id = (platform.visible_workspaces())[1]) b), '[]'::json),
  'bindingColumns', coalesce((select json_agg(b order by b.field_order) from (select app_id, role, field, column_id, mode, field_order from platform.app_binding_columns where workspace_id = (platform.visible_workspaces())[1]) b), '[]'::json)
) as r`

type Loaded = {
  workspace: { schemaVersion: number }
  tables: { id: string; key: string; label: string; physical_name: string; origin_app_id: string | null; indexes: string[][]; searchable: string[]; archived: boolean; version: number }[]
  columns: (Omit<Column, 'tableId' | 'physical' | 'uniqueKey' | 'targetTableId'> & { table_id: string; physical_name: string; unique_key: boolean; target_table_id: string | null })[]
  apps: { id: string; name: string; project_id: string | null; scope: 'workspace' | 'project'; archived: boolean }[]
  bindings: { app_id: string; role: string; table_id: string }[]
  bindingColumns: { app_id: string; role: string; field: string; column_id: string; mode: 'read' | 'write' }[]
}

function build(workspaceId: string, loaded: Loaded): Catalog {
  const tables = new Map<string, Table>()
  for (const t of loaded.tables) {
    tables.set(t.id, { id: t.id, key: t.key, label: t.label, physical: t.physical_name, originAppId: t.origin_app_id, indexes:t.indexes??[], searchable: t.searchable ?? [],
      archived: t.archived, version: t.version, columns: [], byId: new Map(), byKey: new Map() })
  }
  for (const c of loaded.columns) {
    const table = tables.get(c.table_id)
    if (!table) continue
    const column: Column = { id: c.id, tableId: c.table_id, key: c.key, label: c.label, physical: c.physical_name, kind: c.kind, multiple: c.multiple,
      required: c.required, uniqueKey: c.unique_key, choices: c.choices, targetTableId: c.target_table_id, derivation: c.derivation, settings: c.settings,
      aliases:c.aliases??[], position: c.position, archived: c.archived }
    table.byId.set(column.id, column)
    if (!column.archived) { table.columns.push(column); table.byKey.set(column.key, column) }
  }
  const apps = new Map<string, AppEntry>()
  for (const a of loaded.apps) apps.set(a.id, { id: a.id, name: a.name, projectId: a.project_id, scope: a.scope, archived: a.archived, bindings: new Map() })
  for (const b of loaded.bindings) apps.get(b.app_id)?.bindings.set(b.role, { role: b.role, tableId: b.table_id, fields: new Map() } satisfies Binding)
  for (const b of loaded.bindingColumns) apps.get(b.app_id)?.bindings.get(b.role)?.fields.set(b.field, { columnId: b.column_id, mode: b.mode })
  const tablesByKey = new Map([...tables.values()].filter(t => !t.archived).map(t => [t.key, t]))
  return { workspaceId, schemaVersion: Number(loaded.workspace.schemaVersion), tables, tablesByKey, apps }
}

// The catalog a request should be compiled against: the newest version this process has
// seen. A request compiled against an older version than the database's is refused by
// begin_request (PV001) and the caller reloads with fresh = true.
export async function loadCatalog(db: Database, workspaceId: string, session: { userId: string; principal: string; shareId?:string; appId?:string|null }, fresh = false): Promise<Catalog> {
  const known = latest.get(workspaceId)
  if (!fresh && known !== undefined) {
    const hit = cache.get(`${workspaceId}:${known}`)
    if (hit) return hit
  }
  const { results } = await db.request({ workspace: workspaceId, user: session.userId, principal: session.principal, ...(session.shareId?{share:session.shareId,app:session.appId}:{}) }, [CATALOG_SQL])
  const text = JSON.stringify(results[0])
  const catalog = build(workspaceId, results[0] as Loaded)
  if (db.inApproval) return catalog // never publish uncommitted metadata
  cache.set(`${workspaceId}:${catalog.schemaVersion}`, catalog, text.length * 2)
  latest.set(workspaceId, catalog.schemaVersion)
  return catalog
}

export const catalogCacheBytes = (): number => cache.bytes
