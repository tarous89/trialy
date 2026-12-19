// Team members of an organization (5.3, 9.1; Appendix C §D.2). Owners manage the team:
// they make a member an owner or an owner a member, and they remove members. Changes are
// rare and run as conventional transactions; the list is one flight.
import type { Database, Transaction } from '../db/database.js'
import { fail, notFound } from '../db/errors.js'

// The row the Team members list reads (src/web/Invitations.tsx). Workspace roles no longer
// exist (9.1), so `role` is the organization role and `kind` is always `member`: guests
// are not members of anything (17.1) and are listed with the app they were given.
export type MemberRow = { workspace_id: string; user_id: string; name: string; email: string; organization_owner: boolean; kind: 'member'; role: 'owner' | 'member' }
export type RemovalSummary = { userId: string; name: string; workspaces: number; apps: number; automations: number }

const NAME = "coalesce(nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email, 'Unknown')"

// Owners of the organization, and the members who were given this workspace.
const MEMBERS_SQL = `select coalesce(json_agg(json_build_object('workspace_id', w.id, 'user_id', p.user_id, 'name', ${NAME}, 'email', p.email,
      'organization_owner', p.role = 'owner', 'kind', 'member', 'role', p.role) order by p.role <> 'owner', ${NAME}, p.user_id), '[]'::json) as r
  from platform.workspaces w cross join lateral platform.org_people(w.org_id) p
  where w.id = (platform.args()->>'workspace')::uuid and w.id = any(platform.visible_workspaces())
    and platform.require(exists (select 1 from platform.org_members m where m.org_id = w.org_id and m.user_id = platform.args()->>'user' and m.role = 'owner'), 'owner_required')
    and (p.role = 'owner' or exists (select 1 from platform.workspace_members wm where wm.workspace_id = w.id and wm.user_id = p.user_id))`

export async function listMembers(db: Database, userId: string, workspaceId: string): Promise<MemberRow[]> {
  const [reachable, rows] = await db.control({ user: userId, principal: 'person', workspace: workspaceId }, [
    "select to_json((platform.args()->>'workspace')::uuid = any(platform.visible_workspaces())) as r", MEMBERS_SQL])
  if (!reachable) return notFound('Workspace not found')
  return rows as MemberRow[]
}

type Team = { orgId: string; workspaceIds: string[] }

// The organization of a workspace, for an owner of it. Sets the scope of the transaction
// to every workspace of the organization, in which membership changes take effect.
async function ownedTeam(tx: Transaction, userId: string, workspaceId: string): Promise<Team> {
  const [row] = await tx.unsafe(`select w.org_id, m.role, (select array_agg(id order by id) from platform.workspaces where org_id = w.org_id) as ids
    from platform.workspaces w left join platform.org_members m on m.org_id = w.org_id and m.user_id = $2 where w.id = $1`, [workspaceId, userId])
  if (!row || !row.role) return notFound('Workspace not found')
  if (row.role !== 'owner') return fail(403, 'owner_required', 'Only an organization owner can manage the team')
  const workspaceIds = row.ids as string[]
  await tx.unsafe("select set_config('platform.workspaces', $1, true), set_config('platform.user', $2, true), set_config('platform.principal', 'person', true)", [`{${workspaceIds.join(',')}}`, userId])
  return { orgId: String(row.org_id), workspaceIds }
}

async function target(tx: Transaction, orgId: string, userId: string): Promise<{ role: 'owner' | 'member'; name: string }> {
  const [row] = await tx.unsafe(`select p.role, ${NAME} as name from platform.org_people($1) p where p.user_id = $2`, [orgId, userId])
  if (!row) return notFound('This person is not in your organization')
  return row as never
}

