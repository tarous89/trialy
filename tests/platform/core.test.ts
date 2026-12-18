// The data core end to end: tables, the structured query, the write path, history.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { closeHost, host, newTable, newWorkspace, person } from './host.js'
import { countFlights } from '../../app/server/src/db/database.js'
import { aggregateRecords, queryMany, queryRecords } from '../../app/server/src/records/query.js'
import { save } from '../../app/server/src/records/save.js'
import { schemaChange } from '../../app/server/src/catalog/change.js'
import { addColumns, addIndex } from '../../app/server/src/catalog/ddl.js'
import { recordHistory } from '../../app/server/src/records/history.js'
import { PlatformError } from '../../app/server/src/db/errors.js'

after(closeHost)

const refused = (code: string) => (error: unknown) => error instanceof PlatformError && error.code === code

async function setup() {
  const { db } = await host()
  const w = await newWorkspace(db)
  const me = person(w.owner)
  const companies = await newTable(db, w, { key: 'companies', label: 'Companies', columns: [
    { key: 'name', label: 'Name', kind: 'text', required: true },
    { key: 'country', label: 'Country', kind: 'select', choices: ['DE', 'FR', 'PL'] },
    { key: 'budget', label: 'Budget', kind: 'number' },
  ] })
  const studies = await newTable(db, w, { key: 'studies', label: 'Studies', columns: [
    { key: 'title', label: 'Title', kind: 'text', required: true },
    { key: 'code', label: 'Code', kind: 'text', uniqueKey: true },
    { key: 'status', label: 'Status', kind: 'select', choices: ['planned', 'active', 'done'] },
    { key: 'sites', label: 'Sites', kind: 'number' },
    { key: 'cost', label: 'Cost', kind: 'money' },
    { key: 'start', label: 'Start', kind: 'date' },
    { key: 'blinded', label: 'Blinded', kind: 'boolean' },
    { key: 'tags', label: 'Tags', kind: 'text', multiple: true },
    { key: 'sponsor', label: 'Sponsor', kind: 'relationship', targetTableId: companies.id },
    { key: 'vendors', label: 'Vendors', kind: 'relationship', multiple: true, targetTableId: companies.id },
  ] })
  return { db, w, me, companies, studies }
}

