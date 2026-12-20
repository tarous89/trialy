// Section 20 measured through the real core (snapshot, catalog, compiler, write path).
//
//   MODE=queries RUNS=1000            each operation alone, on a 100,000-row table
//   MODE=load SECONDS=600 WARMUP=30   the workload: 100 sessions, 20 workspaces, about 50 requests a second
//
// Both go through a proxy that adds DELAY_MS each way (default 1, owner decision D18) and
// counts flights. Seed first with seed.ts.
import crypto from 'node:crypto'
import fs from 'node:fs'
// @ts-expect-error a plain module of the phase 0 tests, without types
import { flightProxy, pause as wait } from '../../phase0/lib/client.mjs'
import { asWorkspace, connect, DATABASE_URL, person } from '../host.js'
import { call, caller, platformFor } from '../router-host.js'
import { countFlights, Database, type Sql } from '../../../app/server/src/db/database.js'
import { applySchema } from '../../../app/server/src/workspace/provision.js'
import { loadCatalog } from '../../../app/server/src/catalog/load.js'
import { loadSnapshot } from '../../../app/server/src/access/snapshot.js'
import { homeQuery, readHome } from '../../../app/server/src/home/home.js'
import { schemaChange } from '../../../app/server/src/catalog/change.js'
import { addColumns, addIndex } from '../../../app/server/src/catalog/ddl.js'
import { aggregateRecords, queryMany, queryRecords } from '../../../app/server/src/records/query.js'
import { save, type Change } from '../../../app/server/src/records/save.js'
import { PlatformError } from '../../../app/server/src/db/errors.js'

type Workspace = { orgId: string; workspaceId: string; owner: string; companies: string; big: string[]; small: string[]; members: string[] }
const env = (name: string, fallback: string) => process.env[name] ?? fallback
const MODE = env('MODE', 'queries')
const DELAY_MS = Number(env('DELAY_MS', '1'))
const dataset = JSON.parse(fs.readFileSync(env('BENCH_FILE', 'tests/platform/bench/.dataset.json'), 'utf8')) as { workspaces: Workspace[]; wide: { workspaceId: string; owner: string } }
const STATUSES = ['planned', 'active', 'on_hold', 'done', 'cancelled']

const proxy = await flightProxy(DATABASE_URL, { delayMs: DELAY_MS })
const sql = connect(proxy.url, 5)
const db = new Database(sql as unknown as Sql)
const direct = connect(DATABASE_URL, 2)
await applySchema(new Database(direct as unknown as Sql))

const pause = wait as (ms: number) => Promise<void>
// The index the first screen of each big table needs (6.4: declared, never guessed).
async function indexes() {
  for (const w of dataset.workspaces) for (const table of w.big.slice(0, 2).concat(w === dataset.workspaces[0] ? [] : w.big.slice(2))) {
    await schemaChange(db, w.workspaceId, { userId: w.owner, principal: 'person' }, change => addIndex(change, table, ['status', 'due']))
  }
}

const pick = <T>(list: T[]): T => list[crypto.randomInt(list.length)]
const percentile = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))]
const round = (n: number) => Math.round(n * 10) / 10
function summary(times: number[]) {
  const sorted = [...times].sort((a, b) => a - b)
  return { n: sorted.length, p50: round(percentile(sorted, 0.5)), p95: round(percentile(sorted, 0.95)), p99: round(percentile(sorted, 0.99)), max: round(sorted[sorted.length - 1] ?? 0) }
}
const hexTerm = (length: number) => crypto.randomBytes(4).toString('hex').slice(0, length)

