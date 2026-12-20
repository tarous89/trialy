// The record reads of the Database screens: a page of one table, the older record list
// with its saved views and date windows, totals, and the options of a reference field.
// Each translates the interface's request into the structured query of the engine
// (compiler/query.ts) and its answer back; none builds a query of its own. A read is one
// flight; reading through a saved view takes a second one for the view's configuration.
import type { Database } from '../db/database.js'
import { fail, notFound } from '../db/errors.js'
import { resolveTable, type TableView } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import { compileAggregate, type Groups } from '../compiler/aggregate.js'
import type { Filter } from '../compiler/filter.js'
import { compileQuery, type Page, type Query } from '../compiler/query.js'
import { filled, NOTHING } from './common.js'
import { integer, oneOf, Problems, text, uuid, type Json } from './input.js'
import { META_SQL, schemaEntry, type Meta } from './tables.js'
import { runInWorkspace } from '../records/context.js'
import { loadView, viewQuery, type ViewConfig } from './views.js'

// ----- read_database_table ----------------------------------------------------------------

export async function tablePage(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const problems = new Problems()
  const offset = integer(problems, input.offset, 'offset', 0, 1_000_000, 0)
  const limit = integer(problems, input.limit, 'limit', 1, 100, 25)
  const search = text(problems, input.query, 'query', 0, 500, '')
  const sortField = input.sortField === undefined || input.sortField === null ? null : text(problems, input.sortField, 'sortField', 1, 64)
  problems.throwIfAny()
  const tableId = uuid(input.typeId, 'typeId')
  const projectId = input.projectId === undefined || input.projectId === null ? null : uuid(input.projectId, 'projectId')
  return runInWorkspace<Json>(db, session, workspaceId, {}, open => {
    const table = open.catalog.tables.get(tableId)
    if (!table || table.archived) return notFound('Table unavailable')
    // A table the person cannot read is still shown by its fields, without entries or counts.
    if (!open.access.tables.has(table.id)) {
      return { args: {}, statements: [META_SQL], read: results => ({ table: schemaEntry(open, table, results[0] as Meta), canEdit: false, rows: [], total: null, nextOffset: null, schemaOnly: true }) }
    }
    const direct = resolveTable(open.catalog, open.access, table.id)
    // Within a project the page holds the project's rows only (9.1 rule 7).
    const view: TableView = projectId ? { ...direct, projectId } : direct
    if (sortField && !view.byKey.has(sortField)) fail(403, 'sort_scope', 'Sort field is unavailable')
    const compiled = compileQuery(open.catalog, view, {
      search, limit, offset, count: true, sort: sortField ? [{ field: sortField, direction: input.descending === true ? 'desc' : 'asc' }] : undefined,
    }, ['q'])
    return {
      args: { q: compiled.args }, statements: [...compiled.statements, META_SQL],
      read: results => {
        const page = compiled.read(results.slice(0, compiled.statements.length))
        const total = page.total ?? 0
        return {
          table: schemaEntry(open, table, results[compiled.statements.length] as Meta, true), canDelete: view.canWrite, canEdit: view.canWrite,
          rows: page.rows.map(row => ({ id: row.id, version: row.version, data: filled(row.data) })), total,
          nextOffset: offset + page.rows.length < total ? offset + limit : null, schemaOnly: false,
        }
      },
    }
  })
}

// ----- GET W/types/:typeId/records and W/types/:typeId/aggregate ---------------------------

type RecordQuery = { tableId: string; state: 'active' | 'archived' | 'all'; q: string; viewId: string | null; limit: number; offset: number; dateField: string | null; dueBefore: string | null; month: string | null }

function parseRecordQuery(input: Json): RecordQuery {
  const problems = new Problems()
  const state = oneOf(problems, input.state, 'state', ['active', 'archived', 'all'] as const, 'active')
  const q = text(problems, input.q, 'q', 0, 500, '')
  const limit = integer(problems, input.limit, 'limit', 1, 100, 25)
  const offset = integer(problems, input.offset, 'offset', 0, 1_000_000, 0)
  const dateField = input.dateField === undefined ? null : text(problems, input.dateField, 'dateField', 0, 64)
  const matching = (name: string, pattern: RegExp): string | null => {
    const value = input[name]
    if (value === undefined) return null
    if (typeof value !== 'string' || !pattern.test(value)) { problems.add(name, `Invalid string: must match pattern ${pattern}`); return null }
    return value
  }
  const dueBefore = matching('dueBefore', /^\d{4}-\d{2}-\d{2}$/)
  const month = matching('month', /^\d{4}-(0[1-9]|1[0-2])$/)
  problems.throwIfAny()
  return { tableId: uuid(input.typeId, 'typeId'), state, q, viewId: input.viewId === undefined ? null : uuid(input.viewId, 'viewId'), limit, offset, dateField, dueBefore, month }
}

