// The Access grid (read_access_grid; 9.1 last paragraph): one row per project, app, table,
// the database as a whole and each assistant, for one subject: a person, everyone, or an
// assistant. The rows are worked out from the same rules that are enforced (state.ts), so
// the grid is a view of app roles, table access and assistant levels and holds no rule of
// its own. Column, section, workflow, automation and external-send rows are gone (D12, D26).
import { fail, notFound } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import type { AccessSnapshot } from './snapshot.js'
import { ASSISTANTS, lowerLevel, ownLimit, rightsOf, type AccessState, type Assistant, type Person } from './state.js'

export type Cell = boolean | 'mixed'
export type GridRow = {
  key: string; kind: 'tool' | 'project' | 'table' | 'database' | 'connection'; resourceId: string; name: string
  read: Cell; write: Cell; canChange: boolean; canChangeWrite: boolean; parentId?: string | null; field?: string; hint?: string; appName?: string; sources: never[]
}
export type Subject = { id: string; kind: 'person'; person: Person } | { id: 'all'; kind: 'all' } | { id: Assistant; kind: 'assistant' }

const HINT_ASSISTANT = 'An assistant follows the access of the person it acts for. Change what it may do at most with the assistant levels.'
const HINT_OWN_LIMIT = 'The lower of the organization maximum and this person’s own limit. Each person sets their own limit.'
const HINT_OWNER = 'An organization owner always has full access.'
export const CONNECTION_NOTE = 'Inherits each connected person’s access. Restrictions below can only reduce it.'

// Whose rows are asked for. Only an organization owner sees anyone else's.
export function subjectOf(state: AccessState, viewerId: string, asked: unknown): Subject {
  const manager = state.workspace.orgRole === 'owner'
  const id = typeof asked === 'string' && asked ? asked : viewerId
  if (!manager && id !== viewerId) fail(403, 'owner_required', 'Only your own access is visible')
  if (id === 'all') return { id, kind: 'all' }
  if (id === 'chatgpt' || id === 'claude') return { id, kind: 'assistant' }
  const person = state.people.find(p => p.id === id)
  return person ? { id, kind: 'person', person } : notFound('Person unavailable')
}

const combine = (cells: boolean[]): Cell => (cells.every(Boolean) ? true : cells.some(Boolean) ? 'mixed' : false)
// "Everyone" and an assistant describe the team: owners always have everything, so they
// are left out unless the workspace has nobody else.
const team = (state: AccessState): Person[] => { const members = state.people.filter(p => !p.owner); return members.length ? members : state.people }

function viewsOf(state: AccessState, subject: Subject): AccessSnapshot[] {
  if (subject.kind === 'person') return [rightsOf(state, subject.person)]
  if (subject.kind === 'all') return team(state).map(p => rightsOf(state, p))
  // what the organization lets the assistant do at most, for each person it may act for
  return team(state).map(p => rightsOf(state, p, subject.id, false))
}

