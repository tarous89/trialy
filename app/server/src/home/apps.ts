// The apps list of a workspace (list_project_components) and where an app sits: moving it
// between projects, archiving and restoring it. "component" and "tool" are the
// interface's legacy names for an app. App code, versions and frames are phase 3; the row
// here keeps the keys the screens read, with neutral values where nothing exists yet.
import { fail, notFound, STATE, stateOf } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import { runInWorkspace } from '../records/context.js'
import type { Context } from '../router/types.js'
import { APP_ROLE, ISO, ME, W } from './input.js'

type Json = Record<string, unknown>
type AppRow = Json & { id: string; resource_kind: string }

const APP = "(platform.args()->>'app')::uuid"

// The bindings and, for a tracker, the manifest of an app, from the catalog: the tables it
// uses under the field keys it knows them by.
function bindingsOf(catalog: Catalog, appId: string): { bindings: Json[]; fields: Json[]; scope: string } {
  const app = catalog.apps.get(appId)
  const bindings: Json[] = [], fields: Json[] = []
  let tab = 0
  for (const binding of app?.bindings.values() ?? []) {
    const table = catalog.tables.get(binding.tableId)
    if (!table) continue
    const bound = binding.fields.size
      ? [...binding.fields].flatMap(([key, f]) => { const column = table.byId.get(f.columnId); return column && !column.archived ? [{ key, column, mode: f.mode }] : [] })
      : table.columns.map(column => ({ key: column.key, column, mode: 'write' as const }))
    bindings.push({ fields: bound.map(f => f.key), typeId: table.id })
    bound.forEach((f, n) => fields.push({ id: `f_${tab}_${n}`, kind: f.column.kind, mode: f.mode, field: f.key, label: f.column.label, typeId: table.id, schemaVersion: table.version }))
    tab++
  }
  return { bindings, fields, scope: app?.scope ?? 'workspace' }
}

// GET W/organization/components. Members see the apps they have a role on; an archived
// app is listed for its owners only, who are the ones that can restore it.
export function listApps(context: Context, input: { projectId?: string; includeArchived: boolean }): Promise<AppRow[]> {
  return runInWorkspace(context.db, context.session, context.workspaceId, {}, ({ catalog }) => ({
    args: { project: input.projectId ?? null, archived: input.includeArchived },
    statements: [`with ${ME}, listed as (
        select a.*, ${APP_ROLE} as app_role, coalesce(p.archived_at is not null, false) as project_archived
        from platform.apps a left join platform.projects p on p.workspace_id = a.workspace_id and p.id = a.project_id
        where a.workspace_id = ${W} and a.deleted_at is null
          and ((platform.args()->>'project') is null or a.project_id = (platform.args()->>'project')::uuid)
          and (a.archived_at is null or (platform.args()->>'archived')::boolean))
      select coalesce(json_agg(json_build_object('id', a.id, 'workspace_id', a.workspace_id, 'project_id', a.project_id, 'name', a.name, 'format', 'frontend-js',
          'version', a.version, 'archived', a.archived_at is not null, 'created_by', a.created_by, 'created_at', ${ISO('a.created_at')},
          'allowed_users', null, 'ai_enabled', true, 'execution', '[]'::json, 'assets', '[]'::json, 'source_access', 'bindings',
          'resource_kind', case when a.kind = 'code' then 'generic' else a.kind end, 'home_project_id', a.project_id, 'home_placement_version', a.placement_version,
          'archived_at', ${ISO('a.archived_at')}, 'archived_by', a.archived_by, 'deleted_at', null, 'team_default_role', a.team_default_role,
          'project_archived', a.project_archived, 'app_role', a.app_role) order by lower(a.name), a.id), '[]'::json) as r
      from listed a where case when a.archived_at is null then a.app_role is not null else a.app_role = 'owner' end`],
    read: results => (results[0] as AppRow[]).map(row => {
      const { bindings, fields, scope } = bindingsOf(catalog, row.id)
      return { ...row, bindings, manifest: row.resource_kind === 'tracker' ? { scope, fields, version: 1 } : null }
    }),
  }))
}

// Guards raised inside a statement of this module (platform.require, PV015), as the
// interface's messages name them.
const REFUSALS: Record<string, [number, string, string]> = {
  tool_unavailable: [404, 'tool_unavailable', 'App is unavailable. Refresh Home.'],
  moved_elsewhere: [409, 'stale_version', 'The app was moved elsewhere. Refresh Home before moving again.'],
  project_unavailable: [404, 'not_found', 'Project not found'],
  component_not_found: [404, 'not_found', 'Component not found'],
  component_changed: [409, 'stale_version', 'Component changed'],
  app_owner_required: [403, 'app_owner_required', 'Only an owner of the app can do this'],
}
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    const refusal = stateOf(error) === STATE.guard ? REFUSALS[(error as Error).message] : undefined
    if (refusal) fail(...refusal)
    throw error
  }
}

// The live project a move names: an archived project takes no app.
const TARGET = `exists (select 1 from platform.projects p where p.workspace_id = ${W} and p.id = (platform.args()->>'project')::uuid and p.archived_at is null)`

