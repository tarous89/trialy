// What the Access screens read about one workspace: the people who reach it and every row
// that decides access (9.1). One statement; a person's rights are then worked out with the
// same function the snapshot uses, so a screen can never show something else than what is
// enforced.
import { compute, type AccessSnapshot, type AssistantLevel, type Principal } from './snapshot.js'

export type Assistant = 'chatgpt' | 'claude'
export type Levels = { data: AssistantLevel; apps: AssistantLevel }
export type Person = { id: string; name: string; email: string; owner: boolean }
export type TeamRole = 'editor' | 'viewer' | 'none'
export type AccessState = {
  workspace: { id: string; name: string; accessVersion: number; orgRole: 'owner' | 'member' | null; archived: boolean; maxima: Record<Assistant, Levels> }
  people: Person[]                        // owners first, then by name
  projects: { id: string; name: string; version: number }[]
  apps: { id: string; name: string; project_id: string | null; team_default_role: TeamRole; version: number }[]
  appMembers: { app_id: string; user_id: string; role: 'owner' | 'editor' | 'viewer' | 'none' }[]
  tables: { id: string; origin_app_id: string | null }[]
  tableAccess: { table_id: string | null; subject_kind: 'team' | 'user'; user_id: string | null; level: 'none' | 'view' | 'edit' }[]
  limits: { user_id: string; assistant: Assistant; data: AssistantLevel; apps: AssistantLevel }[]
}

export const W = "(platform.args()->>'workspace')::uuid"
export const ISO = (column: string) => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
// A person's name as every list of people shows it; `p` is a row of platform.org_people().
export const NAME = "coalesce(nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email, 'Unknown')"
// The people of a workspace: the organization's owners and the members given this workspace.
export const IN_WORKSPACE = `(p.role = 'owner' or exists (select 1 from platform.workspace_members m where m.workspace_id = ${W} and m.user_id = p.user_id))`

const list = (query: string) => `coalesce((select json_agg(x) from (${query}) x), '[]'::json)`

export const STATE_SQL = `select json_build_object(
  'workspace', platform.request_workspace(),
  'people', coalesce((select json_agg(json_build_object('id', p.user_id, 'name', ${NAME}, 'email', p.email, 'owner', p.role = 'owner') order by p.role <> 'owner', ${NAME}, p.user_id)
     from platform.org_people() p where ${IN_WORKSPACE}), '[]'::json),
  'projects', ${list(`select id, name, version from platform.projects where workspace_id = ${W} and archived_at is null order by name, id`)},
  'apps', ${list(`select id, name, project_id, team_default_role, version from platform.apps where workspace_id = ${W} and archived_at is null order by name, id`)},
  'appMembers', ${list(`select app_id, user_id, role from platform.app_members where workspace_id = ${W}`)},
  'tables', ${list(`select id, origin_app_id from platform.tables where workspace_id = ${W} and archived_at is null`)},
  'tableAccess', ${list(`select table_id, subject_kind, user_id, level from platform.table_access where workspace_id = ${W}`)},
  'limits', ${list(`select user_id, assistant, data_level as data, apps_level as apps from platform.assistant_limits where workspace_id = ${W}`)}) as r`

type Loaded = Parameters<typeof compute>[2]

// The rights of one person of the workspace, as a person or with an assistant acting for
// them. `ownLimit: false` leaves the person's own assistant limit out, which gives what
// the organization allows the assistant at most.
export function rightsOf(state: AccessState, person: Person, principal: Principal = 'person', ownLimit = true): AccessSnapshot {
  const limits = ownLimit ? Object.fromEntries(state.limits.filter(l => l.user_id === person.id).map(l => [l.assistant, { data: l.data, apps: l.apps }])) : null
  const loaded: Loaded = {
    workspace: { accessVersion: state.workspace.accessVersion, archived: state.workspace.archived, orgRole: person.owner ? 'owner' : 'member', maxima: state.workspace.maxima },
    member: true,
    limits,
    apps: state.apps,
    appRoles: state.appMembers.filter(m => m.user_id === person.id),
    tables: state.tables,
    tableAccess: state.tableAccess.filter(r => r.subject_kind === 'team' || r.user_id === person.id),
  }
  return compute(state.workspace.id, { userId: person.id, principal }, loaded)!
}

const ORDER: AssistantLevel[] = ['blocked', 'view', 'edit']
export const lowerLevel = (a: AssistantLevel, b: AssistantLevel): AssistantLevel => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b)
export const ASSISTANTS: { id: Assistant; name: string }[] = [{ id: 'chatgpt', name: 'ChatGPT' }, { id: 'claude', name: 'Claude' }]
export const ownLimit = (state: AccessState, userId: string, assistant: Assistant): Levels => {
  const row = state.limits.find(l => l.user_id === userId && l.assistant === assistant)
  return { data: row?.data ?? 'edit', apps: row?.apps ?? 'edit' }
}
