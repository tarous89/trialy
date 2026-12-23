// The Access page (Appendix A; 9.1): the grid of projects, apps, tables and assistants,
// what the people of a workspace may reach, and the assistant levels. An organization
// owner manages access; a member reads their own. Roles on one app, access requests and
// app sharing are in access-apps.ts.
import crypto from 'node:crypto'
import { fail, forbidden, notFound } from '../db/errors.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { runInWorkspace, type Context as Open } from '../records/context.js'
import { accountWorkspaces } from '../account/organizations.js'
import { NAME, IN_WORKSPACE, STATE_SQL, W, type AccessState } from '../access/state.js'
import { grid, gridConnections, gridPeople, gridTools, listAccessResources } from '../access/grid.js'
import { gridGuards, parseBatch, planGrid, SAVE_SQL, VERSION_SQL } from '../access/grid-save.js'
import { LEVELS_SQL, levelsAnswer, parseLevels, SET_MAXIMUM_SQL, SET_MINE_SQL } from '../access/levels.js'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const isOwner = (open: Open): boolean => open.access.orgRole === 'owner'
// Access is changed by a person on the website (13.2): never by an assistant, never in the panel.
const onWebsite = (context: Context): boolean => context.caller.channel === 'website' && context.caller.principal === 'person'

// One read of everything that decides access, in the flight that validates the caller.
const withState = <T>(context: Context, use: (state: AccessState, open: Open) => T): Promise<T> =>
  runInWorkspace(context.db, context.session, context.workspaceId, {}, open => ({ args: {}, statements: [STATE_SQL], read: results => use(results[0] as AccessState, open) }))

// The rules as stored, in the grid's words: who is allowed or denied what.
function storedRules(state: AccessState) {
  const allow = (yes: boolean) => (yes ? 'allow' : 'deny')
  return [
    ...state.appMembers.map(m => ({ kind: 'tool', read: allow(m.role !== 'none'), write: allow(m.role === 'owner' || m.role === 'editor'), subject: m.user_id, resourceId: m.app_id })),
    ...state.apps.filter(a => a.team_default_role !== 'editor').map(a => ({ kind: 'tool', read: allow(a.team_default_role !== 'none'), write: 'deny', subject: 'all', resourceId: a.id })),
    ...state.tableAccess.map(r => ({ kind: r.table_id ? 'table' : 'database', read: allow(r.level !== 'none'), write: allow(r.level === 'edit'), subject: r.user_id ?? 'all', resourceId: r.table_id ?? state.workspace.id })),
  ]
}

// An assistant (or the panel) cannot save access: the batch is kept for the owner, who
// opens it on the website, sees it in the grid and saves it there.
async function keepDraft(context: Context, batch: ReturnType<typeof parseBatch>): Promise<{ reviewUrl: string; saved: false }> {
  const id = crypto.randomUUID()
  const digest = crypto.createHash('sha256').update(JSON.stringify(batch)).digest('hex')
  await runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
    if (!isOwner(open)) fail(403, 'owner_required', 'Only the account owner can change access')
    // An assistant limited to less than Edit cannot propose to widen anyone's access, its own included.
    if (open.access.assistant && (open.access.assistant.data !== 'edit' || open.access.assistant.apps !== 'edit')) forbidden('This assistant cannot propose access changes')
    planGrid(batch, open.catalog, open.access.apps, context.workspaceId)      // refuses now what could not be saved later
    return {
      args: { draft: { id, batch, digest } },
      statements: [`with p as (insert into platform.previews(id, workspace_id, user_id, principal, kind, operation, digest, access_version, schema_version, expires_at)
        select (d->>'id')::uuid, ${W}, platform.args()->>'user', platform.args()->>'principal', 'access_grid', d->'batch', d->>'digest',
          (platform.request_workspace()->>'accessVersion')::bigint, (platform.request_workspace()->>'schemaVersion')::bigint, now() + interval '1 day'
        from (select platform.args()->'draft' as d) x returning id) select to_json(id) as r from p`],
      read: () => null,
    }
  })
  const url = new URL(context.platform.origin)
  url.searchParams.set('tab', 'access-control'); url.searchParams.set('workspaceId', context.workspaceId); url.searchParams.set('accessReview', id)
  return { reviewUrl: url.toString(), saved: false }
}

const levelsOf = (context: Context, write?: { sql: string; levels: unknown; ownerOnly?: string }) =>
  runInWorkspace(context.db, context.session, context.workspaceId, { write: !!write }, open => {
    if (write?.ownerOnly && !isOwner(open)) fail(403, 'owner_required', write.ownerOnly)
    return {
      args: write ? { levels: write.levels } : {},
      // the levels are read after the change, in the same flight
      statements: write ? [write.sql, LEVELS_SQL] : [LEVELS_SQL],
      read: results => levelsAnswer(results[results.length - 1] as never, context.caller.userId, onWebsite(context)),
    }
  })

