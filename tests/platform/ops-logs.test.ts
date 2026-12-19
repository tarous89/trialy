// Logs: the workspace's activity, the details of one event and one app's log, against the
// recorded behaviour, with the visibility rules of 10.3 and the paging by position.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { addMember, asWorkspace, closeHost, host, newAccount, newTable, person } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { assertRecorded, recorded } from './fixtures.js'
import { countFlights, type Database } from '../../app/server/src/db/database.js'
import { schemaChange } from '../../app/server/src/catalog/change.js'
import { save } from '../../app/server/src/records/save.js'
import { readBefore, seek } from '../../app/server/src/logs/cursor.js'

after(closeHost)
const AREA = 'logs'

type Row = Record<string, any>
type Page = { total: number; rows: Row[]; nextOffset: number | null; before: string; scope: string; apps: Row[]; projects: Row[] }

// A statement as a signed-in person inside the workspace's schema, as the login role:
// for what set-up does by hand (a permanent delete, a log row of another area).
async function byHand(db: Database, workspaceId: string, userId: string, run: (tx: { unsafe: (text: string, values?: unknown[]) => Promise<Row[]> }, schema: string) => Promise<void>) {
  await db.transaction(async tx => {
    const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id = $1', [workspaceId])
    await tx.unsafe(`select set_config('platform.workspaces', $1, true), set_config('platform.workspace', $2, true), set_config('platform.user', $3, true),
      set_config('platform.principal', 'person', true), set_config('search_path', $4, true)`, [`{${workspaceId}}`, workspaceId, userId, `${schema_name}, pg_temp`])
    await run(tx, String(schema_name))
  })
}

