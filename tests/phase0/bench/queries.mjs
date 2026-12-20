// The queries of TECHNICAL_SCOPE.md section 20 on a table of 100,000 rows, with their values
// read from the request's JSON arguments (form C), measured warm in the database: 300 runs
// each, no network delay. Also: the same query with the value as a typed literal, to see
// whether a value the planner cannot see changes the plan (7.1 rule 3), and the two forms
// of a save (8.2 step 4).
import crypto from 'node:crypto'
import { adminClient, intelClient, DATABASE_URL } from '../lib/client.mjs'
import { sendSplit } from '../lib/request.mjs'
import * as S from '../lib/statements.mjs'

const admin = adminClient()
const sql = await intelClient(DATABASE_URL, { max: 2 })
const [big] = await admin`select * from platform.bench_tables where rows >= 100000 order by workspace_id, physical limit 1`
const table = { id: big.table_id, physical: big.physical }
const owners = big.owners
const workspace = { id: big.workspace_id }
const context = (more = {}) => ({ workspace: workspace.id, accessVersion: 1, schemaVersion: 1, user: 'u', principal: 'person', request: crypto.randomUUID(), ...more })
const quantile = (list, q) => { const s = [...list].sort((a, b) => a - b); return Math.round(s[Math.min(s.length - 1, Math.floor(q * s.length))] * 100) / 100 }
const ARGS = "a as materialized (select current_setting('platform.args')::jsonb as j)"
const arg = (key, type) => `(select (j #>> '{q,0,${key}}')::${type} from a)`
const COLUMNS = 'id, _version, c_name, c_status, c_amount, c_due, c_done, c_code'
const lookup = column => `(select o.${column} from ${owners} o where o.id = t.c_owner)`
const wrap = inner => `page as (${inner}) select json_build_object('rows', coalesce((select json_agg(page) from page), '[]'::json)) as r`

const cases = {
  'page of 25, filter and sort on indexed columns, with count': () => S.page(table, { status: 'active', offset: 50 }, ['q', 0]),
  'search, term of 3 characters': () => S.search(table, { term: crypto.randomBytes(2).toString('hex').slice(0, 3) }, ['q', 0]),
  'search, term of 5 characters': () => S.search(table, { term: crypto.randomBytes(3).toString('hex').slice(0, 5) }, ['q', 0]),
  'search, term with no match': () => S.search(table, { term: 'zzzz' }, ['q', 0]),
  'search through a matched set, 3 characters': () => S.searchMatched(table, { term: crypto.randomBytes(2).toString('hex').slice(0, 3) }, ['q', 0]),
  'search through a matched set, 5 characters': () => S.searchMatched(table, { term: crypto.randomBytes(3).toString('hex').slice(0, 5) }, ['q', 0]),
  'search through a matched set, no match': () => S.searchMatched(table, { term: 'zzzz' }, ['q', 0]),
  'search through a matched set, a term in every row': () => S.searchMatched(table, { term: 'item' }, ['q', 0]),
  'search, a term in every row': () => S.search(table, { term: 'item' }, ['q', 0]),
  'default page, newest first': () => S.recent(table, { limit: 25 }, ['q', 0]),
  'sort by a lookup column': () => ({ args: {}, text: `with ${ARGS}, ` + wrap(`select ${COLUMNS}, ${lookup('c_name')} as owner_name from ${table.physical} t where _archived_at is null order by ${lookup('c_name')}, id limit 25`) }),
  'filter by a lookup column': () => ({ args: { owner: 'done' }, text: `with ${ARGS}, ` + wrap(`select ${COLUMNS} from ${table.physical} t where _archived_at is null and ${lookup('c_status')} = ${arg('owner', 'text')} order by _updated_at desc, id limit 25`) }),
  'sort by an inlined computed column (amount x looked-up amount)': () => ({ args: {}, text: `with ${ARGS}, ` + wrap(`select ${COLUMNS} from ${table.physical} t where _archived_at is null order by (c_amount * ${lookup('c_amount')}) desc nulls last, id limit 25`) }),
  'filter by an inlined computed column': () => ({ args: { min: 9.9e9 }, text: `with ${ARGS}, ` + wrap(`select ${COLUMNS} from ${table.physical} t where _archived_at is null and (c_amount * ${lookup('c_amount')}) > ${arg('min', 'double precision')} order by _updated_at desc, id limit 25`) }),
  'count grouped by status (aggregate)': () => ({ args: {}, text: `select json_agg(x) as r from (select c_status, count(*), sum(c_amount) from ${table.physical} where _archived_at is null group by c_status) x` }),
}

