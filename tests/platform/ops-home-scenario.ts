// The seeded scenario of the Home tests, the same kinds of things as the recorder's
// (scripts/fixtures/scenario.ts): an organization with an owner and a member, a second
// organization owned by an outsider, two projects, tables, and four apps: a tracker the
// member has a role on, a calculator closed to the team, a directory open to it and an
// archived app. App hosting is phase 3, so the app rows are inserted directly.
import type { Database } from '../../app/server/src/db/database.js'
import { save } from '../../app/server/src/records/save.js'
import { addMember, asWorkspace, newAccount, newTable, person } from './host.js'
import { call, caller, platformFor } from './router-host.js'

type Row = Record<string, unknown>

export async function newApp(db: Database, workspaceId: string, app: { name: string; kind?: string; projectId?: string | null; createdBy: string; teamDefault?: string; archived?: boolean; description?: string },
  bindings: { role: string; tableId: string; columns?: Record<string, string> }[] = []): Promise<string> {
  return asWorkspace(db, workspaceId, async tx => {
    const [{ id }] = await tx.unsafe(`insert into platform.apps(workspace_id, project_id, name, kind, created_by, team_default_role, archived_at, archived_by, description)
      values ($1, $2, $3, $4, $5, $6, case when $7 then now() end, case when $7 then $5 end, $8) returning id`,
      [workspaceId, app.projectId ?? null, app.name, app.kind ?? 'code', app.createdBy, app.teamDefault ?? 'editor', app.archived ?? false, app.description ?? ''])
    await tx.unsafe("insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by) values ($1, $2, $3, 'owner', $3)", [workspaceId, id, app.createdBy])
    for (const binding of bindings) {
      await tx.unsafe('insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, $3, $4)', [workspaceId, id, binding.role, binding.tableId])
      for (const [field, columnId] of Object.entries(binding.columns ?? {})) {
        await tx.unsafe("insert into platform.app_binding_columns(workspace_id, app_id, role, field, column_id, mode) values ($1, $2, $3, $4, $5, 'write')", [workspaceId, id, binding.role, field, columnId])
      }
    }
    return String(id)
  })
}

export const newProject = (db: Database, workspaceId: string, name: string, description = ''): Promise<string> =>
  asWorkspace(db, workspaceId, async tx => String((await tx.unsafe('insert into platform.projects(workspace_id, name, description) values ($1, $2, $3) returning id', [workspaceId, name, description]))[0].id))

export async function homeScenario(db: Database) {
  const platform = platformFor(db)
  const ownerAccount = await newAccount(db, 'owner'), memberAccount = await newAccount(db, 'member'), outsiderAccount = await newAccount(db, 'outsider')
  const owner = caller(ownerAccount), member = caller(memberAccount), outsider = caller(outsiderAccount)
  const first = async (who: typeof owner) => ((await call(platform, who, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces[0]
  const space = await first(owner), other = await first(outsider)
  const w = space.id, w2 = other.id
  await addMember(db, { orgId: space.organizationId, workspaceId: w }, memberAccount.userId)
  const admin = { workspaceId: w, owner: ownerAccount.userId }

  const companies = await newTable(db, admin, { key: 'companies', label: 'Companies', columns: [
    { key: 'name', label: 'Name', kind: 'text', required: true }, { key: 'stage', label: 'Stage', kind: 'select', choices: ['Seed', 'Series A', 'Series B', 'Public'] },
    { key: 'funding', label: 'Funding', kind: 'money' }, { key: 'headcount', label: 'Headcount', kind: 'number' }] })
  const studies = await newTable(db, admin, { key: 'studies', label: 'Studies', columns: [
    { key: 'title', label: 'Title', kind: 'text', required: true }, { key: 'phase', label: 'Phase', kind: 'select', choices: ['Phase 1', 'Phase 2', 'Phase 3'] },
    { key: 'status', label: 'Status', kind: 'select', choices: ['Planned', 'Recruiting', 'Closed'] }, { key: 'sponsor', label: 'Sponsor', kind: 'relationship', targetTableId: companies.id },
    { key: 'budget', label: 'Budget', kind: 'money' }] })
  const session = person(ownerAccount.userId)
  const sponsors = await save(db, session, w, [0, 1, 2].map(i => ({ kind: 'create_record' as const, table: companies.id, values: { name: `Synthetic Company 0${i + 1}`, stage: 'Seed', funding: 250000 * (i + 1), headcount: 10 + i } })))
  await save(db, session, w, Array.from({ length: 9 }, (_, i) => ({ kind: 'create_record' as const, table: studies.id,
    values: { title: `SYN-${100 + i} synthetic study`, phase: `Phase ${1 + i % 3}`, status: ['Planned', 'Recruiting', 'Closed'][i % 3], sponsor: sponsors.rows[i % 3].id, budget: 500000 + i * 125000 } })))

  const oncology = await newProject(db, w, 'Oncology programme', 'Synthetic studies and their sponsors')
  const operations = await newProject(db, w, 'Operations', 'Internal trackers')
  const by = ownerAccount.userId
  const pick = (ids: Record<string, string>, keys: string[]) => Object.fromEntries(keys.map(key => [key, ids[key]]))
  const tracker = await newApp(db, w, { name: 'Study tracker', kind: 'tracker', projectId: oncology, createdBy: by }, [
    { role: 'studies', tableId: studies.id, columns: pick(studies.columnIds, ['title', 'phase', 'status', 'sponsor', 'budget']) },
    { role: 'companies', tableId: companies.id, columns: pick(companies.columnIds, ['name', 'stage', 'funding', 'headcount']) }])
  const calculator = await newApp(db, w, { name: 'Dose calculator', projectId: operations, createdBy: by, teamDefault: 'none' })
  const directory = await newApp(db, w, { name: 'Company directory', projectId: oncology, createdBy: by }, [{ role: 'companies', tableId: companies.id, columns: pick(companies.columnIds, ['name', 'stage', 'funding']) }])
  const retired = await newApp(db, w, { name: 'Retired notes', projectId: oncology, createdBy: by, archived: true })
  await asWorkspace(db, w, tx => tx.unsafe("insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by) values ($1, $2, $3, 'editor', $4)", [w, tracker, memberAccount.userId, by]))

  const at = { workspace: w }
  const apps = async (who = owner): Promise<Row[]> => (await call(platform, who, 'list_project_components', {}, at)).body as Row[]
  const app = async (id: string): Promise<Row> => (await apps()).find(row => row.id === id)!
  return { db, platform, owner, member, outsider, ownerAccount, memberAccount, w, w2, at, orgId: space.organizationId,
    tables: { companies, studies }, projects: { oncology, operations }, apps: { tracker, calculator, directory, retired }, listApps: apps, app }
}

export type HomeScenario = Awaited<ReturnType<typeof homeScenario>>

// The workspace's log rows of the given kind, oldest first.
export const logOf = (db: Database, workspaceId: string, like: string): Promise<Row[]> => db.transaction(async tx => {
  const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id = $1', [workspaceId])
  return tx.unsafe(`select action, app_id, table_id, detail, "authorization"->>'kind' as how, "authorization"->>'channel' as channel from ${schema_name}._audit where action like $1 order by seq`, [like])
})