const lastDayOf = (month: string): string => {
  const [year, m] = month.split('-').map(Number)
  return `${month}-${String(new Date(Date.UTC(year, m, 0)).getUTCDate()).padStart(2, '0')}`
}

// The rows a record query selects: the state, the search term, the saved view's filters
// and a window on a date field.
function selection(view: TableView, query: RecordQuery, config: ViewConfig | null): Pick<Query, 'filter' | 'sort' | 'search' | 'archived'> {
  const fromView = config ? viewQuery(config) : { filter: [], sort: undefined }
  const filter: Filter[] = [...(fromView.filter ?? [])]
  if (query.dueBefore || query.month) {
    const field = query.dateField || config?.dateField
    if (!field || view.byKey.get(field)?.column.kind !== 'date') fail(400, 'invalid_date_field', 'Choose an accessible date field')
    if (query.dueBefore) filter.push({ field: field!, op: 'lte', value: query.dueBefore })
    if (query.month) filter.push({ field: field!, op: 'between', value: [`${query.month}-01`, lastDayOf(query.month)] })
  }
  return { filter, sort: fromView.sort, search: query.q, archived: query.state }
}

const viewConfig = (db: Database, session: Session, workspaceId: string, query: RecordQuery): Promise<ViewConfig | null> =>
  query.viewId ? loadView(db, session, workspaceId, query.tableId, query.viewId) : Promise.resolve(null)

export async function readRecords(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const query = parseRecordQuery(input)
  const config = await viewConfig(db, session, workspaceId, query)
  return runInWorkspace(db, session, workspaceId, {}, open => {
    const view = resolveTable(open.catalog, open.access, query.tableId)
    const compiled = compileQuery(open.catalog, view, { ...selection(view, query, config), limit: query.limit, offset: query.offset, count: true }, ['q'])
    return {
      args: { q: compiled.args }, statements: compiled.statements,
      read: results => {
        const page: Page = compiled.read(results)
        return {
          // Calculated values travel in data, with an explicit status for the editor.
          rows: page.rows.map(row => ({
            id: row.id, type_id: view.table.id, workspace_id: workspaceId, data: filled(row.data), version: row.version, state: row.archived ? 'archived' : 'draft',
            created_at: new Date(row.createdAt).toISOString(), updated_at: new Date(row.updatedAt).toISOString(), derived: Object.fromEntries(view.fields.filter(f=>f.column.derivation).map(f=>[f.key,{status:row.data[f.key]==null?'empty':'ok'}])), display: {},
          })),
          total: page.total ?? 0, limit: query.limit, offset: query.offset, ...(query.month ? { month: query.month } : {}),
        }
      },
    }
  })
}

const asText = (value: number | string | null | undefined): string | null => (value === null || value === undefined ? null : String(value))
const MAX_GROUPS = 200

// Counts, and the sum and average of one numeric field, over the selected rows and per
// value of one field.
export async function summarizeRecords(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const query = parseRecordQuery(input)
  const problems = new Problems()
  const groupBy = input.groupBy === undefined ? null : text(problems, input.groupBy, 'groupBy', 1, 64)
  const metric = input.metric === undefined ? null : text(problems, input.metric, 'metric', 1, 64)
  problems.throwIfAny()
  const config = await viewConfig(db, session, workspaceId, query)
  return runInWorkspace(db, session, workspaceId, {}, open => {
    const view = resolveTable(open.catalog, open.access, query.tableId)
    const group = groupBy ? view.byKey.get(groupBy) : undefined
    if (groupBy && (!group || group.column.multiple)) fail(400, 'invalid_field', 'Group field unavailable')
    if (metric && !['number', 'money'].includes(view.byKey.get(metric)?.column.kind ?? '')) fail(400, 'invalid_field', 'Numeric field unavailable')
    const rows = selection(view, query, config)
    const measured = metric ? [{ op: 'sum' as const, field: metric }, { op: 'avg' as const, field: metric }] : []
    const totals = compileAggregate(open.catalog, view, { ...rows, metrics: [{ op: 'count' }, ...measured, ...(metric ? [{ op: 'min' as const, field: metric }, { op: 'max' as const, field: metric }] : [])] }, ['t'])
    const groups = groupBy ? compileAggregate(open.catalog, view, { ...rows, groupBy, metrics: [{ op: 'count' }, ...measured] }, ['g']) : null
    return {
      args: { t: totals.args, g: groups?.args ?? {} }, statements: [...totals.statements, ...(groups?.statements ?? [])],
      read: results => {
        const [count, sum, average, minimum, maximum] = (totals.read([results[0]]) as Groups).groups[0]?.values ?? [0]
        const all = groups ? (groups.read([results[1]]) as Groups).groups : []
        const listed = all.map(g => ({ label: String(g.key ?? ''), count: Number(g.values[0]), sum: asText(g.values[1]), average: asText(g.values[2]) }))
          .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
        return {
          totals: { count: Number(count ?? 0), sum: asText(sum), average: asText(average), minimum: asText(minimum), maximum: asText(maximum) },
          groups: listed.slice(0, MAX_GROUPS), groupsTruncated: listed.length > MAX_GROUPS, metric, scope: 'All matching authorised records',
        }
      },
    }
  })
}