async function queries() {
  const RUNS = Number(env('RUNS', '1000'))
  const w = dataset.workspaces[0]
  const me = person(w.owner)
  const table = w.big[0]
  // a lookup column over the company link, added once
  let catalog = await loadCatalog(db, w.workspaceId, me, true)
  const columns = catalog.tables.get(table)!.columns
  if (!columns.some(c => c.key === 'company_name')) {
    const via = columns.find(c => c.key === 'company')!.id
    const name = catalog.tables.get(w.companies)!.columns.find(c => c.key === 'name')!.id
    await schemaChange(db, w.workspaceId, { userId: w.owner, principal: 'person' }, change => addColumns(change, table, [
      { key: 'company_name', label: 'Company name', kind: 'text', derivation: { kind: 'lookup', via, column: name, op: 'value' } }]))
    catalog = await loadCatalog(db, w.workspaceId, me, true)
  }
  await indexes()
  // cold: the first request of a workspace in this process
  const cold = dataset.workspaces[1]
  proxy.reset(); await pause(20)
  let started = performance.now()
  await queryRecords(db, person(cold.owner), cold.workspaceId, { table: cold.big[0], limit: 25, count: true, filter: [{ field: 'status', op: 'equals', value: 'active' }], sort: [{ field: 'due', direction: 'asc' }] })
  const coldLine = { ms: round(performance.now() - started), flights: proxy.flights() }

  const page = await queryRecords(db, me, w.workspaceId, { table, limit: 50, sort: [{ field: 'code', direction: 'asc' }] })
  const rows = page.rows.map(r => ({ id: r.id, version: r.version }))
  const company = (await queryRecords(db, me, w.workspaceId, { table: w.companies, limit: 1 })).rows[0]
  let next = 0
  const update = (n: number): Change[] => Array.from({ length: n }, (_, k) => {
    const row = rows[(next + k) % rows.length]
    return { kind: 'update_record', table, id: row.id, expectedVersion: row.version, values: { notes: 'bench ' + crypto.randomUUID(), amount: crypto.randomInt(1000) } }
  })
  const saved = async (n: number) => {
    const changes = update(n)
    const out = await save(db, me, w.workspaceId, changes)
    for (const r of out.rows) { const row = rows.find(x => x.id === r.id); if (row) row.version = r.version }
    next += n
  }
  const operations: Record<string, { budget: number | null; flights: number; run: () => Promise<unknown> }> = {
    'Page of 25, filter and sort on indexed columns, with count': { budget: 50, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, count: true, offset: 25 * crypto.randomInt(4),
      filter: [{ field: 'company', op: 'equals', value: company.id }], sort: [{ field: 'code', direction: 'asc' }] }) },
    'Page of 25, filter by status, sort by date, with count (20,000 rows match), indexed': { budget: 50, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, count: true,
      filter: [{ field: 'status', op: 'equals', value: pick(STATUSES) }], sort: [{ field: 'due', direction: 'asc' }] }) },
    'The same page on a table without that index': { budget: null, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table: w.big[2], limit: 25, count: true,
      filter: [{ field: 'status', op: 'equals', value: pick(STATUSES) }], sort: [{ field: 'due', direction: 'asc' }] }) },
    'Default page, newest first': { budget: 50, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25 }) },
    'One record by id': { budget: 50, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, ids: [pick(rows).id] }) },
    'Open an app: queryMany of four queries': { budget: 80, flights: 1, run: () => queryMany(db, me, w.workspaceId, [
      { query: { table, limit: 25 } }, { query: { table: w.big[1], limit: 25, count: true, filter: [{ field: 'company', op: 'equals', value: company.id }] } },
      { query: { table: w.small[0], limit: 50 } }, { query: { table: w.companies, limit: 50 } }]) },
    'Search, term of 3 characters': { budget: 80, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, search: hexTerm(3) }) },
    'Search, term of 5 characters': { budget: 80, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, search: hexTerm(5) }) },
    'Search, a term in every row': { budget: 80, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, search: 'record' }) },
    'Sort by a lookup column': { budget: 400, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, sort: [{ field: 'company_name', direction: 'asc' }] }) },
    'Filter by a lookup column': { budget: 400, flights: 1, run: () => queryRecords(db, me, w.workspaceId, { table, limit: 25, filter: [{ field: 'company_name', op: 'equals', value: company.data.name }] }) },
    'Count grouped by status': { budget: null, flights: 1, run: () => aggregateRecords(db, me, w.workspaceId, { table, groupBy: 'status', metrics: [{ op: 'count' }] }) },
    'Save of 1': { budget: 40, flights: 1, run: () => saved(1) },
    'Save of 5': { budget: 40, flights: 1, run: () => saved(5) },
    'Save of 50': { budget: 40, flights: 1, run: () => saved(50) },
    'Create of 1': { budget: 40, flights: 1, run: () => save(db, me, w.workspaceId, [{ kind: 'create_record', table, values: { code: 'B-' + crypto.randomUUID(), name: 'Bench', status: 'active', amount: 1, due: '2027-01-01', company: company.id } }]) },
    'Access snapshot rebuild': { budget: 25, flights: 1, run: () => loadSnapshot(db, w.workspaceId, me, true) },
    'Catalog load, 20 tables': { budget: 40, flights: 1, run: () => loadCatalog(db, w.workspaceId, me, true) },
    'Catalog load, 100 tables': { budget: 40, flights: 1, run: () => loadCatalog(db, dataset.wide.workspaceId, person(dataset.wide.owner), true) },
  }
  const only = process.env.ONLY
  const out: Record<string, unknown> = { 'Cold: first page of a workspace after a process start': coldLine }
  for (const [name, operation] of Object.entries(operations)) {
    if (only && !name.toLowerCase().includes(only.toLowerCase())) continue
    const runs = name.startsWith('Save of 50') || name.includes('lookup') ? Math.min(RUNS, 300) : RUNS
    for (let n = 0; n < 5; n++) await operation.run()
    await pause(20); proxy.reset()
    const before = proxy.flights()
    await operation.run(); await pause(20)
    const flights = proxy.flights() - before
    const times: number[] = []
    for (let n = 0; n < runs; n++) { started = performance.now(); await operation.run(); times.push(performance.now() - started) }
    out[name] = { ...summary(times), flights, budget: operation.budget }
    console.log(name.padEnd(76), JSON.stringify(out[name]))
    if (flights !== operation.flights) console.log('  !! expected', operation.flights, 'flight(s)')
  }
  return out
}

