// Projects (Appendix A: list_workspace_projects and the change kinds create_node,
// rename_node, archive_node). "node" is the interface's legacy name for a project. An
// organization owner manages projects; every member sees them.
import { fail, invalid, notFound, stateOf, STATE } from '../db/errors.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { runInWorkspace } from '../records/context.js'
import { definePreviews } from '../previews/core.js'

type Json = Record<string, unknown>
const ISO = (column: string) => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const W = "(platform.args()->>'workspace')::uuid"

// The row the interface reads. allowed_users and ai_enabled are constants: access is
// per app and per table now (9.1), never per project.
const NODE = `json_build_object('id', p.id, 'workspace_id', p.workspace_id, 'kind', 'project', 'name', p.name, 'parent_id', null, 'version', p.version,
  'created_at', ${ISO('p.created_at')}, 'allowed_users', null, 'ai_enabled', true, 'archived', p.archived_at is not null, 'description', p.description,
  'effective_archived', p.archived_at is not null)`

const ownerOnly = (open: { access: { orgRole: string | null } }): void => {
  if (open.access.orgRole !== 'owner') fail(403, 'workspace_scope', 'Only an organization owner can organize projects')
}

const name = (value: unknown): string => {
  const out = typeof value === 'string' ? value.trim() : ''
  if (out.length < 1) invalid('name: Too small: expected string to have >=1 characters')
  if (out.length > 120) invalid('name: Too big: expected string to have <=120 characters')
  return out
}
const description = (value: unknown): string => {
  if (value !== undefined && typeof value !== 'string') invalid('description: Invalid input: expected string')
  if (typeof value === 'string' && value.length > 2000) invalid('description: Too big: expected string to have <=2000 characters')
  return typeof value === 'string' ? value.trim() : ''
}
const version = (value: unknown): number => (Number.isInteger(value) ? Number(value) : invalid('expectedVersion: Invalid input: expected number'))
const projectId = (value: unknown): string => (typeof value === 'string' && /^[0-9a-f-]{36}$/i.test(value) ? value : invalid('nodeId: Invalid UUID'))

// Guards raised inside the statement name the project, as the interface's messages do.
async function guarded<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (stateOf(error) === STATE.guard && (error as Error).message === 'stale_version') fail(409, 'stale_version', 'Project changed')
    if (stateOf(error) === STATE.guard && (error as Error).message === 'not_found') notFound('Project not found')
    throw error
  }
}

// Reads one project as it is now, for a preparation: refuses a stale version at once.
async function current(context: Context, id: string, expected: number): Promise<{ name: string; version: number; archived: boolean; apps: { id: string; name: string; version: number; archived: boolean }[] }> {
  return guarded(() => runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
    ownerOnly(open)
    return {
      args: { project: id, expected },
      statements: [`select json_build_object('name', p.name, 'version', p.version, 'archived', p.archived_at is not null,
          'apps', coalesce((select json_agg(json_build_object('id', a.id, 'name', a.name, 'version', a.version, 'archived', a.archived_at is not null) order by a.name)
            from platform.apps a where a.workspace_id = p.workspace_id and a.project_id = p.id), '[]'::json)) as r
        from (select 1) one left join platform.projects p on p.workspace_id = ${W} and p.id = (platform.args()->>'project')::uuid
        where platform.require_version(p.version, (platform.args()->>'expected')::int)`],
      read: results => results[0] as never,
    }
  }))
}

// One changing statement with its log row, as an owner, checked against the version.
const change = (context: Context, args: Json, set: string, action: string): Promise<Json> =>
  guarded(() => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
    ownerOnly(open)
    return {
      args,
      statements: [`with was as (select p.version from (select 1) one left join platform.projects p on p.workspace_id = ${W} and p.id = (platform.args()->>'project')::uuid
            where platform.require_version(p.version, (platform.args()->>'expected')::int)),
          p as (update platform.projects p set ${set}, version = p.version + 1 from was where p.workspace_id = ${W} and p.id = (platform.args()->>'project')::uuid returning p.*)
        select json_build_object('id', p.id, 'version', p.version, 'log', platform.log('${action}', jsonb_build_object('project', p.id, 'name', p.name) || coalesce(platform.args()->'detail', '{}'::jsonb), how => platform.args()->'how')) as r from p`],
      read: results => { const { id, version } = results[0] as { id: string; version: number }; return { id, version } },
    }
  }))

