// People and roles of one app (9.1 rule 3; Appendix C §D.2). A role is the person's own
// row in app_members, `none` included ("may not use this app"), else the app's team
// default. An owner of the app sets any role; an editor grants Editor or Viewer; a viewer
// grants Viewer; only an owner lowers or removes, or lifts an exclusion; nobody changes
// their own role; organization owners own every app.
import { fail, notFound, stateOf, STATE } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import { IN_WORKSPACE, ISO, NAME, rightsOf, W, type AccessState } from './state.js'

export type Role = 'owner' | 'editor' | 'viewer'
export type RoleOrNone = Role | 'none'
const RANKS = ['none', 'viewer', 'editor', 'owner']
export const rank = (role: string | null | undefined): number => Math.max(0, RANKS.indexOf(role ?? 'none'))
export const RANK = (sql: string) => `coalesce(array_position(array['none', 'viewer', 'editor', 'owner'], ${sql}), 1)`
const APP = "(platform.args()->>'app')::uuid"

// The role a person holds on an app, in SQL, for the statements that must decide inside
// the database (rules 2 and 3 of 9.1; the snapshot applies the same rules to the caller).
export const HOLDS = (user: string, app: string) => `(case when exists (select 1 from platform.org_people() h_o where h_o.user_id = ${user} and h_o.role = 'owner') then 'owner'
  else coalesce((select h_m.role from platform.app_members h_m where h_m.app_id = ${app} and h_m.user_id = ${user}), (select h_a.team_default_role from platform.apps h_a where h_a.id = ${app})) end)`

// Everyone of the workspace with their own row on the app, when they have one.
export const MEMBERS_SQL = `select json_build_object(
  'app', (select json_build_object('name', ap.name, 'teamDefault', ap.team_default_role) from platform.apps ap where ap.workspace_id = ${W} and ap.id = ${APP} and ap.archived_at is null),
  'people', coalesce((select json_agg(json_build_object('userId', p.user_id, 'name', ${NAME}, 'email', p.email, 'owner', p.role = 'owner',
      'row', (select json_build_object('role', am.role, 'grantedById', am.granted_by, 'grantedAt', ${ISO('am.granted_at')},
          'grantedBy', (select ${NAME} from platform.org_people() p where p.user_id = am.granted_by))
        from platform.app_members am where am.app_id = ${APP} and am.user_id = p.user_id)) order by ${NAME}, p.user_id)
    from platform.org_people() p where ${IN_WORKSPACE}), '[]'::json)) as r`

type MemberRow = { userId: string; name: string; email: string; owner: boolean; row: null | { role: RoleOrNone; grantedBy: string | null; grantedById: string | null; grantedAt: string } }
export function membersAnswer(loaded: { app: { name: string; teamDefault: 'editor' | 'viewer' | 'none' } | null; people: MemberRow[] }, appId: string, mine: Role, viewerId: string) {
  if (!loaded.app) return notFound('App unavailable')
  const { teamDefault } = loaded.app
  return {
    appId, name: loaded.app.name, role: mine, teamDefault,
    canGrant: ['viewer', 'editor', 'owner'].filter(r => rank(r) <= rank(mine)), canLower: mine === 'owner', canSetTeamDefault: mine === 'owner',
    people: loaded.people.map(p => ({
      userId: p.userId, name: p.name,
      ...(mine === 'owner' ? { email: p.email } : {}),            // addresses are for those who manage the app
      kind: 'member', role: p.owner ? 'owner' : p.row?.role ?? teamDefault, organizationOwner: p.owner, self: p.userId === viewerId,
      source: p.owner ? 'organization_owner' : p.row ? 'granted' : teamDefault === 'none' ? 'none' : 'team_default',
      ...(p.row?.grantedById ? { grantedBy: p.row.grantedBy ?? 'Unknown', grantedById: p.row.grantedById, grantedAt: p.row.grantedAt } : {}),
    })),
  }
}

