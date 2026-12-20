// The data set of TECHNICAL_SCOPE.md section 20, built through the real provisioning and
// schema code: 20 workspaces, each with 20 tables (three of 100,000 rows), 10 apps and 50
// members; one more workspace with 100 tables for the catalog line.
//
//   PLATFORM_TEST_DATABASE_URL=... WORKSPACES=20 ROWS=100000 node --import tsx tests/platform/bench/seed.ts
//
// The rows are filled by one statement per table with the audit triggers off (the fill is
// set-up, not a measured save); everything measured afterwards goes through the write path.
import fs from 'node:fs'
import { addMember, asWorkspace, closeHost, host, newTable, newWorkspace } from '../host.js'
import type { NewColumn } from '../../../app/server/src/catalog/ddl.js'

const WORKSPACES = Number(process.env.WORKSPACES ?? 20)
const ROWS = Number(process.env.ROWS ?? 100_000)
const OUT = process.env.BENCH_FILE ?? 'tests/platform/bench/.dataset.json'
export const STATUSES = ['planned', 'active', 'on_hold', 'done', 'cancelled']

const { db } = await host()
const dataset: { workspaces: unknown[]; wide?: unknown } = { workspaces: [] }

const columnsOf = (companies: string): NewColumn[] => [
  { key: 'code', label: 'Code', kind: 'text', uniqueKey: true },
  { key: 'name', label: 'Name', kind: 'text', required: true },
  { key: 'notes', label: 'Notes', kind: 'text' },
  { key: 'status', label: 'Status', kind: 'select', choices: STATUSES },
  { key: 'amount', label: 'Amount', kind: 'number' },
  { key: 'due', label: 'Due', kind: 'date' },
  { key: 'company', label: 'Company', kind: 'relationship', targetTableId: companies },
]

async function fill(w: { workspaceId: string }, tableId: string, rows: number, companies: string | null) {
  await asWorkspace(db, w.workspaceId, async tx => {
    const [t] = await tx.unsafe(`select w.schema_name, t.physical_name, (select jsonb_object_agg(c.key, c.physical_name) from platform.columns c where c.table_id = t.id) as columns,
      (select physical_name from platform.tables where id = $2) as target
      from platform.tables t join platform.workspaces w on w.id = t.workspace_id where t.id = $1`, [tableId, companies])
    const c = t.columns as Record<string, string>
    const table = `${t.schema_name}.${t.physical_name}`
    await tx.unsafe(`alter table ${table} disable trigger user`)
    if (c.code) {
      await tx.unsafe(`insert into ${table}(_created_by, _updated_by, _updated_at, ${c.code}, ${c.name}, ${c.notes}, ${c.status}, ${c.amount}, ${c.due}, ${c.company})
        select 'seed', 'seed', now() - (n || ' seconds')::interval, 'R-' || lpad(n::text, 7, '0'), 'Record ' || md5(n::text), md5((n * 7)::text) || ' ' || md5((n * 13)::text),
          ($1::text[])[1 + n % 5], (n * 37 % 100000) / 10.0, date '2026-01-01' + (n % 730),
          ${t.target ? `(select id from ${t.schema_name}.${t.target} offset n % 200 limit 1)` : 'null'}
        from generate_series(1, ${rows}) n`, [`{${STATUSES.join(',')}}`])
    } else {
      await tx.unsafe(`insert into ${table}(_created_by, _updated_by, ${c.name}, ${c.country}) select 'seed', 'seed', 'Company ' || md5(n::text), ($1::text[])[1 + n % 3] from generate_series(1, ${rows}) n`, ['{DE,FR,PL}'])
    }
    await tx.unsafe(`alter table ${table} enable trigger user`)
    await tx.unsafe('update platform.tables set row_count = $2 where id = $1', [tableId, rows])
    await tx.unsafe(`analyze ${table}`)
  })
}

for (let n = 0; n < WORKSPACES; n++) {
  const started = Date.now()
  const w = await newWorkspace(db, `Bench ${n}`)
  const companies = await newTable(db, w, { key: 'companies', label: 'Companies', columns: [
    { key: 'name', label: 'Name', kind: 'text', required: true }, { key: 'country', label: 'Country', kind: 'select', choices: ['DE', 'FR', 'PL'] }] })
  await fill(w, companies.id, 200, null)
  const big: { id: string; lookup: string }[] = [], small: string[] = []
  for (let t = 0; t < 19; t++) {
    const columns = columnsOf(companies.id)
    const table = await newTable(db, w, { key: `records_${t}`, label: `Records ${t}`, columns })
    if (t < 3) { await fill(w, table.id, ROWS, companies.id); big.push({ id: table.id, lookup: 'company' }) }
    else { await fill(w, table.id, 200, companies.id); small.push(table.id) }
  }
  const members: string[] = []
  for (let m = 0; m < 49; m++) members.push(await addMember(db, w))
  await asWorkspace(db, w.workspaceId, async tx => {
    for (let a = 0; a < 10; a++) {
      const [app] = await tx.unsafe("insert into platform.apps(workspace_id, name, kind) values ($1, $2, 'code') returning id", [w.workspaceId, `App ${a}`])
      await tx.unsafe("insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'main', $3), ($1, $2, 'companies', $4)", [w.workspaceId, app.id, a < 3 ? big[a].id : small[a], companies.id])
    }
  })
  dataset.workspaces.push({ ...w, companies: companies.id, big: big.map(b => b.id), small, members })
  console.log(`workspace ${n + 1}/${WORKSPACES} in ${Math.round((Date.now() - started) / 1000)} s`)
}

const wide = await newWorkspace(db, 'Bench, 100 tables')
for (let t = 0; t < 100; t++) await newTable(db, wide, { key: `wide_${t}`, label: `Wide ${t}`, columns: columnsOf((dataset.workspaces[0] as { companies: string }).companies).filter(c => c.kind !== 'relationship')
  .concat(Array.from({ length: 13 }, (_, k) => ({ key: `extra_${k}`, label: `Extra ${k}`, kind: 'text' as const }))) })
dataset.wide = wide
fs.writeFileSync(OUT, JSON.stringify(dataset))
await closeHost()
console.log('written', OUT)
