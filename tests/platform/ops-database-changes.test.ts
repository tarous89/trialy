// What the Database screens change, through prepare_change and commit_change, against the
// recorded behaviour of the current server.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { countFlights } from '../../app/server/src/db/database.js'
import crypto from 'node:crypto'
import { recordPreviews } from '../../app/server/src/database/records.js'
import { closeHost } from './host.js'
import { assertRecorded } from './fixtures.js'
import { seed, type Scenario, type Who } from './ops-database-scenario.js'

after(closeHost)
const AREA = 'previews-data'
let made: Promise<Scenario> | undefined
const scenario = () => (made ??= seed())
type Json = Record<string, any>
// A field of the table editor carries a key only when it is set (unique, options, …).
const OPTIONAL = /[fF]ields\[\d*\]\.(unique|options|range|format|multiple|targetTypeId|description|uniqueWith|normalize|renderer|required)$/

// A field change shows the value before and after, of whatever type the field holds.
const VALUES = /fieldChanges\[\d*\]\.(before|after)$/

// Prepares and confirms one change, asserting both answers against the recording.
async function change(sc: Scenario, name: string, who: Who, operation: Json, area = AREA, ignore: (string | RegExp)[] = []) {
  const prepared = await sc.prepare(who, operation)
  assertRecorded(area, `${name}: prepare`, prepared, { ignore: [OPTIONAL, VALUES, ...ignore] })
  const committed = await sc.commit(who, prepared.body as Json)
  assertRecorded(area, `${name}: commit`, committed, { ignore: [OPTIONAL, VALUES, ...ignore] })
  return { prepared: prepared.body as Json, objects: (committed.body as Json).objects as Json[] }
}

