// Card miniatures of Apps home (read_home_snapshots): for the cards on screen, the column
// names of an app and, for a tracker, its first three rows. Read after the cards are
// shown, in the background. One flight per workspace named, with one statement for all its
// cards; an app the caller cannot open is left out and its card keeps its cover.
import type { Database } from '../db/database.js'
import { invalid, PlatformError } from '../db/errors.js'
import type { Session } from '../access/snapshot.js'
import { resolveTable, type TableView } from '../access/rights.js'
import { expression, wire } from '../compiler/columns.js'
import { uuidLiteral } from '../compiler/values.js'
import { runInWorkspace } from '../records/context.js'
import { isUuid, known } from './input.js'

export type Card = { workspaceId: string; id: string }
type Miniature = { kind: 'table'; tabs: string[]; columns: string[]; rows: string[][]; total: number } | { kind: 'fields'; columns: string[] }
type Shown = { workspaceId: string; id: string; snapshot: Miniature }

const MAX_CARDS = 40
const MAX_COLUMNS = 4
const SAMPLE_ROWS = 3

export function cards(input: Record<string, unknown>): Card[] {
  known(input, ['items'])
  if (!Array.isArray(input.items)) return invalid('items: Invalid input: expected array')
  if (input.items.length > MAX_CARDS) invalid(`items: Too big: expected array to have <=${MAX_CARDS} items`)
  return input.items.map((item, index) => {
    const { workspaceId, id } = (item ?? {}) as Partial<Card>
    if (!isUuid(workspaceId)) invalid(`items.${index}.workspaceId: Invalid UUID`)
    if (!isUuid(id)) invalid(`items.${index}.id: Invalid UUID`)
    return { workspaceId: workspaceId as string, id: id as string }
  })
}

const cell = (value: unknown): string => String(Array.isArray(value) ? value.join(', ') : value ?? '').slice(0, 80)

// What one card shows, from the catalog and the caller's rights: the tables of the app in
// the order of its bindings, and the first columns of the first one.
type Plan = { id: string; tabs: string[]; view: TableView; columns: TableView['fields'] }

// One row of the statement per card. The sample and the count are read for trackers only
// (CASE evaluates them only then), from the rows the app itself would show. The app id is
// a literal: it was checked to be a uuid, and it lets every branch use the primary key.
function cardSql(plan: Plan, catalog: Parameters<typeof resolveTable>[0]): string {
  const { view } = plan
  const where = ['t._archived_at is null']
  if (view.projectId) {
    where.push(`exists (select 1 from _project_rows pr where pr.project_id = ${uuidLiteral(view.projectId)} and pr.table_id = ${uuidLiteral(view.table.id)} and pr.row_id = t.id)`)
  }
  const values = plan.columns.length ? plan.columns.map(f => wire(expression(catalog, view.table, f.column))).join(', ') : "''"
  return `select json_build_object('id', a.id, 'kind', a.kind, 'hidden', p.archived_at is not null,
      'rows', case when a.kind = 'tracker' then (select coalesce(json_agg(s.cells), '[]'::json) from (
          select json_build_array(${values}) as cells from (
            select t.id from ${view.table.physical} t where ${where.join(' and ')} order by t._updated_at desc, t.id limit ${SAMPLE_ROWS}) pick
          join ${view.table.physical} t on t.id = pick.id order by t._updated_at desc, t.id) s) end,
      'total', case when a.kind = 'tracker' then (select count(*) from ${view.table.physical} t where ${where.join(' and ')}) end) as c
    from platform.apps a left join platform.projects p on p.workspace_id = a.workspace_id and p.id = a.project_id
    where a.workspace_id = (platform.args()->>'workspace')::uuid and a.id = ${uuidLiteral(plan.id)} and a.archived_at is null and a.deleted_at is null`
}

async function workspaceCards(db: Database, session: Session, workspaceId: string, ids: string[]): Promise<Shown[]> {
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const plans: Plan[] = []
    for (const id of ids) {
      const app = catalog.apps.get(id)
      if (!app || app.archived || !access.apps.has(id)) continue
      // The first table of the app that the caller may read.
      const views = [...app.bindings.keys()].flatMap(role => { try { return [resolveTable(catalog, access, { app: id, role })] } catch { return [] } })
      if (!views.length) continue
      plans.push({ id, tabs: views.map(v => v.table.label).slice(0, MAX_COLUMNS), view: views[0], columns: views[0].fields.slice(0, MAX_COLUMNS) })
    }
    if (!plans.length) return { args: {}, statements: ["select '[]'::json as r"], read: () => [] }
    return {
      args: {},
      statements: [`select coalesce(json_agg(x.c), '[]'::json) as r from (${plans.map(plan => cardSql(plan, catalog)).join('\n    union all\n    ')}) x`],
      read: results => (results[0] as { id: string; kind: string; hidden: boolean; rows: unknown[][] | null; total: number | null }[]).flatMap(found => {
        const plan = plans.find(p => p.id === found.id)
        if (!plan || found.hidden) return []
        const columns = plan.columns.map(f => f.column.label)
        const snapshot: Miniature = found.kind === 'tracker'
          ? { kind: 'table', tabs: plan.tabs, columns, rows: (found.rows ?? []).map(row => row.map(cell)), total: Number(found.total ?? 0) }
          : { kind: 'fields', columns }
        return [{ workspaceId, id: found.id, snapshot }]
      }),
    }
  })
}

export async function homeSnapshots(db: Database, session: Session, asked: Card[]): Promise<{ snapshots: Shown[] }> {
  const byWorkspace = new Map<string, string[]>()
  for (const { workspaceId, id } of asked) {
    const ids = byWorkspace.get(workspaceId) ?? []
    if (!ids.includes(id)) ids.push(id)
    byWorkspace.set(workspaceId, ids)
  }
  const found = await Promise.all([...byWorkspace].map(([workspaceId, ids]) =>
    workspaceCards(db, session, workspaceId, ids).catch(error => {
      // A workspace the caller cannot open, or a table that just changed: no miniature.
      if (error instanceof PlatformError && [403, 404, 409].includes(error.status)) return [] as Shown[]
      throw error
    })))
  // In the order asked, as the cards are on screen.
  const all = found.flat()
  return { snapshots: asked.flatMap(card => all.filter(s => s.workspaceId === card.workspaceId && s.id === card.id)).filter((s, index, list) => list.indexOf(s) === index) }
}