define({
  // GET /api/account/access
  read_access_directory: {
    scope: 'account',
    run: async context => ({ workspaces: (await accountWorkspaces(context.db, context.caller.userId)).map(w => ({ id: w.id, name: w.name, owned: w.role === 'owner' })) }),
  },

  // GET W/access-grid?subject=
  read_access_grid: {
    scope: 'workspace',
    run: (context, input) => withState(context, (state, open) => grid(state, open.catalog, context.caller.userId, input.subject)),
  },

  // GET W/access-grid/reviews/:reviewId
  read_access_grid_draft: {
    scope: 'workspace',
    run: (context, input) => runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
      if (!isOwner(open)) fail(403, 'owner_required', 'Only the owner can review access')
      if (typeof input.reviewId !== 'string' || !UUID.test(input.reviewId)) notFound('Access review expired or unavailable')
      return {
        args: { review: input.reviewId },
        statements: [`select p.operation as r from platform.previews p where p.id = (platform.args()->>'review')::uuid and p.workspace_id = ${W}
          and p.user_id = platform.args()->>'user' and p.kind = 'access_grid' and p.expires_at > now() and p.discarded_at is null`],
        read: results => (results[0] ? parseBatch(results[0]) : notFound('Access review expired or unavailable')),
      }
    }),
  },

  // POST W/access-grid {batch}
  save_access_grid: {
    scope: 'workspace', write: true,
    run: async (context, input) => {
      const batch = parseBatch(input.batch)
      if (!onWebsite(context)) return keepDraft(context, batch)
      return gridGuards(() => runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
        if (!isOwner(open)) fail(403, 'owner_required', 'Only the account owner can change access')
        return {
          args: { grid: planGrid(batch, open.catalog, open.access.apps, context.workspaceId) },
          statements: [SAVE_SQL, VERSION_SQL],
          read: results => ({ saved: true, version: Number(results[1]) }),
        }
      }))
    },
  },

  // GET W/effective-access
  read_effective_access: {
    scope: 'workspace',
    run: context => withState(context, (state, open) => {
      const base = { workspaceId: context.workspaceId, version: Number(state.workspace.accessVersion) }
      if (!isOwner(open)) return { ...base, canManage: false, people: [], connections: gridConnections(state, false), message: 'Your access is managed by the account owner.' }
      const tables = [...open.catalog.tables.values()].filter(t => !t.archived).sort((a, b) => a.label.localeCompare(b.label))
      return {
        ...base, canManage: true, people: gridPeople(state),
        tables: tables.map(t => ({ id: t.id, name: t.label, fields: t.columns.map(c => ({ key: c.key, name: c.label })) })),
        projects: state.projects.map(p => ({ id: p.id, name: p.name, parent_id: null })),
        // manifest and source_access described the old app format; every app reaches data through its bindings now
        tools: gridTools(state, open.catalog).map(t => ({ ...t, project_id: state.apps.find(a => a.id === t.id)?.project_id ?? null, manifest: null, source_access: 'bindings' })),
        rules: storedRules(state),
        connections: gridConnections(state),
      }
    }),
  },

  // GET W/organization/sharing-members
  list_project_sharing_members: {
    scope: 'workspace',
    run: context => runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
      if (!isOwner(open)) fail(403, 'workspace_scope', 'Workspace organization currently requires full workspace access')
      return {
        args: {},
        statements: [`select coalesce(json_agg(json_build_object('id', p.user_id, 'name', ${NAME}) order by ${NAME}, p.user_id), '[]'::json) as r from platform.org_people() p where ${IN_WORKSPACE}`],
        read: results => results[0],
      }
    }),
  },

  // GET W/assistant-levels
  read_assistant_levels: { scope: 'workspace', run: context => levelsOf(context) },

  // POST W/assistant-levels/organization {assistant, data, apps}
  set_assistant_maximum: {
    scope: 'workspace', write: true,
    run: async (context, input) => {
      const levels = parseLevels(input)
      if (!onWebsite(context)) fail(403, 'human_required', 'Sign in to TrialAgents yourself to change what assistants may do')
      // the database function refuses a non-owner by itself; this gives the interface's sentence
      return levelsOf(context, { sql: SET_MAXIMUM_SQL, levels, ownerOnly: 'Only an organization owner can change what assistants may do for everyone' })
    },
  },

  // POST W/assistant-levels/mine {assistant, data, apps}
  set_my_assistant_limit: {
    scope: 'workspace', write: true,
    run: async (context, input) => {
      const levels = parseLevels(input)
      if (!onWebsite(context)) fail(403, 'human_required', 'Sign in to TrialAgents yourself to change your assistant limit')
      return levelsOf(context, { sql: SET_MINE_SQL, levels })
    },
  },

  // list_invitation_resources ← GET W/invitations/resources
  // What the invitation dialog offers to grant: the owner's grid rows.
  list_invitation_resources: {
    scope: 'workspace',
    run: context => withState(context, (state, open) => {
      if (!isOwner(open) || !onWebsite(context)) fail(403, 'owner_required', 'Human owner required')
      return listAccessResources(state, open.catalog, context.caller.userId)
    }),
  },
})
