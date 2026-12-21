// Render-only release checks for the Platform. Never change the shared login, server
// settings or a pooled session. Cache only the result and coalesce concurrent probes.
import { PlatformError } from './errors.js'
import type { Database } from './database.js'

type Environment = { RENDER_SERVICE_ID?: string; RENDER?: string; PLATFORM_DATABASE_HIGH_WATER_BYTES?: string; PLATFORM_DATABASE_LOG_POLICY?: string }
const statement = `select
  current_setting('server_version_num')::integer >= 160000 and not rolsuper and not rolbypassrls
    and current_setting('row_security') = 'on' and rolcreaterole
    and has_database_privilege(current_database(),'CREATE') as isolation_ok,
  current_setting('log_statement') = 'none'
    and current_setting('log_min_duration_statement') = '-1'
    and current_setting('log_min_duration_sample') = '-1'
    and current_setting('log_transaction_sample_rate')::numeric = 0
    and current_setting('log_parameter_max_length') = '0'
    and current_setting('log_parameter_max_length_on_error') = '0'
    and current_setting('log_error_verbosity') = 'terse'
    and current_setting('log_min_error_statement') in ('fatal','panic') as logging_ok,
  current_setting('log_statement') = 'none'
    and (select setting::int <> 0 from pg_settings where name='log_min_duration_statement')
    and current_setting('log_parameter_max_length_on_error') = '0' as managed_logging_ok,
  exists(select from pg_opclass op join pg_am am on am.oid = op.opcmethod
    join pg_depend dep on dep.classid = 'pg_opclass'::regclass and dep.objid = op.oid
      and dep.refclassid = 'pg_extension'::regclass and dep.deptype = 'e'
    join pg_extension ext on ext.oid = dep.refobjid
    where ext.extname = 'pg_trgm' and op.opcname = 'gin_trgm_ops' and am.amname = 'gin'
      and pg_opclass_is_visible(op.oid)) as search_ok,
  pg_database_size(current_database())::text as bytes
  from pg_roles where rolname=current_user`

const unavailable = () => new PlatformError(503, 'unavailable', 'Platform is temporarily unavailable.')
const positive = (s: unknown): s is string => typeof s === 'string' && /^[1-9][0-9]{0,18}$/.test(s)

// An optional provider-managed login may have stricter log settings. It must
// reach the same control database as Intel. Never fall back on a bad override.
export function platformLogin(env: { DATABASE_URL?: string; PLATFORM_DATABASE_URL?: string } = process.env) {
  const dedicated = env.PLATFORM_DATABASE_URL
  if (dedicated === undefined) return undefined
  try {
    const main = new URL(env.DATABASE_URL ?? '')
    const other = new URL(dedicated)
    if (![main,other].every(u => ['postgres:', 'postgresql:'].includes(u.protocol)
      && u.hostname && u.pathname.length > 1 && u.username && !u.hash
      && [...u.searchParams.keys()].every(k => k === 'sslmode') && u.searchParams.getAll('sslmode').length <= 1)
      || main.hostname !== other.hostname || (main.port || '5432') !== (other.port || '5432')
      || main.pathname !== other.pathname || main.searchParams.get('sslmode') !== other.searchParams.get('sslmode')
      || decodeURIComponent(main.username) === decodeURIComponent(other.username) || !other.password) throw unavailable()
    return dedicated
  } catch { throw unavailable() }
}

// The operator sets an absolute database-size ceiling below the provisioned disk,
// allowing space for WAL, other databases and growth between samples. pg_database_size
// is not free disk space. Provider capacity alerts and per-organization quotas still apply.
export function databaseGuard(db: Pick<Database,'transaction'>, env: Environment = process.env, clock = Date.now) {
  return activationCheck(async sql => db.transaction(async tx => {
    await tx.unsafe("set transaction read only; set local statement_timeout = '2s'; set local lock_timeout = '250ms'")
    return tx.unsafe(sql)
  }),env,clock)
}

export function activationCheck(run: (sql:string) => Promise<Record<string,unknown>[]>, env: Environment, clock = Date.now) {
  let until = 0
  let allowed = false
  let checking: Promise<void> | undefined
  return async () => {
    if (!env.RENDER_SERVICE_ID && env.RENDER !== 'true') return
    const cap = env.PLATFORM_DATABASE_HIGH_WATER_BYTES
    const managed = env.PLATFORM_DATABASE_LOG_POLICY === 'render-managed'
    if (!positive(cap) || (managed && BigInt(cap) > 2147483648n)) throw unavailable()
    if (clock() >= until) {
      checking ??= (async () => {
        allowed = false
        try {
          const [row] = await run(statement)
          // Opt-in testing on managed Postgres. Slow statement logs can still contain
          // values. No role, session or cluster-wide logging setting is changed.
          const logging = row?.logging_ok === true || (managed && row?.managed_logging_ok === true)
          allowed = row?.isolation_ok === true && logging && row.search_ok === true
            && positive(row.bytes) && BigInt(row.bytes) < BigInt(cap)
        } catch { /* Do not forward database messages, query parameters or notices. */ }
        until = clock() + (allowed ? (managed ? 2_000 : 30_000) : 5_000)
      })().finally(() => { checking = undefined })
      await checking
    }
    if (!allowed) throw unavailable()
  }
}
