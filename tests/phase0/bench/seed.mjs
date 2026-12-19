// Seeds the workload of TECHNICAL_SCOPE.md section 20: 20 workspaces, each with 20 tables
// (three of 100,000 rows), 10 apps and 50 members. Rebuilds everything from nothing.
import { adminClient } from '../lib/client.mjs'
import { CONTROL_PLANE, createWorkspace, createTable, fillTable, dropEverything } from '../lib/schema.mjs'

const WORKSPACES = Number(process.env.WORKSPACES || 20)
const BIG_ROWS = Number(process.env.BIG_ROWS || 100_000)
const sql = adminClient(undefined, { max: 4 })
const started = performance.now()

await dropEverything(sql)
await sql.unsafe(CONTROL_PLANE)
await sql.unsafe(`
  create table platform.bench_tables(workspace_id uuid, table_id uuid, physical text, rows int, owners text, schema_name text);
  create schema if not exists sibling;
  create table if not exists sibling.items(id bigint generated always as identity primary key, workspace int, title text, body jsonb, updated_at timestamptz default now());
  truncate sibling.items;
  insert into sibling.items(workspace, title, body) select g % 50, 'item ' || g, jsonb_build_object('n', g) from generate_series(1, 20000) g;
  create index if not exists sibling_items_ws on sibling.items(workspace, updated_at desc);`)

async function seedWorkspace(n) {
  const workspace = await createWorkspace(sql, `Workspace ${n}`)
  const owners = await createTable(sql, workspace, { indexed: false })
  await fillTable(sql, workspace, owners, 500)
  const tables = [[owners, 500]]
  for (let i = 0; i < 3; i++) tables.push([await createTable(sql, workspace, { owners }), BIG_ROWS])
  for (let i = 0; i < 16; i++) tables.push([await createTable(sql, workspace, { indexed: false }), 200])
  for (const [table, rows] of tables.slice(1)) await fillTable(sql, workspace, table, rows)
  for (const [table, rows] of tables) {
    await sql`insert into platform.bench_tables values (${workspace.id}, ${table.id}, ${table.physical}, ${rows}, ${table.owners?.physical ?? null}, ${workspace.schema})`
  }
  await sql`insert into platform.apps select gen_random_uuid(), ${workspace.id}, 'App ' || g from generate_series(1, 10) g`
  await sql`insert into platform.workspace_members select ${workspace.id}, 'user-' || ${n} || '-' || g from generate_series(1, 50) g`
  // one person who belongs to every workspace, for the Home line of 50 workspaces
  await sql`insert into platform.workspace_members values (${workspace.id}, 'user-everywhere')`
  console.log(`workspace ${n} seeded, ${Math.round((performance.now() - started) / 1000)} s`)
}

const queue = Array.from({ length: WORKSPACES }, (_, n) => n + 1)
await Promise.all(Array.from({ length: 4 }, async () => { while (queue.length) await seedWorkspace(queue.shift()) }))
const [{ size }] = await sql`select pg_size_pretty(pg_database_size(current_database())) as size`
console.log('database size', size)
await sql.end()
