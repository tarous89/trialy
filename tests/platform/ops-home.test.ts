// Apps home, the apps list and moving an app, against the recorded behaviour.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { countFlights } from '../../app/server/src/db/database.js'
import { loadCatalog } from '../../app/server/src/catalog/load.js'
import { closeHost, host } from './host.js'
import { call } from './router-host.js'
import { assertRecorded } from './fixtures.js'
import { homeScenario, logOf, newApp, type HomeScenario } from './ops-home-scenario.js'

after(closeHost)
const AREA = 'apps-home'
// the keys of archivedApps are workspace ids
const recordedHome = (name: string, answer: { status: number; body: unknown }) => assertRecorded(AREA, name, answer, { ignore: [/^archivedApps\./] })
const ALL = { offset: 0, limit: 20, query: '', projectId: '', kind: 'all', sort: 'updated' }
type Home = { projects: { id: string; name: string }[]; resources: { id: string; name: string; kind: string; canMove: boolean; placementVersion: number; projectIds: string[] }[]; total: number; nextOffset: number | null; archivedApps: Record<string, number>; revision: string }

let scenario: Promise<HomeScenario> | undefined
const seeded = () => (scenario ??= host().then(({ db }) => homeScenario(db)))
const names = (home: { body: unknown }) => (home.body as Home).resources.map(r => r.name)

test('home: the account-wide list, as recorded', async () => {
  const s = await seeded(), { platform, owner, member, outsider } = s
  const home = (who: typeof owner | null, input: Record<string, unknown> = {}) => call(platform, who, 'read_account_home', input)

  const first = await home(owner)
  recordedHome('home, first paint (owner)', first)
  assert.deepEqual(names(first).sort(), ['Company directory', 'Dose calculator', 'Study tracker'])
  const body = first.body as Home
  assert.deepEqual([body.total, body.nextOffset, body.archivedApps[s.w]], [3, null, 1])
  assert.deepEqual(body.resources.find(r => r.name === 'Study tracker'), { ...body.resources.find(r => r.name === 'Study tracker')!, kind: 'tracker', canMove: true, projectIds: [s.projects.oncology] })
  assert.equal(body.resources.find(r => r.name === 'Dose calculator')!.kind, 'generic')

  // the member sees the apps they have a role on: the team default and their own role, not the app closed to the team
  const asMember = await home(member)
  recordedHome('home, first paint (member)', asMember)
  assert.deepEqual(names(asMember).sort(), ['Company directory', 'Study tracker'])
  assert.deepEqual([(asMember.body as Home).archivedApps[s.w], (asMember.body as Home).resources.every(r => !r.canMove)], [0, true])
  // someone of another organization sees nothing of this one
  const asOutsider = await home(outsider)
  recordedHome('home, first paint (person outside the organization)', asOutsider)
  assert.deepEqual([(asOutsider.body as Home).resources, Object.keys((asOutsider.body as Home).archivedApps)], [[], [s.w2]])

  const paged = await home(owner, { offset: '0', limit: '2', sort: 'name' })
  recordedHome('home, GET with paging arguments', paged)
  assert.deepEqual([names(paged), (paged.body as Home).nextOffset], [['Company directory', 'Dose calculator'], 2])
  recordedHome('home, GET with an unknown argument', await home(owner, { page: '2' }))
  recordedHome('home, signed out', await home(null))
  recordedHome('home, POST with filter arguments', await home(owner, ALL))
  recordedHome('home (owner)', await home(owner, ALL))
  recordedHome('home (member)', await home(member, ALL))
  const search = await home(owner, { ...ALL, query: 'calculator', sort: 'name' })
  recordedHome('home, search by name', search)
  assert.deepEqual(names(search), ['Dose calculator'])
  const project = await home(owner, { ...ALL, projectId: s.projects.oncology, kind: 'tracker' })
  recordedHome('home, one project', project)
  assert.deepEqual(names(project), ['Study tracker'])
  const second = await home(owner, { ...ALL, offset: 1, limit: 1, sort: 'name' })
  recordedHome('home, second page of one', second)
  assert.deepEqual([names(second), (second.body as Home).total, (second.body as Home).nextOffset], [['Dose calculator'], 3, 2])
  const none = await home(owner, { ...ALL, query: 'no such app' })
  recordedHome('home, nothing found', none)
  assert.equal((none.body as Home).total, 0)
  recordedHome('home, invalid kind', await home(owner, { kind: 'report' }))
  // automations are gone: the filter is still accepted and finds nothing
  assert.deepEqual(names(await home(owner, { ...ALL, kind: 'automation' })), [])

  // one flight for Home, one for its re-check (section 20: at most 2)
  assert.equal((await countFlights(() => home(owner, ALL))).flights, 1)
  assert.equal((await countFlights(() => call(platform, owner, 'check_account_home'))).flights, 1)
})

