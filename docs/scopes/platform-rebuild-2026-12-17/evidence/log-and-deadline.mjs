// Evidence for TECHNICAL_SCOPE.md section 7.1 (18 December 2026, after the second review).
//
// Question 1: which ways of sending a request leave record values in the
// PostgreSQL server log, (a) when the request is refused, (b) when it is slow?
// Question 2: does statement_timeout bound a request of several statements?
//
// Each form sends the same request: arguments (with a marker string standing in
// for a confidential value), begin_request, one update. Afterwards the server
// log is searched for the marker.
//
// Run: a throwaway PostgreSQL 16 with default logging plus
//   log_min_duration_statement = 200   (a provider's slow-statement log)
// and its log written to a file:
//   npm install postgres@3.4.7
//   PGPORT=5432 PGLOG=/path/to/server.log node log-and-deadline.mjs
// It creates and drops the schema exp2 and the role exp2_app.
import fs from 'node:fs'
import net from 'node:net'
import postgres from 'postgres'

const HOST = process.env.PGHOST || '127.0.0.1'
const PORT = Number(process.env.PGPORT || 5432)
const LOG = process.env.PGLOG
const base = { user: process.env.PGUSER || 'postgres', database: process.env.PGDATABASE || 'postgres', onnotice: () => {} }
let wire = []

const proxy = net.createServer(client => {
  const server = net.connect(PORT, HOST)
  client.on('data', d => { wire.push('c'); setTimeout(() => server.write(d), 5) })
  server.on('data', d => { wire.push('s'); setTimeout(() => client.write(d), 5) })
  client.on('close', () => server.destroy()); server.on('close', () => client.destroy())
  client.on('error', () => {}); server.on('error', () => {})
})
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))
const flights = () => wire.reduce((n, d, i) => n + (d === 'c' && (i === 0 || wire[i - 1] === 's') ? 1 : 0), 0)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))
const inLog = marker => fs.readFileSync(LOG, 'utf8').includes(marker)

const admin = postgres({ host: HOST, port: PORT, max: 1, ...base })
await admin.unsafe(`
  drop schema if exists exp2 cascade; drop role if exists exp2_app;
  create schema exp2;
  create table exp2.t(id int primary key, v text, email text unique);
  insert into exp2.t select g, 'row ' || g, 'p' || g || '@example.org' from generate_series(1, 50) g;
  create table exp2.ws(id int primary key, access_version bigint); insert into exp2.ws values (1, 7);
  -- reads its arguments from the transaction setting, as section 7.1 specifies
  create function exp2.begin_request() returns bigint language plpgsql as $$
  declare a jsonb := current_setting('platform.args')::jsonb; v bigint;
  begin
    perform set_config('statement_timeout', '15000', true);
    select access_version into v from exp2.ws where id = (a->>'ws')::int;
    if v is distinct from (a->>'expected')::bigint then raise exception 'stale %', v using errcode = 'PV001'; end if;
    return v;
  end $$;
  -- the same request as one function with one jsonb parameter
  create function exp2.run(a jsonb) returns int language plpgsql as $$
  declare n int;
  begin
    perform set_config('platform.args', a::text, true);
    perform exp2.begin_request();
    if (a->>'slow')::boolean then perform pg_sleep(0.3); end if;
    execute 'update exp2.t set v = current_setting(''platform.args'')::jsonb->>''v'' where id = (current_setting(''platform.args'')::jsonb->>''id'')::int';
    get diagnostics n = row_count; return n;
  end $$;
  create role exp2_app login;
`)

const intel = postgres({ host: '127.0.0.1', port: proxy.address().port, max: 1, prepare: false, idle_timeout: 20, ...base })

function literal(value) {
  const json = JSON.stringify(value)
  let tag
  do { tag = '$q' + Math.random().toString(36).slice(2, 12) + '$' } while (json.includes(tag))
  return tag + json + tag
}
const arg = key => `(current_setting('platform.args')::jsonb->>'${key}')`
const setArgs = a => `select set_config('platform.args', ${literal(a)}, true)`
const work = a => `select exp2.begin_request(); ${a.slow ? 'select pg_sleep(0.3);' : ''} update exp2.t set v = ${arg('v')} where id = ${arg('id')}::int`

async function pipelined(statements) {
  const connection = await intel.reserve()
  try {
    const settled = await Promise.allSettled(statements.map(([text, values]) => (values ? connection.unsafe(text, values) : connection.unsafe(text))))
    const failed = settled.find(s => s.status === 'rejected')
    if (failed) throw failed.reason
  } finally { connection.release() }
}