const results = {}
for (const [name, build] of Object.entries(cases)) {
  const times = []
  for (let i = 0; i < 300; i++) {
    const part = build()
    const started = performance.now()
    await sendSplit(sql, S.request(context(), [part]))
    times.push(performance.now() - started)
  }
  results[name] = { p50: quantile(times, 0.5), p95: quantile(times, 0.95), max: quantile(times, 1) }
}

// saves: grouped against one expression per change
const rows = await admin.unsafe(`select id, _version from ${big.schema_name}.${table.physical} order by c_code desc limit 50`)
const versions = new Map(rows.map(r => [r.id, r._version]))
for (const [label, build] of [['grouped', S.saveGrouped], ['one expression per change', S.savePerChange]]) {
  for (const size of [1, 5, 50]) {
    const times = []
    for (let i = 0; i < 200; i++) {
      const updates = rows.slice(0, size).map(r => ({ id: r.id, expected: versions.get(r.id), c_status: 'active', c_amount: i, c_notes: 'bench ' + i }))
      const started = performance.now()
      await sendSplit(sql, S.request(context({ write: true }), [build(table, { updates, creates: [], n: size }, ['q', 0])]))
      times.push(performance.now() - started)
      rows.slice(0, size).forEach(r => versions.set(r.id, versions.get(r.id) + 1))
    }
    results[`save of ${size}, ${label}`] = { p50: quantile(times, 0.5), p95: quantile(times, 0.95), max: quantile(times, 1) }
  }
}
// the cost of the role switch: the same small read with and without it
for (const [label, text] of [['begin_request with the role switch', 'select platform.begin_request() as r'], ['the same without set role', null]]) {
  const times = []
  if (!text) await admin.unsafe(`create or replace function platform.begin_request_norole() returns bigint language sql as $$ select access_version from platform.workspaces where id = (current_setting('platform.args')::jsonb->>'workspace')::uuid $$`)
  for (let i = 0; i < 500; i++) {
    const connection = await sql.reserve()
    const started = performance.now()
    await Promise.all([connection.unsafe('begin'), connection.unsafe(`select set_config('platform.args', '${JSON.stringify(context())}', true)`), connection.unsafe(text || 'select platform.begin_request_norole() as r'), connection.unsafe('commit')])
    times.push(performance.now() - started)
    connection.release()
  }
  results[label] = { p50: quantile(times, 0.5), p95: quantile(times, 0.95), max: quantile(times, 1) }
}

// plans: a value read from JSON against the same value as a typed literal
const plans = {}
const explain = async text => (await admin.begin(async t => {
  await t.unsafe(`set local search_path = ${big.schema_name}`)
  await t.unsafe(`select set_config('platform.args', '{"q":[{"status":"active","offset":50,"term":"abc"}]}', true)`)
  return t.unsafe('explain (analyze, costs off, timing off, summary on) ' + text)
})).map(r => r['QUERY PLAN']).join('\n')
plans['page, value from JSON'] = await explain(S.page(table, {}, ['q', 0]).text)
plans['page, typed literal'] = await explain(S.page(table, {}, ['q', 0]).text.replaceAll("(select (j #>> '{q,0,status}')::text from a)", "'active'"))
plans['search, value from JSON'] = await explain(S.search(table, {}, ['q', 0]).text)
plans['search, typed literal'] = await explain(S.search(table, {}, ['q', 0]).text.replaceAll("(select (j #>> '{q,0,term}')::text from a)", "'abc'"))
console.log(JSON.stringify({ rows: big.rows, results }, null, 1))
for (const [name, plan] of Object.entries(plans)) console.log(`\n--- ${name}\n${plan}`)
await sql.end(); await admin.end()
