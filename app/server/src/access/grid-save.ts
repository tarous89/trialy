// Saving the Access grid (save_access_grid). A cell of the grid is not stored: each change
// is translated into the rows that decide access (9.1): table access, app roles, an app's
// team default, an assistant's organization maximum. The whole batch is one statement,
// checked against the access version the owner was looking at, with one log row.
import { fail, invalid, notFound, stateOf, STATE } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import { IN_WORKSPACE, W, type Assistant } from './state.js'

type Json = Record<string, unknown>
export type GridChange = { subject: string; kind: string; resourceId: string; field?: string; read: boolean; write: boolean }
export type GridBatch = { expectedVersion: number; changes: GridChange[] }

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const KINDS = ['project', 'tool', 'database', 'table', 'connection']
const level = (c: GridChange) => (!c.read ? 'none' : c.write ? 'edit' : 'view')
const role = (c: GridChange) => (!c.read ? 'none' : c.write ? 'editor' : 'viewer')

// The shape of a batch, as the interface sends it and as a stored draft holds it.
export function parseBatch(input: unknown): GridBatch {
  const batch = (input ?? {}) as { expectedVersion?: unknown; changes?: unknown }
  if (!Number.isInteger(batch.expectedVersion) || Number(batch.expectedVersion) < 0) invalid('expectedVersion: Invalid input: expected number')
  if (!Array.isArray(batch.changes)) invalid('changes: Invalid input: expected array')
  const changes = batch.changes as Json[]
  if (changes.length < 1) invalid('changes: Too small: expected array to have >=1 items')
  if (changes.length > 500) invalid('changes: Too big: expected array to have <=500 items')
  return {
    expectedVersion: Number(batch.expectedVersion),
    changes: changes.map((c, i) => {
      if (!c || typeof c !== 'object') invalid(`changes.${i}: Invalid input: expected object`)
      if (typeof c.subject !== 'string' || !c.subject || c.subject.length > 200) invalid(`changes.${i}.subject: Invalid input: expected string`)
      if (typeof c.kind !== 'string' || !KINDS.includes(c.kind)) invalid(`changes.${i}.kind: Invalid option: expected one of ${KINDS.map(k => `"${k}"`).join('|')}`)
      if (typeof c.resourceId !== 'string' || !UUID.test(c.resourceId)) invalid(`changes.${i}.resourceId: Invalid UUID`)
      if (typeof c.read !== 'boolean') invalid(`changes.${i}.read: Invalid input: expected boolean`)
      if (typeof c.write !== 'boolean') invalid(`changes.${i}.write: Invalid input: expected boolean`)
      if (c.write && !c.read) invalid(`changes.${i}: Editing requires viewing`)
      return { subject: c.subject as string, kind: c.kind as string, resourceId: c.resourceId as string, ...(typeof c.field === 'string' ? { field: c.field } : {}), read: c.read as boolean, write: c.write as boolean }
    }),
  }
}

type Rule = { table: string | null; kind: 'user' | 'team'; user: string | null; level: string }
type Clear = { user?: string; table?: string; all?: boolean }
export type Plan = {
  expected: number; users: string[]; projects: string[]
  rules: Rule[]; clears: Clear[]                       // platform.table_access
  roles: { app: string; user: string; role: string }[]; defaults: { app: string; role: string }[]; teamApps: string[]   // app_members, apps.team_default_role
  maxima: { assistant: Assistant; data: string | null; apps: string | null }[]
  detail: Json
}