// ----- reference_options --------------------------------------------------------------------

const PAGE = 25
type Option = { id: string; label: string }

// What a reference field can point to: records of the linked table, people of the
// organization, tables, or fields of a table.
export async function referenceOptions(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const problems = new Problems()
  const search = text(problems, input.query ?? input.q, 'query', 0, 500, '')
  const offset = integer(problems, input.offset, 'offset', 0, 1_000_000, 0)
  const key = text(problems, input.field, 'field', 1, 64)
  problems.throwIfAny()
  const tableId = uuid(input.typeId, 'typeId')
  // A list that is filtered and cut in process, for the kinds whose options are few.
  const cut = (options: Option[]): Json => {
    const matching = options.filter(o => o.label.toLowerCase().includes(search.toLowerCase()))
    return { options: matching.slice(offset, offset + PAGE), hasMore: offset + PAGE < matching.length, offset }
  }
  return runInWorkspace(db, session, workspaceId, {}, open => {
    const view = resolveTable(open.catalog, open.access, tableId)
    const field = view.byKey.get(key)
    if (!field) return notFound('Field unavailable')
    const { column } = field
    const target = column.targetTableId && open.access.tables.has(column.targetTableId) ? open.catalog.tables.get(column.targetTableId) : undefined
    const fixed = (options: Option[]) => ({ args: {}, statements: [NOTHING], read: () => cut(options) })
    switch (column.kind) {
      case 'relationship': {
        if (!target || target.archived) return fixed([])
        const linked = resolveTable(open.catalog, open.access, target.id)
        // A record is named by its first text field, as everywhere in the interface.
        const label = linked.fields.find(f => f.column.kind === 'text' && !f.column.multiple) ?? linked.fields.find(f => !f.column.multiple && f.column.kind !== 'relationship')
        const compiled = compileQuery(open.catalog, linked, { select: label ? [label.key] : [], search, limit: PAGE, offset, count: true, sort: label ? [{ field: label.key, direction: 'asc' }] : undefined }, ['q'])
        return {
          args: { q: compiled.args }, statements: compiled.statements,
          read: results => {
            const page = compiled.read(results)
            return { options: page.rows.map(row => ({ id: row.id, label: String((label && row.data[label.key]) ?? row.id) })), hasMore: offset + page.rows.length < (page.total ?? 0), offset }
          },
        }
      }
      case 'person':
        return {
          args: {},
          statements: [`select coalesce(json_agg(json_build_object('id', p.user_id, 'label', coalesce(nullif(btrim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email, p.user_id))), '[]'::json) as r
            from platform.org_people() p`],
          read: results => cut((results[0] as Option[]).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))),
        }
      case 'table':
        return fixed([...open.catalog.tables.values()].filter(t => !t.archived && open.access.tables.has(t.id)).map(t => ({ id: t.id, label: t.label })).sort((a, b) => a.label.localeCompare(b.label)))
      case 'field':
        return fixed(target && !target.archived ? resolveTable(open.catalog, open.access, target.id).fields.map(f => ({ id: f.key, label: f.column.label })) : [])
      // Stored documents arrive with the Documents area; until then a document field has no options to offer.
      case 'document':
        return fixed([])
      default:
        return fail(400, 'invalid_reference', 'Choose a reference field')
    }
  })
}
