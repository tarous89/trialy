import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { host, closeHost, asWorkspace, person, newTable } from './host.js'
import { call } from './router-host.js'
import { homeScenario, newApp } from './ops-home-scenario.js'
import { save } from '../../app/server/src/records/save.js'
import { queryRecords } from '../../app/server/src/records/query.js'
import { applyPendingSchema } from '../../app/server/src/database/plans.js'
import { countFlights } from '../../app/server/src/db/database.js'
import { loadCatalog } from '../../app/server/src/catalog/load.js'
import { expireSchema } from '../../app/server/src/database/retention.js'
after(closeHost)
type Json = Record<string, any>
async function scenario() {
  const { db } = await host(),
    h = await homeScenario(db),
    { w, platform, owner, at } = h
  const session = person(owner.userId)
  async function op(name: string, input: Json = {}, status = 200, who = owner) {
    const r = await call(platform, who, name, input, at)
    assert.equal(r.status, status, JSON.stringify(r.body).slice(0, 600))
    return r.body as Json
  }
  const plan = (step: Json | Json[], status = 200, who = owner) =>
    op('plan_schema_change', { operation: { kind: 'schema_change', steps: [step].flat() } }, status, who)
  const commit = (p: Json, status = 200) =>
    op('commit_change', { previewId: p.id, confirmed: true, digest: p.digest }, status)
  const apply = async (step: Json | Json[]) => commit(await plan(step))
  const read = async (table: any) => (await queryRecords(db, session, w, { table })).rows
  const add = async (table: string, values: Json) =>
    (await save(db, session, w, [{ kind: 'create_record', table, values }])).rows[0]
  const edit = (table: string, r: Json, values: Json) =>
    save(db, session, w, [{ kind: 'update_record', table, id: r.id, expectedVersion: r.version, values }])
  return { ...h, op, plan, commit, apply, read, add, edit, admin: { workspaceId: w, owner: owner.userId } }
}
for (const edited of [false, true])
  test('merge tables for three apps, links and views, restore after edit=' + edited, async () => {
    const { db, w, apps, admin, owner, read, add, edit, apply, plan, commit, op, tables } = await scenario()
    const other = await newTable(db, admin, {
      key: 'firms',
      label: 'Firms',
      columns: [{ key: 'title', label: 'Title', kind: 'text' }],
    })
    const third = await newApp(db, w, { name: 'Third app', createdBy: owner.userId }, [
      { role: 'firms', tableId: other.id, columns: other.columnIds },
    ])
    const links = await newTable(db, admin, {
      key: 'notes',
      label: 'Notes',
      columns: [
        { key: 'firm', label: 'Firm', kind: 'relationship', targetTableId: other.id },
        { key: 'many', label: 'Many', kind: 'relationship', targetTableId: other.id, multiple: true },
      ],
    })
    const a = await add(other.id, { title: 'Fourth' })
    await add(links.id, { firm: a.id, many: [a.id] })
    await apply({
      kind: 'add_column',
      table: links.id,
      column: {
        key: 'label',
        name: 'Label',
        kind: 'text',
        lookup: { reference: 'firm', field: 'title', aggregate: 'first' },
      },
    })
    await asWorkspace(db, w, (tx) =>
      tx.unsafe(
        `insert into platform.views(workspace_id,table_id,name,kind,config) values($1,$2,'Test','table','{"columns":["title"],"filters":[{"field":"title","operator":"equals","value":"title"}]}')`,
        [w, other.id],
      ),
    )
    const merge = {
      kind: 'merge_tables',
      from: other.id,
      into: 'companies',
      column_map: { title: 'name' },
      match: ['title'],
    }
    const p = await plan(merge)
    assert.equal(p.impact.apps.length, 3)
    const result = await commit(p)
    const appRows = () => read({ app: third, role: 'firms' })
    for (const app of [apps.tracker, apps.directory]) assert.equal((await read({ app, role: 'companies' })).length, 4)
    assert.equal((await appRows()).length, 4)
    const inserted = (await appRows()).find((r) => r.data.title === 'Fourth')!
    assert.ok(inserted)
    const linked = (await read(links.id))[0].data
    assert.equal(linked.label, 'Fourth')
    assert.equal(linked.firm, inserted.id)
    assert.deepEqual(linked.many, [inserted.id])
    const view = ((await op('list_views')) as any).find((v: any) => v.name === 'Test')
    assert.deepEqual(view.config.columns, ['name'])
    assert.equal(view.config.filters[0].value, 'title')
    if (edited) await edit(tables.companies.id, inserted, { name: 'User edit' })
    const restore = await apply({ kind: 'restore_merge', requestId: result.requestId })
    assert.equal(restore.objects[0].reverted, !edited)
    assert.equal((await read(other.id))[0].data.title, 'Fourth')
    assert.equal((await appRows()).length, edited ? 4 : 1)
    assert.equal((await read(links.id))[0].data.firm, edited ? inserted.id : a.id)
    assert.equal((await read(links.id))[0].data.label, edited ? 'User edit' : 'Fourth')
    assert.equal((await read('companies')).length, edited ? 4 : 3)
    if (edited) assert.ok((await appRows()).some((r) => r.data.title === 'User edit'))
    await plan({ kind: 'restore_merge', requestId: result.requestId }, 409)
  })
