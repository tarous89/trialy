// Account operations: who is signed in, their workspaces, the team, invitations and the
// subscription. The names in the comments are the addresses the interface used before the
// transport was replaced (Appendix A §3a, §3b); responses keep those keys.
import { fail, invalid, notFound } from '../db/errors.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { accountWorkspaces, addWorkspace, initializeAccount, renameOrganization, type WorkspaceRow } from '../account/organizations.js'
import { listMembers, previewRemoval, removeMember, setOrganizationRole } from '../account/members.js'
import { acceptInvitation, createInvitation, listInvitations, readInvitation, revokeInvitation, type Invitation } from '../account/invitations.js'
import { readSubscription } from '../account/subscription.js'
import { changePlan, finishCheckout, openPortal, startCheckout } from '../account/billing.js'
import { readPlans } from '../account/plans.js'

// `ai_enabled` is read by the interface's workspace switcher; assistants are limited by
// the two levels of 9.1 rule 5 now, never switched off per workspace.
const workspaceRows = (rows: WorkspaceRow[]) => rows.map(row => ({ ...row, ai_enabled: true }))

const userOf = ({ caller }: Context) => ({
  id: caller.userId, email: caller.email, first_name: caller.firstName, last_name: caller.lastName,
  name: [caller.firstName, caller.lastName].filter(Boolean).join(' ') || caller.email,
})

const text = (value: unknown, field: string, max: number): string => {
  const out = typeof value === 'string' ? value.trim() : ''
  if (!out || out.length > max) invalid(`${field}: expected 1 to ${max} characters`, { field })
  return out
}

// The invitation row as the Team page reads it.
const invitationRow = (i: Invitation) => ({
  id: i.id, label: i.label, role: (i.grants as { general?: string }).general ?? i.role, allowed_types: null,
  expires_at: i.expiresAt, revoked_at: i.revokedAt, accepted_by: i.acceptedBy, accepted_at: i.acceptedAt,
})

const billingOf = (context: Context) => context.platform.billing ?? fail(503, 'subscription_unavailable', 'Subscriptions are temporarily unavailable. Please contact support.')

// The organization an account operation is about: the one of the given workspace, else
// the first organization the person owns.
async function organizationOf(context: Context, input: { workspaceId?: string; organizationId?: string }): Promise<{ id: string; name: string; role: string; workspaceId: string }> {
  const rows = await accountWorkspaces(context.db, context.caller.userId)
  const row = input.organizationId && input.workspaceId ? rows.find(r => r.id === input.workspaceId && r.organizationId === input.organizationId)
    : input.organizationId ? rows.find(r => r.organizationId === input.organizationId)
    : input.workspaceId ? rows.find(r => r.id === input.workspaceId)
    : rows.find(r => r.role === 'owner') ?? rows[0]
  if (!row) return notFound('Organization not found')
  return { id: row.organizationId, name: row.organization, role: row.role, workspaceId: row.id }
}