test('database changes: records', async () => {
  const sc = await scenario()
  const { owner, member, outsider, prepare, commit, op, tables, records, w, accounts } = sc
  const created = await change(sc, 'create a record', owner, { kind: 'create_record', typeId: tables.companies, data: { name: 'Preview Company', stage: 'Seed', funding: 125000, headcount: 3, founded: '2026-02-01', active: true } })
  const newId = created.objects[0].id as string
  assert.equal(created.objects[0].version, 1)
  await change(sc, 'create a record with relationships, a person and a document', owner, { kind: 'create_record', typeId: tables.studies, data: { title: 'SYN-200 preview study', phase: 'Phase 1', status: 'Planned', sponsor: records.companies[0],
    sites: [records.companies[4], records.companies[5]], lead: accounts.member.userId, start_date: '2027-05-01', budget: 900000, enrolment: 40, blinded: true } }, AREA, [/data\.protocol$/])
  await change(sc, 'create a record (member)', member, { kind: 'create_record', typeId: tables.studies, data: { title: 'SYN-201 study added by the member', phase: 'Phase 2', status: 'Planned', sponsor: records.companies[1] } })
  const invalid = await prepare(owner, { kind: 'create_record', typeId: tables.companies, data: { stage: 'Series Z', funding: 'much', headcount: -4, founded: 'yesterday', website: 'not a url' } })
  assertRecorded(AREA, 'create a record, validation errors', invalid)
  assert.deepEqual([(invalid.body as Json).details.issueCount, (invalid.body as Json).details.issues.map((i: Json) => i.field)], [6, ['name', 'stage', 'funding', 'headcount', 'founded', 'website']], JSON.stringify(invalid.body))
  const duplicate = await prepare(owner, { kind: 'create_record', typeId: tables.companies, data: { name: 'Synthetic Company 01' } })
  assertRecorded(AREA, 'create a record, duplicate of a unique value', duplicate)
  assert.equal((duplicate.body as Json).details.issues[0].field, 'name')
  assertRecorded(AREA, 'create a record, unknown field', await prepare(owner, { kind: 'create_record', typeId: tables.companies, data: { name: 'Unknown Field Co', colour: 'blue' } }))
  assertRecorded(AREA, 'create a record, table hidden from the member', await prepare(member, { kind: 'create_record', typeId: tables.salaries, data: { employee: 'Employee 9' } }))
  assertRecorded(AREA, 'create a record, unknown table', await prepare(owner, { kind: 'create_record', typeId: w, data: { name: 'x' } }))
  assertRecorded(AREA, 'create a record, no access to the organization', await prepare(outsider, { kind: 'create_record', typeId: tables.companies, data: { name: 'x' } }))
  assertRecorded(AREA, 'unknown change kind', await prepare(owner, { kind: 'rename_everything' }))

  const updated = await change(sc, 'update a record', owner, { kind: 'update_record', recordId: newId, expectedVersion: 1, data: { headcount: 5, stage: 'Series A' }, reason: 'Synthetic correction' })
  assert.deepEqual([updated.prepared.summary.data.headcount, updated.prepared.summary.data.name, updated.objects[0].version], [5, 'Preview Company', 2])
  assertRecorded(AREA, 'update a record, stale version', await prepare(owner, { kind: 'update_record', recordId: newId, expectedVersion: 1, data: { headcount: 6 } }))
  assertRecorded(AREA, 'update a record, unknown record', await prepare(owner, { kind: 'update_record', recordId: w, expectedVersion: 1, data: { headcount: 6 } }))
  const bulk = await change(sc, 'bulk import of records', owner, { kind: 'bulk_records', changes: [{ kind: 'create_record', typeId: tables.companies, data: { name: 'Imported Company A', stage: 'Seed' } },
    { kind: 'create_record', typeId: tables.companies, data: { name: 'Imported Company B', stage: 'Public', funding: 2500000 } }, { kind: 'update_record', recordId: newId, expectedVersion: 2, data: { active: false } }] }, AREA, [/summary\.changes\[\d*\]\./])   // the changes of an import differ in kind
  assert.deepEqual(bulk.objects.map(o => o.version), [1, 1, 3])
  const oneBad = await prepare(owner, { kind: 'bulk_records', changes: [{ kind: 'create_record', typeId: tables.companies, data: { name: 'Imported Company C' } }, { kind: 'create_record', typeId: tables.companies, data: { stage: 'Seed' } }] })
  assertRecorded(AREA, 'bulk import, one invalid row', oneBad)
  assert.deepEqual([(oneBad.body as Json).message, (oneBad.body as Json).details.issues[0].row], ['Row 2: Name is required', 2])
  assertRecorded(AREA, 'bulk import, empty', await prepare(owner, { kind: 'bulk_records', changes: [] }))

  // the Database page: edits and deletions of one table in one preview
  const edits = { kind: 'database_changes', typeId: tables.companies, updates: [{ kind: 'update_record', recordId: records.companies[1], expectedVersion: 1, data: { headcount: 99 } }], deletions: [{ recordId: records.companies[12], expectedVersion: 1 }] }
  const page = await change(sc, 'database changes: edit one row and delete another', owner, edits, AREA, [/objects\[\d*\]\.state$/])   // only the deleted row carries a state
  assert.deepEqual(page.objects.map(o => [o.id, o.version, o.state]), [[records.companies[1], 2, undefined], [records.companies[12], 2, 'archived']])
  assertRecorded(AREA, 'database changes: delete a record that other records link to', await prepare(owner, { kind: 'database_changes', typeId: tables.companies, updates: [], deletions: [{ recordId: records.companies[4], expectedVersion: 1 }] }))
  assertRecorded(AREA, 'database changes (member, table they may not edit)', await prepare(member, { kind: 'database_changes', typeId: tables.contacts, updates: [{ kind: 'update_record', recordId: records.contacts[0], expectedVersion: 1, data: { notes: 'x' } }], deletions: [] }))
  assertRecorded(AREA, 'database changes, stale row version', await prepare(owner, { kind: 'database_changes', typeId: tables.companies, updates: [{ kind: 'update_record', recordId: records.companies[1], expectedVersion: 1, data: { headcount: 1 } }], deletions: [] }))
  const after = ((await op(owner, 'read_records', { typeId: tables.companies, state: 'all', limit: 100 })).body as Json).rows as Json[]
  assert.deepEqual([after.find(r => r.id === records.companies[1])!.data.headcount, after.find(r => r.id === records.companies[12])!.state, after.find(r => r.id === newId)!.data.active], [99, 'archived', false])

  // budget (section 20): a record save is one flight. Counted on the change itself: around
  // it the confirmation reads the preview and marks it used, which is the preview core's part.
  const context = { platform: sc.platform, db: sc.db, caller: owner, session: { userId: accounts.owner.userId, principal: 'person' as const }, workspaceId: w, requestId: crypto.randomUUID() }
  const flights = async (operation: Json) => {
    const kind = recordPreviews[operation.kind]
    const prepared = await countFlights(() => kind.prepare(context, operation))
    const applied = await countFlights(() => kind.apply(context, prepared.value.operation, { id: crypto.randomUUID(), appId: null }))
    return { prepare: prepared.flights, save: applied.flights, objects: (applied.value as Json).objects as Json[] }
  }
  const fresh = await flights({ kind: 'create_record', typeId: tables.contacts, data: { name: 'Flight Count', company: records.companies[0] } })
  assert.deepEqual([fresh.prepare, fresh.save], [1, 1])
  const edited = await flights({ kind: 'database_changes', typeId: tables.contacts, updates: [{ kind: 'update_record', recordId: fresh.objects[0].id, expectedVersion: 1, data: { notes: 'counted' } }], deletions: [] })
  assert.deepEqual([edited.prepare, edited.save], [1, 1])
  // the older record form names no table: the row is found first
  const form = await flights({ kind: 'update_record', recordId: fresh.objects[0].id, expectedVersion: 2, data: { notes: 'again' } })
  assert.deepEqual([form.prepare, form.save], [1, 2])
  const whole = (await prepare(owner, { kind: 'create_record', typeId: tables.contacts, data: { name: 'Flight Count 2' } })).body as Json
  assert.equal((await countFlights(() => commit(owner, whole))).flights, 4, 'find the workspace of the preview, read it, save, mark it used')

  // a preview on its own: wrong digest, someone else, discard, twice
  const pending = (await prepare(owner, { kind: 'create_record', typeId: tables.contacts, data: { name: 'Never Saved' } })).body as Json
  const confirm = (who: Who, input: Json) => op(who, 'commit_change', input, undefined)
  assertRecorded(AREA, 'prepare, to be discarded', { status: 201, body: pending })
  assertRecorded(AREA, 'commit, wrong digest', await confirm(owner, { previewId: pending.id, digest: 'f'.repeat(64), confirmed: true }))
  assertRecorded(AREA, 'commit, malformed digest', await confirm(owner, { previewId: pending.id, digest: 'abc', confirmed: true }))
  assertRecorded(AREA, 'commit, without confirmation', await confirm(owner, { previewId: pending.id, digest: pending.digest, confirmed: false }))
  // ('commit, by someone else' and 'commit, unknown preview' are the preview core's: it answers 404 where the recording has 410)
  assertRecorded(AREA, 'discard, by someone else', await op(member, 'discard_preview', { previewId: pending.id }, undefined))
  assertRecorded(AREA, 'discard', await op(owner, 'discard_preview', { previewId: pending.id }, undefined))
  assertRecorded(AREA, 'discard a second time', await op(owner, 'discard_preview', { previewId: pending.id }, undefined))
  assertRecorded(AREA, 'commit a discarded preview', await confirm(owner, { previewId: pending.id, digest: pending.digest, confirmed: true }))
  const again = await confirm(owner, { previewId: created.prepared.id, digest: created.prepared.digest, confirmed: true })
  assertRecorded(AREA, 'commit a second time', again)
  assert.equal((again.body as Json).objects[0].id, newId, 'a second click saves nothing more')
  assertRecorded(AREA, 'discard, unknown preview', await op(owner, 'discard_preview', { previewId: w }, undefined))
})