for (const edited of [false, true])
  test('column and row merges, restore after edit=' + edited, async () => {
    const { plan, apply, commit, read, edit, add, db, admin } = await scenario()
    const t = await newTable(db, admin, {
      key: 'names',
      label: 'Names',
      columns: [
        { key: 'name', label: 'Name', kind: 'text' },
        { key: 'other', label: 'Other', kind: 'text' },
      ],
    })
    const a = await add(t.id, { name: 'One', other: 'Two' }),
      b = await add(t.id, { name: 'Three' })
    const merge = await apply({ kind: 'merge_columns', table: t.id, from: 'other', into: 'name', rule: 'concatenate' })
    const first = async () => (await read(t.id)).find((x) => x.id === a.id)!
    assert.equal((await first()).data.name, 'One Two')
    if (edited) await edit(t.id, await first(), { name: 'Edited' })
    assert.equal((await apply({ kind: 'restore_merge', requestId: merge.requestId })).objects[0].reverted, !edited)
    assert.equal((await first()).data.other, 'Two')
    assert.equal((await first()).data.name, edited ? 'Edited' : 'One')
    const step = { kind: 'merge_rows', table: t.id, keep: a.id, absorb: [b.id], field_rule: { name: 'keep_from' } }
    const p = await plan(step)
    await edit(t.id, await first(), { name: 'Before' })
    await commit(p, 409)
    const merged = await apply(step)
    assert.equal((await first()).data.name, 'Three')
    assert.equal((await read(t.id)).length, 1)
    if (edited) await edit(t.id, await first(), { name: 'New' })
    const restore = await apply({ kind: 'restore_merge', requestId: merged.requestId })
    assert.equal(restore.objects[0].reverted, !edited)
    assert.equal((await read(t.id)).length, 2)
    assert.equal((await first()).data.name, edited ? 'New' : 'Before')
  })