async function load() {
  const SECONDS = Number(env('SECONDS', '600')), WARMUP = Number(env('WARMUP', '30')), SESSIONS = Number(env('SESSIONS', '100'))
  await indexes()
  await direct.unsafe(`create table if not exists public.bench_sibling(id integer primary key, value text, at timestamptz default now())`)
  await direct.unsafe(`insert into public.bench_sibling(id, value) select n, md5(n::text) from generate_series(1, 50000) n on conflict do nothing`)
  const state = new Map<string, { id: string; version: number; busy: boolean }[]>()
  // Publish a minimal version of each fixture so the SDK checks the current
  // app and the caller's access on every revision poll, as an open tab does.
  const platform = platformFor(db)
  const apps = new Map<string, { appId: string; versionId: string }[]>()
  for (const w of dataset.workspaces) {
    const versions = await asWorkspace(db, w.workspaceId, async tx => {
      const digest = crypto.createHash('sha256').update('bench').digest('hex')
      await tx.unsafe("insert into platform.app_blobs(workspace_id,digest,content) values ($1,$2,'bench') on conflict do nothing", [w.workspaceId, digest])
      await tx.unsafe(`insert into platform.app_versions(id,workspace_id,app_id,author,manifest,source_digest,document_digest)
        select gen_random_uuid(),workspace_id,id,$2,'{}',$3,$3 from platform.apps where workspace_id=$1 and current_version_id is null`, [w.workspaceId, w.owner, digest])
      await tx.unsafe(`update platform.apps a set current_version_id=v.id from platform.app_versions v
        where a.workspace_id=$1 and v.app_id=a.id and a.current_version_id is null`, [w.workspaceId])
      return tx.unsafe('select id, current_version_id from platform.apps where workspace_id=$1', [w.workspaceId])
    })
    if (versions.length !== 10 || versions.some(v => !v.current_version_id)) throw Error('Expected ten published apps')
    apps.set(w.workspaceId, versions.map(v => ({ appId: String(v.id), versionId: String(v.current_version_id) })))
  }
  for (const w of dataset.workspaces) for (const table of w.big) {
    const page = await queryRecords(db, person(w.owner), w.workspaceId, { table, limit: 100, sort: [{ field: 'code', direction: 'asc' }] })
    const more = await queryRecords(db, person(w.owner), w.workspaceId, { table, limit: 100, sort: [{ field: 'code', direction: 'asc' }], after: page.next })
    state.set(table, [...page.rows, ...more.rows].map(r => ({ id: r.id, version: r.version, busy: false })))
  }
  const sessions = Array.from({ length: SESSIONS }, (_, n) => {
    const w = n < SESSIONS / 2 ? dataset.workspaces[0] : dataset.workspaces[1 + (n % (dataset.workspaces.length - 1))]
    const index = w === dataset.workspaces[0] ? n : Math.floor((n - Math.ceil(SESSIONS / 2)) / (dataset.workspaces.length - 1))
    return { w, me: person([w.owner, ...w.members][index % (w.members.length + 1)]) }
  })
  type S = typeof sessions[number]
  const operations: Record<string, (s: S) => Promise<unknown>> = {
    page: s => queryRecords(db, s.me, s.w.workspaceId, { table: crypto.randomInt(10) < 8 ? pick(s.w === dataset.workspaces[0] ? s.w.big.slice(0, 2) : s.w.big) : pick(s.w.small), limit: 25, count: true, offset: 25 * crypto.randomInt(4),
      filter: [{ field: 'status', op: 'equals', value: pick(STATUSES) }], sort: [{ field: 'due', direction: pick(['asc', 'desc'] as const) }] }),
    search: s => queryRecords(db, s.me, s.w.workspaceId, { table: pick(s.w.big), limit: 25, search: hexTerm(3 + crypto.randomInt(2)) }),
    open: s => queryMany(db, s.me, s.w.workspaceId, [
      { query: { table: pick(s.w.big), limit: 25 } }, { query: { table: pick(s.w.big), limit: 25, count: true, filter: [{ field: 'status', op: 'equals', value: pick(STATUSES) }] } },
      { query: { table: pick(s.w.small), limit: 50 } }, { query: { table: s.w.companies, limit: 50 } }]),
    save: async s => {
      const table = pick(s.w.big)
      const count = crypto.randomInt(20) === 0 ? 50 : 1 + crypto.randomInt(5)
      const free = state.get(table)!.filter(r => !r.busy)
      const rows: typeof free = []
      while (rows.length < count && free.length) rows.push(...free.splice(crypto.randomInt(free.length), 1))
      rows.forEach(r => { r.busy = true })
      try {
        const out = await save(db, s.me, s.w.workspaceId, rows.map(r => ({ kind: 'update_record' as const, table, id: r.id, expectedVersion: r.version, values: { notes: 'load ' + crypto.randomUUID(), amount: crypto.randomInt(1000) } })))
        for (const r of out.rows) { const row = rows.find(x => x.id === r.id); if (row) row.version = r.version }
        return count === 50 ? 'save50' : 'save'
      } finally { rows.forEach(r => { r.busy = false }) }
    },
    home: s => readHome(db, s.me, homeQuery({})),
    recheck: async s => {
      const who = caller({ userId: s.me.userId, email: s.me.userId + '@example.invalid', firstName: 'Bench', lastName: 'Member' })
      const response = await call(platform, who, 'native_call', { ...pick(apps.get(s.w.workspaceId)!), method: 'revision', args: [] }, { workspace: s.w.workspaceId })
      if (response.status !== 200) {
        const body = response.body as { error: string; message: string }
        throw new PlatformError(response.status, body.error, body.message)
      }
    },
  }
  const MIX: [string, number][] = [['page', 60], ['search', 10], ['save', 10], ['open', 10], ['recheck', 5], ['home', 5]]
  const choose = () => { let n = crypto.randomInt(100); for (const [name, share] of MIX) { if (n < share) return name; n -= share } return 'page' }
  const times: Record<string, number[]> = {}, errors: Record<string, number> = {}
  const sibling: number[] = []
  let measuring = false, running = true, requests = 0, platformFlights = 0
  const session = async (s: S) => {
    await pause(crypto.randomInt(2000))
    while (running) {
      const name = choose()
      const started = performance.now()
      try {
        const { value: label, flights } = await countFlights(() => operations[name](s))
        if (measuring) platformFlights += flights
        if (measuring) { (times[typeof label === 'string' ? label : name] ??= []).push(performance.now() - started); requests++ }
      } catch (error) {
        const code = error instanceof PlatformError ? error.code : String((error as { code?: string }).code ?? (error as Error).message)
        if (measuring) errors[`${name}:${code}`] = (errors[`${name}:${code}`] ?? 0) + 1
      }
      await pause(1000 + crypto.randomInt(2000))
    }
  }
  const siblingLoad = async () => {
    while (running) {
      const started = performance.now()
      const id = 1 + crypto.randomInt(50000)
      await sql.begin(async t => { await t.unsafe('select * from public.bench_sibling where id = $1', [id]); await t.unsafe('update public.bench_sibling set at = now() where id = $1', [id]) })
      if (measuring) sibling.push(performance.now() - started)
      await pause(20 + crypto.randomInt(60))
    }
  }
  const all = [...sessions.map(session), siblingLoad(), siblingLoad()]
  await pause(WARMUP * 1000)
  const refusedBefore = db.governor.refused
  measuring = true; proxy.reset()
  const cpu = process.cpuUsage(), startedAt = performance.now()
  let peakHeap = 0, peakRss = 0
  const sampler = setInterval(() => { const m = process.memoryUsage(); peakHeap = Math.max(peakHeap, m.heapUsed); peakRss = Math.max(peakRss, m.rss) }, 1000)
  await pause(SECONDS * 1000)
  measuring = false; running = false
  const elapsed = performance.now() - startedAt
  const busyRefused = db.governor.refused - refusedBefore
  const flights = proxy.flights()
  clearInterval(sampler)
  const used = process.cpuUsage(cpu)
  await Promise.all(all)
  return { seconds: SECONDS, requests, perSecond: round(requests / (elapsed / 1000)), platformFlights, flightsWithSibling: flights, busyRefused,
    operations: Object.fromEntries(Object.entries(times).map(([name, list]) => [name, summary(list)])), sibling: summary(sibling), errors,
    process: { cpuSeconds: round((used.user + used.system) / 1e6), peakHeapMiB: round(peakHeap / 2 ** 20), peakRssMiB: round(peakRss / 2 ** 20) } }
}

const result = MODE === 'load' ? await load() : await queries()
console.log(JSON.stringify(result, null, 1))
if (process.env.BENCH_OUT) fs.writeFileSync(process.env.BENCH_OUT, JSON.stringify(result, null, 1))
await sql.end({ timeout: 2 }); await direct.end({ timeout: 2 }); proxy.close()
