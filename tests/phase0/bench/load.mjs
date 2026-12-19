// The workload of TECHNICAL_SCOPE.md section 20 against one request form.
//
//   FORM=C|B|D  SECONDS=180  WARMUP=20  DELAY_MS=1  NODELAY=1  SIBLING=1  PLATFORM=1  node load.mjs
//
// 100 sessions (50 in one workspace, 50 over the other 19), 1 to 3 s between requests.
// Mix: 60% pages, 10% search, 10% saves, 10% app opens, 5% access re-checks, 5% Home.
// The pool is Intel's (5 connections); the Platform takes at most 3 at once and one
// workspace at most 2; a synthetic sibling load uses the same pool.
import crypto from 'node:crypto'
import fs from 'node:fs'
import { adminClient, intelClient, flightProxy, pause, DATABASE_URL } from '../lib/client.mjs'
import { FORMS, sendControl } from '../lib/request.mjs'
import * as S from '../lib/statements.mjs'
import { STATUSES } from '../lib/schema.mjs'

const env = (name, fallback) => process.env[name] ?? fallback
const FORM = env('FORM', 'C')
const SECONDS = Number(env('SECONDS', 180))
const WARMUP = Number(env('WARMUP', 20))
const DELAY_MS = Number(env('DELAY_MS', 1))
const NODELAY = env('NODELAY', '1') === '1'
const SIBLING = env('SIBLING', '1') === '1'
const PLATFORM = env('PLATFORM', '1') === '1'
const SESSIONS = Number(env('SESSIONS', 100))
const SAVE_FORM = env('SAVE_FORM', 'grouped')

const admin = adminClient()
const catalog = await admin`select * from platform.bench_tables order by workspace_id, rows desc, physical`
const workspaces = [...new Set(catalog.map(t => t.workspace_id))].map(id => {
  const tables = catalog.filter(t => t.workspace_id === id).map(t => ({ id: t.table_id, physical: t.physical, rows: t.rows, schema: t.schema_name }))
  return { id, big: tables.filter(t => t.rows >= 100_000), small: tables.filter(t => t.rows === 200), ids: new Map() }
})
// rows the saves will touch: 400 per big table, versions tracked here
for (const workspace of workspaces) for (const table of workspace.big) {
  const rows = await admin.unsafe(`select id, _version from ${table.schema}.${table.physical} order by c_code limit 400`)
  workspace.ids.set(table.id, rows.map(r => ({ id: r.id, version: r._version, busy: false })))
}

const proxy = await flightProxy(DATABASE_URL, { delayMs: DELAY_MS })
const sql = await intelClient(proxy.url, { max: 5, noDelay: NODELAY })
const send = FORMS[FORM]

// --- the governor of section 4: 3 connections for the Platform, 2 for one workspace
const governor = { total: 0, per: new Map(), waiting: [] }
async function governed(workspaceId, work) {
  const deadline = performance.now() + 2000
  while (governor.total >= 3 || (governor.per.get(workspaceId) || 0) >= 2) {
    if (performance.now() > deadline) throw Object.assign(new Error('busy'), { code: 'busy' })
    await new Promise(resolve => { governor.waiting.push(resolve); setTimeout(resolve, 50) })
  }
  governor.total++; governor.per.set(workspaceId, (governor.per.get(workspaceId) || 0) + 1)
  try { return await work() } finally {
    governor.total--; governor.per.set(workspaceId, governor.per.get(workspaceId) - 1)
    governor.waiting.splice(0).forEach(resolve => resolve())
  }
}

const pick = list => list[crypto.randomInt(list.length)]
const context = (workspace, more = {}) => ({ workspace: workspace.id, accessVersion: 1, schemaVersion: 1, user: 'user-1-1', principal: 'person', request: crypto.randomUUID(), ...more })
const hexTerm = () => crypto.randomBytes(2).toString('hex').slice(0, 3 + crypto.randomInt(2))

