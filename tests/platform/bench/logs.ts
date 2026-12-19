// Logs against a workspace whose log holds about 50,000 rows, written through the real
// write path (saves of 50 records by two people, a third of them through an app) with a
// few hundred events of other kinds between them. Prints the 50th and 95th percentile of
// each read, end to end through the router, and the plan of the first page.
//
//   PLATFORM_TEST_DATABASE_URL=... node --import tsx tests/platform/bench/logs.ts
import crypto from 'node:crypto'
import { addMember, asWorkspace, closeHost, host, newAccount, newTable, person } from '../host.js'
import { call, caller, platformFor } from '../router-host.js'
import { save } from '../../../app/server/src/records/save.js'

const EVENTS = Number(process.env.EVENTS ?? 50_000)
const RUNS = Number(process.env.RUNS ?? 1000)

const { db } = await host()
const platform = platformFor(db)
const ownerAccount = await newAccount(db, 'owner'), memberAccount = await newAccount(db, 'member')
const owner = caller(ownerAccount), member = caller(memberAccount)
const [home] = ((await call(platform, owner, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces
const ws = home.id, w = { workspace: ws }
await addMember(db, { orgId: home.organizationId, workspaceId: ws }, memberAccount.userId)
const seat = { workspaceId: ws, owner: ownerAccount.userId }
const columns = [{ key: 'name', label: 'Name', kind: 'text' as const }, { key: 'amount', label: 'Amount', kind: 'number' as const }, { key: 'notes', label: 'Notes', kind: 'text' as const }]
const open = await newTable(db, seat, { key: 'studies', label: 'Studies', columns })
const closed = await newTable(db, seat, { key: 'salaries', label: 'Salaries', columns })
const appId = crypto.randomUUID()
await asWorkspace(db, ws, async tx => {
  await tx.unsafe("insert into platform.apps(id, workspace_id, name) values ($1, $2, 'Study tracker')", [appId, ws])
  await tx.unsafe("insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'studies', $3)", [ws, appId, open.id])
  await tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'none')", [ws, closed.id, memberAccount.userId])
})

const started = Date.now()
for (let n = 0; n * 50 < EVENTS; n++) {
  const who = n % 4 === 0 ? memberAccount.userId : ownerAccount.userId
  const throughApp = n % 3 === 0
  const table = n % 5 === 4 && who === ownerAccount.userId ? closed.id : throughApp ? { app: appId, role: 'studies' } : open.id
  await save(db, person(who, { requestId: crypto.randomUUID(), ...(typeof table === 'object' ? { appId } : {}) }), ws,
    Array.from({ length: 50 }, (_, i) => ({ kind: 'create_record' as const, table, values: { name: `Row ${n}-${i}`, amount: i, notes: 'synthetic' } })))
  if (n % 4 === 1) {
    await db.transaction(async tx => {
      const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id = $1', [ws])
      await tx.unsafe(`select set_config('platform.workspaces', $1, true), set_config('platform.workspace', $2, true), set_config('platform.user', $3, true),
        set_config('platform.principal', 'person', true), set_config('search_path', $4, true)`, [`{${ws}}`, ws, ownerAccount.userId, `${schema_name}, pg_temp`])
      await tx.unsafe("select platform.log('access.table', $1::jsonb, about_table => $2::uuid), platform.log('app.save', '{}'::jsonb, app => $3::uuid)",
        [JSON.stringify({ changes: { level: ['edit', 'view'] } }), closed.id, appId])
    })
  }
}
const [{ schema_name: schema }] = await db.run('select schema_name from platform.workspaces where id = $1', [ws])
await db.run(`analyze ${schema}._audit`)
const [{ n: rows, size }] = await db.run(`select count(*)::int as n, pg_size_pretty(pg_total_relation_size('${schema}._audit')) as size from ${schema}._audit`)
console.log(`log: ${rows} rows, ${size}, written in ${((Date.now() - started) / 1000).toFixed(1)} s`)

// The statements of the readers, to explain the first page afterwards.
const sent: { args: Record<string, unknown>; text: string }[] = []
const request = db.request.bind(db)
db.request = (args, statements) => { for (const text of statements) if (text.includes('from _audit e')) sent.push({ args, text }); return request(args, statements) }

const page = (more: Record<string, unknown> = {}) => ({ offset: 0, limit: 25, query: '', category: 'all', outcome: 'all', ...more })
const read = async (who: typeof owner, op: string, input: Record<string, unknown>) => {
  const answer = await call(platform, who, op, input, w)
  if (answer.status !== 200) throw new Error(`${op}: ${JSON.stringify(answer.body)}`)
  return answer.body as { rows: { id: string }[]; total: number; before: string; nextOffset: number | null }
}
const first = await read(owner, 'read_workspace_activity', page())
const deep = { ...first }
// a cursor far into the log: 40 pages on
let cursor = first
for (let n = 0; n < 40; n++) cursor = await read(owner, 'read_workspace_activity', page({ offset: cursor.nextOffset, before: cursor.before }))

const cases: [string, typeof owner, string, Record<string, unknown>][] = [
  ['first page, owner (25 rows, with the total)', owner, 'read_workspace_activity', page()],
  ['first page, member (one table hidden)', member, 'read_workspace_activity', page()],
  ['next page by cursor, owner', owner, 'read_workspace_activity', page({ offset: first.nextOffset, before: first.before })],
  ['page 42 by cursor, owner', owner, 'read_workspace_activity', page({ offset: cursor.nextOffset, before: cursor.before })],
  ['export page (200 rows) by cursor, owner', owner, 'read_workspace_activity', page({ limit: 200, offset: 0, before: deep.before })],
  ['category Access changes, owner', owner, 'read_workspace_activity', page({ category: 'access' })],
  ['one person, owner', owner, 'read_workspace_activity', page({ actorId: memberAccount.userId })],
  ['one app, owner', owner, 'read_workspace_activity', page({ appId })],
  ['one record, owner', owner, 'read_workspace_activity', page({ resourceId: 'RECORD' })],
  ['search by name of a person, owner', owner, 'read_workspace_activity', page({ query: 'member' })],
  ['details of one event', owner, 'read_activity_changes', { eventId: first.rows[10].id }],
  ['app log, first page', owner, 'read_app_log', { appId, offset: 0 }],
]
const record = ((await call(platform, owner, 'read_workspace_activity', page({ category: 'data', limit: 1 }), w)).body as { rows: { resource_id: string }[] }).rows[0].resource_id
console.log('\n| Read | p50 ms | p95 ms |\n|---|---|---|')
for (const [name, who, op, input] of cases) {
  if (input.resourceId === 'RECORD') input.resourceId = record
  for (let n = 0; n < 20; n++) await read(who, op, input)
  const times: number[] = []
  for (let n = 0; n < RUNS; n++) { const t = performance.now(); await read(who, op, input); times.push(performance.now() - t) }
  times.sort((a, b) => a - b)
  console.log(`| ${name} | ${times[Math.floor(RUNS * 0.5)].toFixed(1)} | ${times[Math.floor(RUNS * 0.95)].toFixed(1)} |`)
}

async function explain(label: string, who: typeof owner, input: Record<string, unknown>) {
  sent.length = 0
  await read(who, 'read_workspace_activity', input)
  const { args, text } = sent[0]
  const plan = await db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.args', $1, true)", [JSON.stringify(args)])
    await tx.unsafe('select platform.begin_request()')
    return tx.unsafe(`explain (analyze, buffers, costs off) ${text}`)
  })
  console.log(`\n${label}\n` + plan.map(r => Object.values(r)[0]).filter(line => /Index|Seq Scan|Limit|Sort|Aggregate|Execution|Bitmap|Filter:|Heap Fetches/.test(String(line))).join('\n'))
}
await explain('Plan, first page (owner):', owner, page())
await explain('Plan, next page by cursor (owner):', owner, page({ offset: first.nextOffset, before: first.before }))
await explain('Plan, first page (member):', member, page())
await explain('Plan, one record (owner):', owner, page({ resourceId: record }))
await closeHost()
