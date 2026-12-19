// The scenario of the recorder (scripts/fixtures/scenario.ts) in the new model, for the
// Access tests: an organization with an owner, a member who may not see Salaries and holds
// an editor role on the tracker, a colleague who sees everything, and an outsider who owns
// a second organization where the owner is a view-only member.
import crypto from 'node:crypto'
import type { Database } from '../../app/server/src/db/database.js'
import { addMember, asWorkspace, newAccount, newTable } from './host.js'
import { call, caller, platformFor } from './router-host.js'

type Field = { key: string; label: string; kind: 'text' | 'number' | 'money' | 'date' | 'boolean' | 'select'; choices?: string[] }
const text = (key: string, label: string): Field => ({ key, label, kind: 'text' })

export async function accessScenario(db: Database) {
  const platform = platformFor(db)
  const accounts = { owner: await newAccount(db, 'owner'), member: await newAccount(db, 'member'), colleague: await newAccount(db, 'colleague'), outsider: await newAccount(db, 'outsider') }
  const owner = caller(accounts.owner), member = caller(accounts.member), colleague = caller(accounts.colleague), outsider = caller(accounts.outsider)
  const first = async (who: typeof owner) => ((await call(platform, who, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces[0]
  const home = await first(owner), other = await first(outsider)
  const w = home.id, w2 = other.id
  await addMember(db, { orgId: home.organizationId, workspaceId: w }, accounts.member.userId)
  await addMember(db, { orgId: home.organizationId, workspaceId: w }, accounts.colleague.userId)
  await addMember(db, { orgId: other.organizationId, workspaceId: w2 }, accounts.owner.userId)

  const table = (workspaceId: string, ownerId: string, key: string, label: string, columns: Field[]) => newTable(db, { workspaceId, owner: ownerId }, { key, label, columns })
  const companies = await table(w, owner.userId, 'companies', 'Companies', [text('name', 'Name'), { key: 'stage', label: 'Stage', kind: 'select', choices: ['Seed', 'Series A'] }, { key: 'funding', label: 'Funding', kind: 'money' }, { key: 'headcount', label: 'Headcount', kind: 'number' }])
  const contacts = await table(w, owner.userId, 'contacts', 'Contacts', [text('name', 'Name'), text('email', 'Email')])
  const studies = await table(w, owner.userId, 'studies', 'Studies', [text('title', 'Title'), text('phase', 'Phase'), text('status', 'Status')])
  const salaries = await table(w, owner.userId, 'salaries', 'Salaries', [text('employee', 'Employee'), { key: 'salary', label: 'Salary', kind: 'money' }])
  const vendors = await table(w2, outsider.userId, 'vendors', 'Vendors', [text('name', 'Name'), { key: 'rating', label: 'Rating', kind: 'number' }])

  const id = (): string => crypto.randomUUID()
  const projects = { oncology: id(), operations: id() }
  const apps = { tracker: id(), calculator: id(), directory: id(), retired: id() }
  await asWorkspace(db, w, async tx => {
    await tx.unsafe("insert into platform.projects(id, workspace_id, name) values ($1, $3, 'Oncology programme'), ($2, $3, 'Operations')", [projects.oncology, projects.operations, w])
    await tx.unsafe(`insert into platform.apps(id, workspace_id, project_id, name, team_default_role, archived_at) values
      ($1, $5, $6, 'Study tracker', 'editor', null), ($2, $5, $7, 'Dose calculator', 'none', null), ($3, $5, $6, 'Company directory', 'editor', null), ($4, $5, null, 'Retired notes', 'editor', now())`,
      [apps.tracker, apps.calculator, apps.directory, apps.retired, w, projects.oncology, projects.operations])
    const bind = async (app: string, role: string, t: { id: string; columnIds: Record<string, string> }, fields: string[], mode: string) => {
      await tx.unsafe('insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, $3, $4)', [w, app, role, t.id])
      for (const field of fields) await tx.unsafe('insert into platform.app_binding_columns(workspace_id, app_id, role, field, column_id, mode) values ($1, $2, $3, $4, $5, $6)', [w, app, role, field, t.columnIds[field], mode])
    }
    await bind(apps.tracker, 'studies', studies, ['title', 'phase', 'status'], 'write')
    await bind(apps.tracker, 'companies', companies, ['name', 'stage', 'funding', 'headcount'], 'write')
    await bind(apps.directory, 'companies', companies, ['name', 'stage', 'funding'], 'write')
    // the member may not see Salaries and has an explicit role on the tracker
    await tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'none')", [w, salaries.id, member.userId])
    await tx.unsafe("insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by) values ($1, $2, $3, 'editor', $4)", [w, apps.tracker, member.userId, owner.userId])
  })
  await asWorkspace(db, w2, tx => tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level) values ($1, null, 'user', $2, 'view')", [w2, owner.userId]))
  // ChatGPT is limited to viewing; the catalog is read again after the direct inserts
  await db.run("update platform.workspaces set chatgpt_data_max = 'view', chatgpt_apps_max = 'view', schema_version = schema_version + 1 where id = $1", [w])

  const audit = async (like: string) => db.transaction(async tx => {
    const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id = $1', [w])
    return tx.unsafe(`select action, detail, app_id, "authorization" as how from ${schema_name}._audit where action like $1 order by seq`, [like])
  })
  const op = (who: typeof owner | null, name: string, input: Record<string, unknown> = {}, workspace: string = w) => call(platform, who, name, input, { workspace })
  return { platform, owner, member, colleague, outsider, w, w2, tables: { companies, contacts, studies, salaries, vendors }, projects, apps, op, audit }
}