// The grant is at platform.args()->'grant': {app, user, role, mine}. `mine` is the caller's
// role from the snapshot, which the same flight validates.
export const SET_ROLE_SQL = `with a as (select platform.args()->'grant' as g),
t as (select ${NAME} as name, p.role as org_role, ${IN_WORKSPACE} as here from platform.org_people() p, a where p.user_id = a.g->>'user'),
app as (select ap.id, ap.team_default_role from platform.apps ap, a where ap.workspace_id = ${W} and ap.id = (a.g->>'app')::uuid and ap.archived_at is null),
was as (select a.g, (select name from t) as name, (select team_default_role from app) as def,
    (select am.role from platform.app_members am where am.app_id = (a.g->>'app')::uuid and am.user_id = a.g->>'user') as own,
    platform.require(exists (select 1 from app), 'not_found') and platform.require(coalesce((select here from t), false), 'not_in_team')
      and platform.require(coalesce((select org_role from t), '') <> 'owner', 'organization_owner') as ok from a),
checked as (select was.*, coalesce(own, def) as previous,
    platform.require(g->>'mine' = 'owner' or (${RANK("g->>'role'")} >= ${RANK('coalesce(own, def)')} and own is distinct from 'none'), 'app_owner_required')
      and platform.require(g->>'mine' = 'owner' or ${RANK("g->>'role'")} <= ${RANK("g->>'mine'")}, 'role_above_own') as allowed from was where was.ok),
put as (insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by)
  select ${W}, (g->>'app')::uuid, g->>'user', g->>'role', platform.args()->>'user' from checked where allowed
  on conflict (app_id, user_id) do update set role = excluded.role, granted_by = excluded.granted_by, granted_at = now() returning role)
select json_build_object('name', checked.name, 'previous', checked.previous, 'role', put.role,
  'log', platform.log('app.role_changed', jsonb_build_object('userId', g->>'user', 'from', checked.previous, 'to', put.role), app => (g->>'app')::uuid, how => platform.args()->'how')) as r
from checked, put`

export const SET_TEAM_DEFAULT_SQL = `with was as (select ap.id, ap.team_default_role as previous from platform.apps ap
    where ap.workspace_id = ${W} and ap.id = ${APP} and ap.archived_at is null for update),
  put as (update platform.apps ap set team_default_role = platform.args()->>'role' from was where ap.id = was.id returning ap.id, ap.team_default_role)
select json_build_object('appId', put.id, 'teamDefault', put.team_default_role,
  'log', platform.log('app.team_default_changed', jsonb_build_object('from', was.previous, 'to', put.team_default_role), app => put.id)) as r from put, was`

// Guards of the role statements, in the interface's words.
export async function roleGuards<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (stateOf(error) !== STATE.guard) throw error
    const code = (error as Error).message
    if (code === 'not_found') notFound('App unavailable')
    if (code === 'not_in_team') fail(404, 'not_in_team', 'Add this person to the team first')
    if (code === 'organization_owner') fail(400, 'organization_owner', 'Organization owners already own every app')
    if (code === 'app_owner_required') fail(403, 'app_owner_required', 'Only an app owner can lower or remove access')
    if (code === 'role_above_own') fail(403, 'role_above_own', 'You can grant your own role or a lower one')
    if (code === 'already_has_access') fail(409, 'already_has_access', 'You already have this access')
    if (code === 'request_limit') fail(429, 'request_limit', 'You asked several times today. Please try again tomorrow.')
    if (code === 'request_unavailable') notFound('This request is not available')
    if (code === 'decline_owner_required') fail(403, 'app_owner_required', 'Only an owner of this app can decline a request')
    throw error
  }
}

// Decision A5: a role on an app never opens a table. Tells the person who shares which of
// the app's tables the other person cannot see, or can only read while their role edits.
export function tableWarnings(state: AccessState, catalog: Catalog, appId: string, userId: string, role: string): { blockedTables: string[]; readOnlyTables: string[] } {
  const out = { blockedTables: [] as string[], readOnlyTables: [] as string[] }
  const person = state.people.find(p => p.id === userId)
  if (!person || role === 'none') return out
  const rights = rightsOf(state, person)
  const bound = new Set([...(catalog.apps.get(appId)?.bindings.values() ?? [])].map(b => b.tableId))
  for (const tableId of bound) {
    const table = catalog.tables.get(tableId)
    if (!table || table.archived) continue
    const level = rights.tables.get(tableId)
    if (!level) out.blockedTables.push(table.label)
    else if (level === 'view' && role !== 'viewer') out.readOnlyTables.push(table.label)
  }
  return out
}