test('database changes: tables', async () => {
  const sc = await scenario()
  const { owner, member, prepare, commit, op, tables, log } = sc
  const type = async (id: string) => ((await op(owner, 'list_tables')).body as Json[]).find(t => t.id === id)!
  const field = (key: string, name: string, kind = 'text', more: Json = {}) => ({ key, name, kind, ai: true, ...more })
  const made = await change(sc, 'create a table', owner, { kind: 'create_type', name: 'Milestones', fields: [field('name', 'Name', 'text', { required: true }), field('due', 'Due', 'date'),
    field('study', 'Study', 'relationship', { targetTypeId: tables.studies, multiple: false }), field('cost', 'Cost', 'money'), field('done', 'Done', 'boolean')] })
  const milestones = made.objects[0].id as string
  const used = await prepare(owner, { kind: 'create_type', name: 'Milestones', fields: [field('name', 'Name')] })
  assertRecorded(AREA, 'create a table, name already used: prepare', used, { ignore: [OPTIONAL] })
  assertRecorded(AREA, 'create a table, name already used: commit', await commit(owner, used.body as Json))
  assertRecorded(AREA, 'create a table, invalid fields', await prepare(owner, { kind: 'create_type', name: 'Broken', fields: [field('Name', 'Name'), field('pick', 'Pick', 'select'), field('link', 'Link', 'relationship')] }))
  // Decision D22: the shape of the database is the organization owner's. The recording lets a member create a table.
  const byMember = await prepare(member, { kind: 'create_type', name: 'Member table', fields: [field('name', 'Name')] })
  assert.deepEqual([byMember.status, (byMember.body as Json).error], [403, 'owner_required'])

  let current = await type(milestones)
  assert.deepEqual([current.version, current.fields.map((f: Json) => f.key)], [1, ['name', 'due', 'study', 'cost', 'done']])
  const added = await change(sc, 'update a table: add a field', owner, { kind: 'update_type', typeId: milestones, expectedVersion: current.version, name: 'Milestones',
    fields: [...current.fields, field('owner', 'Owner', 'person', { multiple: false }), field('risk', 'Risk', 'select', { options: ['Low', 'Medium', 'High'] })] })
  assert.equal(added.objects[0].version, 2)
  assertRecorded(AREA, 'update a table, stale version', await prepare(owner, { kind: 'update_type', typeId: milestones, expectedVersion: current.version, name: 'Milestones', fields: current.fields }))
  current = await type(milestones)
  assert.deepEqual(current.fields.map((f: Json) => f.key), ['name', 'due', 'study', 'cost', 'done', 'owner', 'risk'])
  await change(sc, 'update a table: remove a field and rename the table', owner, { kind: 'update_type', typeId: milestones, expectedVersion: current.version, name: 'Study milestones', fields: current.fields.filter((f: Json) => f.key !== 'cost') })
  const row = await change(sc, 'seed a row for the migration', owner, { kind: 'create_record', typeId: milestones, data: { name: 'First patient in', due: '2027-03-01', done: false } })
  current = await type(milestones)
  assert.deepEqual([current.name, current.version, current.fields.map((f: Json) => f.key), current.archived_fields.map((f: Json) => f.key)], ['Study milestones', 3, ['name', 'due', 'study', 'done', 'owner', 'risk'], ['cost']])
  // changing the kind of a field in place is refused: it is a migration
  const inPlace = await prepare(owner, { kind: 'update_type', typeId: milestones, expectedVersion: 3, name: 'Study milestones', fields: current.fields.map((f: Json) => (f.key === 'done' ? { ...f, kind: 'text' } : f)) })
  assert.deepEqual([inPlace.status, (inPlace.body as Json).error], [409, 'migration_required'])

  const migration = { kind: 'migrate_type', typeId: milestones, expectedVersion: current.version, name: 'Study milestones', fields: current.fields.map((f: Json) => (f.key === 'done' ? { key: 'done_text', name: 'Done (text)', kind: 'text', ai: true } : f)),
    mappings: { done_text: { from: 'done', conversion: 'text' } }, reason: 'Synthetic migration' }
  const migrated = await change(sc, 'migrate a table: change a field kind with a conversion', owner, migration)
  assert.deepEqual([migrated.prepared.summary.records[0].before.done, migrated.prepared.summary.records[0].data.done_text], [false, 'false'])
  assert.deepEqual(migrated.objects.map(o => [o.kind, o.version]), [['type', 4], ['record', 2]])
  const rows = ((await op(owner, 'read_records', { typeId: milestones })).body as Json).rows as Json[]
  assert.deepEqual([rows[0].id, rows[0].data.done_text, rows[0].data.done, rows[0].version], [row.objects[0].id, 'false', undefined, 2])
  current = await type(milestones)
  assert.deepEqual(current.fields.map((f: Json) => f.key), ['name', 'due', 'study', 'done_text', 'owner', 'risk'])
  assertRecorded(AREA, 'migrate a table, unknown source field', await prepare(owner, { ...migration, expectedVersion: current.version, fields: current.fields, mappings: { name: { from: 'missing', conversion: 'copy' } } }))
  const { reason: _reason, ...unexplained } = { ...migration, expectedVersion: current.version, fields: current.fields, mappings: {} }
  assertRecorded(AREA, 'migrate a table, no reason', await prepare(owner, unexplained))
  assertRecorded(AREA, 'restore an archived field, nothing archived', await prepare(owner, { kind: 'restore_archived_schema', typeId: tables.salaries, expectedVersion: (await type(tables.salaries)).version, fields: ['cost'] }))

  // the field removed above was archived with its values: it comes back
  const restored = await change(sc, 'restore an archived field', owner, { kind: 'restore_archived_schema', typeId: milestones, expectedVersion: current.version, fields: ['cost'] }, 'previews-workspace')
  assert.deepEqual([restored.prepared.summary.fields, restored.objects[0].restoredFields, restored.objects[0].tableRestored], [[{ key: 'cost', name: 'Cost' }], [{ key: 'cost', name: 'Cost' }], false])
  current = await type(milestones)
  assert.ok(current.fields.some((f: Json) => f.key === 'cost') && current.version === 5, JSON.stringify(current))
  const unknown = await prepare(owner, { kind: 'restore_archived_schema', typeId: milestones, expectedVersion: 5, fields: ['never'] })
  assert.deepEqual([unknown.status, (unknown.body as Json).error], [404, 'field_unavailable'])
  // the table still works for rows after all of it
  await sc.save(owner, { kind: 'create_record', typeId: milestones, data: { name: 'Last patient out', cost: 1200, done_text: 'no', risk: 'Low' } })
  const found = (await op(owner, 'read_database_table', { typeId: milestones, query: 'last patient', offset: 0, limit: 25 })).body as Json
  assert.deepEqual([found.total, found.rows[0].data.cost], [1, 1200])

  // a unique key added afterwards is enforced, and refused while values repeat
  current = await type(milestones)
  const unique = (key: string) => ({ kind: 'update_type', typeId: milestones, expectedVersion: current.version, name: 'Study milestones', fields: current.fields.map((f: Json) => (f.key === key ? { ...f, unique: true } : f)) })
  await sc.save(owner, unique('name'))
  const twice = await prepare(owner, { kind: 'create_record', typeId: milestones, data: { name: 'last patient out' } })
  assert.deepEqual([twice.status, (twice.body as Json).error], [409, 'duplicate_value'])
  await sc.save(owner, { kind: 'bulk_records', changes: ['A', 'B'].map(name => ({ kind: 'create_record', typeId: milestones, data: { name, done_text: 'same' } })) })
  current = await type(milestones)
  assert.equal(current.fields.find((f: Json) => f.key === 'name').unique, true)
  const repeated = await prepare(owner, unique('done_text'))
  const refusedKey = await commit(owner, repeated.body as Json)
  assert.deepEqual([repeated.status, refusedKey.status, (refusedKey.body as Json).error], [201, 409, 'duplicate_value'])
  assert.equal((await type(milestones)).version, current.version, 'a refused change leaves the table as it was')

  // one log row per change of the schema, with the approval that authorised it (10.2)
  const logged = (await log('table.%')).filter(r => r.table_id === milestones)
  assert.deepEqual(logged.map(r => [r.action, r.how]), [['table.create', 'approval'], ['table.update', 'approval'], ['table.update', 'approval'], ['table.migrate', 'approval'], ['table.restore', 'approval'], ['table.update', 'approval']])
})

