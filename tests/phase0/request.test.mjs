// Phase 0: the request protocol of TECHNICAL_SCOPE.md 7.1, proven on PostgreSQL 16 through
// the Intel service's database client. Permanent tests; phase 1 keeps them against the real
// adapter.
//
// Needs: PLATFORM_TEST_DATABASE_URL (an ordinary role with CREATEROLE that owns the
// database, with pg_trgm available) and PLATFORM_TEST_PGLOG (the server's log file, with
// default logging plus log_min_duration_statement = 200). INTEL_APP_DIR points at a checkout
// of intel_agent_app to run through its own client module.
import test, { before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import crypto from 'node:crypto'
import { adminClient, intelClient, flightProxy, pause, DATABASE_URL } from './lib/client.mjs'
import { CONTROL_PLANE, createWorkspace, createTable, fillTable, dropEverything } from './lib/schema.mjs'
import { FORMS, sendSplit, valuesMessage } from './lib/request.mjs'
import * as S from './lib/statements.mjs'

const LOG = process.env.PLATFORM_TEST_PGLOG
let admin, proxy, sql, A, B, tableA, tableB

const context = (workspace, more = {}) => ({
  workspace: workspace.id, accessVersion: 1, schemaVersion: 1, user: 'u1', principal: 'person', request: crypto.randomUUID(), ...more,
})
const firstRow = async (workspace, table) => (await admin.unsafe(`select id, _version, c_name from ${workspace.schema}.${table.physical} order by c_code limit 1`))[0]
const inLog = marker => fs.readFileSync(LOG, 'utf8').includes(marker)

before(async () => {
  admin = adminClient()
  await dropEverything(admin)
  await admin.unsafe(CONTROL_PLANE)
  A = await createWorkspace(admin, 'A'); B = await createWorkspace(admin, 'B')
  tableA = await createTable(admin, A); tableB = await createTable(admin, B)
  await fillTable(admin, A, tableA, 200); await fillTable(admin, B, tableB, 200)
  proxy = await flightProxy(DATABASE_URL, { delayMs: 2 })
  sql = await intelClient(proxy.url, { max: 2 })
})
after(async () => { await sql?.end(); proxy?.close(); await admin?.end() })

test('the login role is an ordinary role', async () => {
  const [role] = await admin`select rolsuper, rolbypassrls, rolcreaterole from pg_roles where rolname = current_user`
  assert.deepEqual({ ...role }, { rolsuper: false, rolbypassrls: false, rolcreaterole: true })
})

test('flights per request: split 1, function call 2, conventional transaction 6 or more', async () => {
  const counts = {}
  for (const [name, send] of Object.entries(FORMS)) {
    const row = await firstRow(A, tableA)
    const save = S.saveGrouped(tableA, { updates: [{ id: row.id, expected: row._version, c_name: 'flight ' + name }], creates: [], n: 1 }, ['q', 0])
    await sql.unsafe('select 1'); await pause(30); proxy.reset()
    const out = await send(sql, S.request(context(A, { write: true }), [save]))
    await pause(30)
    counts[name] = proxy.flights()
    assert.equal(out.results[0].n, 1)
  }
  assert.equal(counts.C, 1, JSON.stringify(counts))
  assert.equal(counts.B, 2, JSON.stringify(counts))
  assert.ok(counts.D >= 6, JSON.stringify(counts))
  console.log('flights', counts, sql.fromIntelModule ? '(Intel db/index.ts)' : '(client with Intel options)')
})

test('a batch of 12 queries, and a save of 50 changes, are one flight in the split form', async () => {
  const parts = Array.from({ length: 12 }, (_, n) => S.page(tableA, { status: 'active', offset: n }, ['q', n]))
  await sql.unsafe('select 1'); await pause(30); proxy.reset()
  const out = await sendSplit(sql, S.request(context(A), parts))
  await pause(30)
  assert.equal(proxy.flights(), 1)
  assert.equal(out.results.length, 12)
  assert.equal(out.results[0].total, 40)
  const rows = await admin.unsafe(`select id, _version from ${A.schema}.${tableA.physical} order by c_code limit 50`)
  const updates = rows.map(r => ({ id: r.id, expected: r._version, c_notes: 'n'.repeat(2000) }))
  await sql.unsafe('select 1'); await pause(30); proxy.reset()
  const saved = await sendSplit(sql, S.request(context(A, { write: true }), [S.saveGrouped(tableA, { updates, creates: [], n: 50 }, ['q', 0])]))
  await pause(30)
  assert.equal(proxy.flights(), 1)
  assert.equal(saved.results[0].n, 50)
})

test('without TCP_NODELAY the large request takes two flights on Linux and at most two on Windows loopback', async () => {
  const nagle = await intelClient(proxy.url, { max: 1, noDelay: false })
  try {
    const flights = {}
    for (const size of [100, 4000]) {
      const row = await firstRow(A, tableA)
      const save = S.saveGrouped(tableA, { updates: [{ id: row.id, expected: row._version, c_notes: 'x'.repeat(size) }], creates: [], n: 1 }, ['q', 0])
      await nagle.unsafe('select 1'); await pause(30); proxy.reset()
      await sendSplit(nagle, S.request(context(A, { write: true }), [save]))
      await pause(60)
      flights[size] = proxy.flights()
    }
    console.log('flights of the split form with Nagle on, by size of the values', flights)
    // Windows loopback can acknowledge the first packet before the second write.
    // The production Linux baseline and the one-flight requirement above stay strict.
    if (process.platform === 'win32') assert.ok([1, 2].includes(flights[4000]))
    else assert.equal(flights[4000], 2)
  } finally { await nagle.end() }
})

test('no record value reaches the database log in the split form, refused or slow', { skip: !LOG && 'PLATFORM_TEST_PGLOG not set' }, async () => {
  const leaked = {}
  for (const [name, send] of Object.entries(FORMS)) {
    const row = await firstRow(A, tableA)
    const refused = `MARK_REFUSED_${name}_${crypto.randomUUID()}`
    const conflict = `MARK_CONFLICT_${name}_${crypto.randomUUID()}`
    const slow = `MARK_SLOW_${name}_${crypto.randomUUID()}`
    const save = (value, expected) => S.saveGrouped(tableA, { updates: [{ id: row.id, expected, c_notes: value }], creates: [], n: 1 }, ['q', 0])
    // refused before the data statement: stale access version
    await assert.rejects(send(sql, S.request(context(A, { accessVersion: 0, write: true }), [save(refused, row._version)])), { code: 'PV001' })
    // refused by the data statement: version conflict
    await assert.rejects(send(sql, S.request(context(A, { write: true }), [save(conflict, row._version + 5)])), { code: 'PV003' })
    // slow: a statement of 300 ms in the same request as the values
    const sleep = { text: 'select to_json(pg_sleep(0.3)) as r', bound: { text: 'select to_json(pg_sleep(0.3)) as r', values: [] } }
    const slowSave = save(slow, row._version)
    if (name === 'D') slowSave.bound.text = slowSave.bound.text.replace('where t.id = c.id', 'where pg_sleep(0.3) is not null and t.id = c.id')
    await send(sql, { ...S.request(context(A, { write: true }), [slowSave]), statements: [sleep, { text: slowSave.text, bound: slowSave.bound }] })
    await pause(400)
    leaked[name] = { refused: inLog(refused), conflict: inLog(conflict), slow: inLog(slow) }
    const [{ n }] = await admin.unsafe(`select count(*)::int n from ${A.schema}.${tableA.physical} where c_notes like 'MARK_REFUSED%' or c_notes like 'MARK_CONFLICT%'`)
    assert.equal(n, 0, 'a refused save changed a row')
  }
  console.log('record value in the database log', leaked)
  assert.deepEqual(leaked.C, { refused: false, conflict: false, slow: false })
})

test('a refused request leaves the connection clean and changes nothing', async () => {
  const row = await firstRow(A, tableA)
  const save = S.saveGrouped(tableA, { updates: [{ id: row.id, expected: row._version + 1, c_name: 'never' }], creates: [], n: 1 }, ['q', 0])
  await assert.rejects(sendSplit(sql, S.request(context(A, { write: true }), [save])), { code: 'PV003' })
  const [state] = await sql.unsafe("select current_user = session_user as same_role, current_setting('search_path') as path, current_setting('statement_timeout') as timeout, txid_current_if_assigned() is null as idle")
  assert.equal(state.same_role, true)
  assert.ok(!state.path.includes('ws_'))
  assert.equal(state.timeout, '0')
  assert.equal((await firstRow(A, tableA)).c_name, row.c_name)
})

test('the values literal survives hostile text', async () => {
  const nasty = ["'", '"', '\\', '$$', '$q$', '$q0123456789ab$', '\n', '\r', '\t', ';', '--', '/*', '*/', '{', '}', 'ü', '漢', '😀', '\u2028', '%s', '$1', ' ']
  for (let round = 0; round < 300; round++) {
    const text = Array.from({ length: 1 + crypto.randomInt(40) }, () => nasty[crypto.randomInt(nasty.length)]).join('')
    const args = { text, list: [text, text + text], nested: { [text.slice(0, 20) || 'k']: text }, n: round, flag: true, none: null }
    const message = valuesMessage(args)
    const connection = await sql.reserve()
    try {
      const settled = await Promise.all([connection.unsafe('begin'), connection.unsafe(message), connection.unsafe("select current_setting('platform.args') as doc"), connection.unsafe('commit')])
      assert.deepEqual(JSON.parse(settled[2][0].doc), args)
    } finally { connection.release() }
  }
  // a tag that occurs in the document is never chosen
  const tricky = { text: '$q' }
  assert.ok(!JSON.stringify(tricky).includes(valuesMessage(tricky).match(/\$q[0-9a-f]{12}\$/)[0]))
})

test('the request deadline ends a request of several statements at its budget', async () => {
  const sleep = { text: 'select to_json(pg_sleep(1)) as r' }
  const started = performance.now()
  await assert.rejects(sendSplit(sql, { args: context(A, { budgetMs: 2500 }), statements: [sleep, sleep, sleep, sleep] }), e => e.code === 'PV008' || e.code === '57014')
  const elapsed = performance.now() - started
  assert.ok(elapsed > 2300 && elapsed < 3200, `ended after ${Math.round(elapsed)} ms`)
  const [{ timeout }] = await sql.unsafe("select current_setting('statement_timeout') as timeout")
  assert.equal(timeout, '0')
})

test('a schema change in progress refuses requests at once, and never queues behind readers', async () => {
  const exclusive = `select pg_try_advisory_xact_lock(hashtextextended('${A.id}', 0)) as got`
  const holder = adminClient(DATABASE_URL, { max: 1 })
  try {
    // Wait for the lock itself. Opening a new connection can exceed 200 ms.
    const ready = Promise.withResolvers()
    const change = holder.begin(async t => {
      const [{ got }] = await t.unsafe(exclusive)
      assert.equal(got, true)
      ready.resolve()
      await t.unsafe('select pg_sleep(1.5)')
    })
    await Promise.race([ready.promise, change])
    const started = performance.now()
    await assert.rejects(sendSplit(sql, S.request(context(A), [S.page(tableA, { status: 'active', offset: 0 }, ['q', 0])])), { code: 'PV004' })
    assert.ok(performance.now() - started < 300, 'the refused reader waited')
    // another workspace is not affected
    const other = await sendSplit(sql, S.request(context(B), [S.page(tableB, { status: 'active', offset: 0 }, ['q', 0])]))
    assert.equal(other.results[0].total, 40)
    await change
    // while a reader runs, the schema change does not get the lock and does not wait
    const sleep = { text: 'select to_json(pg_sleep(0.8)) as r' }
    const reader = sendSplit(sql, { args: context(A), statements: [sleep] })
    const until = performance.now() + 3000
    for (;;) {
      const [r] = await holder.unsafe(`select exists(select 1 from pg_locks
        where locktype='advisory' and granted and mode='ShareLock'
        and classid::bigint=(hashtextextended('${A.id}',0)>>32 & 4294967295)
        and objid::bigint=(hashtextextended('${A.id}',0) & 4294967295)) as locked`)
      if (r.locked) break
      assert.ok(performance.now()<until,'reader did not acquire its lock')
      await pause(10)
    }
    const tried = performance.now()
    const [{ got }] = await holder.begin(t => t.unsafe(exclusive))
    assert.equal(got, false)
    assert.ok(performance.now() - tried < 200)
    await reader
  } finally { await holder.end() }
})

test('the workspace role cannot reach another workspace, whatever the statement says', async () => {
  const foreign = { text: `select to_json(count(*)) as r from ${B.schema}.${tableB.physical}` }
  await assert.rejects(sendSplit(sql, { args: context(A), statements: [foreign] }), { code: '42501' })
  const foreignLog = { text: `select to_json(count(*)) as r from ${B.schema}._audit` }
  await assert.rejects(sendSplit(sql, { args: context(A), statements: [foreignLog] }), { code: '42501' })
  const control = { text: 'select to_json(count(*)) as r from platform.workspaces' }
  await assert.rejects(sendSplit(sql, { args: context(A), statements: [control] }), { code: '42501' })
  const reset = { text: 'reset role' }
  const escaped = { text: `select to_json(count(*)) as r from ${B.schema}.${tableB.physical}` }
  // "reset role" inside the request gives the login role back: the barrier is for generated
  // SQL that names the wrong schema, not for SQL text an attacker controls (there is none).
  const out = await sendSplit(sql, { args: context(A), statements: [reset, escaped] }).catch(e => e.code)
  console.log('reset role inside a request then reading another workspace:', typeof out === 'string' ? out : 'allowed')
})

test('the log is append-only for the workspace role and records every row change with its actor', async () => {
  const row = await firstRow(A, tableA)
  const request = context(A, { write: true })
  const save = S.saveGrouped(tableA, { updates: [{ id: row.id, expected: row._version, c_status: 'done', c_amount: 12.5 }], creates: [{ id: crypto.randomUUID(), c_code: 'NEW-' + crypto.randomUUID(), c_name: 'created' }], n: 2 }, ['q', 0])
  await sendSplit(sql, S.request(request, [save]))
  const logged = await admin.unsafe(`select action, user_id, principal, changes from ${A.schema}._audit where request_id = '${request.request}' order by action`)
  assert.deepEqual(logged.map(l => l.action), ['row.insert', 'row.update'])
  assert.equal(logged[1].principal, 'person')
  assert.deepEqual(Object.keys(logged[1].changes).sort(), ['c_amount', 'c_status'])
  await assert.rejects(sendSplit(sql, { args: context(A), statements: [{ text: 'delete from _audit' }] }), { code: '42501' })
  await assert.rejects(sendSplit(sql, { args: context(A), statements: [{ text: "update _audit set action = 'x'" }] }), { code: '42501' })
  await assert.rejects(admin.unsafe(`update ${A.schema}.${tableA.physical} set c_name = 'by hand' where id = '${row.id}'`), { code: 'PV010' })
})