test('home revision: changes with what Home shows, for the people it changes for', async () => {
  const s = await seeded(), { platform, owner, member, db } = s
  const revision = async (who: typeof owner) => ((await call(platform, who, 'check_account_home')).body as { revision: string }).revision
  const check = await call(platform, owner, 'check_account_home')
  assertRecorded(AREA, 'home revision (owner)', check)
  assertRecorded(AREA, 'home revision (member)', await call(platform, member, 'check_account_home'))
  assertRecorded(AREA, 'home revision, signed out', await call(platform, null, 'check_account_home'))
  const before = { owner: await revision(owner), member: await revision(member) }
  assert.equal(((await call(platform, owner, 'read_account_home')).body as Home).revision, before.owner, 'Home answers the revision its re-check compares')
  assert.notEqual(before.owner, before.member)
  assert.equal(await revision(owner), before.owner, 'unchanged while nothing changes')

  const added = await newApp(db, s.w, { name: 'Zeta board', projectId: s.projects.operations, createdBy: s.ownerAccount.userId })
  const after = { owner: await revision(owner), member: await revision(member) }
  assert.notEqual(after.owner, before.owner)
  assert.notEqual(after.member, before.member)
  // a role given to one person changes what they see, so their revision changes too
  await db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.workspaces', $1, true)", [`{${s.w}}`])
    await tx.unsafe("update platform.apps set team_default_role = 'none' where id = $1", [added])
  })
  assert.notEqual(await revision(member), after.member)
  assert.ok(!names(await call(platform, member, 'read_account_home')).includes('Zeta board'))
  await db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.workspaces', $1, true)", [`{${s.w}}`])
    await tx.unsafe('delete from platform.apps where id = $1', [added])
  })
})

test('card miniatures: columns and sample rows of the apps on screen', async () => {
  const s = await seeded(), { platform, owner, member, outsider } = s
  const cards = [s.apps.tracker, s.apps.calculator, s.apps.directory].map(id => ({ workspaceId: s.w, id }))
  const read = (who: typeof owner, items: unknown[]) => call(platform, who, 'read_home_snapshots', { items })
  type Shown = { snapshots: { id: string; snapshot: { kind: string; tabs?: string[]; columns: string[]; rows?: string[][]; total?: number } }[] }

  // Rewrite the first tab and field so physical scan order cannot stand in for
  // manifest order. Force a cold catalog read even if another test warmed it.
  await s.db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.workspaces', $1, true)", [`{${s.w}}`])
    await tx.unsafe("update platform.app_bindings set table_id=table_id where app_id=$1 and role='studies'", [s.apps.tracker])
    await tx.unsafe("update platform.app_binding_columns set mode=mode where app_id=$1 and field='name'", [s.apps.directory])
  })
  await loadCatalog(s.db, s.w, {userId:s.ownerAccount.userId,principal:'person'}, true)
  const mine = await read(owner, cards)
  // a miniature is a table or a list of fields: the recording's first one is a table
  assertRecorded(AREA, 'card miniatures (owner)', mine, { ignore: [/^snapshots\[\d+\]\.snapshot\.(tabs|rows|total)$/] })
  const [tracker, directory] = (mine.body as Shown).snapshots
  assert.deepEqual([tracker.id, tracker.snapshot.kind, tracker.snapshot.tabs, tracker.snapshot.columns, tracker.snapshot.total, tracker.snapshot.rows!.length],
    [s.apps.tracker, 'table', ['Studies', 'Companies'], ['Title', 'Phase', 'Status', 'Sponsor'], 9, 3])
  assert.match(tracker.snapshot.rows![0][0], /^SYN-10\d synthetic study$/)
  assert.deepEqual([directory.id, directory.snapshot], [s.apps.directory, { kind: 'fields', columns: ['Name', 'Stage', 'Funding'] }])
  // the app without tables has no miniature; the member gets those of the apps they can open
  const theirs = await read(member, cards)
  assertRecorded(AREA, 'card miniatures (member)', theirs, { ignore: [/^snapshots\[\d+\]\.snapshot\.(tabs|rows|total)$/] })
  assert.deepEqual((theirs.body as Shown).snapshots.map(x => x.id), [s.apps.tracker, s.apps.directory])
  assertRecorded(AREA, 'card miniatures, none asked', await read(owner, []))
  const foreign = await read(outsider, cards)
  assertRecorded(AREA, 'card miniatures, another organization', foreign)
  assert.deepEqual(foreign.body, { snapshots: [] })
  assertRecorded(AREA, 'card miniatures, too many', await read(owner, Array.from({ length: 41 }, () => cards[0])))
  // one flight for all the cards of a workspace
  assert.equal((await countFlights(() => read(owner, cards))).flights, 1)
})

