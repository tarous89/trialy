// Saved views: a named way of looking at one table (columns, filters, a sort, the date
// field of a calendar). The configuration holds field keys. A view is listed only for a
// reader who can see its table and every field it names: a hidden filter or sort must
// not shape what somebody sees.
import type { Database } from '../db/database.js'
import { fail, forbidden, invalid, notFound } from '../db/errors.js'
import { resolveTable, type TableView } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import type { Filter } from '../compiler/filter.js'
import type { Query } from '../compiler/query.js'
import type { Context } from '../router/types.js'
import type { PreviewKind } from '../previews/core.js'
import { approvedBy, NOTHING, W } from './common.js'
import { viewOf } from './tables.js'
import { runInWorkspace } from '../records/context.js'
import { isObject, oneOf, Problems, text, uuid, version, type Json } from './input.js'

const KINDS = ['table', 'list', 'form', 'comparison', 'dashboard', 'timeline', 'calendar'] as const
const CONFIG_KEYS = ['endDateField', 'renderers', 'columns', 'dateField', 'groupBy', 'metric', 'sort', 'filters']

export type ViewConfig = {
  endDateField?: string; renderers?: Record<string, unknown>; columns?: string[]; dateField?: string; groupBy?: string; metric?: string
  sort?: { field: string; direction: 'asc' | 'desc' }
  filters: { field: string; operator: 'equals' | 'contains' | 'empty'; value?: string | number | boolean | null }[]
}

export const viewFields = (config: ViewConfig): string[] =>
  [...(config.columns ?? []), config.dateField, config.endDateField, ...Object.keys(config.renderers ?? {}), config.groupBy, config.metric, config.sort?.field, ...(config.filters ?? []).map(f => f.field)]
    .filter((key): key is string => !!key)

const ROW = "json_build_object('id', v.id, 'workspace_id', v.workspace_id, 'name', v.name, 'kind', v.kind, 'type_id', v.table_id, 'config', v.config, 'version', v.version)"
type Row = { id: string; workspace_id: string; name: string; kind: string; type_id: string; config: ViewConfig; version: number }

// GET W/views
export async function listViews(db: Database, session: Session, workspaceId: string): Promise<Row[]> {
  return runInWorkspace(db, session, workspaceId, {}, open => ({
    args: {},
    statements: [`select coalesce(json_agg(${ROW} order by v.name, v.id), '[]'::json) as r from platform.views v where v.workspace_id = ${W}`],
    read: results => (results[0] as Row[]).filter(row => {
      const table = open.catalog.tables.get(row.type_id)
      const view = table && viewOf(open, table)
      return !!view && viewFields(row.config).every(key => view.byKey.has(key))
    }),
  }))
}

// The configuration of one view of one table, for a read through it. Not available when
// the reader cannot see a field it names.
export async function loadView(db: Database, session: Session, workspaceId: string, tableId: string, viewId: string): Promise<ViewConfig> {
  return runInWorkspace(db, session, workspaceId, {}, open => {
    const view = resolveTable(open.catalog, open.access, tableId)
    return {
      args: { view: viewId, table: view.table.id },
      statements: [`select (select ${ROW} from platform.views v where v.workspace_id = ${W} and v.id = (platform.args()->>'view')::uuid and v.table_id = (platform.args()->>'table')::uuid) as r`],
      read: results => {
        const row = results[0] as Row | null
        if (!row || viewFields(row.config).some(key => !view.byKey.has(key))) return notFound('View not available')
        return row.config
      },
    }
  })
}

// A view's filters and sort as the structured query of the engine (8.1).
export function viewQuery(config: ViewConfig): Pick<Query, 'filter' | 'sort'> {
  const filter: Filter[] = (config.filters ?? []).map(f => f.operator === 'empty' ? { field: f.field, op: 'empty' } : { field: f.field, op: f.operator, value: f.operator === 'contains' ? String(f.value ?? '') : f.value })
  return { filter, sort: config.sort ? [config.sort] : undefined }
}

// ----- changes ----------------------------------------------------------------------------

function parseConfig(input: unknown): ViewConfig {
  if (!isObject(input)) return invalid('config: Invalid input: expected object')
  const unknown = Object.keys(input).find(key => !CONFIG_KEYS.includes(key))
  if (unknown) invalid(`config: Unrecognized key: "${unknown}"`)
  const key = (name: string) => { if (input[name] !== undefined && typeof input[name] !== 'string') invalid(`config.${name}: Invalid input: expected string`) }
  for (const name of ['endDateField', 'dateField', 'groupBy', 'metric']) key(name)
  if (input.columns !== undefined && (!Array.isArray(input.columns) || input.columns.length < 1 || input.columns.length > 100 || input.columns.some(c => typeof c !== 'string'))) invalid('config.columns: expected 1 to 100 field keys')
  if (input.renderers !== undefined && (!isObject(input.renderers) || JSON.stringify(input.renderers).length > 200_000)) invalid('config.renderers: Invalid input')
  if (input.sort !== undefined) {
    const sort = input.sort as Json
    if (!isObject(sort) || typeof sort.field !== 'string' || (sort.direction !== 'asc' && sort.direction !== 'desc')) invalid('config.sort: Invalid input')
  }
  const filters = input.filters ?? []
  if (!Array.isArray(filters) || filters.length > 10) invalid('config.filters: Too big: expected array to have <=10 items')
  for (const [n, f] of (filters as unknown[]).entries()) {
    const ok = isObject(f) && typeof f.field === 'string' && ['equals', 'contains', 'empty'].includes(f.operator as string)
      && (f.value === undefined || f.value === null || typeof f.value === 'boolean' || (typeof f.value === 'number' && Number.isFinite(f.value)) || (typeof f.value === 'string' && f.value.length <= 500))
    if (!ok) invalid(`config.filters.${n}: Invalid input`)
  }
  return { ...input, filters } as ViewConfig
}