test('records are created, read, filtered, searched, sorted and paged, each in one flight', async () => {
  const { db, w, me, companies, studies } = await setup()
  const made = await save(db, me, w.workspaceId, [
    { kind: 'create_record', table: companies.id, values: { name: 'Acme Pharma', country: 'DE', budget: 100 } },
    { kind: 'create_record', table: companies.id, values: { name: 'Beta Bio', country: 'FR', budget: 250 } },
  ])
  assert.equal(made.n, 2)
  const [acme, beta] = made.rows.map(r => r.id)
  const rows = Array.from({ length: 30 }, (_, n) => ({ kind: 'create_record' as const, table: studies.id, values: {
    title: `Study ${String(n).padStart(2, '0')} ${n % 2 ? 'oncology' : 'cardiology'}`, code: `S-${n}`, status: ['planned', 'active', 'done'][n % 3], sites: n,
    cost: n * 1000.5, start: `2026-01-${String(1 + (n % 28)).padStart(2, '0')}`, blinded: n % 2 === 0, tags: n % 5 ? ['a'] : ['a', 'b'],
    sponsor: n % 2 ? acme : beta, vendors: n === 3 ? [acme, beta] : [] } }))
  await save(db, me, w.workspaceId, rows)

  // warm: the snapshot and the catalog are cached, so a read is one flight
  const first = await countFlights(() => queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'status', op: 'equals', value: 'active' }],
    sort: [{ field: 'sites', direction: 'desc' }], limit: 5, count: true }))
  assert.equal(first.flights, 1)
  assert.equal(first.value.total, 10)
  assert.deepEqual(first.value.rows.map(r => r.data.sites), [28, 25, 22, 19, 16])
  assert.equal(first.value.rows[0].data.cost, 28014)
  assert.equal(first.value.rows[0].data.start, '2026-01-01')
  assert.deepEqual(first.value.rows[0].data.tags, ['a'])
  assert.equal(first.value.rows[0].version, 1)

  // keyset paging continues where the page ended
  const second = await queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'status', op: 'equals', value: 'active' }],
    sort: [{ field: 'sites', direction: 'desc' }], limit: 5, after: first.value.next })
  assert.deepEqual(second.rows.map(r => r.data.sites), [13, 10, 7, 4, 1])

  const found = await queryRecords(db, me, w.workspaceId, { table: studies.id, search: 'ONCOL', count: true, limit: 3 })
  assert.equal(found.total, 15)
  const literal = await queryRecords(db, me, w.workspaceId, { table: studies.id, search: '100%_', count: true })
  assert.equal(literal.total, 0)

  const cases: [Parameters<typeof queryRecords>[3]['filter'], number][] = [
    [[{ field: 'sites', op: 'between', value: [5, 9] }], 5],
    [[{ field: 'sites', op: 'gte', value: 25 }, { field: 'blinded', op: 'equals', value: true }], 2],
    [[{ field: 'title', op: 'contains', value: 'CARDIO' }], 15],
    [[{ field: 'start', op: 'lt', value: '2026-01-03' }], 4],
    [[{ field: 'sponsor', op: 'equals', value: acme }], 15],
    [[{ field: 'vendors', op: 'equals', value: beta }], 1],
    [[{ field: 'vendors', op: 'empty' }], 29],
    [[{ field: 'tags', op: 'equals', value: 'b' }], 6],
    [[{ field: 'status', op: 'in', value: ['planned', 'done'] }], 20],
    [[{ field: 'code', op: 'not_equals', value: 'S-1' }], 29],
  ]
  const batch = await countFlights(() => queryMany(db, me, w.workspaceId, cases.map(([filter]) => ({ query: { table: studies.id, filter, limit: 0 } }))))
  assert.equal(batch.flights, 1)
  assert.deepEqual(batch.value.results.map(r => (r as { total: number }).total), cases.map(c => c[1]))

  const linked = await queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'code', op: 'equals', value: 'S-3' }] })
  assert.deepEqual(linked.rows[0].data.vendors, [acme, beta])
  assert.equal(linked.rows[0].data.sponsor, acme)

  const groups = await aggregateRecords(db, me, w.workspaceId, { table: studies.id, groupBy: 'status', metrics: [{ op: 'count' }, { op: 'sum', field: 'sites' }] })
  assert.deepEqual(groups.groups, [{ key: 'active', values: [10, 145] }, { key: 'done', values: [10, 155] }, { key: 'planned', values: [10, 135] }])

  await assert.rejects(queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'nope', op: 'equals', value: 1 }] }), refused('invalid_input'))
  await assert.rejects(queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'sites', op: 'equals', value: 'x; drop table' }] }), refused('invalid_input'))
})