export function gridRows(state: AccessState, catalog: Catalog, subject: Subject): GridRow[] {
  const w = state.workspace.id
  const manager = state.workspace.orgRole === 'owner'
  const views = viewsOf(state, subject)
  const fixed = subject.kind === 'person' && subject.person.owner
  // The cells an owner may change for this subject: people and the team, never an owner.
  const open = manager && subject.kind !== 'assistant' && !fixed
  const why = fixed && manager ? { hint: HINT_OWNER } : subject.kind === 'assistant' ? { hint: HINT_ASSISTANT } : {}
  const row = (kind: GridRow['kind'], resourceId: string, name: string, read: Cell, write: Cell, canChange: boolean, extra: Partial<GridRow> = {}): GridRow =>
    ({ key: `${kind}:${resourceId}:${extra.field ?? ''}`, kind, resourceId, name, read, write, canChange, canChangeWrite: true, ...(canChange ? {} : why), ...extra, sources: [] })

  const appCells = (ids: string[]): [Cell, Cell] => [
    combine(views.flatMap(v => ids.map(id => v.apps.has(id)))),
    combine(views.flatMap(v => ids.map(id => { const role = v.apps.get(id)?.role; return role === 'owner' || role === 'editor' }))),
  ]
  const tableCells = (ids: string[]): [Cell, Cell] => [
    combine(views.flatMap(v => ids.map(id => v.tables.has(id)))),
    combine(views.flatMap(v => ids.map(id => v.tables.get(id) === 'edit'))),
  ]

  const rows: GridRow[] = []
  for (const app of state.apps) rows.push(row('tool', app.id, app.name, ...appCells([app.id]), open, { parentId: app.project_id }))
  for (const project of state.projects) {
    const apps = state.apps.filter(a => a.project_id === project.id).map(a => a.id)
    // A project holds no rule of its own: its cell is the cell of its apps.
    rows.push(row('project', project.id, project.name, ...appCells(apps), open && apps.length > 0, { parentId: null }))
  }
  const tables = [...catalog.tables.values()].filter(t => !t.archived).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))
  for (const table of tables) {
    const origin = table.originAppId ? state.apps.find(a => a.id === table.originAppId) : undefined
    // An app's own table follows the role on that app (9.1 rule 4) and has no cell to set.
    const follows = table.originAppId ? { appName: origin?.name ?? 'an archived app', hint: `Follows the role on ${origin?.name ?? 'its app'}.` } : {}
    rows.push(row('table', table.id, table.label, ...tableCells([table.id]), open && !table.originAppId, { parentId: w, ...follows }))
  }
  rows.push(row('database', w, 'Database', ...tableCells(tables.map(t => t.id)), open))

  // The assistants: Data level, as view and edit. The organization's maximum is set on the
  // assistant's own subject; for a person the row shows what is left after their own limit.
  for (const assistant of ASSISTANTS) {
    if (!manager || (subject.kind === 'assistant' && subject.id !== assistant.id)) continue
    const maximum = state.workspace.maxima[assistant.id].data
    const levels = subject.kind === 'assistant' ? [maximum]
      : (subject.kind === 'person' ? [subject.person] : team(state)).map(p => lowerLevel(maximum, ownLimit(state, p.id, assistant.id).data))
    rows.push(row('connection', w, assistant.name, combine(levels.map(l => l !== 'blocked')), combine(levels.map(l => l === 'edit')), subject.kind === 'assistant',
      { ...(assistant.id === 'claude' ? { field: 'claude' } : {}), ...(subject.kind === 'assistant' ? {} : { hint: HINT_OWN_LIMIT }) }))
  }
  // Someone who cannot manage access sees what they can use: not what they cannot, and
  // not a project without apps.
  const empty = new Set(state.projects.filter(p => !state.apps.some(a => a.project_id === p.id)).map(p => p.id))
  return manager ? rows : rows.filter(r => r.read !== false && !(r.kind === 'project' && empty.has(r.resourceId)))
}

// The people as the grid lists them. Workspace roles and the four per-person switches no
// longer exist (9.1); their keys stay with the value that means "not restricted".
export const gridPeople = (state: AccessState) => state.people.map(p => ({
  id: p.id, name: p.name, email: p.email, role: p.owner ? 'owner' : 'editor', database_browse: true, direct_data: true, ai_enabled: true, claude_enabled: true,
}))

export const gridConnections = (state: AccessState, described = true) => ASSISTANTS.map(a => ({
  id: a.id, name: a.name, enabled: state.workspace.maxima[a.id].data !== 'blocked', ...(described ? { description: CONNECTION_NOTE } : {}),
}))

// The apps with the tables and fields they are bound to: the grid warns with it when a
// table change reaches an app.
export const gridTools = (state: AccessState, catalog: Catalog) => state.apps.map(app => ({
  id: app.id, name: app.name,
  bindings: [...(catalog.apps.get(app.id)?.bindings.values() ?? [])].map(b => ({ fields: [...b.fields.keys()], typeId: b.tableId })),
}))

export function grid(state: AccessState, catalog: Catalog, viewerId: string, asked: unknown) {
  const manager = state.workspace.orgRole === 'owner'
  const subject = subjectOf(state, viewerId, asked)
  return {
    workspaceId: state.workspace.id, name: state.workspace.name, version: Number(state.workspace.accessVersion), canManage: manager, subject: subject.id,
    // An assistant's organization maximum, which its Apps and Database rows set (owners only).
    ...(manager && subject.kind === 'assistant' ? { maximum: state.workspace.maxima[subject.id] } : {}),
    people: manager ? gridPeople(state) : [], restrictions: [], legacy: [],
    connections: manager ? gridConnections(state) : [],
    rows: gridRows(state, catalog, subject),
    tools: manager ? gridTools(state, catalog) : [],
    message: manager ? null : 'You can use shared resources according to these permissions. Only the owner can change access.',
  }
}

// What an invitation can grant (W/invitations/resources): the owner's own grid, of which
// the dialog reads the rows. Invitation grants name projects, apps, tables and the
// database (account/invitations.ts), so the assistant rows are left out.
export function listAccessResources(state: AccessState, catalog: Catalog, viewerId: string) {
  const all = grid(state, catalog, viewerId, undefined)
  return { ...all, rows: all.rows.filter(r => r.kind !== 'connection') }
}
