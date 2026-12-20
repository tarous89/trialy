// A schema change is one transaction as the login role under the workspace's exclusive
// advisory lock (7.2). The lock is tried, never waited for, and retried from outside the
// transaction, so a change never queues in front of readers.
import type { Database, Transaction } from '../db/database.js'
import { fail } from '../db/errors.js'
import type { Actor } from '../workspace/provision.js'

export type SchemaChange = { tx: Transaction; workspaceId: string; schema: string; role: string; schemaVersion: number; actor: Actor }

const BUSY = Symbol('workspace lock not granted')
const pause = (ms: number) => new Promise(resolve => setTimeout(resolve, ms))

// Retry only a failed workspace lock acquisition. An approval reserves its
// connection until rollback, so the retry must wrap the entire approval and
// recheck the preview, digest, permissions and any existing receipt each time.
export async function retrySchemaLock<T>(attempt: () => Promise<T>, waitMs = 5000): Promise<T> {
  const until = Date.now() + waitMs
  for (;;) {
    try {
      return await attempt()
    } catch (error) {
      if (error !== BUSY) throw error
      if (Date.now() >= until) fail(503, 'busy', 'The workspace is busy. Try again in a moment.', { retryable: true })
      await pause(50 + Math.random() * 150)
    }
  }
}

export async function schemaChange<T>(db: Database, workspaceId: string, actor: Actor, run: (change: SchemaChange) => Promise<T>, waitMs = 5000): Promise<T> {
  const attempt = () => db.transaction(async tx => {
    const [{ locked }] = await tx.unsafe('select pg_try_advisory_xact_lock(hashtextextended($1, 0)) as locked', [workspaceId])
    if (!locked) throw BUSY
    await tx.unsafe(`select set_config('lock_timeout', '3000', true), set_config('platform.workspaces', $1, true), set_config('platform.workspace', $2, true),
      set_config('platform.user', $3, true), set_config('platform.principal', $4, true), set_config('platform.request', $5, true)`,
      [`{${workspaceId}}`, workspaceId, actor.userId, actor.principal, actor.requestId ?? ''])
    const [w] = await tx.unsafe('select schema_name, db_role, schema_version from platform.workspaces where id = $1', [workspaceId])
    if (!w) fail(404, 'not_found', 'Workspace not found')
    const result = await run({ tx, workspaceId, schema: String(w.schema_name), role: String(w.db_role), schemaVersion: Number(w.schema_version), actor })
    await tx.unsafe('update platform.workspaces set schema_version = schema_version + 1 where id = $1', [workspaceId])
    return result
  })
  return db.inApproval ? attempt() : retrySchemaLock(attempt, waitMs)
}