const approvedBy = (context: Context, previewId: string): Json => ({ kind: 'approval', preview: previewId, channel: context.caller.channel, ...(context.approval ? { token: context.approval.tokenId } : {}) })

define({
  // GET W/organization
  list_workspace_projects: {
    scope: 'workspace',
    run: context => runInWorkspace(context.db, context.session, context.workspaceId, {}, () => ({
      args: {},
      statements: [`select coalesce(json_agg(${NODE} order by p.created_at, p.id), '[]'::json) as r from platform.projects p where p.workspace_id = ${W}`],
      read: results => ({ workspaceId: context.workspaceId, workspaceFoundation: true, nodes: results[0] }),
    })),
  },
})

definePreviews('workspace', {
  create_node: {
    prepare: async (context, operation) => {
      if (operation.nodeKind !== undefined && operation.nodeKind !== 'project') invalid('nodeKind: Invalid input: expected "project"')
      if (operation.initialAccess !== undefined) invalid('Projects are visible to workspace members. Set access on each app instead.')
      const prepared = { kind: 'create_node', nodeKind: 'project', name: name(operation.name), description: description(operation.description), parentId: null }
      await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => { ownerOnly(open); return { args: {}, statements: ['select to_json(1) as r'], read: () => null } })
      return { operation: prepared }
    },
    apply: (context, operation, preview) => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
      ownerOnly(open)
      return {
        args: { project: { name: operation.name, description: operation.description }, how: approvedBy(context, preview.id) },
        statements: [`with p as (insert into platform.projects(workspace_id, name, description) select ${W}, a->>'name', a->>'description' from (select platform.args()->'project' as a) x returning *)
          select json_build_object('id', p.id, 'version', p.version, 'log', platform.log('project.create', jsonb_build_object('project', p.id, 'name', p.name), how => platform.args()->'how')) as r from p`],
        read: results => { const { id, version } = results[0] as { id: string; version: number }; return { id, version } },
      }
    }),
  },

  rename_node: {
    prepare: async (context, operation) => {
      const prepared = { kind: 'rename_node', nodeId: projectId(operation.nodeId), expectedVersion: version(operation.expectedVersion), name: name(operation.name), description: description(operation.description) }
      await current(context, prepared.nodeId, prepared.expectedVersion)
      return { operation: prepared }
    },
    apply: (context, operation, preview) => change(context,
      { project: operation.nodeId, expected: operation.expectedVersion, name: operation.name, description: operation.description, how: approvedBy(context, preview.id) },
      "name = platform.args()->>'name', description = platform.args()->>'description'", 'project.rename'),
  },

  // Archiving a project keeps its apps and all data; its apps leave Home with it and come
  // back when it is restored.
  archive_node: {
    prepare: async (context, operation) => {
      if (typeof operation.archived !== 'boolean') invalid('archived: Invalid input: expected boolean')
      if (typeof operation.reason !== 'string') invalid('reason: Invalid input: expected string, received undefined')
      const prepared = { kind: 'archive_node', nodeId: projectId(operation.nodeId), expectedVersion: version(operation.expectedVersion), archived: operation.archived, reason: (operation.reason as string).trim().slice(0, 500) }
      const now = await current(context, prepared.nodeId, prepared.expectedVersion)
      return {
        operation: prepared,
        shown: { projectArchive: {
          nodeId: prepared.nodeId, name: now.name, archived: prepared.archived,
          nodes: [{ id: prepared.nodeId, name: now.name, kind: 'project', version: now.version, archived: now.archived }],
          components: now.apps, scopes: [], schedules: [],
          consequence: prepared.archived ? 'All data is kept. The project and its apps leave Home until the project is restored.' : 'The project and its apps return to Home.',
        } },
      }
    },
    apply: (context, operation, preview) => change(context,
      { project: operation.nodeId, expected: operation.expectedVersion, archived: operation.archived, detail: { reason: operation.reason }, how: approvedBy(context, preview.id) },
      "archived_at = case when (platform.args()->>'archived')::boolean then coalesce(p.archived_at, now()) else null end",
      operation.archived ? 'project.archive' : 'project.restore'),
  },
})
