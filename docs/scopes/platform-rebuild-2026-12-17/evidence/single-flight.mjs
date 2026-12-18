// Evidence for TECHNICAL_SCOPE.md sections 7.1 and 9.5 (18 December 2026).
//
// Counts network flights (bursts from client to server) for several ways of
// sending "begin_request + one data statement" through postgres.js with
// Intel's setting prepare:false, and checks that a refused request changes
// nothing and that a per-workspace database role blocks another schema.
//
// Run: a throwaway PostgreSQL 16 that accepts a superuser without password,
//   npm install postgres@3.4.7
//   PGHOST=127.0.0.1 PGPORT=5432 PGUSER=postgres PGDATABASE=postgres node single-flight.mjs
// It creates and drops the schemas exp, exp_a, exp_b and the roles exp_ws_a, exp_ws_b.
import net from 'node:net'
import postgres from 'postgres'

const HOST = process.env.PGHOST || '127.0.0.1'
const PORT = Number(process.env.PGPORT || 5432)
const base = { user: process.env.PGUSER || 'postgres', database: process.env.PGDATABASE || 'postgres', onnotice: () => {} }
const DELAY = 10 // ms added in each direction, so elapsed time shows the flights too
let log = []

const proxy = net.createServer(client => {
  const server = net.connect(PORT, HOST)
  client.on('data', d => { log.push('c'); setTimeout(() => server.write(d), DELAY) })
  server.on('data', d => { log.push('s'); setTimeout(() => client.write(d), DELAY) })
  client.on('close', () => server.destroy()); server.on('close', () => client.destroy())
  client.on('error', () => {}); server.on('error', () => {})
})
await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve))

const flights = () => log.reduce((n, d, i) => n + (d === 'c' && (i === 0 || log[i - 1] === 's') ? 1 : 0), 0)
const pause = ms => new Promise(resolve => setTimeout(resolve, ms))

async function measure(name, sql, run) {
  await sql.unsafe('select 1') // the connection is open and idle
  await pause(60)
  log = []
  const started = performance.now()
  let outcome
  try { outcome = await run() } catch (error) { outcome = 'error ' + (error.code || error.message) }
  const ms = Math.round(performance.now() - started)
  await pause(60)
  console.log(`${name.padEnd(60)} flights=${flights()} ${String(ms).padStart(4)} ms  ${JSON.stringify(outcome)}`)
}

const admin = postgres({ host: HOST, port: PORT, max: 1, ...base })
await admin.unsafe(`
  drop schema if exists exp, exp_a, exp_b cascade;
  drop role if exists exp_ws_a, exp_ws_b;
  create schema exp;
  create table exp.t(id int primary key, v text);
  insert into exp.t select g, 'row ' || g from generate_series(1, 100) g;
  create table exp.ws(id int primary key, access_version bigint);
  insert into exp.ws values (1, 7);
  create function exp.begin_request(p_ws int, p_expected bigint) returns bigint language plpgsql as $$
  declare v bigint;
  begin
    if not pg_try_advisory_xact_lock_shared(p_ws) then raise exception 'busy' using errcode = 'PV004'; end if;
    perform set_config('statement_timeout', '15000', true);
    select access_version into v from exp.ws where id = p_ws;
    if v is distinct from p_expected then raise exception 'stale %', v using errcode = 'PV001'; end if;
    return v;
  end $$;
`)

// Intel's settings (Appendix D6): prepare:false. One connection, so the same socket is measured.
const intel = postgres({ host: '127.0.0.1', port: proxy.address().port, max: 1, prepare: false, idle_timeout: 20, ...base })
const changed = async () => (await admin`select count(*)::int n from exp.t where v = 'changed'`)[0].n
const sizes = result => result.map(part => (Array.isArray(part) ? part.length : part))

console.log('--- one statement')
await measure('with a bound parameter', intel, async () => (await intel.unsafe('select * from exp.t where id = $1', [1])).length)
await measure('without a parameter', intel, async () => (await intel.unsafe('select * from exp.t where id = 1')).length)

console.log('--- begin_request + one data statement')
await measure('sql.begin, bound parameters (the scope as first written)', intel, async () =>
  sizes(await intel.begin(t => [
    t.unsafe('select exp.begin_request($1, $2)', [1, 7]),
    t.unsafe('select * from exp.t where id = $1', [1])])))
await measure('sql.begin, no parameters', intel, async () =>
  sizes(await intel.begin(t => [
    t.unsafe('select exp.begin_request(1, 7)'),
    t.unsafe('select * from exp.t where id = 1')])))