test('a save validates, applies completely or not at all, and reports conflicts', async () => {
  const { db, w, me, companies, studies } = await setup()
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: studies.id, values: { code: 'X' } }]), refused('required_field'))
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: studies.id, values: { title: 'T', status: 'unknown' } }]), refused('invalid_value'))
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: studies.id, values: { title: 'T', nope: 1 } }]), refused('invalid_field'))
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: studies.id, values: { title: 'T', sponsor: '6f1c1c1e-7a52-4a6e-9d53-3f6f5c5a1b11' } }]), refused('invalid_reference'))

  const made = await countFlights(() => save(db, me, w.workspaceId, [
    { kind: 'create_record', table: studies.id, values: { title: 'One', code: 'A-1', sites: '1,200' } },
    { kind: 'create_record', table: companies.id, values: { name: 'Acme' } },
  ]))
  assert.equal(made.flights, 1)
  const one = made.value.rows.find(r => r.table === studies.id)!
  const read = async () => (await queryRecords(db, me, w.workspaceId, { table: studies.id, ids: [one.id], archived: 'all' })).rows[0]
  assert.equal((await read()).data.sites, 1200)

  // unique values: refused before the write, with the field and no value; text is compared without case
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: studies.id, values: { title: 'Two', code: ' a-1 ' } }]),
    (e: unknown) => refused('conflict')(e) && (e as PlatformError).details?.field === 'code' && !(e as Error).message.includes('a-1'))
  await assert.rejects(save(db, me, w.workspaceId, [
    { kind: 'create_record', table: studies.id, values: { title: 'Two', code: 'B-1' } },
    { kind: 'create_record', table: studies.id, values: { title: 'Three', code: 'b-1' } }]), refused('conflict'))

  // all or nothing: the second change is stale, so the first is not applied either
  const other = (await save(db, me, w.workspaceId, [{ kind: 'create_record', table: studies.id, values: { title: 'Other' } }])).rows[0]
  await save(db, me, w.workspaceId, [{ kind: 'update_record', table: studies.id, id: other.id, expectedVersion: 1, values: { title: 'Other, renamed' } }])
  await assert.rejects(save(db, me, w.workspaceId, [
    { kind: 'update_record', table: studies.id, id: one.id, expectedVersion: 1, values: { title: 'Changed' } },
    { kind: 'update_record', table: studies.id, id: other.id, expectedVersion: 1, values: { title: 'Mine' } }]),
    (e: unknown) => refused('stale_value')(e) && JSON.stringify((e as PlatformError).details) === JSON.stringify({ records: [{ id: other.id, version: 2, fields: { title: 'Other, renamed' } }] }))
  assert.equal((await read()).data.title, 'One')

  // a stale version whose fields nobody touched is applied on the current version
  const rebased = await save(db, me, w.workspaceId, [{ kind: 'update_record', table: studies.id, id: other.id, expectedVersion: 1, values: { sites: 7 } }])
  assert.equal(rebased.rows[0].version, 3)

  // archive and restore
  const archived = await save(db, me, w.workspaceId, [{ kind: 'archive_record', table: studies.id, id: one.id, expectedVersion: 1 }])
  assert.equal((await queryRecords(db, me, w.workspaceId, { table: studies.id, limit: 0 })).total, 1)
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'update_record', table: studies.id, id: one.id, expectedVersion: 2, values: { title: 'no' } }]), refused('not_found'))
  await save(db, me, w.workspaceId, [{ kind: 'restore_record', table: studies.id, id: one.id, expectedVersion: archived.rows[0].version }])
  assert.equal((await read()).archived, false)

  // history: every change, with the acting person, in the reader's field keys
  const history = await recordHistory(db, me, w.workspaceId, studies.id, one.id)
  assert.deepEqual(history.map(h => h.action), ['row.restore', 'row.archive', 'row.insert'])
  assert.deepEqual(history[2].changes.title, [null, 'One'])
  assert.equal(history[2].userId, w.owner)
})

test('a keyed save is applied once, whether it is repeated in sequence or at the same time', async () => {
  const { db, w, me, studies } = await setup()
  const change = [{ kind: 'create_record' as const, table: studies.id, id: crypto.randomUUID(), values: { title: 'Once' } }]
  const first = await save(db, me, w.workspaceId, change, { requestKey: 'k1' })
  const again = await save(db, me, w.workspaceId, change, { requestKey: 'k1' })
  assert.equal(again.replayed, true)
  assert.deepEqual(again.rows, first.rows)
  await assert.rejects(save(db, me, w.workspaceId, [{ ...change[0], values: { title: 'Else' } }], { requestKey: 'k1' }), refused('key_reused'))
  const twin = [{ kind: 'create_record' as const, table: studies.id, id: crypto.randomUUID(), values: { title: 'Twin' } }]
  const both = await Promise.all([save(db, me, w.workspaceId, twin, { requestKey: 'k2' }), save(db, me, w.workspaceId, twin, { requestKey: 'k2' })])
  assert.equal(both.filter(r => r.replayed).length, 1)
  assert.equal((await queryRecords(db, me, w.workspaceId, { table: studies.id, limit: 0 })).total, 2)
})

