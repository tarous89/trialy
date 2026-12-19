// Invitations to an organization (5.3). The owner creates a link with a label, a role and
// grants, valid 1 to 30 days; the Platform sends no email. Whoever opens the link while
// signed in and accepts becomes a member: the link is the credential, and only its hash is
// stored. These are rare operations and run as conventional transactions.
import crypto from 'node:crypto'
import type { Database, Transaction } from '../db/database.js'
import { fail, forbidden, invalid, notFound, STATE, stateOf } from '../db/errors.js'
import { refuseForPlan } from './plans.js'

export type OrgRole = 'owner' | 'member'
export type Invitation = {
  id: string; label: string; role: OrgRole; grants: Record<string, unknown>
  createdAt: string; expiresAt: string; acceptedAt: string | null; acceptedBy: string | null; revokedAt: string | null
  state: 'pending' | 'accepted' | 'revoked' | 'expired'
}

const hash = (token: string) => crypto.createHash('sha256').update(token).digest('hex')
const scope = (tx: Transaction, workspaceIds: string[], userId: string) =>
  tx.unsafe("select set_config('platform.workspaces', $1, true), set_config('platform.user', $2, true), set_config('platform.principal', 'person', true)", [`{${workspaceIds.join(',')}}`, userId])

const SELECT = `select i.id, i.label, i.role, i.grants, i.created_at as "createdAt", i.expires_at as "expiresAt", i.accepted_at as "acceptedAt", i.accepted_by as "acceptedBy", i.revoked_at as "revokedAt",
  case when i.accepted_at is not null then 'accepted' when i.revoked_at is not null then 'revoked' when i.expires_at <= now() then 'expired' else 'pending' end as state`

// The organization of a workspace, if the person owns it.
async function ownedOrg(tx: Transaction, userId: string, workspaceId: string): Promise<string> {
  const [row] = await tx.unsafe(`select w.org_id, m.role from platform.workspaces w left join platform.org_members m on m.org_id = w.org_id and m.user_id = $2 where w.id = $1`, [workspaceId, userId])
  if (!row || !row.role) return notFound('Workspace not found')
  if (row.role !== 'owner') return forbidden('Only an organization owner can manage invitations')
  return String(row.org_id)
}

export async function createInvitation(db: Database, userId: string, workspaceId: string,
  input: { label: string; role: OrgRole; grants?: Record<string, unknown>; days?: number }): Promise<Invitation & { token: string }> {
  const label = String(input.label ?? '').trim()
  const days = input.days ?? 7
  if (!label || label.length > 120) invalid('Give the invitation a label of up to 120 characters', { field: 'label' })
  if (input.role !== 'owner' && input.role !== 'member') invalid('Choose a role', { field: 'role' })
  if (!Number.isInteger(days) || days < 1 || days > 30) invalid('An invitation is valid for 1 to 30 days', { field: 'days' })
  const token = crypto.randomBytes(32).toString('base64url')
  try {
    return await db.transaction(async tx => {
      const orgId = await ownedOrg(tx, userId, workspaceId)
      // check only: nothing is added until someone accepts
      await tx.unsafe('select platform.claim_member_slot($1, 1)', [orgId])
      const [row] = await tx.unsafe(`with i as (insert into platform.invitations(org_id, home_workspace_id, label, role, grants, token_hash, expires_at, created_by)
          values ($1, $2, $3, $4, $5::jsonb, $6, now() + make_interval(days => $7), $8) returning *) ${SELECT} from i`,
        [orgId, workspaceId, label, input.role, JSON.stringify(input.grants ?? {}), hash(token), days, userId])
      await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'invitation.create', $3::jsonb)",
        [orgId, userId, JSON.stringify({ invitation: row.id, label, role: input.role, days })])
      return { ...(row as unknown as Invitation), token }
    })
  } catch (error) { return refuseForPlan(error) }
}

export async function listInvitations(db: Database, userId: string, workspaceId: string): Promise<Invitation[]> {
  return db.transaction(async tx => {
    const orgId = await ownedOrg(tx, userId, workspaceId)
    return await tx.unsafe(`${SELECT} from platform.invitations i where i.org_id = $1 order by i.created_at desc limit 200`, [orgId]) as unknown as Invitation[]
  })
}

export async function revokeInvitation(db: Database, userId: string, workspaceId: string, invitationId: string): Promise<Invitation> {
  return db.transaction(async tx => {
    const orgId = await ownedOrg(tx, userId, workspaceId)
    const [row] = await tx.unsafe(`with i as (update platform.invitations set revoked_at = coalesce(revoked_at, now())
        where id = $1 and org_id = $2 and accepted_at is null returning *) ${SELECT} from i`, [invitationId, orgId])
    if (!row) return notFound('Invitation not found')
    await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'invitation.revoke', $3::jsonb)",
      [orgId, userId, JSON.stringify({ invitation: invitationId })])
    return row as unknown as Invitation
  })
}

// What the person holding a link sees before accepting: nothing but the label, the
// organization's name and whether the link still works.
export async function readInvitation(db: Database, token: string): Promise<{ label: string; organization: string; role: OrgRole; general: string | null; state: Invitation['state']; acceptedBy: string | null }> {
  const [row] = await db.transaction(tx => tx.unsafe(`select i.label, o.name as organization, i.role, i.grants->>'general' as general, i.accepted_by as "acceptedBy",
      case when i.accepted_at is not null then 'accepted' when i.revoked_at is not null then 'revoked' when i.expires_at <= now() then 'expired' else 'pending' end as state
    from platform.invitations i join platform.organizations o on o.id = i.org_id where i.token_hash = $1`, [hash(String(token ?? ''))]))
  if (!row) return notFound('This invitation link is not valid')
  return row as never
}

