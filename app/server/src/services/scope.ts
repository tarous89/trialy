import { randomUUID, createHash } from 'node:crypto'
import { openContext, type Context as Open } from '../records/context.js'
import type { Context } from '../router/types.js'
import type { Transaction, Database } from '../db/database.js'
import { forbidden, invalid, notFound } from '../db/errors.js'

export type Json = Record<string, any>
export type Scope = Open & { tx: Transaction; manifest: Json; user: string; app: string | null; version: string | null }
export const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
export function string(value: unknown, max: number, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || value.includes('\0'))
    return invalid('Invalid ' + label)
  return value
}

// Reserved only for the short, multi-statement part of a service operation.
// begin_request revalidates the access snapshot and sets the workspace role.
export async function scoped<T>(c: Context, write: boolean, run: (s: Scope) => Promise<T>): Promise<T> {
  const { db, workspaceId: w, session } = c
  const open = await openContext(db, session, w, { access: true, catalog: true })
  const app = session.appId ?? null,
    version = session.nativeVersion ?? null,
    user = session.userId
  const role = app && open.access.apps.get(app)?.role
  if (app && (!role || !version)) return notFound()
  if (write && role === 'viewer') return forbidden()
  return db.transaction(async (tx) => {
    const args = {
      workspace: w,
      user,
      principal: session.principal,
      request: session.requestId ?? randomUUID(),
      app,
      nativeVersion: version,
      nativeOwner: role === 'owner',
      accessVersion: open.access.accessVersion,
      schemaVersion: open.catalog.schemaVersion,
      write,
    }
    await tx.unsafe("select set_config('platform.args',$1,true)", [JSON.stringify(args)])
    await tx.unsafe('select platform.begin_request()')
    let manifest: Json = {}
    if (app) {
      await tx.unsafe('select platform.check_native()')
      const [row] = await tx.unsafe('select manifest from platform.app_versions where app_id=$1 and id=$2', [
        app,
        version,
      ])
      if (!row) return notFound()
      manifest = row.manifest as Json
    }
    return run({ ...open, tx, manifest, user, app, version })
  })
}

export const audit = (s: Scope, event: string, detail: Json) =>
  s.tx.unsafe('select platform.log($1,$2::jsonb,$3)', [
    event,
    JSON.stringify({ ...detail, versionId: s.version }),
    s.app,
  ])

// Worker-only login role. No workspace IDs come from job payloads or HTTP.
export function workerTx<T>(db: Database, run: (tx: Transaction) => Promise<T>) {
  return db.transaction(async (tx) => {
    await tx.unsafe("set local statement_timeout='5s'")
    await tx.unsafe(`select set_config('platform.principal','system',true),
      set_config('platform.workspaces',coalesce(array_agg(id)::text,'{}'),true) from platform.workspaces`)
    return run(tx)
  })
}
