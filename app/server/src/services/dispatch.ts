import { randomUUID } from 'node:crypto'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import type { Database } from '../db/database.js'
import { fail, forbidden, invalid, notFound } from '../db/errors.js'
import { uuid } from '../home/input.js'
import { queryRecords } from '../records/query.js'
import { preparePreview } from '../previews/core.js'
import { connectorVault } from './secrets.js'
import { httpsTransport, type ConnectorTransport, type OutboundRequest } from './transport.js'
import { type ConnectorOperation, jsonValue } from './schema.js'
import { operation, connection, review, rate, valid } from './connectors.js'
import { workerTx, scoped, audit, string, hash, type Json } from './scope.js'

let active = 0
const waiting = new Set<() => void>()
export async function outbound<T>(fn: () => Promise<T>) {
  if (active >= 8)
    await new Promise<void>((resolve, reject) => {
      const take = () => {
        clearTimeout(timer)
        resolve()
      }
      const timer = setTimeout(() => {
        waiting.delete(take)
        try {
          fail(503, 'busy', 'All outbound slots are busy')
        } catch (e) {
          reject(e)
        }
      }, 5000)
      waiting.add(take)
    })
  else active++
  try {
    return await fn()
  } finally {
    const next = waiting.values().next().value
    if (next) {
      waiting.delete(next)
      next()
    } else active--
  }
}