test('apps list and moving an app between projects', async () => {
  const s = await seeded(), { platform, owner, member, outsider, at } = s
  const list = (who: typeof owner, input: Record<string, unknown> = {}) => call(platform, who, 'list_project_components', input, at)
  type App = { id: string; name: string; archived: boolean; app_role: string; home_placement_version: number; bindings: { typeId: string; fields: string[] }[]; manifest: { fields: unknown[] } | null }

  const all = await list(owner)
  assertRecorded(AREA, 'apps (owner)', all)
  const rows = all.body as App[]
  assert.deepEqual(rows.map(r => [r.name, r.archived, r.app_role]), [['Company directory', false, 'owner'], ['Dose calculator', false, 'owner'], ['Retired notes', true, 'owner'], ['Study tracker', false, 'owner']])
  const tracker = rows.find(r => r.id === s.apps.tracker)!
  assert.deepEqual(tracker.bindings, [{ fields: ['title', 'phase', 'status', 'sponsor', 'budget'], typeId: s.tables.studies.id }, { fields: ['name', 'stage', 'funding', 'headcount'], typeId: s.tables.companies.id }])
  assert.equal(tracker.manifest!.fields.length, 9)
  const theirs = await list(member)
  assertRecorded(AREA, 'apps (member)', theirs)
  assert.deepEqual((theirs.body as App[]).map(r => [r.name, r.app_role]), [['Company directory', 'editor'], ['Study tracker', 'editor']])
  const one = await list(owner, { projectId: s.projects.oncology })
  assertRecorded(AREA, 'apps of one project', one)
  assert.equal((one.body as App[]).length, 3)
  assert.deepEqual((await list(owner, { includeArchived: false })).body instanceof Array && ((await list(owner, { includeArchived: false })).body as App[]).some(r => r.archived), false)
  assertRecorded(AREA, 'apps, no access to the organization', await list(outsider))
  assert.equal((await countFlights(() => list(owner))).flights, 1)

  const move = (who: typeof owner, toolId: string, projectId: string | null, expectedVersion: number, more: object = { confirmed: true }) =>
    call(platform, who, 'move_tool', { toolId, source: 'component', projectId, expectedVersion, ...more }, at)
  const placement = async (id: string) => Number((await s.app(id)).home_placement_version)
  const before = await placement(s.apps.calculator)
  const moved = await countFlights(() => move(owner, s.apps.calculator, s.projects.oncology, before))
  assertRecorded(AREA, 'move app to another project', moved.value)
  assert.deepEqual([moved.value.body, moved.flights], [{ status: 'saved', toolId: s.apps.calculator, projectId: s.projects.oncology, version: before + 1 }, 1])
  assertRecorded(AREA, 'move app, stale version', await move(owner, s.apps.calculator, s.projects.operations, before + 50))
  // an editor of an app does not organize it; an app they cannot open answers the same
  assertRecorded(AREA, 'move app (member with an editor role on it)', await move(member, s.apps.tracker, s.projects.operations, await placement(s.apps.tracker)))
  assertRecorded(AREA, 'move app (member, app not visible to them)', await move(member, s.apps.calculator, s.projects.operations, await placement(s.apps.calculator)))
  assertRecorded(AREA, 'move app back', await move(owner, s.apps.calculator, s.projects.operations, await placement(s.apps.calculator)))
  assertRecorded(AREA, 'move app out of every project', await move(owner, s.apps.calculator, null, await placement(s.apps.calculator)))
  assertRecorded(AREA, 'move app, without confirmation', await move(owner, s.apps.calculator, s.projects.oncology, 0, {}))
  assertRecorded(AREA, 'move app, unknown app', await move(owner, s.w, s.projects.oncology, 0))
  // the move changed the placement and nothing else: the app's own version is as it was
  const calculator = await s.app(s.apps.calculator)
  assert.deepEqual([calculator.project_id, calculator.home_placement_version, calculator.version], [s.projects.operations, before + 2, 1])
  // an assistant's tool never moves an app; Home shows the new placement
  const assistant = await move({ ...owner, principal: 'claude', channel: 'conversation-claude', csrf: undefined }, s.apps.calculator, s.projects.oncology, before + 2)
  assert.deepEqual([assistant.status, (assistant.body as { error: string }).error], [403, 'human_required'])
  const home = (await call(platform, owner, 'read_account_home', { query: 'calculator' })).body as Home
  assert.deepEqual([home.resources[0].placementVersion, home.resources[0].projectIds], [before + 2, [s.projects.operations]])
  const log = await logOf(s.db, s.w, 'app.move')
  assert.deepEqual(log.map(r => [r.app_id, r.how, r.channel]), [[s.apps.calculator, 'direct', 'website'], [s.apps.calculator, 'direct', 'website']])
})

test('the older Projects panel still loads', async () => {
  const s = await seeded(), { platform, owner, member, at } = s
  assertRecorded(AREA, 'capture scopes (none)', await call(platform, owner, 'list_maintenance_scopes', {}, at))
  assertRecorded(AREA, 'capture scopes (member)', await call(platform, member, 'list_maintenance_scopes', {}, at))
  assertRecorded(AREA, 'stop a capture scope, unknown scope', await call(platform, owner, 'revoke_maintenance_scope', { scopeId: s.w }, at))
  assertRecorded(AREA, 'operational status (owner)', await call(platform, owner, 'read_operational_status', {}, at), { ignore: ['extraction'] })
  assertRecorded(AREA, 'operational status (member)', await call(platform, member, 'read_operational_status', {}, at))
})