// POST W/organization/tools/move: one step, no review. Placement is organization only: it
// changes no data scope and no access, so the app's own version stays and only the
// placement counter rises. An owner of the app moves it (9.1; A3 of 19 November).
export function moveOnHome(context: Context, input: { toolId: string; projectId: string; expectedVersion: number }): Promise<Json> {
  return guarded(() => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, () => ({
    args: { app: input.toolId, project: input.projectId, expected: input.expectedVersion, how: { kind: 'direct', channel: context.caller.channel } },
    statements: [`with ${ME}, app as (
        select a.id, a.project_id, a.placement_version, ${APP_ROLE} as role
        from platform.apps a left join platform.projects p on p.workspace_id = a.workspace_id and p.id = a.project_id
        where a.workspace_id = ${W} and a.id = ${APP} and a.archived_at is null and a.deleted_at is null and p.archived_at is null),
      checked as (select case
        when coalesce((select role from app), '') <> 'owner' then platform.require(false, 'tool_unavailable')
        when not ${TARGET} then platform.require(false, 'project_unavailable')
        when (select placement_version from app) <> (platform.args()->>'expected')::int then platform.require(false, 'moved_elsewhere') end as ok),
      moved as (update platform.apps a set project_id = (platform.args()->>'project')::uuid, placement_version = a.placement_version + 1
        from checked where a.workspace_id = ${W} and a.id = ${APP} returning a.id, a.project_id, a.placement_version)
      select json_build_object('status', 'saved', 'toolId', m.id, 'projectId', m.project_id, 'version', m.placement_version,
        'log', platform.log('app.move', jsonb_build_object('from', (select project_id from app), 'to', m.project_id, 'placement', m.placement_version), m.id, how => platform.args()->'how')) as r
      from moved m`],
    // no row: the app does not exist, so the statement had nothing to check or move
    read: results => { const { log: _log, ...moved } = (results[0] ?? fail(...REFUSALS.tool_unavailable)) as Json; return moved },
  })))
}

export type CurrentApp = { id: string; name: string; version: number; archived: boolean; projectId: string | null; tables: { id: string; name: string }[] }

// One app as it is now, for the preparation of a change that only its owners make.
// Refuses a stale version at once, so a review is never shown for a change that cannot be applied.
export function currentApp(context: Context, appId: string, expected: number, projectId?: string | null): Promise<CurrentApp> {
  return guarded(() => runInWorkspace(context.db, context.session, context.workspaceId, {}, () => ({
    args: { app: appId, expected, project: projectId ?? null },
    statements: [`with ${ME}, app as (select a.*, ${APP_ROLE} as role from platform.apps a where a.workspace_id = ${W} and a.id = ${APP} and a.deleted_at is null),
      checked as (select case
        when (select role from app) is null then platform.require(false, 'component_not_found')
        when (select role from app) <> 'owner' then platform.require(false, 'app_owner_required')
        when (select version from app) <> (platform.args()->>'expected')::int then platform.require(false, 'component_changed')
        when (platform.args()->>'project') is not null and not ${TARGET} then platform.require(false, 'project_unavailable') end as ok)
      select json_build_object('id', a.id, 'name', a.name, 'version', a.version, 'archived', a.archived_at is not null, 'projectId', a.project_id,
        'tables', coalesce((select json_agg(distinct jsonb_build_object('id', t.id, 'name', t.label)) from platform.app_bindings b
          join platform.tables t on t.workspace_id = b.workspace_id and t.id = b.table_id where b.workspace_id = a.workspace_id and b.app_id = a.id), '[]'::json)) as r
      from app a, checked`],
    read: results => (results[0] ?? notFound('Component not found')) as CurrentApp,
  })))
}

// One change to an app row by one of its owners, checked against the version, with its
// log row. `before` runs first inside the statement (the plan's app limit on a restore).
export function changeApp(context: Context, args: Json, set: string, action: string, before = 'true'): Promise<Json> {
  return guarded(() => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, () => ({
    args,
    statements: [`with ${ME}, app as (select a.id, a.version, a.project_id, ${APP_ROLE} as role from platform.apps a where a.workspace_id = ${W} and a.id = ${APP} and a.deleted_at is null),
      checked as (select case
        when (select role from app) is null then platform.require(false, 'component_not_found')
        when (select role from app) <> 'owner' then platform.require(false, 'app_owner_required')
        when (select version from app) <> (platform.args()->>'expected')::int then platform.require(false, 'component_changed')
        when (platform.args()->>'project') is not null and not ${TARGET} then platform.require(false, 'project_unavailable')
        else ${before} end as ok),
      changed as (update platform.apps a set ${set}, version = a.version + 1, updated_at = now()
        from checked where a.workspace_id = ${W} and a.id = ${APP} returning a.*)
      select json_build_object('id', a.id, 'version', a.version,
        'log', platform.log('${action}', jsonb_build_object('name', a.name, 'project', a.project_id) || coalesce(platform.args()->'detail', '{}'::jsonb), a.id, how => platform.args()->'how')) as r
      from changed a`],
    read: results => { const { id, version } = (results[0] ?? notFound('Component not found')) as { id: string; version: number }; return { id, version } },
  })))
}