function request(origin: string, op: ConnectorOperation, values: Json, assistant: boolean) {
  for (const name of Object.keys(values)) {
    const p = op.parameters.find((p) => p.name === name)
    const v = values[name]
    if (
      !p ||
      !jsonValue.safeParse(v).success ||
      (p.kind !== 'json' && typeof v !== (p.kind === 'text' ? 'string' : p.kind)) ||
      (p.choices && !p.choices.includes(v))
    )
      return invalid('Invalid connector parameter ' + name)
  }
  for (const p of op.parameters) if (p.required && values[p.name] == null) invalid('Missing ' + p.name)
  const rest = { ...values }
  const path = op.path.replace(/\{(\w+)\}/g, (_, name) => {
    const v = values[name]
    if (v == null || typeof v === 'object' || ['', '.', '..'].includes(String(v)))
      return invalid('Invalid path parameter')
    delete rest[name]
    return encodeURIComponent(String(v))
  })
  const url = new URL(path, origin)
  const query = op.method === 'GET' || op.method === 'DELETE'
  if (query)
    for (const [k, v] of Object.entries(rest)) url.searchParams.set(k, typeof v === 'string' ? v : JSON.stringify(v))
  const body = query ? undefined : JSON.stringify(rest)
  if (Buffer.byteLength(url.href) + Buffer.byteLength(body ?? '') > 262144)
    fail(413, 'connector_request_size', 'Request exceeds 256 KiB')
  return {
    url: url.href,
    method: op.method,
    body,
    timeoutMs: 1000 * Math.min(op.timeoutSeconds, assistant && op.execution === 'immediate' ? 100 : 1800),
  }
}
function filter(op: ConnectorOperation, body: string) {
  if (op.response.format === 'text') return body
  const obj = body ? JSON.parse(body) : {}
  const pick = (row: Json) =>
    Object.fromEntries(op.response.fields.filter((k) => row && Object.hasOwn(row, k)).map((k) => [k, row[k]]))
  return Array.isArray(obj) ? obj.slice(0, 1000).map(pick) : pick(obj)
}
async function execute(
  row: Json,
  req: Omit<OutboundRequest, 'headers'>,
  op: ConnectorOperation,
  send: ConnectorTransport,
) {
  const headers: Record<string, string> = { 'content-type': 'application/json' }
  const { auth } = row.config
  if (auth.kind !== 'none') {
    const secret = connectorVault().open(row.credential, row.workspace_id + ':' + row.id)
    if (auth.kind === 'bearer') headers.authorization = 'Bearer ' + secret
    else headers[auth.header] = secret
  }
  const r = await outbound(() => send({ ...req, headers }))
  return {
    status: r.status >= 200 && r.status < 300 ? 'succeeded' : 'failed',
    bytes: r.bytes,
    duration: r.durationMs,
    result: r.status >= 200 && r.status < 300 ? filter(op, r.body) : null,
  }
}
// An assistant has two ways in, each a separate operation: `read` runs only what is declared
// as a read, `propose` only stores a review. Both refuse before anything is written or sent.
export async function callConnector(c: Context, i: Json, activated = false, approved?: Json, only?: 'read' | 'propose'): Promise<Json> {
  const key = string(i.requestKey, 128, 'request key')
  const id = uuid(i.connectionId, 'connectionId')
  const initial = await scoped(c, true, async (s) => {
    const row = await connection(s, id),
      op = operation(s, row, i.operation)
    if (
      new URL(row.config.baseUrl).origin === 'https://api.resend.com' &&
      op.method === 'POST' &&
      /^\/emails(?:\/batch)?$/.test(op.path)
    )
      return invalid('Use email.send for this Resend operation')
    if (only === 'read' && op.effect !== 'read')
      fail(403, 'review_required', 'This operation can change data in the connected service. Prepare it for a person to review.')
    if (only === 'propose' && op.effect === 'read') return invalid('This operation only reads data and needs no review')
    // A review never raises what the assistant itself may do.
    if (op.effect !== 'read' && s.access.assistant && s.access.assistant.data !== 'edit') return forbidden()
    if (s.app && op.effect !== 'read' && !activated)
      fail(403, 'user_action_required', 'Use a button in the app to run this operation')
    if (!s.app && i.appId && (!s.access.apps.has(i.appId) || !op.apps.includes(i.appId))) forbidden()
    return { row, op }
  })
  const { op } = initial,
    params = { ...i.parameters }
  for (const k of Object.keys(params))
    if (Object.hasOwn(op.constants, k) || op.mappings.some((m) => m.parameter === k)) invalid('Fixed parameter')
  for (const m of op.mappings) {
    const recordId = uuid(i.records?.[m.parameter], 'recordId')
    if (m.recordIds && !m.recordIds.includes(recordId)) forbidden()
    const { rows } = await queryRecords(c.db, c.session, c.workspaceId, { table: m.typeId, ids: [recordId], limit: 1 })
    if (!rows[0] || !Object.hasOwn(rows[0].data, m.field)) return notFound()
    params[m.parameter] = rows[0].data[m.field]
  }
  const req = request(
    initial.row.config.baseUrl,
    op,
    Object.fromEntries(Object.entries({ ...op.constants, ...params }).sort(([a], [b]) => a.localeCompare(b))),
    c.caller.principal !== 'person',
  )
  const digest = hash([id, op.id, req.url, req.body ?? null, c.session.appId ?? null, initial.row.version])
  const plan = await scoped(c, true, async (s) => {
    const row = await connection(s, id, true)
    operation(s, row, i.operation)
    if (row.version !== initial.row.version || (approved && approved.callDigest !== digest))
      fail(409, 'preview_changed', 'Review the current request')
    const [existing] = await s.tx.unsafe(
      'select id,status,result,digest from platform.connector_calls where connector_id=$1 and user_id=$2 and request_key=$3',
      [id, s.user, key],
    )
    if (existing) {
      if (existing.digest !== digest) fail(409, 'key_reused', 'Use a new request key')
      return { answer: { id: existing.id, status: existing.status, result: existing.result, replayed: true } }
    }
    if (!s.app && op.effect !== 'read' && !approved)
      return { answer: await review(c, s, { kind: 'invoke', input: i, request: req, callDigest: digest }) }
    await rate(s, id, row.config)
    const callId = randomUUID(),
      background = op.execution === 'background'
    await s.tx.unsafe(
      `insert into platform.connector_calls(workspace_id,id,connector_id,connector_version,operation,user_id,principal,app_id,version_id,
      status,request_key,digest,supplied_bytes,request_bytes,payload,lease_until)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15::jsonb,case when $10='running' then now()+interval '3 minutes' end)`,
      [
        s.workspaceId,
        callId,
        id,
        row.version,
        op.id,
        s.user,
        s.session.principal,
        s.app,
        s.version,
        background ? 'queued' : 'running',
        key,
        digest,
        Buffer.byteLength(JSON.stringify(i.parameters ?? {})),
        Buffer.byteLength(req.url) + Buffer.byteLength(req.body ?? ''),
        background ? JSON.stringify(req) : null,
      ],
    )
    await audit(s, 'connector.request', { id, callId, operation: op.id, channel:c.caller.channel, token:c.approval?.tokenId })
    return { row, callId, background }
  })
  if (plan.answer) return plan.answer
  const notice = op.effect === 'read' ? undefined : plan.row.config.name + ' · ' + op.name
  if (plan.background) return { id: plan.callId, status: 'queued', notice }
  let outcome: Json
  try {
    outcome = await execute(plan.row, req, op, c.platform.transport ?? httpsTransport)
  } catch {
    outcome = { status: op.effect === 'read' ? 'failed' : 'unknown' }
  }
  return scoped(c, false, async (s) => {
    await s.tx.unsafe(
      `update platform.connector_calls set status=$2,response_bytes=$3,duration_ms=$4,result=$5::jsonb,lease_until=null where id=$1`,
      [
        plan.callId,
        outcome.status,
        outcome.bytes ?? null,
        outcome.duration ?? null,
        JSON.stringify(outcome.result ?? null),
      ],
    )
    await audit(s, 'connector.result', { id, callId: plan.callId, status: outcome.status })
    return { id: plan.callId, status: outcome.status, result: outcome.result, notice }
  })
}