// The fields a view names must exist for the person who saves it, and fit their use.
function checkView(view: TableView, kind: string, config: ViewConfig): void {
  if (viewFields(config).some(key => !view.byKey.has(key))) fail(400, 'invalid_field', 'View contains unavailable fields')
  const kindOf = (key?: string) => (key ? view.byKey.get(key)!.column.kind : undefined)
  if (config.metric && !['number', 'money'].includes(kindOf(config.metric)!)) fail(400, 'invalid_field', 'Choose a numeric field to total')
  for (const key of [config.dateField, config.endDateField]) if (key && kindOf(key) !== 'date') fail(400, 'invalid_date_field', 'Choose an accessible date field')
  if ((kind === 'calendar' || kind === 'timeline') && !config.dateField) fail(400, 'date_required', 'Choose the date field this view is laid out by')
}

function parse(operation: Json, update: boolean): Json {
  const problems = new Problems()
  const name = text(problems, typeof operation.name === 'string' ? operation.name.trim() : operation.name, 'name', 1, 100)
  const viewKind = oneOf(problems, operation.viewKind, 'viewKind', KINDS)
  const expectedVersion = update ? version(problems, operation.expectedVersion) : 0
  problems.throwIfAny()
  const ids = update ? { viewId: uuid(operation.viewId, 'viewId'), expectedVersion } : {}
  return { kind: operation.kind, ...ids, name, typeId: uuid(operation.typeId, 'typeId'), viewKind, config: parseConfig(operation.config) }
}

// Views are shared by everybody who can see the table, so saving one needs the right to
// edit that table.
function writableTable(open: Parameters<typeof viewOf>[0], operation: Json): TableView {
  const view = resolveTable(open.catalog, open.access, String(operation.typeId))
  if (!view.canWrite) forbidden('You can view this table but not change its views')
  checkView(view, String(operation.viewKind), operation.config as ViewConfig)
  return view
}

const SAVED = "json_build_object('id', v.id, 'version', v.version, 'log', platform.log(platform.args()->>'action', jsonb_build_object('view', v.id, 'name', v.name), about_table => v.table_id, how => platform.args()->'how'))"
const saved = (results: unknown[]): Json => { const { id, version: v } = results[0] as { id: string; version: number }; return { objects: [{ id, kind: 'view', version: v }] } }

export const viewPreviews: Record<string, Omit<PreviewKind, 'family'>> = {
  create_view: {
    prepare: async (context, operation) => {
      const prepared = parse(operation, false)
      await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => { writableTable(open, prepared); return { args: {}, statements: [NOTHING], read: () => null } })
      return { operation: prepared }
    },
    apply: (context: Context, operation, preview) => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
      writableTable(open, operation)
      return {
        args: { view: { table: operation.typeId, name: operation.name, kind: operation.viewKind, config: operation.config }, action: 'view.create', how: approvedBy(context, preview.id) },
        statements: [`with v as (insert into platform.views(workspace_id, table_id, name, kind, config, created_by)
            select ${W}, (a->>'table')::uuid, a->>'name', a->>'kind', a->'config', platform.args()->>'user' from (select platform.args()->'view' as a) x returning *)
          select ${SAVED} as r from v`],
        read: saved,
      }
    }),
  },

  update_view: {
    prepare: async (context, operation) => {
      const prepared = parse(operation, true)
      await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
        writableTable(open, prepared)
        return {
          args: { view: prepared.viewId, expected: prepared.expectedVersion },
          // refuses a view that is gone or has changed before the person reviews anything
          statements: [`select to_json(platform.require_version((select v.version from platform.views v where v.workspace_id = ${W} and v.id = (platform.args()->>'view')::uuid), (platform.args()->>'expected')::int)) as r`],
          read: () => null,
        }
      })
      return { operation: prepared }
    },
    apply: (context: Context, operation, preview) => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
      writableTable(open, operation)
      return {
        args: { view: { id: operation.viewId, expected: operation.expectedVersion, table: operation.typeId, name: operation.name, kind: operation.viewKind, config: operation.config }, action: 'view.update', how: approvedBy(context, preview.id) },
        statements: [`with arg as (select platform.args()->'view' as a),
          was as (select platform.require_version((select v.version from platform.views v, arg where v.workspace_id = ${W} and v.id = (a->>'id')::uuid), (select (a->>'expected')::int from arg)) as ok),
          v as (update platform.views v set table_id = (a->>'table')::uuid, name = a->>'name', kind = a->>'kind', config = a->'config', version = v.version + 1
            from arg, was where was.ok and v.workspace_id = ${W} and v.id = (a->>'id')::uuid returning v.*)
          select ${SAVED} as r from v`],
        read: saved,
      }
    }),
  },
}
