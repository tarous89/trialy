// Access to one app (Appendix A, area Access): its people and roles, the team default,
// access requests, and sharing with people outside the organization. The caller's own role
// comes from the access snapshot; what concerns other people is decided inside the
// statement that changes it.
import crypto from 'node:crypto'
import { fail, invalid, notFound } from '../db/errors.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { runInWorkspace, type Context as Open } from '../records/context.js'
import { STATE_SQL, type AccessState } from '../access/state.js'
import { MEMBERS_SQL, membersAnswer, rank, roleGuards, SET_ROLE_SQL, SET_TEAM_DEFAULT_SQL, tableWarnings, type Role } from '../access/app-roles.js'
import { ASK_SQL, DECIDE_SQL, LIST_SQL as REQUESTS_SQL, ONE_SQL, openShape, ownShape, stillOpen, type Stored } from '../access/requests.js'
import { CONFIRM_SQL, LIST_SQL as SHARES_SQL, newToken, parseShare, PREPARE_SQL, REVIEW_SQL, REVOKE_SQL, shareGuards, sharedBindings, shareMailer } from '../access/sharing.js'

type Json = Record<string, unknown>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const uuid = (value: unknown, otherwise: () => never): string => (typeof value === 'string' && UUID.test(value) ? value : otherwise())
const appUnavailable = (): never => notFound('App unavailable')
const requestUnavailable = (): never => notFound('This request is not available')
// The caller's role on an app, as enforced: an archived or unknown app has none.
const roleOn = (open: Open, appId: string): Role | null => open.access.apps.get(appId)?.role ?? null
// Roles, requests and revocations are a person's own acts on the website (13.2).
const onWebsite = (context: Context): boolean => context.caller.channel === 'website' && context.caller.principal === 'person'
const personOnly = (context: Context, message: string): void => { if (!onWebsite(context)) fail(403, 'human_required', message) }

const inWorkspace = <T>(context: Context, write: boolean, build: (open: Open) => { args: Json; statements: string[]; read: (results: unknown[]) => T }): Promise<T> =>
  runInWorkspace(context.db, context.session, context.workspaceId, { write }, build)