// The recorder's scenario in small: an owner, a member who may not see Salaries, an
// outsider with an organization of their own in which the owner is a plain member; two
// projects, three apps (one archived), record changes by two people, access changes.
async function scenario(db: Database) {
  const platform = platformFor(db)
  const ownerAccount = await newAccount(db, 'olivia'), memberAccount = await newAccount(db, 'marco'), outsiderAccount = await newAccount(db, 'nadia')
  const owner = caller(ownerAccount), member = caller(memberAccount), outsider = caller(outsiderAccount)
  const [home] = ((await call(platform, owner, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces
  const [other] = ((await call(platform, outsider, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces
  const ws = home.id, w = { workspace: ws }, w2 = { workspace: other.id }
  await addMember(db, { orgId: home.organizationId, workspaceId: ws }, memberAccount.userId)
  await addMember(db, { orgId: other.organizationId, workspaceId: other.id }, ownerAccount.userId)
  const seat = { workspaceId: ws, owner: ownerAccount.userId }

  const companies = await newTable(db, seat, { key: 'companies', label: 'Companies', columns: [
    { key: 'name', label: 'Name', kind: 'text' }, { key: 'stage', label: 'Stage', kind: 'select', choices: ['Seed', 'Series A'] }, { key: 'headcount', label: 'Headcount', kind: 'number' }] })
  const salaries = await newTable(db, seat, { key: 'salaries', label: 'Salaries', columns: [{ key: 'employee', label: 'Employee', kind: 'text' }, { key: 'salary', label: 'Salary', kind: 'money' }] })
  const vendors = await newTable(db, { workspaceId: other.id, owner: outsiderAccount.userId }, { key: 'vendors', label: 'Vendors', columns: [{ key: 'name', label: 'Name', kind: 'text' }, { key: 'rating', label: 'Rating', kind: 'number' }] })
  await save(db, person(outsiderAccount.userId), other.id, [{ kind: 'create_record', table: vendors.id, values: { name: 'Synthetic Vendor One', rating: 4 } }])

  // projects, through prepare and confirm: their log rows carry the approval
  const project = async (name: string, description: string) => {
    const prepared = (await call(platform, owner, 'prepare_workspace_change', { operation: { kind: 'create_node', nodeKind: 'project', name, description } }, w)).body as { id: string; digest: string }
    const done = (await call(platform, owner, 'confirm_workspace_change', { previewId: prepared.id, digest: prepared.digest, confirmed: true }, w)).body as { id: string }
    return { id: done.id, previewId: prepared.id }
  }
  const oncology = await project('Oncology programme', 'Synthetic studies and their sponsors')
  const operations = await project('Operations', 'Internal trackers')

  const tracker = crypto.randomUUID(), directory = crypto.randomUUID(), retired = crypto.randomUUID()
  await asWorkspace(db, ws, async tx => {
    await tx.unsafe(`insert into platform.apps(id, workspace_id, name, project_id, archived_at) values ($2, $1, 'Study tracker', $5, null), ($3, $1, 'Company directory', $5, null), ($4, $1, 'Retired notes', null, now())`,
      [ws, tracker, directory, retired, oncology.id])
    await tx.unsafe("insert into platform.app_members(workspace_id, app_id, user_id, role) values ($1, $2, $3, 'editor')", [ws, tracker, memberAccount.userId])
    await tx.unsafe("insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'companies', $3)", [ws, directory, companies.id])
    await tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'none')", [ws, salaries.id, memberAccount.userId])
  })

  // record changes: by the owner, by the member, and through an app
  const asOwner = () => person(ownerAccount.userId, { requestId: crypto.randomUUID() })
  const created = await save(db, asOwner(), ws, Array.from({ length: 6 }, (_, n) => ({ kind: 'create_record' as const, table: companies.id, values: { name: `Synthetic Company ${n + 1}`, stage: 'Seed', headcount: 10 + n } })))
  const companyIds = created.rows.map(r => r.id)
  await save(db, asOwner(), ws, [{ kind: 'update_record', table: companies.id, id: companyIds[0], expectedVersion: created.rows[0].version, values: { stage: 'Series A', headcount: 42 } }])
  await save(db, asOwner(), ws, [{ kind: 'archive_record', table: companies.id, id: companyIds[5], expectedVersion: created.rows[5].version }])
  const byMember = await save(db, person(memberAccount.userId, { requestId: crypto.randomUUID() }), ws, [{ kind: 'create_record', table: companies.id, values: { name: 'Member Company', stage: 'Seed' } }])
  const throughApp = await save(db, person(ownerAccount.userId, { appId: directory, requestId: crypto.randomUUID() }), ws,
    [{ kind: 'create_record', table: { app: directory, role: 'companies' }, values: { name: 'Directory Company', headcount: 3 } }])
  const pay = await save(db, asOwner(), ws, [{ kind: 'create_record', table: salaries.id, values: { employee: 'Employee 1', salary: 60000 } }])
  await save(db, asOwner(), ws, [{ kind: 'update_record', table: salaries.id, id: pay.rows[0].id, expectedVersion: pay.rows[0].version, values: { salary: 65000 } }])

  // by hand: a permanent delete by a person, and the log rows the access and apps areas write
  await byHand(db, ws, ownerAccount.userId, async (tx, schema) => {
    const [{ physical_name }] = await tx.unsafe('select physical_name from platform.tables where id = $1', [companies.id])
    await tx.unsafe(`delete from ${schema}.${physical_name} where id = $1`, [companyIds[4]])
    await tx.unsafe("select platform.log('access.table', $1::jsonb, about_table => $2::uuid)", [JSON.stringify({ user: memberAccount.userId, changes: { level: ['edit', 'none'] } }), salaries.id])
    await tx.unsafe("select platform.log('app.role', $1::jsonb, app => $2::uuid)", [JSON.stringify({ user: memberAccount.userId, role: 'editor' }), tracker])
    await tx.unsafe("select platform.log('app.team_default', $1::jsonb, app => $2::uuid)", [JSON.stringify({ teamDefault: 'viewer' }), tracker])
    await tx.unsafe("select platform.log('app.share', $1::jsonb, app => $2::uuid)", [JSON.stringify({ mode: 'viewer' }), directory])
    await tx.unsafe("select platform.log('app.archive', $1::jsonb, app => $2::uuid)", [JSON.stringify({ name: 'Retired notes', changes: { archived: [false, true] } }), retired])
  })
  return { platform, owner, member, outsider, ownerAccount, memberAccount, ws, w, w2, companies, salaries, companyIds, memberRow: byMember.rows[0].id, appRow: throughApp.rows[0].id,
    projects: { oncology, operations }, apps: { tracker, directory, retired } }
}

test('logs: the recorded cases, an event of each kind, and what a member may see', async () => {
  const { db } = await host()
  const s = await scenario(db)
  const { platform, owner, member, outsider, w, w2 } = s
  const log = (who: typeof owner, input: Row = {}, where = w) => call(platform, who, 'read_workspace_activity', input, where)
  const page = (more: Row = {}) => ({ offset: 0, limit: 25, query: '', category: 'all', outcome: 'all', ...more })
  const rowsOf = (answer: { body: unknown }) => (answer.body as Page).rows
  const done = new Set<string>()
  const same = (name: string, answer: { status: number; body: unknown }, ignore: (string | RegExp)[] = []) => { done.add(name); assertRecorded(AREA, name, answer, { ignore }) }

  const first = await log(owner, page())
  same('log, first page (owner)', first)
  const all = first.body as Page
  assert.equal(all.scope, 'Workspace audit metadata')
  assert.equal(all.total, all.rows.length, 'the scenario fits one page')
  assert.deepEqual(all.apps.map(a => a.name), ['Company directory', 'Retired notes', 'Study tracker'])
  assert.deepEqual(all.projects.map(p => p.name), ['Project 1', 'Oncology programme', 'Operations'])
  assert.deepEqual(all.rows.map(r => Number(r.id)), all.rows.map(r => Number(r.id)).sort((a, b) => b - a), 'newest first')

  // an event of each kind, as the screen shows it
  const find = (rows: Row[], action: string, resource?: string) => rows.find(r => r.action === action && (!resource || r.resource_id === resource))!
  const update = find(all.rows, 'record.updated', s.companyIds[0])
  assert.deepEqual([update.actor_name, update.origin, update.category, update.resource_name, update.outcome], ['Olivia Test', 'human', 'data', 'Companies', 'succeeded'])
  assert.deepEqual(update.changed_fields, ['Stage', 'Headcount'])
  assert.deepEqual([update.authorization_kind, update.authorized_by, update.authorized_by_id, update.authorization_id], ['direct_action', 'Olivia Test', s.ownerAccount.userId, null])
  assert.equal(find(all.rows, 'record.created', s.memberRow).actor_name, 'Marco Test')
  assert.deepEqual([find(all.rows, 'record.deleted', s.companyIds[5]).category, find(all.rows, 'record.deleted_permanently', s.companyIds[4]).category], ['deletion', 'deletion'])
  const viaApp = find(all.rows, 'record.created', s.appRow)
  assert.deepEqual([viaApp.app_name, viaApp.app_id, viaApp.project_id, viaApp.resource_name], ['Company directory', s.apps.directory, s.projects.oncology.id, 'Companies'])
  const created = find(all.rows, 'workspace.create_node', s.projects.operations.id)
  assert.deepEqual([created.resource_name, created.category, created.project_id, created.authorization_kind, created.authorization_id, created.authorized_by],
    ['Operations', 'configuration', s.projects.operations.id, 'approval', s.projects.operations.previewId, 'Olivia Test'])
  assert.deepEqual(created.changed_fields, ['Name'])
  const access = find(all.rows, 'access.table')
  assert.deepEqual([access.category, access.resource_id, access.resource_name, access.changed_fields, access.has_change_values], ['access', s.salaries.id, 'Salaries', ['Access level'], true])
  const role = find(all.rows, 'app.role')
  assert.deepEqual([role.resource_id, role.resource_name, role.app_name, role.project_id, role.category], [s.apps.tracker, 'Study tracker', 'Study tracker', s.projects.oncology.id, 'configuration'])

  // the filters of the screen
  same('log, second page', await log(owner, page({ offset: 25, limit: 10 })))
  for (const category of ['access', 'deletion', 'data', 'configuration', 'automation']) {
    const answer = await log(owner, page({ category }))
    same(`log, category ${category}`, answer)
    assert.deepEqual([...new Set(rowsOf(answer).map(r => r.category))], category === 'automation' ? [] : [category])
    assert.equal((answer.body as Page).total, all.rows.filter(r => r.category === category).length)
  }
  const search = await log(owner, page({ query: 'Study tracker' }))
  same('log, search', search)
  assert.deepEqual(rowsOf(search).map(r => r.action).sort(), ['app.role', 'app.team_default'])
  assert.deepEqual(rowsOf(await log(owner, page({ query: 'marco' }))).map(r => r.id), all.rows.filter(r => r.actor_name === 'Marco Test').map(r => r.id))
  assert.equal(rowsOf(await log(owner, page({ query: 'record.updated' }))).length, 2)
  const one = await log(owner, page({ actorId: s.memberAccount.userId }))
  same('log, one person', one)
  assert.deepEqual(rowsOf(one).map(r => r.resource_id), [s.memberRow])
  const inProject = await log(owner, page({ projectId: s.projects.oncology.id }))
  same('log, one project', inProject)
  assert.deepEqual(rowsOf(inProject).map(r => r.action).sort(), ['app.role', 'app.share', 'app.team_default', 'record.created', 'workspace.create_node'])
  const ofApp = await log(owner, page({ appId: s.apps.tracker }))
  same('log, one app', ofApp)
  assert.equal(rowsOf(ofApp).length, 2)
  const ofRecord = await log(owner, page({ resourceId: s.companyIds[0] }))
  same('log, one record', ofRecord)
  assert.deepEqual(rowsOf(ofRecord).map(r => r.action), ['record.updated', 'record.created'])
  assert.deepEqual(rowsOf(await log(owner, page({ resourceId: s.apps.directory }))).map(r => r.action), ['app.share'])
  assert.deepEqual(rowsOf(await log(owner, page({ resourceId: s.projects.oncology.id }))).map(r => r.action), ['workspace.create_node'])
  assert.deepEqual(rowsOf(await log(owner, page({ resourceId: s.salaries.id }))).map(r => r.action), ['access.table'])
  same('log, failed outcomes only', await log(owner, page({ outcome: 'failed' })))
  const window = await log(owner, page({ since: '2020-01-01T00:00:00.000Z', until: '2099-01-01T00:00:00.000Z' }))
  same('log, time window', window)
  assert.equal((window.body as Page).total, all.total)
  const past = await log(owner, page({ until: '2020-01-01T00:00:00.000Z' }))
  same('log, window in the past (empty)', past)
  assert.deepEqual([(past.body as Page).total, (past.body as Page).nextOffset], [0, null])
  same('log, older than the first read', await log(owner, page({ before: all.before })))
  same('log, defaults', await log(owner))
  same('log, page too large', await log(owner, page({ limit: 201 })))
  same('log, unknown category', await log(owner, page({ category: 'billing' })))
  same('log, no access to the organization', await log(outsider, page()))
  for (const bad of [{ offset: -1 }, { limit: 0 }, { since: 'yesterday' }, { before: 'now' }, { appId: 'x' }, { outcome: 'odd' }]) assert.equal((await log(owner, page(bad))).status, 400, JSON.stringify(bad))

  // a member: record changes in the tables they can read, nothing of Salaries, no access or project events
  const limited = await log(member, page())
  same('log, first page (member)', limited)
  const seen = limited.body as Page
  assert.equal(seen.scope, 'Permitted resource activity and your execution statuses')
  assert.ok(seen.rows.length > 0 && seen.rows.every(r => r.action.startsWith('record.') && r.resource_name === 'Companies'), JSON.stringify(seen.rows.map(r => [r.action, r.resource_name])))
  assert.equal(seen.total, all.rows.filter(r => r.action.startsWith('record.') && r.resource_name === 'Companies').length)
  assert.deepEqual(seen.apps.map(a => a.name), ['Company directory', 'Study tracker'])
  for (const hidden of [{ resourceId: s.salaries.id }, { query: 'Salaries' }, { category: 'access' }, { query: 'Employee' }]) assert.equal(((await log(member, page(hidden))).body as Page).total, 0, JSON.stringify(hidden))
  const elsewhere = await log(owner, page(), w2)
  same('log, organization where the owner is a viewer', elsewhere)
  assert.deepEqual(rowsOf(elsewhere).map(r => [r.action, r.resource_name, r.actor_name]), [['record.created', 'Vendors', 'Nadia Test']])

  // an owner's assistant does not get the full view (10.3)
  const assistant = await log({ ...owner, principal: 'claude', channel: 'conversation-claude', csrf: undefined }, page())
  assert.equal((assistant.body as Page).scope, 'Permitted resource activity and your execution statuses')
  assert.ok(rowsOf(assistant).every(r => !['access.table', 'workspace.create_node'].includes(r.action)) && rowsOf(assistant).some(r => r.action === 'app.role'))

  // the before and after of one event
  const details = (who: typeof owner, eventId: unknown, where = w) => call(platform, who, 'read_activity_changes', { eventId }, where)
  const changes = async (row: Row) => ((await details(owner, row.id)).body as { changes: Row[] }).changes
  assert.deepEqual(await changes(update), [
    { field: 'Stage', before: { text: 'Seed', truncated: false }, after: { text: 'Series A', truncated: false } },
    { field: 'Headcount', before: { text: '10', truncated: false }, after: { text: '42', truncated: false } }])
  assert.deepEqual((await changes(find(all.rows, 'record.created', s.memberRow))).map(c => [c.field, c.before.text, c.after.text]), [['Name', 'Not set', 'Member Company'], ['Stage', 'Not set', 'Seed']])
  assert.deepEqual(await changes(access), [{ field: 'Access level', before: { text: 'edit', truncated: false }, after: { text: 'none', truncated: false } }])
  assert.deepEqual((await changes(created)).map(c => [c.field, c.before.text, c.after.text]), [['Name', 'Not recorded', 'Operations']])
  // every recorded kind of event has the same shape of answer
  const kinds = recorded(AREA).filter(e => e.case.startsWith('log event: '))
  const samples = [update, access, created, role, viaApp, find(all.rows, 'record.deleted'), find(all.rows, 'app.share')]
  for (const [n, entry] of kinds.entries()) same(entry.case, await details(owner, samples[n % samples.length].id))
  same('log event (member)', await details(member, access.id))
  same('log event, no access to the organization', await details(outsider, update.id))
  same('log event, unknown', await details(owner, s.ws))
  same('log event, malformed id', await details(owner, 'latest'))
  assert.equal((await details(owner, '999999999')).status, 404)
  // a member reads the values of a record they can read and nothing of a hidden table
  assert.equal((await details(member, update.id)).status, 200)
  const salaryEvent = all.rows.find(r => r.resource_name === 'Salaries' && r.action === 'record.updated')!
  assert.deepEqual(((await details(owner, salaryEvent.id)).body as { changes: Row[] }).changes.map(c => [c.field, c.after.text]), [['Salary', '65000']])
  assert.deepEqual([(await details(member, salaryEvent.id)).status, ((await details(member, salaryEvent.id)).body as Row).message], [404, 'Event unavailable'])
  assert.equal((await details(member, role.id)).status, 404)

  // a renamed field shows its name of today; an archived one is named to the full view only
  await schemaChange(db, s.ws, { userId: s.ownerAccount.userId, principal: 'person' }, async change => {
    await change.tx.unsafe("update platform.columns set label = 'Funding stage' where table_id = $1 and key = 'stage'", [s.companies.id])
    await change.tx.unsafe("update platform.columns set archived_at = now() where table_id = $1 and key = 'headcount'", [s.companies.id])
  })
  assert.deepEqual(find(rowsOf(await log(owner, page())), 'record.updated', s.companyIds[0]).changed_fields, ['Funding stage', 'Headcount'])
  assert.deepEqual(find(rowsOf(await log(member, page())), 'record.updated', s.companyIds[0]).changed_fields, ['Funding stage'])
  assert.deepEqual(((await details(member, update.id)).body as { changes: Row[] }).changes.map(c => c.field), ['Funding stage'])

  // one app's log
  const appLog = (who: typeof owner, input: Row, where = w) => call(platform, who, 'read_app_log', input, where)
  const own = await appLog(owner, { appId: s.apps.tracker, offset: 0 })
  same('app log (owner)', own)
  assert.deepEqual((own.body as { rows: Row[] }).rows.map(r => [r.action, r.description, r.actorName, r.origin]),
    [['app.team_default', 'Set the team default to Viewer', 'Olivia Test', 'human'], ['app.role', 'Made Marco Test an editor', 'Olivia Test', 'human']])
  same('app log, later page (empty)', await appLog(owner, { appId: s.apps.tracker, offset: 1 }))
  const directory = await appLog(owner, { appId: s.apps.directory, offset: 0 })
  // `changes` is on record entries only; the recorded apps had none (src/shared/AppActivity.tsx reads it when present)
  same('app log, app without activity of its own', directory, [/^rows\[\d+\]\.changes$/])
  const entries = (directory.body as { rows: Row[]; name: string }).rows
  assert.deepEqual(entries.map(r => r.description), ['Shared the app', 'Added a record in Companies'])
  assert.deepEqual(entries[1].changes.map((c: Row) => [c.field, c.after.text]), [['Name', 'Directory Company'], ['Headcount', '3']])   // the full view names the archived field too
  assert.equal(entries[0].changes, undefined)
  const paged = (await appLog(owner, { appId: s.apps.directory, offset: 0, limit: 1 })).body as { rows: Row[]; nextOffset: number }
  assert.deepEqual([paged.rows.map(r => r.id), paged.nextOffset], [[entries[0].id], Number(entries[0].id)])
  const rest = (await appLog(owner, { appId: s.apps.directory, offset: paged.nextOffset, limit: 1 })).body as { rows: Row[]; nextOffset: number | null }
  assert.deepEqual([rest.rows.map(r => r.id), rest.nextOffset], [[entries[1].id], null])
  assert.deepEqual(((await appLog(owner, { appId: s.apps.retired })).body as { rows: Row[] }).rows.map(r => r.description), ['Archived the app'])
  same('app log (member, an editor of the app)', await appLog(member, { appId: s.apps.tracker, offset: 0 }))
  same('app log, unknown app', await appLog(owner, { appId: s.ws, offset: 0 }))
  same('app log, no access to the organization', await appLog(outsider, { appId: s.apps.tracker, offset: 0 }))
  assert.equal((await appLog(member, { appId: s.apps.retired })).status, 404)
  // an owner of the app reads its log, and sees its events in the workspace log as well
  await asWorkspace(db, s.ws, tx => tx.unsafe("update platform.app_members set role = 'owner' where app_id = $1 and user_id = $2", [s.apps.tracker, s.memberAccount.userId]))
  assert.equal(((await appLog(member, { appId: s.apps.tracker })).body as { rows: Row[] }).rows.length, 2)
  assert.deepEqual(rowsOf(await log(member, page({ appId: s.apps.tracker }))).map(r => [r.action, r.has_change_values]), [['app.team_default', false], ['app.role', false]])

  assert.deepEqual(recorded(AREA).map(e => e.case).filter(name => !done.has(name)), [], 'every recorded case is asserted')

  // one flight each (the snapshots are warm: the role change above made them stale once)
  await log(owner, page()); await log(member, page())
  for (const run of [() => log(owner, page()), () => log(member, page({ query: 'company' })), () => details(owner, update.id), () => appLog(owner, { appId: s.apps.directory })]) {
    const { value, flights } = await countFlights(run)
    assert.deepEqual([value.status, flights], [200, 1])
  }
})

test('logs: pages are found by position, never by counting past rows', async () => {
  const { db } = await host()
  const s = await scenario(db)
  const { platform, owner, member, w } = s
  // every statement the readers send
  const sent: string[] = []
  const request = db.request.bind(db)
  db.request = (args, statements) => { sent.push(...statements.filter(text => text.includes('from _audit e'))); return request(args, statements) }
  after(() => { db.request = request })
  const read = async (who: typeof owner, input: Row) => (await call(platform, who, 'read_workspace_activity', input, w)).body as Page

  for (const who of [owner, member]) {
    const whole = await read(who, { limit: 200 })
    assert.ok(whole.total > 8 && whole.total === whole.rows.length)
    // forwards, as the screen's Next and its export do
    sent.length = 0
    const seen: Row[] = []
    let before: string | undefined, offset: number | null = 0, pages = 0
    while (offset !== null) {
      const page: Page = await read(who, { offset, limit: 4, ...(before ? { before } : {}) })
      assert.equal(page.total, whole.total)
      seen.push(...page.rows)
      before = page.before
      offset = page.nextOffset
      pages++
      // something new happens between two pages: it is not part of this reading
      if (pages === 1) await save(db, person(s.ownerAccount.userId), s.ws, [{ kind: 'create_record', table: s.companies.id, values: { name: 'Late Company' } }])
    }
    assert.deepEqual(seen.map(r => r.id), whole.rows.map(r => r.id))
    assert.equal(pages, Math.ceil(whole.total / 4))
    assert.ok(sent.length === pages && sent.every(text => !/\boffset\b/.test(text)), 'no page skipped rows')
    assert.equal(sent.filter(text => text.includes('count(*)')).length, 1, 'the total is counted once per reading')
    // backwards, as the screen's Previous does, and the same page again
    const last = whole.total - (whole.total % 4 || 4)
    const previous = await read(who, { offset: last - 4, limit: 4, before })
    assert.deepEqual(previous.rows.map(r => r.id), whole.rows.slice(last - 4, last).map(r => r.id))
    assert.equal(previous.nextOffset, last)
    const again = await read(who, { offset: last - 4, limit: 4, before: previous.before })
    assert.deepEqual(again.rows.map(r => r.id), previous.rows.map(r => r.id))
    assert.ok(sent.every(text => !/\boffset\b/.test(text)))
    // a new reading sees the new event
    assert.equal((await read(who, { limit: 200 })).total, whole.total + 1)
    // a jump the cursor does not lead to, other filters, or a plain time: still the right rows
    assert.deepEqual((await read(who, { offset: 5, limit: 3, before })).rows.map(r => r.id), whole.rows.slice(5, 8).map(r => r.id))
    assert.deepEqual((await read(who, { offset: 4, limit: 4, before, category: 'data' })).rows.map(r => r.id), whole.rows.filter(r => r.category === 'data').slice(4, 8).map(r => r.id))
    const time = readBefore(before)!.time!
    assert.equal(readBefore(time)!.anchor, undefined)
    assert.ok((await read(who, { offset: 0, limit: 200, before: time })).total >= whole.total)
  }

  // the cursor on its own
  const anchor = { head: 90, total: 50, offset: 20, next: 30, first: 70, last: 61 }
  assert.deepEqual(seek(0, 10, anchor), { kind: 'newest' })
  assert.deepEqual(seek(30, 10, anchor), { kind: 'older', than: 61 })
  assert.deepEqual(seek(10, 10, anchor), { kind: 'newer', than: 70 })
  assert.deepEqual(seek(20, 10, anchor), { kind: 'from', seq: 70 })
  assert.deepEqual(seek(40, 10, anchor), { kind: 'skip', offset: 40 })
  assert.deepEqual(seek(30, 10, undefined), { kind: 'skip', offset: 30 })
  assert.equal(readBefore('2026-12-18T19:23:38.583Z#90.50.20.30.70.61.zzzzzzzzzzzz'), null)
  assert.equal(readBefore('tomorrow'), null)
})
