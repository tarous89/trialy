// Organizations and the workspaces a person reaches (5.3). Signing in creates nothing by
// itself: an organization and its first workspace are created only by initializeAccount.
import type { Database } from '../db/database.js'
import { fail, forbidden, invalid, notFound } from '../db/errors.js'
import { createOrganizationIn, createWorkspace, createWorkspaceIn } from '../workspace/provision.js'

export type WorkspaceRow = { id: string; name: string; role: 'owner' | 'member'; organizationId: string; organization: string; archived: boolean }

// The workspaces of a person, in one flight: every workspace of an organization they own,
// and the workspaces they were added to as a member. The list comes from the person's own
// memberships (begin_control_request), never from an argument.
const WORKSPACES_SQL = `select coalesce(json_agg(json_build_object('id', w.id, 'name', w.name, 'role', m.role, 'organizationId', w.org_id,
    'organization', o.name, 'archived', w.archived_at is not null) order by w.created_at, w.id), '[]'::json) as r
  from platform.workspaces w
    join platform.organizations o on o.id = w.org_id
    join platform.org_members m on m.org_id = w.org_id and m.user_id = platform.args()->>'user'
  where w.id = any(platform.visible_workspaces())`

export async function accountWorkspaces(db: Database, userId: string): Promise<WorkspaceRow[]> {
  const [rows] = await db.control({ user: userId, principal: 'person' }, [WORKSPACES_SQL])
  return rows as WorkspaceRow[]
}

// Creates the person's organization with a first workspace and a first project, unless
// they already belong to one. Two calls at once create one organization.
export async function initializeAccount(db: Database, user: { userId: string; firstName?: string; organization?: string | null }): Promise<WorkspaceRow[]> {
  const existing = await accountWorkspaces(db, user.userId)
  if (existing.length) return existing
  const name = user.organization?.trim() || (user.firstName?.trim() ? `${user.firstName.trim()}'s organization` : 'My organization')
  await db.transaction(async tx => {
    await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1, 7))', [`platform.initialize.${user.userId}`])
    const [member] = await tx.unsafe('select 1 from platform.org_members where user_id = $1 limit 1', [user.userId])
    if (member) return
    const [account] = await tx.unsafe('select 1 from public.users where id = $1', [user.userId])
    if (!account) fail(401, 'unauthenticated', 'Sign in required')
    const orgId = await createOrganizationIn(tx, { name: name.slice(0, 120), ownerUserId: user.userId })
    const workspaceId = await createWorkspaceIn(tx, { orgId, name: 'My account' }, { userId: user.userId, principal: 'person' })
    await tx.unsafe("select set_config('platform.workspaces', $1, true), set_config('platform.user', $2, true), set_config('platform.principal', 'person', true)", [`{${workspaceId}}`, user.userId])
    await tx.unsafe("insert into platform.projects(workspace_id, name) values ($1, 'Project 1')", [workspaceId])
  })
  return accountWorkspaces(db, user.userId)
}

// A further workspace in an organization the person owns.
export async function addWorkspace(db: Database, userId: string, input: { name: string; organizationId?: string }): Promise<{ id: string; name: string }> {
  const name = String(input.name ?? '').trim()
  if (!name || name.length > 120) invalid('Give the workspace a name of up to 120 characters', { field: 'name' })
  const owned = await db.run("select org_id from platform.org_members where user_id = $1 and role = 'owner' order by created_at", [userId])
  if (!owned.length) return input.organizationId ? notFound('Organization not found') : forbidden('Only an organization owner can create a workspace')
  const orgId = input.organizationId ?? String(owned[0].org_id)
  if (!owned.some(row => row.org_id === orgId)) return notFound('Organization not found')
  const id = await createWorkspace(db, { orgId, name }, { userId, principal: 'person' })
  return { id, name }
}

// An owner renames the organization (Settings, Profile). Every workspace of the
// organization shows the new name; the change is in the organization's audit.
export async function renameOrganization(db: Database, userId: string, orgId: string, name: string): Promise<{ id: string; name: string }> {
  return db.transaction(async tx => {
    const [org] = await tx.unsafe('select name from platform.organizations where id = $1 for update', [orgId])
    if (!org) return notFound('Organization not found')
    if (org.name !== name) {
      await tx.unsafe('update platform.organizations set name = $2 where id = $1', [orgId, name])
      await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'organization.rename', $3::jsonb)",
        [orgId, userId, JSON.stringify({ from: org.name, to: name })])
    }
    return { id: orgId, name }
  })
}