const operations = {
  page: workspace => {
    const table = crypto.randomInt(10) < 8 ? pick(workspace.big) : pick(workspace.small)
    return S.request(context(workspace), [S.page(table, { status: pick(STATUSES), offset: 25 * crypto.randomInt(4) }, ['q', 0])])
  },
  search: workspace => S.request(context(workspace), [S.search(pick(workspace.big), { term: hexTerm() }, ['q', 0])]),
  open: workspace => S.request(context(workspace), [
    S.recent(pick(workspace.big), { limit: 25 }, ['q', 0]),
    S.page(pick(workspace.big), { status: pick(STATUSES), offset: 0 }, ['q', 1]),
    S.recent(pick(workspace.small), { limit: 50 }, ['q', 2]),
    S.recent(pick(workspace.small), { limit: 50 }, ['q', 3]),
  ]),
  save: workspace => {
    const table = pick(workspace.big)
    const count = crypto.randomInt(20) === 0 ? 50 : 1 + crypto.randomInt(5)
    const free = workspace.ids.get(table.id).filter(r => !r.busy)
    const rows = []
    while (rows.length < count && free.length) rows.push(...free.splice(crypto.randomInt(free.length), 1))
    rows.forEach(r => { r.busy = true })
    const updates = rows.map(r => ({ id: r.id, expected: r.version, c_status: pick(STATUSES), c_amount: crypto.randomInt(100000), c_notes: 'note ' + crypto.randomUUID() }))
    const q = { updates, creates: [], n: updates.length }
    const build = SAVE_FORM === 'grouped' ? S.saveGrouped : S.savePerChange
    const request = S.request(context(workspace, { write: true }), [build(table, q, ['q', 0])])
    request.done = result => rows.forEach(r => { r.busy = false; if (result) r.version++ })
    return request
  },
}
const control = {
  recheck: workspace => ({
    args: { workspace: workspace.id },
    text: "select json_build_object('access', access_version, 'schema', schema_version, 'home', home_version) as r from platform.workspaces where id = (current_setting('platform.args')::jsonb ->> 'workspace')::uuid",
    bound: { text: "select json_build_object('access', access_version, 'schema', schema_version, 'home', home_version) as r from platform.workspaces where id = $1::uuid", values: [workspace.id] },
  }),
  home: (_, user) => ({
    args: { user },
    text: "select coalesce(json_agg(json_build_object('workspace', w.id, 'name', w.name, 'home', w.home_version, 'apps', (select json_agg(json_build_object('id', a.id, 'name', a.name)) from platform.apps a where a.workspace_id = w.id and a.archived_at is null))), '[]'::json) as r from platform.workspace_members m join platform.workspaces w on w.id = m.workspace_id where m.user_id = current_setting('platform.args')::jsonb ->> 'user'",
    bound: { text: "select coalesce(json_agg(json_build_object('workspace', w.id, 'name', w.name, 'home', w.home_version, 'apps', (select json_agg(json_build_object('id', a.id, 'name', a.name)) from platform.apps a where a.workspace_id = w.id and a.archived_at is null))), '[]'::json) as r from platform.workspace_members m join platform.workspaces w on w.id = m.workspace_id where m.user_id = $1", values: [user] },
  }),
}

function chooseKind() {
  const n = crypto.randomInt(100)
  if (n < 60) return 'page'
  if (n < 70) return 'search'
  if (n < 80) return 'save'
  if (n < 90) return 'open'
  if (n < 95) return 'recheck'
  return 'home'
}

const samples = {}
const errors = {}
let measuring = false, stop = false, requests = 0
const record = (kind, ms, held) => { if (measuring) { (samples[kind] ||= []).push(ms); (samples.held ||= []).push(held); requests++ } }
const fail = code => { if (measuring) errors[code] = (errors[code] || 0) + 1 }

async function session(workspace, n) {
  const user = n === 0 ? 'user-everywhere' : 'user-1-1'
  await pause(crypto.randomInt(3000))
  while (!stop) {
    const kind = chooseKind()
    const started = performance.now()
    const timing = {}
    let request
    try {
      if (control[kind]) {
        await governed(workspace.id, () => sendControl(sql, FORM, control[kind](workspace, user), timing))
        record(kind === 'home' && n === 0 ? 'home50' : kind, performance.now() - started, timing.held ?? 0)
      } else {
        request = operations[kind](workspace)
        const out = await governed(workspace.id, () => send(sql, request, timing))
        request.done?.(out)
        record(kind === 'save' && request.args.q[0].n === 50 ? 'save50' : kind, performance.now() - started, timing.held ?? 0)
      }
    } catch (error) {
      request?.done?.(null)
      fail(error.code || error.message)
    }
    await pause(1000 + crypto.randomInt(2000))
  }
}