test('plans check rights, stale schema, constraints, conversions, indexes and atomic changes', async () => {
  const { plan, op, apply, commit, member, read, add, edit } = await scenario()
  const step = { kind: 'rename_table', table: 'companies', label: 'Organizations' }
  const schema = await op('describe_schema')
  const preview = await plan(step)
  await plan(step, 403, member)
  await plan({ kind: 'archive_column', table: 'companies', column: 'name' }, 400)
  await apply([
    { kind: 'create_table', key: 'scores', label: 'Scores', columns: [{ key: 'score', kind: 'text', name: 'Score' }] },
    step,
  ])
  await commit(preview, 409)
  await op('plan_schema_change', { steps: [step], schemaVersion: schema.schemaVersion }, 409)
  const a = await add('scores', { score: '1' })
  const change = { kind: 'change_kind', table: 'scores', column: 'score', to: 'number' }
  const p = await plan(change)
  await edit('scores', a, { score: 'x' })
  await commit(p, 409)
  await plan(change, 400)
  await apply({ ...change, on_invalid: 'empty' })
  assert.equal((await read('scores'))[0].data.score, null)
  await plan({ kind: 'set_required', table: 'scores', column: 'score', value: true }, 400)
  const index = { kind: 'add_index', table: 'scores', columns: ['score'] }
  await apply(index)
  await apply({ ...index, kind: 'drop_index' })
  await apply({ kind: 'archive_table', table: 'scores' })
  const t = (await op('describe_schema')).tables.find((t: Json) => t.key === 'scores')
  assert.equal(t, undefined)
})
test('safe calculated fields are stored or inlined, sorted, filtered and validated', async () => {
  const { apply, op, add, read, plan } = await scenario()
  const field = (key: string, kind: string, source?: string, fields?: string[]) => ({
    key,
    kind,
    name: key,
    ...(source && { computed: { fields, source } }),
  })
  const columns = [
    field('a', 'number'),
    field('b', 'number'),
    field('label', 'text'),
    field('day', 'date'),
    field('ratio', 'number', 'const n = input.a * 2; return n/input.b;', ['a', 'b']),
    field('next', 'number', 'return (input.ratio ?? 0) + 1;', ['ratio']),
    field('message', 'text', 'if (input.a < 1) return null; return `Hi ${input.label.trim().toUpperCase()}`;', [
      'label',
      'a',
    ]),
    field('days', 'number', "return (Date.parse(input.day)-Date.parse('2026-01-01'))/86400000", ['day']),
  ]
  const step = { kind: 'create_table', key: 'calc', label: 'Calculation', columns }
  for (const code of [
    'return globalThis.fetch(input.a)',
    'while(true){}',
    'return Math.random()',
    'return input.hidden',
  ]) {
    await plan({ ...step, columns: [columns[0], field('bad', 'number', code, ['a'])] }, 400)
  }
  await apply(step)
  await add('calc', { a: 3, b: 2, label: "  O'Connor", day: '2026-01-10' })
  await add('calc', { a: 3, b: 0 })
  const sorted = await op('query_records', { table: 'calc', sort: [{ field: 'next', direction: 'desc' }] })
  const [r, zero] = sorted.rows
  assert.equal(r.data.next, 4)
  assert.equal(r.data.ratio, 3)
  assert.equal(r.data.message, "Hi O'CONNOR")
  assert.equal(r.data.days, 9)
  assert.equal(zero.data.ratio, null)
  assert.equal(zero.data.next, 1)
  const info = (await op('describe_schema', { table: 'calc' })).tables[0]
  assert.equal(info.columns.find((x: Json) => x.key === 'next').indexable, false)
  await apply({ kind: 'add_index', table: 'calc', columns: ['ratio'] })
  await plan({ kind: 'add_index', table: 'calc', columns: ['next'] }, 400)
  await apply({
    kind: 'set_derivation',
    table: 'calc',
    column: 'next',
    derivation: { computed: { fields: ['a'], source: 'return input.a + 6' } },
  })
  assert.equal((await read('calc'))[0].data.next, 9)
})
test('100,000 rows, inlined lookup calculations, background approval and durable receipt', async () => {
  const { db, w, owner, tables, op, apply, plan, commit, read } = await scenario()
  const sponsor = (await read('companies'))[0].id
  const result = await apply({
    kind: 'create_table',
    key: 'lines',
    label: 'Line items',
    columns: [
      { key: 'company', label: 'Company', kind: 'relationship', targetTypeId: tables.companies.id },
      {
        key: 'size',
        label: 'Size',
        kind: 'number',
        lookup: { reference: 'company', field: 'headcount', aggregate: 'first' },
      },
      { key: 'units', label: 'Units', kind: 'number' },
      {
        key: 'total',
        label: 'Total',
        kind: 'number',
        computed: { fields: ['units', 'size'], source: 'return input.units * input.size;' },
      },
    ],
  })
  const user = person(owner.userId),
    t = (await loadCatalog(db, w, user, true)).tables.get(result.objects[0].id)!
  const [{ schema_name }] = await db.run('select schema_name from platform.workspaces where id=$1', [w])
  const rel = schema_name + '.' + t.physical
  await asWorkspace(db, w, async (tx) => {
    await tx.unsafe(`alter table ${rel} disable trigger user`)
    await tx.unsafe(
      `insert into ${rel}(${t.byKey.get('company')!.physical},${t.byKey.get('units')!.physical}) select $1,n from generate_series(1,100000) n`,
      [sponsor],
    )
    await tx.unsafe(`alter table ${rel} enable trigger user;analyze ${rel}`)
  })
  for (const [name, q] of Object.entries({
    sort: { sort: [{ field: 'total', direction: 'desc' as const }] },
    filter: { filter: [{ field: 'total', op: 'gt' as const, value: 10000 }] },
  })) {
    const run = () => queryRecords(db, user, w, { table: t.id, limit: 25, ...q })
    const warm = await run()
    assert.equal(warm.rows.length, 25)
    assert.ok(Number(warm.rows[0].data.total) > 10000)
    const times: number[] = []
    for (let n = 0; n < Number(process.env.SCHEMA_BENCH_RUNS ?? 3); n++) {
      const start = performance.now()
      assert.equal((await countFlights(run)).flights, 1)
      times.push(performance.now() - start)
    }
    console.log(
      name,
      'inline 100k one flight p95 ms',
      times.sort((a, b) => a - b)[Math.floor(times.length * 0.95)].toFixed(1),
    )
  }
  const p = await plan({ kind: 'add_index', table: t.id, columns: ['units'] })
  assert.equal(p.impact.background, true)
  assert.equal((await commit(p)).status, 'applying')
  assert.equal(await applyPendingSchema(db), true)
  assert.equal((await op('schema_job', { previewId: p.id })).status, 'saved')
  assert.equal((await commit(p)).status, 'saved')
  assert.deepEqual((await op('describe_schema', { table: t.id })).tables[0].indexes, [['units']])
})
test('app ownership only enables additions to that app, and changed matches stop a reviewed merge', async () => {
  const { db, w, admin, member, owner, plan, op, commit, add, read, edit } = await scenario()
  const appId = await newApp(db, w, { name: 'Member app', createdBy: member.userId })
  const create = {
    kind: 'create_table',
    appId,
    key: 'teams',
    label: 'Teams',
    columns: [{ key: 'name', kind: 'text', name: 'Name' }],
  }
  const approve = async (step: Json) => {
    const p = await plan(step, 200, member)
    await op('commit_change', { previewId: p.id, confirmed: true, digest: p.digest }, 200, member)
  }
  await approve(create)
  const extra = { kind: 'add_column', table: 'teams', column: { key: 'extra', name: 'Extra', kind: 'text' } }
  await approve(extra)
  await plan({ ...extra, table: 'companies' }, 403, member)
  await plan({ kind: 'rename_table', table: 'teams', name: 'Bad' }, 403, member)
  const row = (await read('companies'))[0]
  const team = await add('teams', { name: row.data.name })
  const step = { kind: 'merge_tables', from: 'teams', into: 'companies', match: 'name' }
  const p = await plan(step)
  await edit('teams', team, { name: 'Changed' })
  await commit(p, 409)
  assert.equal((await read('teams')).length, 1)
  assert.equal((await read('companies')).length, 3)
})
test('recovery detects a changed binding and keeps the new connection', async () => {
  const { db, w, apply, apps, tables, op } = await scenario()
  await apply({
    kind: 'set_choices',
    table: 'studies',
    column: 'status',
    choices: ['Planned', 'Recruiting', 'Closed', 'Phase 1', 'Phase 2', 'Phase 3'],
  })
  const p = await apply({ kind: 'merge_columns', table: 'studies', from: 'phase', into: 'status', rule: 'keep_into' })
  await asWorkspace(db, w, (tx) =>
    tx.unsafe("update platform.app_binding_columns set mode='read' where app_id=$1 and field='phase'", [apps.tracker]),
  )
  const h = await op('schema_history')
  assert.equal(h.merges[0].requestId, p.requestId)
  const r = await apply({ kind: 'restore_merge', requestId: p.requestId })
  assert.equal(r.objects[0].reverted, false)
  assert.match(r.objects[0].changed.join(), /app_binding_columns/)
  const [binding] = await asWorkspace(db, w, (tx) =>
    tx.unsafe("select mode,column_id from platform.app_binding_columns where app_id=$1 and field='phase'", [
      apps.tracker,
    ]),
  )
  assert.equal(binding.mode, 'read')
  assert.equal(binding.column_id, tables.studies.columnIds.status)
})
test('new links through a redirected field require partial recovery, including links to pre-existing targets', async () => {
  const { db, admin, apply, add, read, plan, commit } = await scenario()
  const contacts = await newTable(db, admin, {
    key: 'contacts',
    label: 'Contacts',
    columns: [{ key: 'name', label: 'Name', kind: 'text' }],
  })
  const notes = await newTable(db, admin, {
    key: 'notes',
    label: 'Notes',
    columns: [{ key: 'contact', label: 'Contact', kind: 'relationship', targetTableId: contacts.id }],
  })
  const original = (await read('companies'))[0]
  await add(contacts.id, { name: 'Another company' })
  const merge = await apply({ kind: 'merge_tables', from: contacts.id, into: 'companies' })
  const recover = { kind: 'restore_merge', requestId: merge.requestId }
  const early = await plan(recover)
  assert.equal(early.impact.fullRevert, true)
  await add(notes.id, { contact: original.id })
  const later = await plan(recover)
  assert.equal(later.impact.fullRevert, false)
  await commit(early, 409)
  assert.equal((await commit(later)).objects[0].reverted, false)
  assert.equal((await read(notes.id))[0].data.contact, original.id)
  assert.equal((await read(contacts.id)).length, 1)
  assert.equal((await read('companies')).length, 4)
})
test('90-day worker cleanup removes expired images and retired data, preserving live values', async () => {
  const { db, w, admin, apply, add, read, op } = await scenario()
  const t = await newTable(db, admin, {
    key: 'expiry',
    label: 'Expiry',
    columns: [
      { key: 'a', label: 'A', kind: 'text' },
      { key: 'b', label: 'B', kind: 'text' },
    ],
  })
  const a = await add(t.id, { a: 'Stay', b: 'Other' }),
    b = await add(t.id, { a: 'Retire' })
  await apply({ kind: 'merge_rows', table: t.id, keep: a.id, absorb: [b.id] })
  await apply({ kind: 'archive_column', table: t.id, column: 'b' })
  const [{ schema_name }] = await db.run('select schema_name from platform.workspaces where id=$1', [w])
  await expireSchema(db, w)
  assert.equal((await op('schema_history')).merges.length, 1)
  await asWorkspace(db, w, async (tx) => {
    await tx.unsafe(`update ${schema_name}._merges set expires_at=now()-interval '1 day'`)
    await tx.unsafe("update platform.columns set archived_at=now()-interval '91 days' where id=$1", [t.columnIds.b])
  })
  await expireSchema(db, w)
  assert.equal((await op('schema_history')).merges.length, 0)
  assert.equal((await op('query_records', { table: t.id, archived: 'all' })).rows.length, 1)
  assert.equal((await read(t.id))[0].data.a, 'Stay')
  assert.equal((await db.run(`select count(*)::int as n from ${schema_name}._recovery`))[0].n, 0)
})
test('a batch rebuilds search from the live columns after each archive and restore', async () => {
  const { apply, op, add } = await scenario()
  await apply({
    kind: 'create_table',
    label: 'Batch',
    key: 'batch',
    columns: ['first', 'second', 'third'].map((key) => ({ key, label: key, kind: 'text' })),
  })
  await add('batch', { first: 'One', second: 'Two', third: 'Three' })
  const hits = async (search: string) => (await op('query_records', { table: 'batch', search })).rows.length
  const change = (kind: string) => apply(['first', 'second'].map((column) => ({ kind, table: 'batch', column })))
  await change('archive_column')
  assert.equal(await hits('One'), 0)
  assert.equal(await hits('Two'), 0)
  assert.equal(await hits('Three'), 1)
  await change('restore_column')
  assert.equal(await hits('One'), 1)
  assert.equal(await hits('Two'), 1)
})
test('a later step that conflicts rolls back the entire schema plan and its receipt', async () => {
  const { op, plan, commit } = await scenario()
  const initial = await op('describe_schema')
  const field = { kind: 'add_column', table: 'studies', column: { key: 'extra', label: 'Extra', kind: 'text' } }
  const p = await plan([{ kind: 'rename_table', table: 'studies', label: 'Trials' }, field, field])
  await commit(p, 400)
  const after = await op('describe_schema')
  assert.equal(after.schemaVersion, initial.schemaVersion)
  const studies = after.tables.find((x: Json) => x.key === 'studies')
  assert.equal(studies.label, 'Studies')
  assert.equal(
    studies.columns.some((x: Json) => x.key === 'extra'),
    false,
  )
})