export async function backgroundCall(db: Database, transport = httpsTransport) {
  const lease = randomUUID()
  const [job] = await workerTx(db, (tx) =>
    tx.unsafe(
      `update platform.connector_calls set lease=$1,status='running',lease_until=now()+interval '31 minutes'
    where id=(select id from platform.connector_calls where status='queued' and payload is not null
      order by created_at for update skip locked limit 1) returning *`,
      [lease],
    ),
  )
  if (!job) return false
  let result: Json = { status: 'failed' }
  try {
    const [row] = await workerTx(db, (tx) =>
      tx.unsafe('select * from platform.connectors where id=$1 and version=$2 and not removed', [
        job.connector_id,
        job.connector_version,
      ]),
    )
    const op = (row?.config as Json)?.operations.find((o: Json) => o.id === job.operation)
    if (op && valid(row.config as any)) {
      result = await execute(row, job.payload as OutboundRequest, op, transport).catch(() => ({
        status: op.effect === 'read' ? 'failed' : 'unknown',
      }))
    }
  } finally {
    await workerTx(db, (tx) =>
      tx.unsafe(
        `update platform.connector_calls set status=$2,response_bytes=$3,duration_ms=$4,result=$5::jsonb,
      payload=null,lease=null,lease_until=null where id=$1 and lease=$6`,
        [
          job.id,
          result.status,
          result.bytes ?? null,
          result.duration ?? null,
          JSON.stringify(result.result ?? null),
          lease,
        ],
      ),
    )
  }
  return true
}

define({
  run_connector_read: {
    scope: 'workspace',
    write: true,
    run: (c, i) => callConnector(c, { ...i, requestKey: randomUUID() }, false, undefined, 'read'),
  },
  prepare_connector_call: {
    scope: 'workspace',
    write: true,
    run: (c, i) => callConnector(c, i, false, undefined, 'propose'),
  },
  connector_result: {
    scope: 'workspace',
    run: (c, i) =>
      scoped(c, false, async (s) => {
        const [row] = await s.tx.unsafe(
          `select id,connector_id,operation,status,result from platform.connector_calls
      where id=$1 and user_id=$2 and app_id is not distinct from $3`,
          [uuid(i.id, 'id'), s.user, s.app],
        )
        if (!row) return notFound()
        operation(s, await connection(s, String(row.connector_id)), String(row.operation))
        return row
      }),
  },
  propose_connector_response: {
    scope: 'workspace',
    website: true,
    write: true,
    run: async (c, i) => {
      const data = await scoped(c, false, async (s) => {
        const [row] = await s.tx.unsafe(
          "select connector_id,operation,result from platform.connector_calls where id=$1 and status='succeeded' and user_id=$2",
          [uuid(i.invocationId, 'invocationId'), s.user],
        )
        if (!row) return notFound()
        const op = operation(s, await connection(s, String(row.connector_id)), String(row.operation))
        const target = op.destinations.find((d) => d.typeId === i.typeId)
        if (!target) return forbidden()
        const mapping = Object.entries(i.mapping ?? {}) as [string, string][]
        if (
          !mapping.length ||
          mapping.some(([key, value]) => !op.response.fields.includes(value) || !target.fields.includes(key))
        )
          return invalid('Unapproved destination')
        return (Array.isArray(row.result) ? row.result : [row.result]).map((r) => ({
          kind: 'create_record',
          typeId: i.typeId,
          data: Object.fromEntries(mapping.map(([k, v]) => [k, r[v]])),
        }))
      })
      return preparePreview('data', c, { kind: 'bulk_records', changes: data })
    },
  },
})