async function reserved(statements) {
  const connection = await intel.reserve()
  try {
    const pending = [connection.unsafe('begin'),
      ...statements.map(([text, values]) => (values ? connection.unsafe(text, values) : connection.unsafe(text))),
      connection.unsafe('commit')]
    const settled = await Promise.allSettled(pending)
    return settled.map(s => (s.status === 'fulfilled' ? s.value.command : 'ERR ' + s.reason.code))
  } finally { connection.release() }
}
await measure('reserved connection, bound parameters', intel, () =>
  reserved([['select exp.begin_request($1, $2)', [1, 7]], ['select * from exp.t where id = $1', [1]]]))
await measure('reserved connection, no parameters', intel, () =>
  reserved([['select exp.begin_request(1, 7)'], ['select * from exp.t where id = 1']]))

// One simple-protocol message. Values travel in one dollar-quoted JSON literal.
function literal(value) {
  const json = JSON.stringify(value)
  let tag
  do { tag = '$q' + Math.random().toString(36).slice(2, 12) + '$' } while (json.includes(tag))
  return tag + json + tag
}
const arg = key => `(current_setting('platform.args')::jsonb->>'${key}')`
const body = expected => `
  select set_config('platform.args', ${literal({ ws: 1, expected, id: 1, v: 'changed' })}, true);
  select exp.begin_request(${arg('ws')}::int, ${arg('expected')}::bigint);
  update exp.t set v = ${arg('v')} where id = ${arg('id')}::int returning id, v;
  select current_setting('statement_timeout') as timeout_inside;`

await measure('one message, implicit transaction: a save', intel, async () => (await intel.unsafe(body(7))).map(part => part[0]))
console.log('   rows changed by the save:', await changed())
await admin`update exp.t set v = 'row 1' where id = 1`
await measure('one message, stale version (begin_request raises)', intel, async () => sizes(await intel.unsafe(body(6))))
console.log('   rows changed by the refused save:', await changed(), '(0 = the later statements did not run)')
await measure('next request on the same connection', intel, async () => (await intel.unsafe('select * from exp.t where id = 1')).length)
console.log('   statement_timeout after the request:', (await intel.unsafe('show statement_timeout'))[0].statement_timeout, '(0 = the local setting is gone)')

await measure('one message with explicit begin ... commit, stale version', intel, async () =>
  sizes(await intel.unsafe('begin;' + body(6) + 'commit;')))
console.log('   next statement on that connection:', await intel.unsafe('select 1').then(() => 'ok', error => 'fails with ' + error.code))
await intel.unsafe('rollback').catch(() => {})

await measure('reserved connection, no parameters, stale version', intel, () =>
  reserved([['select exp.begin_request(1, 6)'], ["update exp.t set v = 'changed' where id = 1"]]))
console.log('   rows changed by the refused pipeline:', await changed())

console.log('--- a database role per workspace, switched inside the request function')
await admin.unsafe(`
  create schema exp_a; create schema exp_b;
  create table exp_a.t(v text); insert into exp_a.t values ('row of a');
  create table exp_b.t(v text); insert into exp_b.t values ('row of b');
  create table exp.apps(workspace text not null, name text);
  insert into exp.apps values ('a', 'app of a'), ('b', 'app of b');
  alter table exp.apps enable row level security; alter table exp.apps force row level security;
  create policy ws on exp.apps using (workspace = current_setting('platform.ws', true));
  create role exp_ws_a nologin; create role exp_ws_b nologin;
  grant usage on schema exp_a to exp_ws_a; grant select on exp_a.t to exp_ws_a;
  grant usage on schema exp_b to exp_ws_b; grant select on exp_b.t to exp_ws_b;
  grant usage on schema exp to exp_ws_a, exp_ws_b; grant select on exp.apps to exp_ws_a, exp_ws_b;
  create function exp.enter(p_ws text) returns text language plpgsql as $$
  begin
    perform set_config('search_path', 'exp_' || p_ws, true);
    perform set_config('platform.ws', p_ws, true);
    perform set_config('role', 'exp_ws_' || p_ws, true);
    return current_user;
  end $$;
`)
await measure('workspace a reads its own table and control rows', intel, async () =>
  (await intel.unsafe(`select exp.enter('a') as role; select v from t; select name from exp.apps;`)).map(part => part[0]))
await measure('workspace a names the schema of workspace b', intel, async () =>
  sizes(await intel.unsafe(`select exp.enter('a'); select v from exp_b.t;`)))
console.log('   role after the request:', (await intel.unsafe('select current_user'))[0].current_user)

await admin.unsafe('drop schema exp, exp_a, exp_b cascade; drop role exp_ws_a, exp_ws_b;')
await intel.end(); await admin.end(); proxy.close()
