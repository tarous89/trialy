// The exchange rules use a transaction-scoped query interface. A port never
// acquires its own connection or bypasses the workspace catalog and write path.
import { createHash, randomUUID } from 'node:crypto'
import { z } from 'zod'
import type { Transaction } from '../db/database.js'
import { fail as raise, forbidden, notFound, invalid } from '../db/errors.js'
import type { Context } from '../router/types.js'
import { scoped, type Scope, type Json } from '../services/scope.js'
import { resolveTable, type TableRef } from '../access/rights.js'
import { queryRecords } from '../records/query.js'
import { save } from '../records/save.js'
import { checkValue } from './validation.js'
export function fail(...args: Parameters<typeof raise>): never {
  return raise(...args)
}
export { fail as failWith }
export const id = z.string().uuid()
export const PLATFORM_ORIGIN = 'https://platform.trialagents.com'
export const appPublicUrl = () => PLATFORM_ORIGIN
export const checksum = (b: Buffer | string) => createHash('sha256').update(b).digest('hex')
export type Actor = {
  userId: string
  origin: 'human' | 'ai' | 'worker' | 'external'
  accessToolId?: string
  actionConfirmed?: boolean
}
export type WriteAuthorization = Json
export const requireHuman = (a: Actor) => {
  if (a.origin !== 'human') forbidden('A person must review this action')
}
export const requireCurrentAction = (a: Actor) => {
  if (a.origin !== 'human' && !a.actionConfirmed) forbidden()
}
export type Connection = {
  query: (q: string, v?: any[]) => Promise<{ rows: any[]; rowCount: number }>
  raw: Transaction
  scope?: Scope
  workspace: string
  app?: string | null
  user: string
  verification?: string
}
export type Database = Connection & { transaction: <T>(fn: (tx: Connection) => Promise<T>) => Promise<T> }
export function bridge(
  raw: Transaction,
  workspace: string,
  user: string,
  scope?: Scope,
  app?: string | null,
): Database {
  const db: Database = {
    raw,
    workspace,
    user,
    scope,
    app,
    async query(q, v = []) {
      const rows = await raw.unsafe(
        q,
        v.map((x) =>
          x === undefined ? null : x instanceof Date ? x.toISOString() : Array.isArray(x) ? '{' + x.join(',') + '}' : x,
        ),
      )
      return { rows, rowCount: rows.length }
    },
    transaction: (fn) => fn(db),
  }
  return db
}
export function member<T>(c: Context, write: boolean, run: (db: Database, a: Actor, w: string) => Promise<T>) {
  return scoped(c, write, async (s) => {
    if (!s.access.orgRole || s.access.assistant?.data === 'blocked' || (write && s.access.assistant?.data === 'view'))
      forbidden()
    if (s.app && s.manifest.exchange !== true) forbidden('Exchange access is not declared')
    const result = await run(
      bridge(s.tx, s.workspaceId, s.user, s, s.app),
      { userId: s.user, origin: s.access.assistant ? 'ai' : 'human', accessToolId: s.app ?? undefined },
      s.workspaceId,
    )
    if (c.db.inApproval) await s.tx.unsafe('set local role none')
    return result
  })
}
export async function access(tx: Connection, a: Actor, w: string, write = false) {
  const s = tx.scope
  if (!s || w !== s.workspaceId || a.userId !== s.user || !s.access.orgRole || (write && s.access.archived))
    return forbidden()
  const [p] = await tx.raw.unsafe('select * from platform.exchange_workspace($1)', [w])
  return {
    ...p,
    id: w,
    role: s.access.orgRole,
    workspace_role: [...s.access.tables.values()].includes('edit') ? 'editor' : 'viewer',
  }
}
export async function toolPolicy(tx: Connection, a: Actor, p: any, appId: string) {
  const role = tx.scope?.access.apps.get(appId)?.role
  if (!role || (tx.app && tx.app !== appId)) return notFound()
  return { grant: { write: role !== 'viewer' } }
}
export const derived = (f: any) => !!f.derivation || !!f.formula || !!f.lookup
export const visibleFields = (fields: any[], policy: unknown, a: Actor) => fields
export const projectData = (data: Json, fields: any[]) =>
  Object.fromEntries(fields.filter((f) => Object.hasOwn(data, f.key)).map((f) => [f.key, data[f.key]]))
