// The Access page against the recorded behaviour: directory, grid, drafts, effective
// access, assistant levels and what an invitation can grant.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { closeHost, host, person } from './host.js'
import { caller } from './router-host.js'
import { assertRecorded } from './fixtures.js'
import { accessScenario } from './access-scenario.js'
import { countFlights } from '../../app/server/src/db/database.js'
import { queryRecords } from '../../app/server/src/records/query.js'
import { save as saveRecords } from '../../app/server/src/records/save.js'
import { PlatformError } from '../../app/server/src/db/errors.js'

after(closeHost)
const AREA = 'access'
// Rows the recording has and the new grid has not (column rows, D12) carry extra keys;
// hint, field and appName are optional keys of a row.
const ROWS = [/^rows\[\d+\]\.(hint|field|appName)$/]
type Row = { key: string; kind: string; resourceId: string; name: string; read: boolean | 'mixed'; write: boolean | 'mixed'; canChange: boolean }
type Grid = { version: number; rows: Row[]; people: unknown[]; subject: string }

test('access: directory, grid and saving the grid', async () => {
  const { db } = await host()
  const s = await accessScenario(db)
  const { owner, member, colleague, outsider, w, w2, tables, apps, projects, op } = s

  assertRecorded(AREA, 'access directory (owner of one organization, viewer in another)', await s.op(owner, 'read_access_directory'))
  assertRecorded(AREA, 'access directory (member)', await op(member, 'read_access_directory'))
  assertRecorded(AREA, 'access directory, signed out', await op(null, 'read_access_directory'))
  assert.deepEqual(((await op(owner, 'read_access_directory')).body as { workspaces: { id: string; owned: boolean }[] }).workspaces.map(x => [x.id, x.owned]).sort(), [[w, true], [w2, false]].sort())

  const own = await countFlights(() => op(owner, 'read_access_grid'))
  assertRecorded(AREA, 'grid, own access (owner)', own.value, { ignore: ROWS })
  // the snapshot and the catalog are cached by now: the grid is one flight
  assert.equal((await countFlights(() => op(owner, 'read_access_grid'))).flights, 1)
  const grid = own.value.body as Grid
  assert.deepEqual(grid.rows.map(r => r.kind + ':' + r.name), ['tool:Company directory', 'tool:Dose calculator', 'tool:Study tracker', 'project:Oncology programme', 'project:Operations', 'project:Project 1',
    'table:Companies', 'table:Contacts', 'table:Salaries', 'table:Studies', 'database:Database', 'connection:ChatGPT', 'connection:Claude'])
  assert.ok(grid.rows.every(r => !r.canChange), 'an owner has no cell to change for themselves')

  const ofMember = await op(owner, 'read_access_grid', { subject: member.userId })
  assertRecorded(AREA, 'grid, the member', ofMember, { ignore: ROWS })
  const cell = (g: Grid, kind: string, id: string) => { const r = g.rows.find(x => x.kind === kind && x.resourceId === id)!; return [r.read, r.write] }
  const m = ofMember.body as Grid
  assert.deepEqual(cell(m, 'table', tables.salaries.id), [false, false])
  assert.deepEqual(cell(m, 'table', tables.contacts.id), [true, true])
  assert.deepEqual(cell(m, 'database', w), ['mixed', 'mixed'])
  assert.deepEqual(cell(m, 'tool', apps.calculator), [false, false])
  assert.deepEqual(cell(m, 'project', projects.operations), [false, false])
  assert.deepEqual(cell(m, 'project', projects.oncology), [true, true])

  const everyone = await op(owner, 'read_access_grid', { subject: 'all' })
  assertRecorded(AREA, 'grid, everyone', everyone, { ignore: ROWS })
  assert.deepEqual(cell(everyone.body as Grid, 'table', tables.salaries.id), ['mixed', 'mixed'])
  const chatgpt = await op(owner, 'read_access_grid', { subject: 'chatgpt' })
  assertRecorded(AREA, 'grid, ChatGPT', chatgpt, { ignore: [...ROWS, 'maximum'] })
  assert.deepEqual((chatgpt.body as { maximum?: unknown }).maximum, { data: 'view', apps: 'view' }, 'the grid carries the maximum its Apps and Database rows set')
  // ChatGPT may view at most: no table is writable through it
  assert.deepEqual(cell(chatgpt.body as Grid, 'table', tables.companies.id), [true, false])
  assert.deepEqual((chatgpt.body as Grid).rows.filter(r => r.kind === 'connection').map(r => [r.name, r.read, r.write, r.canChange]), [['ChatGPT', true, false, true]])
  assertRecorded(AREA, 'grid, Claude', await op(owner, 'read_access_grid', { subject: 'claude' }), { ignore: [...ROWS, 'maximum'] })
  assert.equal('maximum' in ((await op(owner, 'read_access_grid', { subject: member.userId })).body as object), false)

  const mine = await op(member, 'read_access_grid')
  assertRecorded(AREA, 'grid, read by the member', mine, { ignore: ROWS })
  assert.deepEqual((mine.body as Grid).rows.map(r => r.name), ['Company directory', 'Study tracker', 'Oncology programme', 'Companies', 'Contacts', 'Studies', 'Database'])
  assertRecorded(AREA, 'grid, member asks about another person', await op(member, 'read_access_grid', { subject: owner.userId }))
  assertRecorded(AREA, 'grid, unknown subject', await op(owner, 'read_access_grid', { subject: w }))
  assertRecorded(AREA, 'grid, no access to the organization', await op(outsider, 'read_access_grid'))
  // The recording's first row there is a column row; the new grid has table rows only.
  const guest = await op(owner, 'read_access_grid', {}, w2)
  assertRecorded(AREA, 'grid, organization where the owner is a viewer', guest, { ignore: [/^rows\[\d+\]/] })
  assert.deepEqual((guest.body as Grid).rows.map(r => [r.kind, r.name, r.read, r.write]), [['table', 'Vendors', true, false], ['database', 'Database', true, false]])

  // Saving. The member reads Contacts through the records core before and after: the
  // change holds on the very next request.
  const asMember = person(member.userId)
  const addContact = (name: string) => saveRecords(db, asMember, w, [{ kind: 'create_record', table: tables.contacts.id, values: { name } }])
  await addContact('Before the change')
  const change = (subject: string, kind: string, resourceId: string, read: boolean, write: boolean) => ({ subject, kind, resourceId, read, write })
  const save = (who: typeof owner, expectedVersion: number, changes: unknown[]) => op(who, 'save_access_grid', { batch: { expectedVersion, changes } })
  const version = async () => ((await op(owner, 'read_access_grid')).body as Grid).version

  const saved = await countFlights(() => save(owner, grid.version, [change(member.userId, 'table', tables.contacts.id, true, false)]))
  assertRecorded(AREA, 'save grid: member may view but not edit a table', saved.value)
  assert.equal(saved.flights, 1, 'a grid save is one flight')
  assert.ok((saved.value.body as { version: number }).version > grid.version, 'the access version was raised')
  assert.equal((saved.value.body as { version: number }).version, await version())
  // the member's very next request: the write is refused, the read still answers
  await assert.rejects(addContact('After the change'), (error: unknown) => error instanceof PlatformError && error.code === 'forbidden')
  assert.equal((await queryRecords(db, asMember, w, { table: tables.contacts.id })).rows.length, 1)
  assert.equal((await rights(db, asMember, w)).snapshotOf.tables.get(tables.contacts.id), 'view')

  assertRecorded(AREA, 'save grid, stale version', await save(owner, grid.version, [change(member.userId, 'table', tables.contacts.id, true, true)]))
  // An assistant has no cell per table any more: the recorded batch is refused rather
  // than saved in part; without the assistant's change it is saved.
  const mixed = await save(owner, await version(), [change('claude', 'table', tables.salaries.id, false, false), change(member.userId, 'table', tables.companies.id, true, false)])
  assert.equal(mixed.status, 400)
  assert.equal((mixed.body as { error: string }).error, 'invalid_input')
  assertRecorded(AREA, 'save grid: several changes (an assistant and a person)', await save(owner, await version(), [change(member.userId, 'table', tables.companies.id, true, false), change(colleague.userId, 'tool', apps.calculator, true, false)]))
  // "Everyone may view the calculator": the recording refused it for the app's old source
  // format (409 review_tool_source); now it sets the app's team default.
  const team = await save(owner, await version(), [change('all', 'tool', apps.calculator, true, false)])
  assert.equal(team.status, 200)
  assert.deepEqual(team.body && Object.keys(team.body as object), ['saved', 'version'])
  assertRecorded(AREA, 'save grid, editing without viewing', await save(owner, await version(), [change(member.userId, 'table', tables.contacts.id, false, true)]))
  assertRecorded(AREA, 'save grid, no changes', await save(owner, await version(), []))
  assertRecorded(AREA, 'save grid, unknown resource', await save(owner, await version(), [change(member.userId, 'table', w, true, true)]))
  assertRecorded(AREA, 'save grid (member, not allowed)', await save(member, await version(), [change(member.userId, 'table', tables.contacts.id, true, true)]))
  for (const [bad, status] of [[change(owner.userId, 'table', tables.contacts.id, true, false), 400], [change(w, 'table', tables.contacts.id, true, false), 404], [change(outsider.userId, 'tool', apps.tracker, true, false), 404],
    [change(member.userId, 'project', w, true, false), 404], [change(member.userId, 'connection', w, true, false), 400], [change(member.userId, 'column', tables.contacts.id, true, false), 400]] as const) {
    assert.equal((await save(owner, await version(), [bad])).status, status, JSON.stringify(bad))
  }

  const after = await op(owner, 'read_access_grid', { subject: member.userId })
  assertRecorded(AREA, 'grid, the member after the change', after, { ignore: ROWS })
  const a = after.body as Grid
  assert.deepEqual(cell(a, 'table', tables.contacts.id), [true, false])
  assert.deepEqual(cell(a, 'table', tables.companies.id), [true, false])
  assert.deepEqual(cell(a, 'tool', apps.calculator), [true, false], 'the team default reaches the member')
  assert.deepEqual(cell(a, 'project', projects.operations), [true, false])

  // The rest of the translation: database rows, the team, projects, an assistant's maximum.
  let v = await version()
  assert.equal((await save(owner, v, [change(colleague.userId, 'database', w, true, false), change(colleague.userId, 'table', tables.studies.id, true, true)])).status, 200)
  let c = (await op(owner, 'read_access_grid', { subject: colleague.userId })).body as Grid
  assert.deepEqual([cell(c, 'table', tables.salaries.id), cell(c, 'table', tables.studies.id), cell(c, 'database', w)], [[true, false], [true, true], [true, 'mixed']])
  v = await version()
  assert.equal((await save(owner, v, [change('all', 'table', tables.salaries.id, false, false), change(member.userId, 'project', projects.oncology, true, false), change('chatgpt', 'connection', w, false, false)])).status, 200)
  c = (await op(owner, 'read_access_grid', { subject: 'all' })).body as Grid
  assert.deepEqual(cell(c, 'table', tables.salaries.id), [false, false])
  const m2 = (await op(owner, 'read_access_grid', { subject: member.userId })).body as Grid
  assert.deepEqual([cell(m2, 'tool', apps.tracker), cell(m2, 'tool', apps.directory), cell(m2, 'connection', w)], [[true, false], [true, false], [false, false]])
  const levels = (await op(owner, 'read_assistant_levels')).body as { assistants: { id: string; maximum: { data: string; apps: string } }[] }
  assert.deepEqual(levels.assistants[0].maximum, { data: 'blocked', apps: 'view' })
  // The Apps row of an assistant sets its Apps level and leaves its Data level; both in one batch set both.
  v = await version()
  assert.equal((await save(owner, v, [{ ...change('chatgpt', 'connection', w, true, true), field: 'apps' }])).status, 200)
  v = await version()
  assert.equal((await save(owner, v, [change('claude', 'connection', w, true, false), { ...change('claude', 'connection', w, false, false), field: 'apps' }])).status, 200)
  const after2 = ((await op(owner, 'read_assistant_levels')).body as { assistants: { id: string; maximum: unknown }[] }).assistants
  assert.deepEqual(after2.map(a => [a.id, a.maximum]), [['chatgpt', { data: 'blocked', apps: 'edit' }], ['claude', { data: 'view', apps: 'blocked' }]])
  v = await version()
  assert.equal((await save(owner, v, [change('all', 'database', w, true, true)])).status, 200)
  const rules = await db.transaction(async tx => { await tx.unsafe("select set_config('platform.workspaces', $1, true)", [`{${w}}`]); return tx.unsafe('select table_id, subject_kind, level from platform.table_access where workspace_id = $1', [w]) })
  assert.deepEqual(rules.map(r => [r.table_id, r.subject_kind, r.level]), [[null, 'team', 'edit']], '"everyone, the whole database" leaves one rule')

  // every save wrote one log row
  const log = await s.audit('access.grid')
  assert.equal(log.length, 8)
  assert.ok(log.every(r => (r.how as { kind: string }).kind === 'direct' && Array.isArray((r.detail as { changes: unknown[] }).changes)))

  // An assistant cannot save access: its batch waits as a draft for the owner.
  const claude = caller(owner, { principal: 'claude', channel: 'conversation-claude' })
  v = await version()
  const propose = () => op(claude, 'save_access_grid', { batch: { expectedVersion: v, changes: [change(member.userId, 'table', tables.contacts.id, true, true)] } })
  // One limited to less than Edit cannot propose access either, its own included.
  assert.deepEqual([(await propose()).status, await version()], [403, v])
  assert.equal((await save(owner, v, [change('claude', 'connection', w, true, true), { ...change('claude', 'connection', w, true, true), field: 'apps' }])).status, 200)
  v = await version()
  const drafted = await propose()
  assert.equal(drafted.status, 200)
  const { reviewUrl, saved: wasSaved } = drafted.body as { reviewUrl: string; saved: boolean }
  assert.equal(wasSaved, false)
  assert.equal(await version(), v, 'a draft changes nothing')
  const reviewId = new URL(reviewUrl).searchParams.get('accessReview')!
  assert.equal(reviewUrl, `https://platform.test/?tab=access-control&workspaceId=${w}&accessReview=${reviewId}`)
  const draft = await countFlights(() => op(owner, 'read_access_grid_draft', { reviewId }))
  assertRecorded(AREA, 'grid draft prepared by an assistant', draft.value)
  assert.equal(draft.flights, 1)
  assert.deepEqual(draft.value.body, { expectedVersion: v, changes: [change(member.userId, 'table', tables.contacts.id, true, true)] })
  assertRecorded(AREA, 'grid draft, read by the member', await op(member, 'read_access_grid_draft', { reviewId }))
  assertRecorded(AREA, 'grid draft, unknown review', await op(owner, 'read_access_grid_draft', { reviewId: w }))
  assert.equal((await op(caller(member, { principal: 'claude', channel: 'conversation-claude' }), 'save_access_grid', { batch: { expectedVersion: v, changes: [change(member.userId, 'table', tables.contacts.id, true, true)] } })).status, 403)

  const effective = await countFlights(() => op(owner, 'read_effective_access'))
  assertRecorded(AREA, 'effective access (owner)', effective.value)
  assert.equal(effective.flights, 1)
  assertRecorded(AREA, 'effective access (member)', await op(member, 'read_effective_access'))
  const members = await countFlights(() => op(owner, 'list_project_sharing_members'))
  assertRecorded(AREA, 'sharing members (owner)', members.value)
  assert.equal(members.flights, 1)
  assert.deepEqual((members.value.body as { name: string }[]).map(p => p.name), ['Colleague Test', 'Member Test', 'Owner Test'])
  assertRecorded(AREA, 'sharing members (member)', await op(member, 'list_project_sharing_members'))
  assertRecorded(AREA, 'sharing members, no access to the organization', await op(outsider, 'list_project_sharing_members'))

  // what an invitation can grant: the owner's rows, without the assistants
  const resources = await countFlights(() => op(owner, 'list_invitation_resources'))
  assertRecorded('people-account', 'what an invitation can grant', resources.value, { ignore: ROWS })
  assert.equal(resources.flights, 1)
  assert.ok((resources.value.body as Grid).rows.every(r => ['tool', 'project', 'table', 'database'].includes(r.kind)))
  assertRecorded('people-account', 'what an invitation can grant (member, not allowed)', await op(member, 'list_invitation_resources'))
})

