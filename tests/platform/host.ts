// The test host: a database client configured like Intel's shared client (postgres.js,
// prepare: false, five connections, TCP no-delay), connected as an ordinary login role
// (TECHNICAL_SCOPE.md 9.5: a superuser skips privileges and row policies, so a suite run as
// one proves nothing).
import crypto from 'node:crypto'
import net from 'node:net'
import postgres from 'postgres'
import { Database, type Sql } from '../../app/server/src/db/database.js'
import { applySchema, createOrganization, createWorkspace } from '../../app/server/src/workspace/provision.js'
import { schemaChange } from '../../app/server/src/catalog/change.js'
import { createTable, type NewTable } from '../../app/server/src/catalog/ddl.js'
import type { Session } from '../../app/server/src/access/snapshot.js'

export const DATABASE_URL = process.env.PLATFORM_TEST_DATABASE_URL || 'postgres://platform_app:phase0@127.0.0.1:15432/platform_dev'

const noDelaySocket = ({ host, port }: { host: string[]; port: number[] }) => new Promise<net.Socket>((resolve, reject) => {
  const socket = net.connect({ host: host[0], port: port[0], noDelay: true })
  socket.once('connect', () => resolve(socket))
  socket.once('error', reject)
})

export function connect(url = DATABASE_URL, max = 5) {
  const sql = postgres(url, { max, idle_timeout: 20, connect_timeout: 10, prepare: false, onnotice: () => {} })
  ;(sql.options as { socket?: unknown }).socket = noDelaySocket
  // Intel's client hands dates over as text and takes JSON as text (db/index.ts).
  const options = sql.options as unknown as { parsers: Record<number, (x: string) => unknown>; serializers: Record<number, (x: unknown) => unknown> }
  for (const type of [1082, 1083, 1114, 1184, 1182, 1185, 1115, 1231]) {
    options.parsers[type] = x => x
    options.serializers[type] = x => (x instanceof Date ? x.toISOString() : x)
  }
  for (const type of [114, 3802]) options.serializers[type] = x => (typeof x === 'string' ? x : JSON.stringify(x))
  return sql
}

// The part of Intel's shared account table the Platform reads (Appendix D3).
const USERS = `create table if not exists public.users(id text primary key, email text not null unique, first_name text not null default '',
  last_name text not null default '', organization text, password_hash text, email_verified boolean not null default false, created_at timestamptz not null default now())`

let shared: { sql: ReturnType<typeof connect>; db: Database } | undefined
let applied: Promise<void> | undefined

export async function host() {
  shared ??= (() => { const sql = connect(); return { sql, db: new Database(sql as unknown as Sql) } })()
  applied ??= shared.db.transaction(async tx => {
    await tx.unsafe("select pg_advisory_xact_lock(hashtext('platform.test.users'))")
    await tx.unsafe(USERS)
  }).then(() => applySchema(shared!.db))
  await applied
  return shared
}

// Let the pool drain before teardown. Forcing a close after two seconds can
// destroy a pending connection while parallel suites are still opening sockets.
export async function closeHost() { await shared?.sql.end({ timeout: 15 }); shared = undefined; applied = undefined }

export const person = (userId: string, extra: Partial<Session> = {}): Session => ({ userId, principal: 'person', ...extra })
export const newUser = (name = 'user') => `${name}_${crypto.randomBytes(5).toString('hex')}`

// An account in Intel's shared table.
export async function newAccount(db: Database, name = 'person'): Promise<{ userId: string; email: string; firstName: string; lastName: string }> {
  const userId = newUser(name)
  const email = `${userId}@example.invalid`
  const firstName = name[0].toUpperCase() + name.slice(1)
  await db.run('insert into public.users(id, email, first_name, last_name) values ($1, $2, $3, $4)', [userId, email, firstName, 'Test'])
  return { userId, email, firstName, lastName: 'Test' }
}

// An organization with its owner and one workspace.
export async function newWorkspace(db: Database, name = 'Test workspace') {
  const owner = newUser('owner')
  const orgId = await createOrganization(db, { name: 'Org ' + owner, ownerUserId: owner })
  const workspaceId = await createWorkspace(db, { orgId, name }, { userId: owner, principal: 'person' })
  return { orgId, workspaceId, owner }
}

export async function addMember(db: Database, w: { orgId: string; workspaceId: string }, userId = newUser('member')) {
  await db.transaction(async tx => {
    await tx.unsafe("insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'member') on conflict do nothing", [w.orgId, userId])
    await tx.unsafe("select set_config('platform.workspaces', $1, true)", [`{${w.workspaceId}}`])
    await tx.unsafe('insert into platform.workspace_members(workspace_id, user_id) values ($1, $2)', [w.workspaceId, userId])
  })
  return userId
}

export async function newTable(db: Database, w: { workspaceId: string; owner: string }, table: NewTable) {
  return schemaChange(db, w.workspaceId, { userId: w.owner, principal: 'person' }, change => createTable(change, table))
}

// A statement as the login role with the workspace's row policies open (set-up only).
export async function asWorkspace<T>(db: Database, workspaceId: string, run: (tx: { unsafe: (text: string, values?: unknown[]) => Promise<Record<string, unknown>[]> }) => Promise<T>): Promise<T> {
  return db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.workspaces', $1, true), set_config('platform.principal', 'system', true)", [`{${workspaceId}}`])
    return run(tx)
  })
}