// The grants of an invitation, in the terms of 9.1: "general access" Viewer or Inspector
// is view on every table that is not an app's own; a rule that denies reading a table or
// an app is no access to it, one that denies writing is view. Workspace roles and
// per-column rules are not rebuilt, so nothing else can be granted here.
type Rule = { kind?: string; resourceId?: string; read?: string; write?: string }
async function applyGrants(tx: Transaction, workspaceId: string, userId: string, grantedBy: string, grants: { general?: string; rules?: Rule[] }): Promise<void> {
  const tables = new Map<string | null, 'none' | 'view'>()
  const apps = new Map<string, 'none' | 'viewer'>()
  if (grants.general === 'viewer' || grants.general === 'inspector') tables.set(null, 'view')
  for (const rule of Array.isArray(grants.rules) ? grants.rules.slice(0, 200) : []) {
    const level = rule.read === 'deny' ? 'none' : rule.write === 'deny' ? 'view' : null
    if (!level || typeof rule.resourceId !== 'string') continue
    if (rule.kind === 'database') tables.set(null, level)
    else if (rule.kind === 'table') tables.set(rule.resourceId, level)
    else if (rule.kind === 'tool') apps.set(rule.resourceId, level === 'none' ? 'none' : 'viewer')
    else if (rule.kind === 'project') {
      const rows = await tx.unsafe('select id from platform.apps where workspace_id = $1 and project_id = $2', [workspaceId, rule.resourceId])
      for (const row of rows) if (!apps.has(String(row.id))) apps.set(String(row.id), level === 'none' ? 'none' : 'viewer')
    }
  }
  for (const [tableId, level] of tables) {
    // a table of another workspace, or an app's own table, is skipped by the sub-select
    await tx.unsafe(`insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level)
      select $1, $2::uuid, 'user', $3, $4 where $2::uuid is null or exists (select 1 from platform.tables where workspace_id = $1 and id = $2::uuid and origin_app_id is null)`,
      [workspaceId, tableId, userId, level])
  }
  for (const [appId, role] of apps) {
    await tx.unsafe(`insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by)
      select $1, id, $3, $4, $5 from platform.apps where workspace_id = $1 and id = $2::uuid on conflict (app_id, user_id) do nothing`,
      [workspaceId, appId, userId, role, grantedBy])
  }
}

// Accepting makes the signed-in account a member with the invitation's role, gives it
// the workspace the invitation was made in, and uses the link up.
export async function acceptInvitation(db: Database, userId: string, token: string): Promise<{ orgId: string; workspaceId: string; role: OrgRole; alreadyMember: boolean }> {
  try {
    return await db.transaction(async tx => {
      const [i] = await tx.unsafe('select * from platform.invitations where token_hash = $1 for update', [hash(String(token ?? ''))])
      if (!i) return notFound('This invitation link is not valid')
      if (i.revoked_at) fail(410, 'invitation_revoked', 'This invitation was withdrawn')
      if (i.accepted_at && i.accepted_by === userId) return { orgId: String(i.org_id), workspaceId: String(i.home_workspace_id), role: i.role as OrgRole, alreadyMember: true }
      if (i.accepted_at) fail(410, 'invitation_used', 'This invitation was already used')
      if (new Date(String(i.expires_at)).getTime() <= Date.now()) fail(410, 'invitation_expired', 'This invitation has expired')
      const orgId = String(i.org_id), workspaceId = String(i.home_workspace_id)
      await scope(tx, [workspaceId], userId)
      const [member] = await tx.unsafe('select role from platform.org_members where org_id = $1 and user_id = $2', [orgId, userId])
      if (!member) {
        await tx.unsafe('select platform.claim_member_slot($1, 1)', [orgId])
        await tx.unsafe('insert into platform.org_members(org_id, user_id, role) values ($1, $2, $3)', [orgId, userId, i.role])
      }
      const [had] = await tx.unsafe('select 1 from platform.workspace_members where workspace_id = $1 and user_id = $2', [workspaceId, userId])
      await tx.unsafe('insert into platform.workspace_members(workspace_id, user_id) values ($1, $2) on conflict do nothing', [workspaceId, userId])
      // Grants only narrow, so they apply to someone new to the workspace, never to a
      // person who already works in it.
      if (!had && member?.role !== 'owner') await applyGrants(tx, workspaceId, userId, String(i.created_by), (i.grants ?? {}) as { general?: string; rules?: Rule[] })
      await tx.unsafe('update platform.invitations set accepted_at = now(), accepted_by = $2 where id = $1', [i.id, userId])
      await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'invitation.accept', $3::jsonb)",
        [orgId, userId, JSON.stringify({ invitation: i.id, role: i.role, alreadyMember: !!member })])
      return { orgId, workspaceId, role: (member?.role ?? i.role) as OrgRole, alreadyMember: !!member }
    })
  } catch (error) {
    if (stateOf(error) === STATE.planLimit) return refuseForPlan(error)
    throw error
  }
}