define({
  // GET W/apps/:appId/members
  read_app_members: {
    scope: 'workspace',
    run: (context, input) => inWorkspace(context, false, open => {
      const appId = uuid(input.appId, appUnavailable)
      const mine = roleOn(open, appId) ?? appUnavailable()
      return { args: { app: appId }, statements: [MEMBERS_SQL], read: results => membersAnswer(results[0] as never, appId, mine, context.caller.userId) }
    }),
  },

  // POST W/apps/:appId/members {userId, role}
  set_app_role: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      personOnly(context, 'Sign in to TrialAgents yourself to change who can use an app')
      if (!['owner', 'editor', 'viewer', 'none'].includes(input.role)) invalid('role: Invalid option: expected one of "owner"|"editor"|"viewer"|"none"')
      if (typeof input.userId !== 'string' || !input.userId) invalid('userId: Invalid input: expected string')
      if (input.userId === context.caller.userId) fail(400, 'own_role', 'You cannot change your own role')
      return roleGuards(() => inWorkspace(context, true, open => {
        const appId = uuid(input.appId, appUnavailable)
        const mine = roleOn(open, appId) ?? appUnavailable()
        return {
          args: { grant: { app: appId, user: input.userId, role: input.role, mine } },
          // the second statement reads access as it is after the change, for the table warnings
          statements: [SET_ROLE_SQL, STATE_SQL],
          read: results => {
            const done = results[0] as { name: string; previous: string; role: string }
            return { appId, userId: input.userId, name: done.name, role: done.role, previous: done.previous, ...tableWarnings(results[1] as AccessState, open.catalog, appId, input.userId, done.role) }
          },
        }
      }))
    },
  },

  // POST W/apps/:appId/team-default {role}
  set_app_team_default: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      personOnly(context, 'Sign in to TrialAgents yourself to change who can use an app')
      if (!['editor', 'viewer', 'none'].includes(input.role)) invalid('role: Invalid option: expected one of "editor"|"viewer"|"none"')
      return inWorkspace(context, true, open => {
        const appId = uuid(input.appId, appUnavailable)
        const mine = roleOn(open, appId) ?? appUnavailable()
        if (mine !== 'owner') fail(403, 'app_owner_required', 'Only an owner of this app can change the team default')
        return {
          args: { app: appId, role: input.role }, statements: [SET_TEAM_DEFAULT_SQL],
          read: results => { const done = (results[0] ?? appUnavailable()) as { appId: string; teamDefault: string }; return { appId: done.appId, teamDefault: done.teamDefault } },
        }
      })
    },
  },

  // GET W/apps/:appId/access-requests
  // The open requests the caller may answer, and their own open request.
  read_app_access_requests: {
    scope: 'workspace',
    run: (context, input) => inWorkspace(context, false, open => {
      const appId = uuid(input.appId, appUnavailable)
      const mine = roleOn(open, appId)
      return {
        args: { app: appId }, statements: [REQUESTS_SQL],
        read: results => {
          const { available, requests } = results[0] as { available: boolean; requests: Stored[] }
          const own = requests.find(r => r.userId === context.caller.userId)
          return {
            appId, role: mine, available, mine: own ? ownShape(own) : null,
            requests: mine ? requests.filter(r => r.userId !== context.caller.userId && stillOpen(r)).map(r => openShape(r, mine)).filter(r => r.canApprove) : [],
          }
        },
      }
    }),
  },

  // request_app_access ← POST W/apps/:appId/access-requests {role, note}
  request_app_access: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      personOnly(context, 'Sign in to TrialAgents yourself to ask for access')
      if (input.role !== 'viewer' && input.role !== 'editor') invalid('role: Invalid option: expected one of "viewer"|"editor"')
      if (input.note !== undefined && input.note !== null && (typeof input.note !== 'string' || input.note.length > 500)) invalid('note: Too big: expected string to have <=500 characters')
      return roleGuards(() => inWorkspace(context, true, open => {
        const appId = uuid(input.appId, appUnavailable)
        if (rank(roleOn(open, appId)) >= rank(input.role)) fail(409, 'already_has_access', 'You already have this access')
        return {
          args: { ask: { app: appId, role: input.role, note: typeof input.note === 'string' ? input.note.trim() : '' } }, statements: [ASK_SQL],
          read: results => {
            const made = results[0] as { request: Stored } | undefined
            if (!made) fail(409, 'conflict', 'Your request was made at the same moment elsewhere. Refresh to see it.')
            // The people who can answer see the request in the app; the email to them is
            // the email module's work (phase 4) and is not sent yet.
            return { ...ownShape(made!.request), emailed: false }
          },
        }
      })).catch(error => { if ((error as Error).message === 'request_limit') fail(429, 'request_limit', 'You asked several times today. Please try again tomorrow.'); throw error })
    },
  },

  // read_app_access_request ← GET W/apps/:appId/access-requests/:requestId
  // One request, open or answered: for the person who asked and for those who may answer it.
  read_app_access_request: {
    scope: 'workspace',
    run: (context, input) => inWorkspace(context, false, open => {
      const appId = uuid(input.appId, requestUnavailable), requestId = uuid(input.requestId, requestUnavailable)
      const mine = roleOn(open, appId)
      return {
        args: { app: appId, request: requestId }, statements: [ONE_SQL],
        read: results => {
          const found = results[0] as Stored | undefined
          if (found?.userId === context.caller.userId) return ownShape(found)
          if (!found || rank(mine) < rank(found.role)) return requestUnavailable()
          return openShape(found, mine)
        },
      }
    }),
  },

  // POST W/apps/:appId/access-requests/:requestId {approve}
  decide_app_access_request: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      personOnly(context, 'Sign in to TrialAgents yourself to answer a request')
      if (typeof input.approve !== 'boolean') invalid(`approve: Invalid input: expected boolean, received ${input.approve === undefined ? 'undefined' : typeof input.approve}`)
      return roleGuards(() => inWorkspace(context, true, open => {
        const appId = uuid(input.appId, requestUnavailable), requestId = uuid(input.requestId, requestUnavailable)
        const mine = roleOn(open, appId) ?? requestUnavailable()
        return {
          args: { decision: { app: appId, request: requestId, approve: input.approve, mine } },
          statements: [DECIDE_SQL, STATE_SQL],
          read: results => {
            const done = (results[0] ?? requestUnavailable()) as { request: Stored; alreadyHandled: boolean; granted: boolean }
            const shown = openShape(done.request, mine)
            if (done.alreadyHandled) return { ...shown, alreadyHandled: true }
            const tables = done.granted ? tableWarnings(results[1] as AccessState, open.catalog, appId, done.request.userId, done.request.role) : { blockedTables: [], readOnlyTables: [] }
            return { ...shown, alreadyHandled: false, ...tables }
          },
        }
      }))
    },
  },

  // GET W/app-services/sharing/:appId
  list_app_shares: {
    scope: 'workspace',
    run: (context, input) => inWorkspace(context, false, open => {
      const appId = uuid(input.appId, appUnavailable)
      const mine = roleOn(open, appId) ?? appUnavailable()
      if (mine !== 'owner') fail(403, 'app_owner_required', 'Only an owner of this app can manage its shares')
      return { args: { app: appId }, statements: [SHARES_SQL], read: results => results[0] }
    }),
  },

  // POST W/app-services/sharing/prepare {appId, appVersion, kind, email?, mode, days, reviewedSource}
  // Saves nothing but the review; an assistant may prepare, a person confirms.
  prepare_app_sharing: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      const { workspaceId: _workspace, ...rest } = input
      const config = parseShare(rest)
      if (config.kind === 'email' && !shareMailer()) fail(503, 'capability_unavailable', 'Invitations by email are not available yet. Share a public link instead.')
      const id = crypto.randomUUID()
      return shareGuards(() => inWorkspace(context, true, open => {
        const mine = roleOn(open, config.appId) ?? notFound('Component not found')
        if (mine !== 'owner') fail(403, 'app_owner_required', 'Only an owner of this app can share it')
        return {
          args: { share: { id, body: { ...config, bindings: sharedBindings(open.catalog, config) } } }, statements: [PREPARE_SQL],
          read: results => ({
            ...(results[0] as Json), status: 'review_required',
            reviewUrl: `${context.platform.origin}/?tab=apps&workspaceId=${context.workspaceId}&serviceReview=${id}`,
          }),
        }
      }))
    },
  },

  // GET W/app-services/reviews/:reviewId
  // Sharing reviews; the automation kinds of this operation come with automations.
  read_app_service_review: {
    scope: 'workspace',
    run: (context, input) => inWorkspace(context, false, () => ({
      args: { review: uuid(input.reviewId, () => notFound('Review unavailable')) }, statements: [REVIEW_SQL],
      read: results => results[0] ?? notFound('Review unavailable'),
    })),
  },

  // POST W/app-services/reviews/:reviewId/confirm {digest, confirmed}
  confirm_app_service_review: {
    scope: 'workspace', write: true,
    run: async (context, input) => {
      // A person confirms: on the website, or in the panel with an approval token (13.2).
      const { channel } = context.caller
      if (channel === 'conversation-chatgpt' || channel === 'conversation-claude') fail(403, 'human_required', 'A person approves this change in TrialAgents')
      if (channel !== 'website' && !context.approval) fail(403, 'approval_required', 'Approve this change in TrialAgents')
      if (input.confirmed !== true) invalid('confirmed: Invalid input: expected true')
      const reviewId = uuid(input.reviewId, () => fail(409, 'share_review', 'Sharing review unavailable'))
      const { token, hash } = newToken()
      const how = { kind: 'approval', preview: reviewId, channel, ...(context.approval ? { token: context.approval.tokenId } : {}) }
      const done = await shareGuards(() => inWorkspace(context, true, () => ({
        args: { confirm: { review: reviewId, digest: String(input.digest ?? ''), tokenHash: hash }, how }, statements: [CONFIRM_SQL],
        read: results => (results[0] ?? fail(409, 'share_review', 'Sharing review unavailable')) as { result: Json; created: boolean; appName: string; days: number },
      })))
      // Already confirmed: the stored answer, which never holds the link.
      if (!done.created) return done.result
      if (done.result.kind === 'public') return { ...done.result, url: `${context.platform.origin}/shared-app#${token}` }
      await shareMailer()?.({
        workspaceId: context.workspaceId, shareId: String(done.result.id), to: String(done.result.email), appName: done.appName, days: done.days,
        link: `${context.platform.origin}/join-app#${token}`, sentBy: context.caller.userId,
      })
      return done.result
    },
  },

  // POST W/app-services/sharing/:shareId/revoke
  revoke_app_share: {
    scope: 'workspace', write: true,
    run: (context, input) => {
      personOnly(context, 'Sign in to TrialAgents yourself to revoke a share')
      return shareGuards(() => inWorkspace(context, true, () => ({
        args: { share: uuid(input.shareId, () => notFound('Share unavailable')) }, statements: [REVOKE_SQL],
        read: results => ({ revoked: (results[0] as { revoked: boolean }).revoked }),
      })))
    },
  },
})