test('a lookup is read, sorted, filtered and paged like a stored field, and follows its source', async () => {
  const { db, w, me, companies, studies } = await setup()
  const actor = { userId: w.owner, principal: 'person' as const }
  await schemaChange(db, w.workspaceId, actor, change => addColumns(change, studies.id, [
    { key: 'sponsor_name', label: 'Sponsor name', kind: 'text', derivation: { kind: 'lookup', via: studies.columnIds.sponsor, column: companies.columnIds.name, op: 'value' } },
    { key: 'vendor_count', label: 'Vendors', kind: 'number', derivation: { kind: 'lookup', via: studies.columnIds.vendors, column: null, op: 'count' } },
    { key: 'vendor_budget', label: 'Vendor budget', kind: 'number', derivation: { kind: 'lookup', via: studies.columnIds.vendors, column: companies.columnIds.budget, op: 'sum' } },
  ]))
  await schemaChange(db, w.workspaceId, actor, change => addIndex(change, studies.id, ['status', 'sites']))
  const made = await save(db, me, w.workspaceId, ['Zeta', 'Alpha', 'Mid'].map((name, n) => ({ kind: 'create_record' as const, table: companies.id, values: { name, budget: 10 * (n + 1) } })))
  const [zeta, alpha, mid] = made.rows.map(r => r.id)
  await save(db, me, w.workspaceId, [
    ...Array.from({ length: 7 }, (_, n) => ({ kind: 'create_record' as const, table: studies.id, values: { title: `S${n}`, code: `C-${n}`, status: 'active', sites: n, sponsor: [zeta, alpha, mid][n % 3], vendors: n === 0 ? [zeta, mid] : [] } })),
    { kind: 'create_record' as const, table: studies.id, values: { title: 'No sponsor', code: 'C-none' } },
  ])
  const sorted = await countFlights(() => queryRecords(db, me, w.workspaceId, { table: studies.id, sort: [{ field: 'sponsor_name', direction: 'asc' }, { field: 'title', direction: 'asc' }], limit: 5 }))
  assert.equal(sorted.flights, 1)
  assert.deepEqual(sorted.value.rows.map(r => [r.data.sponsor_name, r.data.title]), [['Alpha', 'S1'], ['Alpha', 'S4'], ['Mid', 'S2'], ['Mid', 'S5'], ['Zeta', 'S0']])
  const rest = await queryRecords(db, me, w.workspaceId, { table: studies.id, sort: [{ field: 'sponsor_name', direction: 'asc' }, { field: 'title', direction: 'asc' }], limit: 5, after: sorted.value.next })
  assert.deepEqual(rest.rows.map(r => [r.data.sponsor_name, r.data.title]), [['Zeta', 'S3'], ['Zeta', 'S6'], [null, 'No sponsor']])
  const zetas = await queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'sponsor_name', op: 'equals', value: 'Zeta' }], count: true })
  assert.equal(zetas.total, 3)
  const none = await queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'sponsor_name', op: 'empty' }], count: true })
  assert.equal(none.total, 1)
  const first = (await queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'code', op: 'equals', value: 'C-0' }] })).rows[0]
  assert.equal(first.data.vendor_count, 2)
  assert.equal(first.data.vendor_budget, 40)
  // the source changes: the lookup follows without any write to the studies
  const z = (await queryRecords(db, me, w.workspaceId, { table: companies.id, ids: [zeta] })).rows[0]
  await save(db, me, w.workspaceId, [{ kind: 'update_record', table: companies.id, id: zeta, expectedVersion: z.version, values: { name: 'Aardvark' } }])
  const again = await queryRecords(db, me, w.workspaceId, { table: studies.id, sort: [{ field: 'sponsor_name', direction: 'asc' }, { field: 'title', direction: 'asc' }], limit: 1 })
  assert.deepEqual([again.rows[0].data.sponsor_name, again.rows[0].data.title], ['Aardvark', 'S0'])
  // an archived source is no longer shown
  await save(db, me, w.workspaceId, [{ kind: 'archive_record', table: companies.id, id: zeta, expectedVersion: z.version + 1 }])
  assert.equal((await queryRecords(db, me, w.workspaceId, { table: studies.id, filter: [{ field: 'sponsor_name', op: 'empty' }], count: true })).total, 4)
  // lookups are never written
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'update_record', table: studies.id, id: first.id, expectedVersion: first.version, values: { sponsor_name: 'x' } }]), (e: unknown) => e instanceof PlatformError)
})