// Translates a batch, in the order given: a later change wins over an earlier one.
//   person, table      one row for that person and table
//   person, database   one row for that person and all tables; their rows per table go
//   everyone, table    the team's row for that table; rows of single people for it go
//   everyone, database the team's row for all tables; every other row goes
//   person, app        that person's role on the app: none, viewer or editor (an owner stays owner when given edit)
//   everyone, app      the app's team default; roles of single people on it go, owners stay
//   project            the same for every app in the project
//   assistant, its row the organization's maximum Data level for that assistant (field 'apps': its Apps level)
// What has no counterpart is refused, so that nobody believes a restriction was saved.
// `apps` are the live apps as the owner's snapshot has them: an owner reaches every app.
export function planGrid(batch: GridBatch, catalog: Catalog, apps: Map<string, { projectId: string | null }>, workspaceId: string): Plan {
  const rules = new Map<string, Rule>()
  const roles = new Map<string, { app: string; user: string; role: string }>()
  const defaults = new Map<string, string>()
  const maxima = new Map<Assistant, { data: string | null; apps: string | null }>()
  const clears: Clear[] = []
  const users = new Set<string>(), projects = new Set<string>()
  const ruleKey = (r: Pick<Rule, 'table' | 'kind' | 'user'>) => `${r.table ?? '*'}|${r.kind}|${r.user ?? ''}`
  const setRule = (r: Rule) => { rules.delete(ruleKey(r)); rules.set(ruleKey(r), r) }
  const clear = (c: Clear, covers: (r: Rule) => boolean) => { for (const [key, r] of rules) if (covers(r)) rules.delete(key); clears.push(c) }

  batch.changes.forEach((c, i) => {
    const assistant = c.subject === 'chatgpt' || c.subject === 'claude'
    const everyone = c.subject === 'all'
    if (c.kind === 'connection') {
      if (!assistant) invalid(`changes.${i}: A person sets their own assistant limit. Select the assistant to set what it may do for everyone.`)
      if (c.resourceId !== workspaceId) notFound('Connection unavailable')
      // The assistant's Data level, or with field 'apps' its Apps level; the other stays as it is.
      const was = maxima.get(c.subject as Assistant) ?? { data: null, apps: null }, value = c.read ? (c.write ? 'edit' : 'view') : 'blocked'
      maxima.set(c.subject as Assistant, c.field === 'apps' ? { ...was, apps: value } : { ...was, data: value })
      return
    }
    if (assistant) invalid(`changes.${i}: An assistant follows the access of the person it acts for. Set what it may do with the assistant levels.`)
    if (!everyone) users.add(c.subject)
    if (c.kind === 'table') {
      const table = catalog.tables.get(c.resourceId)
      if (!table || table.archived) notFound('Table or column unavailable')
      if (table!.originAppId) invalid(`changes.${i}: This table belongs to an app and follows the role on that app.`)
      if (everyone) clear({ table: c.resourceId }, r => r.table === c.resourceId && r.kind === 'user')
      setRule({ table: c.resourceId, kind: everyone ? 'team' : 'user', user: everyone ? null : c.subject, level: level(c) })
    } else if (c.kind === 'database') {
      if (c.resourceId !== workspaceId) notFound('Database unavailable')
      if (everyone) clear({ all: true }, () => true)
      else clear({ user: c.subject }, r => r.kind === 'user' && r.user === c.subject && r.table !== null)
      setRule({ table: null, kind: everyone ? 'team' : 'user', user: everyone ? null : c.subject, level: level(c) })
    } else {
      let targets: string[]
      if (c.kind === 'tool') {
        if (!apps.has(c.resourceId)) notFound('App unavailable')
        targets = [c.resourceId]
      } else {
        // whether the project exists is checked in the statement
        projects.add(c.resourceId)
        targets = [...apps].filter(([, a]) => a.projectId === c.resourceId).map(([id]) => id)
      }
      for (const app of targets) {
        if (everyone) {
          for (const [key, r] of roles) if (r.app === app) roles.delete(key)
          defaults.set(app, role(c))
        } else roles.set(`${app}|${c.subject}`, { app, user: c.subject, role: role(c) })
      }
    }
  })
  return {
    expected: batch.expectedVersion, users: [...users], projects: [...projects], rules: [...rules.values()], clears,
    roles: [...roles.values()], defaults: [...defaults].map(([app, r]) => ({ app, role: r })), teamApps: [...defaults.keys()],
    maxima: [...maxima].map(([assistant, l]) => ({ assistant, ...l })),
    detail: { changes: batch.changes as unknown as Json[] },
  }
}

const NO_TABLE = "'00000000-0000-0000-0000-000000000000'::uuid"
const RULES = `jsonb_to_recordset(a.g->'rules') as r("table" uuid, kind text, "user" text, level text)`
const ROLES = `jsonb_to_recordset(a.g->'roles') as r(app uuid, "user" text, role text)`

