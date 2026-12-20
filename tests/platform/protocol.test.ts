// The request protocol of TECHNICAL_SCOPE.md 7.1 through the real adapter, compiler and
// write path: the deadline, the workspace lock, the database log and the state of a
// connection after a refusal. (tests/phase0 proves the same on hand-written statements.)
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { closeHost, connect, host, newTable, newWorkspace, person } from './host.js'
import { queryRecords } from '../../app/server/src/records/query.js'
import { save } from '../../app/server/src/records/save.js'
import { schemaChange } from '../../app/server/src/catalog/change.js'
import { PlatformError } from '../../app/server/src/db/errors.js'
import { valuesMessage } from '../../app/server/src/db/values.js'

after(closeHost)

const LOG = process.env.PLATFORM_TEST_PGLOG
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))
const refused = (code: string) => (error: unknown) => error instanceof PlatformError && error.code === code

test('the values message sets transaction-local data without echoing the payload', async () => {
  const { db } = await host()
  const args = { marker: crypto.randomUUID(), text: 'a'.repeat(100_000) }
  await db.transaction(async tx => {
    const [ack] = await tx.unsafe(valuesMessage(args))
    assert.deepEqual(Object.values(ack), [true])
    const [row] = await tx.unsafe("select platform.args()->>'marker' as marker, length(platform.args()->>'text') as size")
    assert.equal(row.marker, args.marker)
    assert.equal(row.size, args.text.length)
  })
})

async function setup() {
  const { db, sql } = await host()
  const w = await newWorkspace(db)
  const me = person(w.owner)
  const notes = await newTable(db, w, { key: 'notes', label: 'Notes', columns: [
    { key: 'title', label: 'Title', kind: 'text', required: true },
    { key: 'code', label: 'Code', kind: 'text', uniqueKey: true },
    { key: 'body', label: 'Body', kind: 'text' },
  ] })
  const made = await save(db, me, w.workspaceId, [{ kind: 'create_record', table: notes.id, values: { title: 'First', code: 'N-1', body: 'plain' } }])
  return { db, sql, w, me, notes, row: made.rows[0] }
}

const request = (w: { workspaceId: string; owner: string }, more: Record<string, unknown> = {}) => ({
  workspace: w.workspaceId, user: w.owner, principal: 'person', app: null, request: crypto.randomUUID(), accessVersion: -1, schemaVersion: -1, write: false, ...more,
})

test('the request deadline ends a request of several statements at its budget', async () => {
  const { db, sql, w } = await setup()
  const versions = (await db.transaction(tx => tx.unsafe('select w.access_version + o.access_version as a, w.schema_version as s from platform.workspaces w join platform.organizations o on o.id = w.org_id where w.id = $1', [w.workspaceId])))[0]
  const sleep = 'select to_json(pg_sleep(1)) as r'
  const started = performance.now()
  await assert.rejects(db.request(request(w, { accessVersion: Number(versions.a), schemaVersion: Number(versions.s), budgetMs: 2500 }), [sleep, sleep, sleep, sleep]),
    (e: { code?: string }) => e.code === 'PV008' || e.code === '57014')
  const elapsed = performance.now() - started
  assert.ok(elapsed > 2300 && elapsed < 3300, `ended after ${Math.round(elapsed)} ms`)
  const [state] = await sql.unsafe("select current_user = session_user as same_role, current_setting('statement_timeout') as timeout, current_setting('search_path') as path")
  assert.deepEqual({ ...state, path: String(state.path).includes('ws_') }, { same_role: true, timeout: '0', path: false })
})

test('a refused save changes nothing and leaves the connection as it was', async () => {
  const { db, sql, w, me, notes, row } = await setup()
  await save(db, me, w.workspaceId, [{ kind: 'update_record', table: notes.id, id: row.id, expectedVersion: row.version, values: { title: 'Second' } }])
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'update_record', table: notes.id, id: row.id, expectedVersion: row.version, values: { title: 'never' } }]), refused('stale_value'))
  for (let n = 0; n < 6; n++) {
    const [state] = await sql.unsafe("select current_user = session_user as same_role, current_setting('search_path') as path, txid_current_if_assigned() is null as idle")
    assert.equal(state.same_role, true)
    assert.ok(!String(state.path).includes('ws_'))
    assert.equal(state.idle, true)
  }
  const read = await queryRecords(db, me, w.workspaceId, { table: notes.id })
  assert.equal(read.rows[0].data.title, 'Second')
})