test('access: assistant levels', async () => {
  const { db } = await host()
  const s = await accessScenario(db)
  const { owner, member, outsider, w, tables, op } = s
  type Levels = { version: number; assistants: { id: string; maximum: object; mine: object; effective: object }[]; people?: { name: string }[] }

  const read = await countFlights(() => op(owner, 'read_assistant_levels'))
  assertRecorded(AREA, 'assistant levels (owner)', read.value)
  assert.equal((await countFlights(() => op(owner, 'read_assistant_levels'))).flights, 1)
  assert.deepEqual((read.value.body as Levels).people!.map(p => p.name), ['Colleague Test', 'Member Test', 'Owner Test'])
  assertRecorded(AREA, 'assistant levels (member)', await op(member, 'read_assistant_levels'))
  assertRecorded(AREA, 'assistant levels, no access to the organization', await op(outsider, 'read_assistant_levels'))

  // the member's Claude reads and writes Contacts until the organization says view only
  const claude = person(member.userId, { principal: 'claude' })
  assert.equal((await rights(db, claude, w)).snapshotOf.tables.get(tables.contacts.id), 'edit')
  const set = await countFlights(() => op(owner, 'set_assistant_maximum', { assistant: 'claude', data: 'view', apps: 'edit' }))
  assertRecorded(AREA, 'organization maximum for Claude', set.value)
  assert.equal(set.flights, 1, 'the change and the answer are one flight')
  assert.ok((set.value.body as Levels).version > (read.value.body as Levels).version)
  assert.equal((await rights(db, claude, w)).snapshotOf.tables.get(tables.contacts.id), 'view', 'the next request of the assistant is view only')
  assertRecorded(AREA, 'organization maximum, blocked', await op(owner, 'set_assistant_maximum', { assistant: 'chatgpt', data: 'blocked', apps: 'blocked' }))
  assertRecorded(AREA, 'organization maximum (member, not allowed)', await op(member, 'set_assistant_maximum', { assistant: 'claude', data: 'edit', apps: 'edit' }))
  assertRecorded(AREA, 'organization maximum, unknown level', await op(owner, 'set_assistant_maximum', { assistant: 'claude', data: 'admin', apps: 'edit' }))
  // an assistant never changes what assistants may do
  assert.equal((await op(caller(owner, { principal: 'claude', channel: 'conversation-claude' }), 'set_assistant_maximum', { assistant: 'claude', data: 'edit', apps: 'edit' })).status, 403)
  assert.equal((await op(caller(owner, { channel: 'panel-claude' }), 'set_my_assistant_limit', { assistant: 'claude', data: 'edit', apps: 'edit' })).status, 403)

  const limited = await op(member, 'set_my_assistant_limit', { assistant: 'claude', data: 'blocked', apps: 'view' })
  assertRecorded(AREA, 'own limit for Claude (member)', limited)
  assert.deepEqual((limited.body as Levels).assistants[1], { id: 'claude', name: 'Claude', maximum: { data: 'view', apps: 'edit' }, mine: { data: 'blocked', apps: 'view' }, effective: { data: 'blocked', apps: 'view' } })
  assert.equal((await rights(db, claude, w)).snapshotOf.tables.size, 0)
  const above = await op(member, 'set_my_assistant_limit', { assistant: 'claude', data: 'edit', apps: 'edit' })
  assertRecorded(AREA, 'own limit above the organization maximum', above)
  assert.deepEqual((above.body as Levels).assistants[1].effective, { data: 'view', apps: 'edit' })
  assertRecorded(AREA, 'own limit, unknown assistant', await op(owner, 'set_my_assistant_limit', { assistant: 'gemini', data: 'view', apps: 'view' }))
  assertRecorded(AREA, 'assistant levels (member, after the changes)', await op(member, 'read_assistant_levels'))

  assert.deepEqual((await s.audit('access.assistant%')).map(r => r.action), ['access.assistant_maximum', 'access.assistant_maximum', 'access.assistant_limit', 'access.assistant_limit'])
})

// The snapshot a request of this session works with, loaded the way a request loads it.
async function rights(db: Parameters<typeof accessScenario>[0], session: ReturnType<typeof person>, workspaceId: string) {
  const { runInWorkspace } = await import('../../app/server/src/records/context.js')
  const snapshotOf = await runInWorkspace(db, session, workspaceId, {}, open => ({ args: {}, statements: ['select to_json(1) as r'], read: () => open.access }))
  return { snapshotOf }
}
