// Apps home and the apps list (Appendix A, area "Apps home"). The names in the comments
// are the addresses the interface used before the transport was replaced; `W` stands for
// /api/workspaces/:workspaceId.
import { fail, notFound } from '../db/errors.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { runInWorkspace } from '../records/context.js'
import { homeQuery, homeRevision, readHome } from '../home/home.js'
import { cards, homeSnapshots } from '../home/snapshots.js'
import { listApps, moveOnHome } from '../home/apps.js'
import { confirmed, flag, integer, known, oneOf, uuid } from '../home/input.js'

// A change to where an app sits is a person's step: a model-visible tool never makes it (13.2 item 5).
const personOnly = (context: Context): void => {
  if (context.caller.channel.startsWith('conversation-')) fail(403, 'human_required', 'A person does this in TrialAgents')
}

// Reaches the workspace or answers "not found"; for answers that hold nothing of the workspace.
const inWorkspace = <T>(context: Context, read: (owner: boolean) => T): Promise<T> =>
  runInWorkspace(context.db, context.session, context.workspaceId, {}, open => ({ args: {}, statements: ['select to_json(1) as r'], read: () => read(open.access.orgRole === 'owner') }))

define({
  // POST /api/account/home {offset, limit, query, projectId, kind, sort}; the website's
  // first paint sends the same as GET /api/account/home[?…]. One control-plane flight.
  read_account_home: { scope: 'account', run: (context, input) => readHome(context.db, context.session, homeQuery(input)) },

  // GET /api/account/home/revision. The 30-second re-check: counters only, one flight.
  check_account_home: { scope: 'account', run: context => homeRevision(context.db, context.session) },

  // POST /api/account/home/snapshots {items: [{workspaceId, id}]}. One flight per workspace named.
  read_home_snapshots: { scope: 'account', run: (context, input) => homeSnapshots(context.db, context.session, cards(input)) },

  // GET W/organization/components[?projectId&includeArchived]. As the address always did,
  // archived apps are listed (for their owners) unless includeArchived is false.
  list_project_components: {
    scope: 'workspace',
    run: (context, input) => {
      known(input, ['projectId', 'includeArchived'])
      return listApps(context, {
        projectId: input.projectId === undefined ? undefined : uuid(input.projectId, 'projectId'),
        includeArchived: input.includeArchived === undefined ? true : flag(input.includeArchived, 'includeArchived'),
      })
    },
  },

  // POST W/organization/tools/move {toolId, source, projectId, expectedVersion, confirmed}.
  // expectedVersion is the placement version Home answered, not the app's version.
  move_tool: {
    scope: 'workspace', write: true,
    run: async (context, input) => {
      known(input, ['toolId', 'source', 'projectId', 'expectedVersion', 'confirmed'])
      const toolId = uuid(input.toolId, 'toolId')
      const source = oneOf(input.source, 'source', ['component', 'function', 'collection', 'legacy'] as const)
      const projectId = input.projectId === null ? null : uuid(input.projectId, 'projectId')
      const expectedVersion = integer(input.expectedVersion, 'expectedVersion', 0, 2_147_483_647)
      confirmed(input.confirmed)
      personOnly(context)
      // Functions, shared links and scheduled jobs are no longer on Home: only apps move.
      if (source !== 'component') return fail(404, 'tool_unavailable', 'App is unavailable. Refresh Home.')
      if (!projectId) return fail(400, 'project_required', 'Choose a project for this app')
      return moveOnHome(context, { toolId, projectId, expectedVersion })
    },
  },

  // The three reads below belong to the older Projects panel, which the panel in ChatGPT
  // and Claude still opens when a person adds a project. What they showed is not part of
  // the Platform any more; they keep their keys so that the panel loads.

  // GET W/organization/scopes. Capture scopes are not rebuilt: there are none.
  list_maintenance_scopes: { scope: 'workspace', run: context => inWorkspace(context, () => []) },

  // DELETE W/organization/scopes/:scopeId
  revoke_maintenance_scope: {
    scope: 'workspace', write: true,
    run: async (context, input) => { uuid(input.scopeId, 'scopeId'); await inWorkspace(context, () => null); return notFound('Maintenance scope not found') },
  },

  // GET W/organization/operational-status. Organization owners; the worker's own figures
  // (heartbeat, text extraction, stored files) arrive with the worker and the documents.
  read_operational_status: {
    scope: 'workspace',
    run: context => inWorkspace(context, owner => {
      if (!owner || context.caller.principal !== 'person') fail(403, 'owner_required', 'Human owner required')
      return {
        checkedAt: new Date().toISOString(), database: 'reachable',
        worker: { heartbeat_at: null, last_success_at: null, last_error_at: null, status: 'no_recent_heartbeat' },
        runs: [], extraction: [], originals: { count: 0, bytes: '0' },
        meaning: 'Operational indicators, not backup verification.',
      }
    }),
  },
})