// The plan is at platform.args()->'grid'. Every changing part waits for the guard, which
// refuses a stale version, a person who is not in the workspace, an owner as subject and
// an unknown project. A row that the batch both clears and sets is left to the upsert, so
// no row is touched twice in the statement.
export const SAVE_SQL = `with a as (select platform.args()->'grid' as g),
guard as (select platform.require((platform.request_workspace()->>'accessVersion')::bigint = (a.g->>'expected')::bigint, 'access_changed')
    and platform.require(not exists (select 1 from jsonb_array_elements_text(a.g->'users') u(id) where not exists (select 1 from platform.org_people() p where p.user_id = u.id and ${IN_WORKSPACE})), 'person_unavailable')
    and platform.require(not exists (select 1 from jsonb_array_elements_text(a.g->'users') u(id) join platform.org_people() p on p.user_id = u.id and p.role = 'owner'), 'organization_owner')
    and platform.require((select count(*) from platform.projects j where j.workspace_id = ${W} and j.archived_at is null and j.id in (select x::uuid from jsonb_array_elements_text(a.g->'projects') x)) = jsonb_array_length(a.g->'projects'), 'project_unavailable') as ok from a),
cleared as (delete from platform.table_access t using a, guard, jsonb_to_recordset(a.g->'clears') as c("user" text, "table" uuid, "all" boolean)
  where guard.ok and t.workspace_id = ${W}
    and ((c."all" and not (t.table_id is null and t.subject_kind = 'team'))
      or (c."user" is not null and t.subject_kind = 'user' and t.user_id = c."user" and t.table_id is not null)
      or (c."table" is not null and t.table_id = c."table" and t.subject_kind = 'user'))
    and not exists (select 1 from ${RULES} where r."table" is not distinct from t.table_id and r.kind = t.subject_kind and r."user" is not distinct from t.user_id)
  returning 1),
ruled as (insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level)
  select ${W}, r."table", r.kind, r."user", r.level from a, guard, ${RULES} where guard.ok
  on conflict (workspace_id, coalesce(table_id, ${NO_TABLE}), subject_kind, coalesce(user_id, '')) do update set level = excluded.level returning 1),
dropped as (delete from platform.app_members m using a, guard, jsonb_array_elements_text(a.g->'teamApps') d(app)
  where guard.ok and m.workspace_id = ${W} and m.app_id = d.app::uuid and m.role <> 'owner'
    and not exists (select 1 from ${ROLES} where r.app = m.app_id and r."user" = m.user_id)
  returning 1),
roled as (insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by)
  select ${W}, r.app, r."user", r.role, platform.args()->>'user' from a, guard, ${ROLES} where guard.ok
  on conflict (app_id, user_id) do update set role = case when excluded.role = 'editor' and app_members.role = 'owner' then 'owner' else excluded.role end,
    granted_by = excluded.granted_by, granted_at = now() returning 1),
defaulted as (update platform.apps p set team_default_role = d.role from a, guard, jsonb_to_recordset(a.g->'defaults') as d(app uuid, role text)
  where guard.ok and p.workspace_id = ${W} and p.id = d.app returning 1),
maxima as (select platform.set_assistant_maximum(m.assistant, m.data, m.apps) as done from a, guard, jsonb_to_recordset(a.g->'maxima') as m(assistant text, data text, apps text) where guard.ok)
select json_build_object('tableAccess', (select count(*) from ruled) + (select count(*) from cleared), 'appRoles', (select count(*) from roled) + (select count(*) from dropped),
  'teamDefaults', (select count(*) from defaulted), 'assistants', (select count(*) from maxima),
  'log', platform.log('access.grid', a.g->'detail', how => platform.args()->'how')) as r
from a, guard where guard.ok`

// After-statement triggers raise the access version, so it is read by a second statement.
export const VERSION_SQL = "select to_json((platform.request_workspace()->>'accessVersion')::bigint) as r"

// Guards of the statement, in the words of the interface.
export async function gridGuards<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (stateOf(error) !== STATE.guard) throw error
    const code = (error as Error).message
    if (code === 'access_changed') fail(409, 'access_changed', 'Access changed. Refresh before saving.')
    if (code === 'person_unavailable') notFound('Person unavailable')
    if (code === 'project_unavailable') notFound('Project unavailable')
    if (code === 'organization_owner') fail(400, 'organization_owner', 'An organization owner always has full access')
    throw error
  }
}