define({
  // GET /api/config. No session needed.
  read_config: { scope: 'account', public: true, run: async ({ platform }) => ({ frameUrl: platform.frameUrl, simpleApps: true, brand: platform.brand, demo: false }) },

  // GET /api/me. The CSRF token of the session travels in this answer (5.2).
  me: { scope: 'account', run: async context => ({ user: userOf(context), csrf: context.caller.csrf ?? null, workspaces: workspaceRows(await accountWorkspaces(context.db, context.caller.userId)) }) },

  // The panel's name for the same list.
  list_workspaces: { scope: 'account', run: async context => ({ workspaces: workspaceRows(await accountWorkspaces(context.db, context.caller.userId)) }) },

  // POST /api/account/initialize and the panel's initialize_account (5.3).
  initialize_account: {
    scope: 'account', write: true,
    run: async context => ({
      authenticated: true,
      workspaces: workspaceRows(await initializeAccount(context.db, { userId: context.caller.userId, firstName: context.caller.firstName, organization: context.caller.organization })),
    }),
  },

  // POST /api/workspaces {name}
  create_workspace: { scope: 'account', write: true, website: true, run: (context, input) => addWorkspace(context.db, context.caller.userId, { name: input.name, organizationId: input.organizationId }) },

  // POST /api/account/profile {firstName, lastName}. The name lives in the shared account.
  save_profile: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      const firstName = text(input.firstName, 'firstName', 100), lastName = text(input.lastName, 'lastName', 100)
      await context.platform.accounts.saveName(context.caller.userId, firstName, lastName)
      return { id: context.caller.userId, name: `${firstName} ${lastName}`, email: context.caller.email, first_name: firstName, last_name: lastName }
    },
  },

  // Settings, Profile: an owner names the organization {organizationId|workspaceId, name}.
  rename_organization: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      const organization = await organizationOf(context, input)
      if (organization.role !== 'owner') fail(403, 'owner_required', 'Only organization owners can rename the organization')
      return renameOrganization(context.db, context.caller.userId, organization.id, text(input.name, 'name', 120))
    },
  },

  // POST /api/support {subject, message}
  send_support: {
    scope: 'account', write: true,
    run: async (context, input) => ({ id: await context.platform.accounts.support(context.caller, text(input.subject, 'subject', 160), text(input.message, 'message', 5000)) }),
  },

  // GET /api/account/subscription. Owners only, on the website only (5.4).
  read_subscription: {
    scope: 'account', website: true,
    run: async (context, input) => {
      const organization = await organizationOf(context, input)
      if (organization.role !== 'owner') fail(403, 'owner_required', 'Only organization owners can manage billing')
      // Returning from checkout applies the subscription before the page reads the plan.
      if (typeof input.session === 'string' && context.platform.billing) {
        await finishCheckout(context.db, context.platform.billing, context.caller.userId, organization.id, input.session).catch(() => null)
      }
      return readSubscription(context.db, context.caller.userId, organization, context.platform.billing)
    },
  },

  // POST /api/account/subscription/checkout {plan}
  start_subscription_checkout: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      const org = await organizationOf(context, input)
      return startCheckout(context.db, billingOf(context), context.caller, org.id, String(input.plan ?? ''), org.workspaceId)
    },
  },

  // POST /api/account/subscription/change {plan}: Startup and Business, in place, prorated.
  change_subscription_plan: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      const org = await organizationOf(context, input)
      return changePlan(context.db, billingOf(context), context.caller.userId, org.id, String(input.plan ?? ''))
    },
  },

  // POST /api/account/subscription/enterprise: tells the TrialAgents team, who get in touch.
  // Once a day per organization; later requests answer that the team already knows.
  request_enterprise_plan: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      const org = await organizationOf(context, input)
      if (org.role !== 'owner') fail(403, 'owner_required', 'Only organization owners can manage billing')
      const [recent] = await context.db.run("select 1 from platform.org_audit where org_id = $1 and action = 'enterprise.request' and at > now() - interval '1 day' limit 1", [org.id])
      if (!recent) {
        const { current } = await readPlans(context.db, context.caller.userId, org.id)
        const u = current.usage
        const accounts = context.platform.accounts
        const tell = (message: string) => accounts.sales ? accounts.sales(context.caller, message) : accounts.support(context.caller, 'Enterprise plan request', message)
        await tell(
          `${context.caller.email} asked about the Enterprise plan for the organization "${org.name}" (${org.id}).\n` +
          `Current plan: ${current.plan}. Use: ${u.members} members, ${u.apps} apps, ${u.externalEmails} external emails today.\n` +
          (typeof input.message === 'string' && input.message.trim() ? `\nMessage: ${text(input.message, 'message', 2000)}\n` : ''))
        await context.db.run("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'enterprise.request', $3::jsonb)",
          [org.id, context.caller.userId, JSON.stringify({ plan: current.plan })])
      }
      return { requested: true, email: context.caller.email }
    },
  },

  // POST /api/account/subscription/portal
  open_subscription_portal: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      const org = await organizationOf(context, input)
      return openPortal(context.db, billingOf(context), context.caller.userId, org.id, org.workspaceId)
    },
  },

  // GET W/members
  list_members: { scope: 'workspace', website: true, run: context => listMembers(context.db, context.caller.userId, context.workspaceId) },

  // GET W/members/:userId/removal
  read_member_removal: { scope: 'workspace', website: true, run: (context, input) => previewRemoval(context.db, context.caller.userId, context.workspaceId, String(input.userId ?? '')) },

  // DELETE W/members/:userId
  remove_member: { scope: 'workspace', write: true, website: true, run: (context, input) => removeMember(context.db, context.caller.userId, context.workspaceId, String(input.userId ?? '')) },

  // POST W/members/:userId/organization-role {role}
  set_organization_role: {
    scope: 'workspace', write: true, website: true,
    run: (context, input) => setOrganizationRole(context.db, context.caller.userId, context.workspaceId, String(input.userId ?? ''), input.role),
  },

  // GET W/invitations
  list_invitations: { scope: 'workspace', website: true, run: async context => (await listInvitations(context.db, context.caller.userId, context.workspaceId)).map(invitationRow) },

  // POST W/invitations {label, role, accessRules, days, confirmed}. The link is shown once.
  create_invitation: {
    scope: 'workspace', write: true, website: true,
    run: async (context, input) => {
      if (input.confirmed !== true) invalid('confirmed: Invalid input: expected true')
      const created = await createInvitation(context.db, context.caller.userId, context.workspaceId, {
        label: input.label, role: 'member', days: input.days, grants: { general: input.role, rules: input.accessRules ?? [] },
      })
      return { id: created.id, path: '/join#' + created.token }
    },
  },

  // POST W/invitations/:id/revoke
  revoke_invitation: {
    scope: 'workspace', write: true, website: true,
    run: async (context, input) => { await revokeInvitation(context.db, context.caller.userId, context.workspaceId, String(input.invitationId ?? '')); return { ok: true } },
  },

  // GET /api/invitation (the token came in the header X-Trialy-Invitation)
  read_invitation: {
    scope: 'account', website: true,
    run: async (context, input) => {
      const found = await readInvitation(context.db, String(input.token ?? ''))
      if (found.state === 'revoked' || found.state === 'expired') fail(404, 'unavailable', 'This invitation is unavailable')
      if (found.state === 'accepted' && found.acceptedBy !== context.caller.userId) fail(404, 'unavailable', 'This invitation is unavailable')
      return { workspace: found.organization, role: found.general ?? found.role, tables: [], accepted: found.state === 'accepted' }
    },
  },

  // POST /api/invitation {confirmed: true}
  accept_invitation: {
    scope: 'account', write: true, website: true,
    run: async (context, input) => {
      if (input.confirmed !== true) invalid('confirmed: Invalid input: expected true')
      const accepted = await acceptInvitation(context.db, context.caller.userId, String(input.token ?? ''))
      return { workspaceId: accepted.workspaceId, accepted: true }
    },
  },
})