// --- sibling apps: conventional small transactions on the same pool
const sibling = []
async function siblingSession() {
  await pause(crypto.randomInt(2000))
  while (!stop) {
    const started = performance.now()
    try {
      await sql.begin(async t => {
        const workspace = crypto.randomInt(50)
        await t.unsafe('select id, title, updated_at from sibling.items where workspace = $1 order by updated_at desc limit 20', [workspace])
        await t.unsafe('update sibling.items set updated_at = now() where id = $1', [1 + crypto.randomInt(20000)])
      })
      if (measuring) sibling.push(performance.now() - started)
    } catch (error) { fail('sibling ' + (error.code || error.message)) }
    await pause(500 + crypto.randomInt(1500))
  }
}

const cpuOfPostgres = () => {
  let ticks = 0
  for (const pid of fs.readdirSync('/proc').filter(x => /^\d+$/.test(x))) {
    try {
      const stat = fs.readFileSync(`/proc/${pid}/stat`, 'utf8')
      if (!stat.includes('(postgres)')) continue
      const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
      ticks += Number(fields[11]) + Number(fields[12])
    } catch {}
  }
  return ticks / 100
}
const quantile = (list, q) => { if (!list?.length) return null; const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 10) / 10 }

const busy = workspaces[0]
const running = []
if (PLATFORM) for (let n = 0; n < SESSIONS; n++) running.push(session(n < SESSIONS / 2 ? busy : workspaces[1 + (n % (workspaces.length - 1))], n))
if (SIBLING) for (let n = 0; n < 15; n++) running.push(siblingSession())

await pause(WARMUP * 1000)
measuring = true
proxy.reset()
const cpu0 = cpuOfPostgres(), own0 = process.cpuUsage(), t0 = performance.now()
let peakRss = 0, peakHeap = 0
const watch = setInterval(() => { const m = process.memoryUsage(); peakRss = Math.max(peakRss, m.rss); peakHeap = Math.max(peakHeap, m.heapUsed) }, 500)
await pause(SECONDS * 1000)
measuring = false
const seconds = (performance.now() - t0) / 1000
const flights = proxy.flights()
const cpu = cpuOfPostgres() - cpu0, own = process.cpuUsage(own0)
stop = true; clearInterval(watch)
await Promise.all(running)

const kinds = Object.keys(samples).filter(k => k !== 'held').sort()
const summary = {
  form: FORM, saveForm: SAVE_FORM, noDelay: NODELAY, delayMsEachWay: DELAY_MS, seconds: Math.round(seconds), platformLoad: PLATFORM, siblingLoad: SIBLING,
  requests, perSecond: Math.round(requests / seconds * 10) / 10,
  p50: Object.fromEntries(kinds.map(k => [k, quantile(samples[k], 0.5)])),
  p95: Object.fromEntries(kinds.map(k => [k, quantile(samples[k], 0.95)])),
  p99: Object.fromEntries(kinds.map(k => [k, quantile(samples[k], 0.99)])),
  count: Object.fromEntries(kinds.map(k => [k, samples[k].length])),
  connectionHeldMs: { p50: quantile(samples.held, 0.5), p95: quantile(samples.held, 0.95), total: Math.round((samples.held || []).reduce((a, b) => a + b, 0)) },
  sibling: { count: sibling.length, p50: quantile(sibling, 0.5), p95: quantile(sibling, 0.95), p99: quantile(sibling, 0.99) },
  wireFlightsAll: flights,
  databaseCpuSeconds: Math.round(cpu * 10) / 10,
  webProcess: { cpuSeconds: Math.round((own.user + own.system) / 1e5) / 10, peakRssMiB: Math.round(peakRss / 2 ** 20), peakHeapMiB: Math.round(peakHeap / 2 ** 20) },
  errors,
}
console.log(JSON.stringify(summary))
await sql.end(); await admin.end(); proxy.close()