test('a schema change in progress makes requests wait outside the pool, and never queues behind a reader', async () => {
  const { db, sql, w, me, notes } = await setup()
  // Measure contention on two established connections. On a cold pool a second
  // socket can take longer to open than the entire short change on Windows.
  const reserved = await sql.reserve()
  try { await sql.unsafe('select 1') } finally { reserved.release() }
  async function holdSchemaLock(seconds: number) {
    let locked!: () => void
    const ready = new Promise<void>(resolve => { locked = resolve })
    const finished = schemaChange(db, w.workspaceId, { userId: w.owner, principal: 'person' }, async c => {
      locked()
      await c.tx.unsafe('select pg_sleep($1)', [seconds])
    })
    await Promise.race([ready, finished])
    return { finished }
  }
  // a change that holds the workspace lock for 0.4 s: a read retries and succeeds
  const change = await holdSchemaLock(0.4)
  await pause(100)
  const read = await queryRecords(db, me, w.workspaceId, { table: notes.id })
  assert.equal(read.rows.length, 1)
  await change.finished
  // a change that holds it for 3 s: the read gives up with a retryable refusal, quickly
  const long = await holdSchemaLock(3)
  const started = performance.now()
  await assert.rejects(queryRecords(db, me, w.workspaceId, { table: notes.id }), (e: unknown) => e instanceof PlatformError && e.code === 'busy' && e.status === 503)
  const elapsed = performance.now() - started
  assert.ok(elapsed < 2000, `busy after ${Math.round(elapsed)} ms`)
  // another workspace is not affected
  const other = await setup()
  assert.equal((await queryRecords(other.db, other.me, other.w.workspaceId, { table: other.notes.id })).rows.length, 1)
  await long.finished
  // while a reader holds the shared lock, a change does not get it and reports busy
  const holder = connect(undefined, 1)
  try {
    // A cold connection may take longer than 150 ms. Start the assertion only once
    // the reader has acquired its lock, and hold it until the assertion finishes.
    let locked!: () => void, release!: () => void
    const ready = new Promise<void>(resolve => { locked = resolve })
    const done = new Promise<void>(resolve => { release = resolve })
    const reading = holder.begin(async t => {
      await t.unsafe('select pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [w.workspaceId])
      locked()
      await done
    })
    try {
      await Promise.race([ready, reading])
      await assert.rejects(schemaChange(db, w.workspaceId, { userId: w.owner, principal: 'person' }, async () => {}, 300), refused('busy'))
    } finally { release(); await reading }
  } finally { await holder.end({ timeout: 2 }) }
})

test('no record value reaches the database log: refused, conflicting, duplicate or slow', { skip: !LOG && 'PLATFORM_TEST_PGLOG not set' }, async () => {
  const { db, w, me, notes, row } = await setup()
  const mark = (name: string) => `MARK_${name}_${crypto.randomUUID()}`
  const marks = { conflict: mark('CONFLICT'), duplicate: mark('DUPLICATE'), invalid: mark('INVALID'), slow: mark('SLOW'), filter: mark('FILTER') }
  await save(db, me, w.workspaceId, [{ kind: 'update_record', table: notes.id, id: row.id, expectedVersion: row.version, values: { body: 'changed' } }])
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'update_record', table: notes.id, id: row.id, expectedVersion: row.version, values: { body: marks.conflict } }]), refused('stale_value'))
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: notes.id, values: { title: marks.duplicate, code: 'n-1 ' } }]), refused('conflict'))
  await assert.rejects(save(db, me, w.workspaceId, [{ kind: 'create_record', table: notes.id, values: { body: marks.invalid } }]), (e: unknown) => e instanceof PlatformError)
  await queryRecords(db, me, w.workspaceId, { table: notes.id, search: marks.filter, filter: [{ field: 'body', op: 'contains', value: marks.filter }] })
  // slow: a save of 2,000 characters repeated until the statement passes the slow-statement threshold
  const versions = (await db.transaction(tx => tx.unsafe('select w.access_version + o.access_version as a, w.schema_version as s from platform.workspaces w join platform.organizations o on o.id = w.org_id where w.id = $1', [w.workspaceId])))[0]
  await db.request(request(w, { accessVersion: Number(versions.a), schemaVersion: Number(versions.s), secret: marks.slow }),
    ["select to_json(pg_sleep(0.3)) as r", "select to_json(length(current_setting('platform.args'))) as r"])
  await pause(500)
  const log = fs.readFileSync(LOG!, 'utf8')
  const leaked = Object.fromEntries(Object.entries(marks).map(([name, value]) => [name, log.includes(value)]))
  assert.deepEqual(leaked, { conflict: false, duplicate: false, invalid: false, slow: false, filter: false })
})

test('the governor holds the Platform to its share of the pool and refuses after the wait', async () => {
  const { Governor } = await import('../../app/server/src/db/governor.js')
  const governor = new Governor({ total: 3, perWorkspace: 2, waitMs: 150 })
  let running = 0, peak = 0
  const peakOf = new Map<string, number>(), now = new Map<string, number>()
  const work = (workspace: string, ms: number) => governor.run(workspace, async () => {
    running++; peak = Math.max(peak, running)
    now.set(workspace, (now.get(workspace) ?? 0) + 1); peakOf.set(workspace, Math.max(peakOf.get(workspace) ?? 0, now.get(workspace)!))
    // Yield without accumulating Windows timer rounding across ten waves of work.
    // The saturation case below still exercises the actual refusal deadline.
    if (ms) await pause(ms)
    else await Promise.resolve()
    running--; now.set(workspace, now.get(workspace)! - 1)
  })
  await Promise.all(Array.from({ length: 30 }, (_, n) => work(n % 3 === 0 ? 'a' : 'b' + (n % 4), 0)))
  assert.equal(peak, 3)
  assert.ok([...peakOf.values()].every(n => n <= 2))
  // one workspace cannot take more than two, even when the third is free
  const settled = await Promise.allSettled([work('x', 400), work('x', 400), work('x', 10), work('y', 10)])
  assert.deepEqual(settled.map(s => s.status), ['fulfilled', 'fulfilled', 'rejected', 'fulfilled'])
  assert.ok(refused('busy')((settled[2] as PromiseRejectedResult).reason))
  assert.equal(governor.refused, 1)
})