// Makes a member an owner or an owner a member. The last owner cannot step down: the
// trigger keep_an_owner refuses it (PV014). A former owner keeps the workspaces: an owner
// needs no workspace row, a member does, so the missing ones are added.
export async function setOrganizationRole(db: Database, userId: string, workspaceId: string, memberId: string, role: 'owner' | 'member'): Promise<{ userId: string; role: string; changed: boolean }> {
  if (role !== 'owner' && role !== 'member') fail(400, 'invalid_input', 'Choose owner or member')
  return db.transaction(async tx => {
    const team = await ownedTeam(tx, userId, workspaceId)
    await tx.unsafe('select 1 from platform.org_members where org_id = $1 order by user_id for update', [team.orgId])
    const current = await target(tx, team.orgId, memberId)
    if (current.role === role) return { userId: memberId, role, changed: false }
    await tx.unsafe('update platform.org_members set role = $3 where org_id = $1 and user_id = $2', [team.orgId, memberId, role])
    if (role === 'member') {
      await tx.unsafe(`insert into platform.workspace_members(workspace_id, user_id)
        select id, $2 from platform.workspaces where org_id = $1 and archived_at is null on conflict do nothing`, [team.orgId, memberId])
    }
    await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'member.role', $3::jsonb)",
      [team.orgId, userId, JSON.stringify({ member: memberId, from: current.role, to: role })])
    return { userId: memberId, role, changed: true }
  })
}

async function summary(tx: Transaction, team: Team, memberId: string, name: string): Promise<RemovalSummary> {
  const [row] = await tx.unsafe(`select
      (select count(*)::int from platform.workspace_members where user_id = $2 and workspace_id = any($1::uuid[])) as workspaces,
      (select count(*)::int from platform.app_members where user_id = $2 and role = 'owner' and workspace_id = any($1::uuid[])) as apps`, [team.workspaceIds, memberId])
  // `automations` stays in the answer as zero: the dialog reads it, and there are none (23).
  return { userId: memberId, name, workspaces: Number(row.workspaces), apps: Number(row.apps), automations: 0 }
}

function checkRemoval(userId: string, memberId: string, current: { role: string; name: string }): void {
  if (memberId === userId) fail(400, 'self_removal', 'You cannot remove yourself. Ask another owner to do it.')
  if (current.role === 'owner') fail(409, 'owner_member', `${current.name} is an owner. Make them a member first, then remove them.`)
}

// What removing this person will change. Changes nothing.
export async function previewRemoval(db: Database, userId: string, workspaceId: string, memberId: string): Promise<RemovalSummary> {
  return db.transaction(async tx => {
    const team = await ownedTeam(tx, userId, workspaceId)
    const current = await target(tx, team.orgId, memberId)
    checkRemoval(userId, memberId, current)
    return summary(tx, team, memberId, current.name)
  })
}

// Removes a member from the organization: membership, workspaces, app roles, table rules
// and personal assistant limits in every workspace of it. Apps they owned move to the
// owner who removes them. The access triggers raise every workspace's version (9.3).
export async function removeMember(db: Database, userId: string, workspaceId: string, memberId: string): Promise<RemovalSummary> {
  return db.transaction(async tx => {
    const team = await ownedTeam(tx, userId, workspaceId)
    const current = await target(tx, team.orgId, memberId)
    checkRemoval(userId, memberId, current)
    const result = await summary(tx, team, memberId, current.name)
    const ids = [team.workspaceIds, memberId]
    await tx.unsafe(`insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by)
      select workspace_id, app_id, $3, 'owner', $3 from platform.app_members where workspace_id = any($1::uuid[]) and user_id = $2 and role = 'owner'
      on conflict (app_id, user_id) do update set role = 'owner'`, [...ids, userId])
    await tx.unsafe('delete from platform.app_members where workspace_id = any($1::uuid[]) and user_id = $2', ids)
    await tx.unsafe('delete from platform.table_access where workspace_id = any($1::uuid[]) and user_id = $2', ids)
    await tx.unsafe('delete from platform.assistant_limits where workspace_id = any($1::uuid[]) and user_id = $2', ids)
    await tx.unsafe('delete from platform.workspace_members where workspace_id = any($1::uuid[]) and user_id = $2', ids)
    await tx.unsafe('delete from platform.org_members where org_id = $1 and user_id = $2', [team.orgId, memberId])
    await tx.unsafe("insert into platform.org_audit(org_id, user_id, principal, action, detail) values ($1, $2, 'person', 'member.remove', $3::jsonb)",
      [team.orgId, userId, JSON.stringify({ member: memberId, ...result })])
    return result
  })
}
