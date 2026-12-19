// "Who can use this" for a project or an app, as the sharing editor of the Projects screen
// sends it (change kinds set_project_access and set_component_access): everyone, or a list
// of people. Neither a project nor an app holds a list any more (9.1): the change is
// translated into app roles.
//   everyone         the app's team default becomes Editor; exclusions ("none" rows) go
//   a list of people the team default becomes None; the listed people keep their role or
//                    become Editor; roles of other people go; owners of the app stay
// A project applies this to each of its apps. The `ai` switch has no counterpart: what an
// assistant may do is set by the assistant levels, for the whole workspace.
import { fail, invalid, notFound, stateOf, STATE } from '../db/errors.js'
import type { Context } from '../router/types.js'
import { runInWorkspace, type Context as Open } from '../records/context.js'
import { definePreviews } from '../previews/core.js'
import { IN_WORKSPACE, W } from '../access/state.js'

type Json = Record<string, unknown>
type Target = 'project' | 'app'
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const ME = "platform.args()->>'user'"
const G = "platform.args()->'audience'"
const USERS = `jsonb_array_elements_text(case when jsonb_typeof(${G}->'users') = 'array' then ${G}->'users' else '[]'::jsonb end)`
const LISTED = `jsonb_typeof(${G}->'users') = 'array'`

// The project or app at the version the person saw, with the listed people checked: all
// of them reach this workspace.
const was = (target: Target) => `was as (select t.id, t.version from (select 1) one
    left join platform.${target === 'project' ? 'projects' : 'apps'} t on t.workspace_id = ${W} and t.id = (${G}->>'id')::uuid and t.archived_at is null
  where platform.require_version(t.version, (${G}->>'expected')::int)
    and platform.require(not exists (select 1 from ${USERS} u(id) where not exists (select 1 from platform.org_people() p where p.user_id = u.id and ${IN_WORKSPACE})), 'person_unavailable'))`

const CHECK_SQL = (target: Target) => `with ${was(target)} select to_json(was.version) as r from was`

const APPLY_SQL = (target: Target) => `with ${was(target)},
targets as (select ap.id from platform.apps ap, was where ap.workspace_id = ${W} and ap.archived_at is null and ${target === 'project' ? 'ap.project_id = was.id' : 'ap.id = was.id'}),
dropped as (delete from platform.app_members m using targets where m.app_id = targets.id and m.role <> 'owner'
  and case when ${LISTED} then m.user_id not in (select u.id from ${USERS} u(id)) else m.role = 'none' end returning 1),
kept as (insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by)
  select ${W}, targets.id, u.id, 'editor', ${ME} from targets, ${USERS} u(id)
  where not exists (select 1 from platform.org_people() p where p.user_id = u.id and p.role = 'owner')
  on conflict (app_id, user_id) do update set role = case when app_members.role = 'none' then excluded.role else app_members.role end returning 1),
defaulted as (update platform.apps ap set team_default_role = case when ${LISTED} then 'none' else 'editor' end${target === 'app' ? ', version = ap.version + 1' : ''}
  from targets where ap.id = targets.id returning ap.id, ap.version),
put as (${target === 'project'
    ? `update platform.projects t set version = t.version + 1 from was where t.workspace_id = ${W} and t.id = was.id returning t.id, t.version`
    : 'select id, version from defaulted'})
select json_build_object('id', put.id, 'version', put.version, 'log', platform.log('access.audience',
  jsonb_build_object('${target}', put.id, 'people', ${G}->'users', 'apps', (select count(*) from defaulted), 'roles', (select count(*) from kept) + (select count(*) from dropped)),
  app => ${target === 'app' ? 'put.id' : 'null'}, how => platform.args()->'how')) as r from put`

async function guarded<T>(target: Target, run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (stateOf(error) !== STATE.guard) throw error
    const code = (error as Error).message
    if (code === 'stale_version') fail(409, 'stale_version', target === 'project' ? 'Project changed' : 'App changed')
    if (code === 'not_found') notFound(target === 'project' ? 'Project not found' : 'Component not found')
    if (code === 'person_unavailable') notFound('Person unavailable')
    throw error
  }
}

// An organization owner decides for any project or app; an owner of an app for that app.
function allowed(open: Open, target: Target, id: string): void {
  if (open.access.orgRole === 'owner') return
  if (target === 'app' && open.access.apps.get(id)?.role === 'owner') return
  fail(403, 'workspace_scope', 'Workspace organization currently requires full workspace access')
}

function parse(kind: string, idKey: string, operation: Json): Json {
  const id = operation[idKey]
  if (typeof id !== 'string' || !UUID.test(id)) invalid(`${idKey}: Invalid UUID`)
  if (!Number.isInteger(operation.expectedVersion)) invalid('expectedVersion: Invalid input: expected number')
  const users = operation.allowedUsers
  if (users !== null && !(Array.isArray(users) && users.length <= 500 && users.every(u => typeof u === 'string' && u.length > 0 && u.length <= 200))) invalid('allowedUsers: Invalid input: expected array or null')
  if (typeof operation.ai !== 'boolean') invalid('ai: Invalid input: expected boolean')
  return { kind, [idKey]: id, expectedVersion: operation.expectedVersion, allowedUsers: users === null ? null : [...new Set(users as string[])], ai: operation.ai }
}

const audience = (target: Target, idKey: string, operation: Json): Json => ({ id: operation[idKey], expected: operation.expectedVersion, users: operation.allowedUsers })

const kind = (name: string, target: Target, idKey: string) => ({
  panel: false,      // access is changed on the website (13.2)
  prepare: async (context: Context, operation: Json) => {
    const prepared = parse(name, idKey, operation)
    await guarded(target, () => runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
      allowed(open, target, prepared[idKey] as string)
      return { args: { audience: audience(target, idKey, prepared) }, statements: [CHECK_SQL(target)], read: () => null }
    }))
    return { operation: prepared, ...(target === 'app' ? { appId: prepared[idKey] as string } : {}) }
  },
  apply: (context: Context, operation: Json, preview: { id: string }) => guarded(target, () => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
    allowed(open, target, operation[idKey] as string)
    return {
      args: { audience: audience(target, idKey, operation), how: { kind: 'approval', preview: preview.id, channel: context.caller.channel } },
      statements: [APPLY_SQL(target)],
      read: results => { const { id, version } = results[0] as { id: string; version: number }; return { id, version } },
    }
  })),
})

definePreviews('workspace', {
  set_project_access: kind('set_project_access', 'project', 'nodeId'),
  set_component_access: kind('set_component_access', 'app', 'componentId'),
})
