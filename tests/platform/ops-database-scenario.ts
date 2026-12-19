// The scenario of the Database tests, the same as the recorder's (scripts/fixtures/
// scenario.ts): an owner, a member who may not see Salaries and may only read Contacts, a
// colleague, and an outsider with an organization of their own. Everything is made
// through the operations themselves, so building it is already a test of them.
import assert from 'node:assert/strict'
import { addMember, asWorkspace, host, newAccount } from './host.js'
import { call, caller, platformFor } from './router-host.js'

type Json = Record<string, any>
export type Who = ReturnType<typeof caller>
export type Scenario = Awaited<ReturnType<typeof seed>>
const text = (key: string, name: string, more: object = {}) => ({ key, name, kind: 'text', ai: true, ...more })

export async function seed() {
  const { db } = await host()
  const platform = platformFor(db)
  const accounts = { owner: await newAccount(db, 'owner'), member: await newAccount(db, 'member'), colleague: await newAccount(db, 'colleague'), outsider: await newAccount(db, 'outsider') }
  const owner = caller(accounts.owner), member = caller(accounts.member), colleague = caller(accounts.colleague), outsider = caller(accounts.outsider)
  const first = async (who: Who) => ((await call(platform, who, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces[0]
  const home = await first(owner), other = await first(outsider)
  const w = home.id, w2 = other.id
  for (const account of [accounts.member, accounts.colleague]) await addMember(db, { orgId: home.organizationId, workspaceId: w }, account.userId)

  const op = (who: Who | null, name: string, input: Json = {}, workspace: string | undefined = w) => call(platform, who, name, input, { workspace })
  const prepare = (who: Who, operation: Json, workspace = w) => op(who, 'prepare_change', { operation }, workspace)
  const commit = (who: Who, preview: Json) => op(who, 'commit_change', { previewId: preview.id, digest: preview.digest, confirmed: true }, undefined)
  // prepare and confirm one change; the saved objects are the answer
  const save = async (who: Who, operation: Json, workspace = w): Promise<Json[]> => {
    const prepared = await prepare(who, operation, workspace)
    assert.equal(prepared.status, 201, `${operation.kind}: ${JSON.stringify(prepared.body)}`)
    const saved = await commit(who, prepared.body as Json)
    assert.equal(saved.status, 200, `${operation.kind}: ${JSON.stringify(saved.body)}`)
    return (saved.body as Json).objects
  }
  const table = async (who: Who, workspace: string, name: string, fields: Json[], concept?: string) => (await save(who, { kind: 'create_type', name, fields, ...(concept ? { concept } : {}) }, workspace))[0].id as string
  const records = async (typeId: string, rows: Json[]) => (await save(owner, { kind: 'bulk_records', changes: rows.map(data => ({ kind: 'create_record', typeId, data })) })).map(o => o.id as string)

  const companies = await table(owner, w, 'Companies', [text('name', 'Name', { required: true, unique: true }), { key: 'stage', name: 'Stage', kind: 'select', options: ['Seed', 'Series A', 'Series B', 'Public'], ai: true },
    { key: 'funding', name: 'Funding', kind: 'money', ai: true }, { key: 'headcount', name: 'Headcount', kind: 'number', ai: true, range: { min: 0 } }, { key: 'founded', name: 'Founded', kind: 'date', ai: true },
    { key: 'active', name: 'Active', kind: 'boolean', ai: true }, text('website', 'Website', { format: 'url' })], 'organization')
  const contacts = await table(owner, w, 'Contacts', [text('name', 'Name', { required: true }), text('email', 'Email', { format: 'email' }), { key: 'company', name: 'Company', kind: 'relationship', targetTypeId: companies, multiple: false, ai: true },
    { key: 'account_owner', name: 'Account owner', kind: 'person', multiple: false, ai: true }, text('notes', 'Notes', { ai: false })], 'person')
  const studies = await table(owner, w, 'Studies', [text('title', 'Title', { required: true }), { key: 'phase', name: 'Phase', kind: 'select', options: ['Phase 1', 'Phase 2', 'Phase 3'], ai: true },
    { key: 'status', name: 'Status', kind: 'select', options: ['Planned', 'Recruiting', 'Closed'], ai: true }, { key: 'sponsor', name: 'Sponsor', kind: 'relationship', targetTypeId: companies, multiple: false, ai: true },
    { key: 'sites', name: 'Sites', kind: 'relationship', targetTypeId: companies, multiple: true, ai: true }, { key: 'lead', name: 'Study lead', kind: 'person', multiple: false, ai: true }, { key: 'start_date', name: 'Start date', kind: 'date', ai: true },
    { key: 'budget', name: 'Budget', kind: 'money', ai: true }, { key: 'enrolment', name: 'Enrolment', kind: 'number', ai: true }, { key: 'blinded', name: 'Blinded', kind: 'boolean', ai: true },
    { key: 'protocol', name: 'Protocol', kind: 'document', multiple: false, ai: true }], 'project')
  const salaries = await table(owner, w, 'Salaries', [text('employee', 'Employee', { required: true }), { key: 'salary', name: 'Salary', kind: 'money', ai: false }, { key: 'review_date', name: 'Review date', kind: 'date', ai: false }])
  const vendors = await table(outsider, w2, 'Vendors', [text('name', 'Name', { required: true }), { key: 'rating', name: 'Rating', kind: 'number', ai: true }])
  await save(outsider, { kind: 'create_record', typeId: vendors, data: { name: 'Synthetic Vendor One', rating: 4 } }, w2)

  // The member: no Salaries, Contacts to read only (9.1: one rule per person and table).
  await asWorkspace(db, w, async tx => {
    for (const [tableId, level] of [[salaries, 'none'], [contacts, 'view']]) await tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, $4)", [w, tableId, accounts.member.userId, level])
  })

  const stages = ['Seed', 'Series A', 'Series B', 'Public'], people = [accounts.owner, accounts.member, accounts.colleague]
  const companyIds = await records(companies, Array.from({ length: 14 }, (_, i) => ({ name: `Synthetic Company ${String(i + 1).padStart(2, '0')}`, stage: stages[i % 4], funding: (i + 1) * 250000, headcount: 10 + i * 7, founded: `20${10 + i}-0${1 + i % 9}-15`, active: i % 3 !== 0, website: `https://company-${i + 1}.example.invalid` })))
  const contactIds = await records(contacts, Array.from({ length: 10 }, (_, i) => ({ name: `Contact Person ${i + 1}`, email: `contact${i + 1}@example.invalid`, company: companyIds[i % 6], account_owner: people[i % 3].userId, notes: i % 2 ? 'Prefers email' : '' })))
  const studyIds = await records(studies, Array.from({ length: 10 }, (_, i) => ({ title: `SYN-${100 + i} synthetic study`, phase: `Phase ${1 + i % 3}`, status: ['Planned', 'Recruiting', 'Closed'][i % 3], sponsor: companyIds[i % 4], sites: [companyIds[4 + i % 4], companyIds[8 + i % 4]],
    lead: (i % 2 ? accounts.member : accounts.owner).userId, start_date: `2027-0${1 + i % 9}-01`, budget: 500000 + i * 125000, enrolment: 20 * (i + 1), blinded: i % 2 === 0 })))
  const salaryIds = await records(salaries, Array.from({ length: 4 }, (_, i) => ({ employee: `Employee ${i + 1}`, salary: 60000 + i * 5000, review_date: `2027-0${i + 1}-10` })))
  // archived records, and one edited record with a history
  for (const [typeId, id] of [[companies, companyIds[13]], [contacts, contactIds[9]], [studies, studyIds[9]]]) await save(owner, { kind: 'database_changes', typeId, updates: [], deletions: [{ recordId: id, expectedVersion: 1 }] })
  await save(owner, { kind: 'update_record', recordId: companyIds[0], expectedVersion: 1, data: { headcount: 42, stage: 'Series A' }, reason: 'Synthetic correction' })
  const view = (await save(owner, { kind: 'create_view', name: 'Recruiting studies', typeId: studies, viewKind: 'table', config: { columns: ['title', 'phase', 'status', 'budget'], sort: { field: 'title', direction: 'asc' }, filters: [{ field: 'status', operator: 'equals', value: 'Recruiting' }] } }))[0].id as string
  const project = ((await op(owner, 'list_workspace_projects')).body as { nodes: { id: string }[] }).nodes[0].id

  const log = (pattern: string) => db.transaction(async tx => {
    const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id = $1', [w])
    return tx.unsafe(`select action, table_id, "authorization"->>'kind' as how from ${schema_name}._audit where action like $1 order by seq`, [pattern])
  })
  return { db, platform, accounts, owner, member, colleague, outsider, w, w2, op, prepare, commit, save, log, tables: { companies, contacts, studies, salaries, vendors }, records: { companies: companyIds, contacts: contactIds, studies: studyIds, salaries: salaryIds }, view, project }
}