const forms = {
  'A  one message, values as a literal in it (scope of 18 Dec)': a => intel.unsafe(`${setArgs(a)}; ${work(a)}`),
  'B  one function call, values as one bound parameter': a => intel.unsafe('select exp2.run($1::text::jsonb)', [JSON.stringify(a)]),
  'C  split: begin | values message | work message | commit': a => pipelined([['begin'], [setArgs(a)], [work(a)], ['commit']]),
  'D  conventional transaction with bound parameters': a => intel.begin(async t => {
    await t.unsafe('select set_config($1, $2, true)', ['platform.args', JSON.stringify(a)])
    await t.unsafe('select exp2.begin_request()')
    // the slow statement is the one that carries the values, as a slow filter or save would be
    await t.unsafe('update exp2.t set v = $1 where id = $2 and pg_sleep($3) is not null', [a.v, a.id, a.slow ? 0.3 : 0])
  }),
}

console.log('form'.padEnd(62), 'flights', 'value in log when refused', 'value in log when slow')
let n = 0
for (const [name, send] of Object.entries(forms)) {
  n++
  const ok = `MARK_OK_${n}`, refused = `MARK_REFUSED_${n}`, slow = `MARK_SLOW_${n}`
  await intel.unsafe('select 1'); await pause(40); wire = []
  await send({ ws: 1, expected: 7, id: 1, v: ok })
  await pause(40); const count = flights()
  const code = await send({ ws: 1, expected: 6, id: 1, v: refused }).then(() => 'not refused', e => e.code)
  await send({ ws: 1, expected: 7, id: 1, v: slow, slow: true })
  const next = await intel.unsafe('select 1').then(() => 'clean', e => 'broken ' + e.code)
  await pause(300)
  console.log(name.padEnd(62), String(count).padEnd(7), `${inLog(refused) ? 'YES' : 'no'} (${code})`.padEnd(25), inLog(slow) ? 'YES' : 'no', ` connection after: ${next}`)
}
console.log('rows holding a refused value:', (await admin`select count(*)::int n from exp2.t where v like 'MARK_REFUSED%'`)[0].n)

console.log('\n--- what no form avoids: the detail line of a constraint error')
await intel.unsafe(`${setArgs({ ws: 1, expected: 7 })}; select exp2.begin_request(); update exp2.t set email = 'MARK_UNIQUE@example.org' where id in (1, 2)`).catch(() => {})
await pause(200)
console.log('value in log after a unique violation:', inLog('MARK_UNIQUE') ? 'YES (in the DETAIL line: Key (email)=(...) already exists)' : 'no')

console.log('\n--- can an ordinary role switch statement logging off for itself?')
const app = postgres({ host: HOST, port: PORT, max: 1, user: 'exp2_app', database: base.database, onnotice: () => {} })
for (const text of ["set log_min_error_statement = 'panic'", 'set log_min_duration_statement = -1', 'set log_parameter_max_length = 0'])
  console.log(text.padEnd(42), await app.unsafe(text).then(() => 'allowed', e => `refused (${e.code})`))
await app.end()

console.log('\n--- statement_timeout and a request of several statements (timeout 1.5 s, four statements of 1 s)')
let started = performance.now()
await intel.unsafe(`select set_config('statement_timeout', '1500', true); select pg_sleep(1); select pg_sleep(1); select pg_sleep(1); select pg_sleep(1)`)
console.log('without a request deadline: completed after', Math.round(performance.now() - started), 'ms; no statement passed its timeout')

await admin.unsafe(`
  create function exp2.tick() returns void language plpgsql as $$
  declare left_ms int := (extract(epoch from current_setting('platform.deadline')::timestamptz - clock_timestamp()) * 1000)::int;
  begin
    if left_ms <= 0 then raise exception 'request deadline passed' using errcode = 'PV008'; end if;
    perform set_config('statement_timeout', left_ms::text, true);
  end $$;
`)
started = performance.now()
const outcome = await intel.unsafe(`
  select set_config('platform.deadline', (clock_timestamp() + interval '2500 milliseconds')::text, true);
  select exp2.tick(); select pg_sleep(1);
  select exp2.tick(); select pg_sleep(1);
  select exp2.tick(); select pg_sleep(1);
  select exp2.tick(); select pg_sleep(1)`).then(() => 'completed', e => `stopped with ${e.code}`)
console.log('with a deadline of 2.5 s for the whole request:', outcome, 'after', Math.round(performance.now() - started), 'ms')
console.log('connection after the stopped request:', await intel.unsafe('show statement_timeout').then(r => 'clean, statement_timeout = ' + r[0].statement_timeout, e => 'broken ' + e.code))

await admin.unsafe('drop schema exp2 cascade; drop role exp2_app;')
await intel.end(); await admin.end(); proxy.close()