function reference(tx: Connection, typeId: string): TableRef {
  if (!tx.app) return typeId
  const b = [...tx.scope!.catalog.apps.get(tx.app)!.bindings.values()].find((b) => b.tableId === typeId)
  if (!b) return notFound('Table is not bound to this app')
  return { app: tx.app, role: b.role }
}
export async function typeAccess(tx: Connection, a: Actor, w: string, typeId: string, write = false) {
  if (!tx.scope) {
    const [g] = await tx.raw.unsafe(
      'select g.form_snapshot from platform.exchange_groups g join platform.tables t on t.id=g.type_id and t.version=g.type_version and t.archived_at is null where g.id=platform.recipient_group() and g.type_id=$1',
      [typeId],
    )
    if (!g?.form_snapshot || write) return notFound()
    return { type: g.form_snapshot as Json, policy: {} }
  }
  const view = resolveTable(tx.scope.catalog, tx.scope.access, reference(tx, typeId))
  if (write && !view.canWrite) forbidden()
  const fields = view.fields.map(({ key, column: f }) => ({
    ...f.settings,
    key,
    kind: f.kind,
    name: f.label,
    label: f.label,
    options: f.choices,
    required: f.required,
    multiple: f.multiple,
    derivation: f.derivation,
  }))
  return { type: { id: typeId, name: view.table.label, version: view.table.version, fields } as Json, policy: {} }
}
export function validateData(fields: any[], data: Json, required = true) {
  for (const key of Object.keys(data)) if (!fields.some((f) => f.key === key)) invalid('Unexpected field ' + key)
  for (const f of fields) {
    const value = data[f.key]
    if (value == null || value === '') {
      if (required && f.required) invalid('Required field ' + f.key)
      continue
    }
    if (f.multiple) {
      if (
        !Array.isArray(value) ||
        value.length > 100 ||
        (f.required && required && !value.length) ||
        value.some((item) => checkValue({ ...f, multiple: false }, item).length)
      )
        invalid('Invalid list for ' + f.key)
    } else if (checkValue(f, value).length) invalid('Invalid value for ' + f.key)
  }
}
export async function findRecord(tx: Connection, rowId: string, typeId?: string) {
  const s = tx.scope!
  const ids = typeId
    ? [typeId]
    : tx.app
      ? [...s.catalog.apps.get(tx.app)!.bindings.values()].map((b) => b.tableId)
      : [...s.access.tables.keys()]
  for (const table of ids) {
    if (s.db.inApproval) await tx.raw.unsafe('set local role none')
    const { rows } = await queryRecords(s.db, s.session, s.workspaceId, {
      table: reference(tx, table),
      ids: [rowId],
      limit: 1,
    })
    if (s.db.inApproval) await restore(tx)
    if (rows.length) return { ...rows[0], type_id: table }
  }
}
export async function writeRecord(
  tx: Connection,
  typeId: string,
  values: Json,
  rowId?: string,
  expectedVersion?: number,
) {
  const s = tx.scope!
  const table = reference(tx, typeId)
  if (s.db.inApproval) await tx.raw.unsafe('set local role none')
  const result = await save(s.db, s.session, s.workspaceId, [
    rowId
      ? { kind: 'update_record', table, id: rowId, expectedVersion: expectedVersion!, values }
      : { kind: 'create_record', table, values },
  ])
  await restore(tx)
  return { objects: result.rows }
}
export async function restore(tx: Connection) {
  const s = tx.scope!
  await tx.raw.unsafe("select set_config('platform.args',$1,true)", [
    JSON.stringify({
      workspace: s.workspaceId,
      user: s.user,
      principal: s.session.principal,
      request: s.session.requestId ?? randomUUID(),
      app: s.app,
      nativeVersion: s.version,
      write: true,
    }),
  ])
  await tx.raw.unsafe('select platform.begin_request()')
}
export async function eventAudit(tx: Connection, action: string, detail: Json) {
  await tx.raw.unsafe('select platform.log($1,$2::jsonb,$3)', [action, JSON.stringify(detail), tx.app ?? null])
}
export const audit = (
  tx: Connection,
  a: Actor,
  p: any,
  action: string,
  objectId: string | null,
  before: unknown,
  after: unknown,
  reason?: string,
) => eventAudit(tx, action, { objectId, before, after, reason })
export async function visibleVersions(tx: Connection, ids: string[]) {
  const allowed = '{' + [...tx.scope!.access.tables.keys()].join(',') + '}'
  return (
    await tx.query(
      `select v.id,v.document_id,b.filename,b.mime,b.size as byte_size from platform.document_versions v
 join platform.blobs b on b.id=v.blob_id where v.id=any($1::uuid[]) and platform.document_visible(v.id,$2::uuid[],false)`,
      [ids, allowed],
    )
  ).rows
}
export async function originalFile(tx: Connection, id: string) {
  const [b] = await tx.raw.unsafe(
    'select b.* from platform.blobs b join platform.document_versions v on b.id=v.blob_id where v.id=$1',
    [id],
  )
  if (!b) return notFound('File unavailable')
  const parts = await tx.raw.unsafe('select bytes from platform.blob_parts where blob_id=$1 order by start_at', [b.id])
  const bytes = Buffer.concat(parts.map((p) => p.bytes as Buffer))
  if (bytes.length !== b.size) fail(500, 'integrity_failure', 'Incomplete file')
  return { filename: String(b.filename), mime: String(b.mime), bytes, checksum: checksum(bytes) }
}
export async function incoming(tx: Connection, input: Json, bytes: Buffer) {
  const id = randomUUID()
  await tx.raw.unsafe('select platform.claim_storage($1)', [bytes.length])
  await tx.raw.unsafe(
    `insert into platform.blobs(workspace_id,id,user_id,filename,mime,ai_readable,size,received,committed)
 values($1,$2,$3,$4,$5,false,$6,$6,true)`,
    [tx.workspace, id, tx.user, input.filename, input.mime, bytes.length],
  )
  for (let start = 0; start < bytes.length; start += 1048576)
    await tx.raw.unsafe('insert into platform.blob_parts(workspace_id,blob_id,start_at,bytes) values($1,$2,$3,$4)', [
      tx.workspace,
      id,
      start,
      bytes.subarray(start, start + 1048576),
    ])
  return id
}
export async function acceptBlob(tx: Connection, f: Json, ai: boolean) {
  const doc = randomUUID(),
    v = randomUUID()
  await tx.raw.unsafe(
    'insert into platform.documents(workspace_id,id,name,app_id,current_version) values($1,$2,$3,$4,$5)',
    [tx.workspace, doc, f.filename, tx.app ?? null, v],
  )
  await tx.raw.unsafe(
    'insert into platform.document_versions(workspace_id,id,document_id,blob_id,ai_readable,author) values($1,$2,$3,$4,$5,$6)',
    [tx.workspace, v, doc, f.blob_id, !!ai, tx.user],
  )
  return v
}
export async function enqueue(tx: Connection, id: string, m: Json) {
  const to = [m.to.toLowerCase()]
  const [{ info }] = await tx
    .query('select platform.email_info($1::jsonb) as info', [JSON.stringify(to)])
    .then((r) => r.rows)
  const count = m.emailType === 'verification' ? 0 : info.outside
  if (count) await tx.raw.unsafe('select platform.claim_external_emails($1)', [count])
  const payload = JSON.stringify({
    to,
    subject: m.subject,
    text: m.text,
    html: m.html ?? undefined,
    headers: m.headers,
    organization: m.fromName,
    reply_to: m.replyTo ?? undefined,
  })
  await tx.raw.unsafe(
    `insert into platform.email_outbox(workspace_id,id,user_id,principal,sender,request_key,digest,payload,external_count,not_before)
 values($1,$2,$3,current_setting('platform.principal'),'trialagents',$4,$5,$6::jsonb,$7,now())`,
    [tx.workspace, id, tx.user, 'exchange:' + id, checksum(payload), payload, count],
  )
  if (m.emailType === 'verification') tx.verification = id
}