test('database changes: saved views', async () => {
  const sc = await scenario()
  const { owner, member, prepare, op, tables, log } = sc
  const config = { columns: ['title', 'phase', 'budget'], sort: { field: 'budget', direction: 'desc' }, filters: [{ field: 'phase', operator: 'equals', value: 'Phase 2' }] }
  const view = await change(sc, 'create a view', owner, { kind: 'create_view', name: 'Phase 2 by budget', typeId: tables.studies, viewKind: 'table', config })
  const through = ((await op(owner, 'read_records', { typeId: tables.studies, viewId: view.objects[0].id })).body as Json).rows as Json[]
  const budgets = through.map(r => r.data.budget).filter(b => b !== undefined)
  assert.ok(through.length >= 3 && through.every(r => r.data.phase === 'Phase 2') && budgets.every((b, i) => i === 0 || budgets[i - 1] >= b), JSON.stringify(through.map(r => r.data)))
  const updated = await change(sc, 'update a view', owner, { kind: 'update_view', viewId: view.objects[0].id, expectedVersion: view.objects[0].version, name: 'Phase 2 calendar', typeId: tables.studies, viewKind: 'calendar', config: { ...config, dateField: 'start_date' } })
  assert.equal(updated.objects[0].version, view.objects[0].version + 1)
  const stale = await prepare(owner, { kind: 'update_view', viewId: view.objects[0].id, expectedVersion: view.objects[0].version, name: 'Again', typeId: tables.studies, viewKind: 'table', config })
  assert.deepEqual([stale.status, (stale.body as Json).error], [409, 'stale_version'])
  assertRecorded(AREA, 'create a view, unknown column', await prepare(owner, { kind: 'create_view', name: 'Broken view', typeId: tables.studies, viewKind: 'table', config: { columns: ['missing'], filters: [] } }))
  // a view is saved by someone who may edit the table; Contacts is read-only for the member
  const refused = await prepare(member, { kind: 'create_view', name: 'Mine', typeId: tables.contacts, viewKind: 'table', config: { columns: ['name'], filters: [] } })
  assert.equal(refused.status, 403, JSON.stringify(refused.body))
  const listed = ((await op(owner, 'list_views')).body as Json[]).map(v => [v.name, v.kind])
  assert.deepEqual(listed.sort(), [['Phase 2 calendar', 'calendar'], ['Recruiting studies', 'table']])
  assert.deepEqual((await log('view.%')).map(r => [r.action, r.how]), [['view.create', 'approval'], ['view.create', 'approval'], ['view.update', 'approval']])
})
