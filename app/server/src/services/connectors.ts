import { randomUUID } from 'node:crypto'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { fail, forbidden, invalid, notFound } from '../db/errors.js'
import { uuid, integer } from '../home/input.js'
import { connectorConfig, type ConnectorConfig, type ConnectorOperation } from './schema.js'
import { connectorVault } from './secrets.js'
import { scoped, hash, audit, string, type Json, type Scope } from './scope.js'
import { callConnector } from './dispatch.js'

export const manager = (s: Scope, cfg: ConnectorConfig) => s.access.orgRole === 'owner' || cfg.managers.includes(s.user)
export const permitted = (s: Scope, id: string, op: ConnectorOperation) =>
  op.users.includes(s.user) &&
  (!s.access.assistant || (op.aiEnabled && s.access.assistant.data !== 'blocked')) &&
  (!s.app ||
    (op.apps.includes(s.app) &&
      s.manifest.connectors?.some((v: Json) => v.connectionId === id && v.operation === op.id)))

export async function connection(s: Scope, id: string, lock = false) {
  const [row] = await s.tx.unsafe(
    'select * from platform.connectors where id=$1 and not removed' + (lock ? ' for update' : ''),
    [uuid(id, 'connectionId')],
  )
  if (!row) return notFound('Connector unavailable')
  return row as unknown as {
    id: string
    config: ConnectorConfig
    credential: string | null
    sender: string | null
    version: number
    rotated_at: string | null
  }
}
export const valid = (cfg: ConnectorConfig) => cfg.enabled && (!cfg.expiresAt || Date.parse(cfg.expiresAt) > Date.now())
export function operation(s: Scope, row: Awaited<ReturnType<typeof connection>>, name: string) {
  const op = row.config.operations.find((o) => o.id === name)
  if (!op || !valid(row.config) || !permitted(s, row.id, op)) return forbidden('Operation unavailable')
  if (row.config.auth.kind !== 'none' && !row.credential) return invalid('Add a credential on the website')
  return op
}
export async function rate(s: Scope, id: string, cfg: ConnectorConfig) {
  const [counts] = await s.tx.unsafe(
    `select count(*) as total,count(*) filter(where app_id=$2) as app
    from platform.connector_calls where connector_id=$1 and created_at>now()-interval '1 minute'`,
    [id, s.app],
  )
  if (Number(counts.total) >= cfg.requestsPerMinute || (s.app && Number(counts.app) >= cfg.requestsPerAppPerMinute))
    fail(429, 'rate_limit', 'Connector limit reached')
}

export async function review(c: Context, s: Scope, body: Json) {
  const id = randomUUID(),
    digest = hash(body)
  await s.tx.unsafe(
    'insert into platform.connector_reviews(workspace_id,id,created_by,body,digest) values($1,$2,$3,$4::jsonb,$5)',
    [s.workspaceId, id, s.user, JSON.stringify(body), digest],
  )
  return {
    status: 'review_required',
    reviewId: id,
    digest,
    reviewUrl: c.platform.origin + '/?tab=connectors&workspaceId=' + s.workspaceId + '&connectorReview=' + id,
  }
}
async function loadReview(s: Scope, i: Json, lock = false) {
  const [row] = await s.tx.unsafe(
    `select body,digest,result from platform.connector_reviews
    where id=$1 and created_by=$2 and expires_at>now()` + (lock ? ' for update' : ''),
    [uuid(i.reviewId, 'reviewId'), s.user],
  )
  if (!row) return notFound('Review expired')
  const body = row.body as Json
  return { kind: body.kind, body, digest: row.digest, result: row.result as Json }
}

export async function listConnections(c: Context, i: Json = {}) {
  return scoped(c, false, async (s) => {
    const rows = await s.tx.unsafe(`select id,config,version,credential is not null as ready from platform.connectors
      where not removed order by config->>'name',id`)
    const items = rows.flatMap((r: Json) => {
      const cfg = r.config as ConnectorConfig,
        canManage = !s.app && !s.access.assistant && manager(s, cfg)
      const operations = cfg.operations
        .filter((op) => valid(cfg) && permitted(s, r.id, op))
        .map((op) => ({ id: op.id, name: op.name, effect: op.effect, parameters: op.parameters }))
      if ((!canManage && !operations.length) || !cfg.name.toLowerCase().includes(String(i.query ?? '').toLowerCase()))
        return []
      return [
        {
          id: r.id,
          name: cfg.name,
          description: cfg.description ?? '',
          enabled: valid(cfg),
          baseUrl: cfg.baseUrl,
          version: r.version,
          canManage,
          operations,
          credentialStatus: r.ready ? 'configured' : cfg.auth.kind === 'none' ? 'none' : 'missing',
        },
      ]
    })
    const offset = integer(i.offset, 'offset', 0, 100000, 0)
    return { connections: items.slice(offset, offset + 25), total: items.length }
  })
}
const website = { scope: 'workspace', website: true } as const
const edit = { ...website, write: true } as const
define({
  list_connectors: { scope: 'workspace', run: listConnections },
  connector_directory: {
    ...website,
    run: (c) =>
      scoped(c, false, async (s) => {
        const people = await s.tx.unsafe('select * from platform.connector_people()')
        const apps = await s.tx.unsafe(
          'select id,name,version from platform.apps where archived_at is null and deleted_at is null',
        )
        const tables = [...s.catalog.tables.values()]
          .filter((t) => s.access.tables.has(t.id) && !t.archived)
          .map((t) => ({
            id: t.id,
            typeId: t.id,
            name: t.label,
            fields: t.columns.map((f) => ({
              key: f.key,
              name: f.label,
              kind: f.kind,
              writable: s.access.tables.get(t.id) === 'edit' && !f.derivation,
            })),
          }))
        return {
          canCreate: s.access.orgRole === 'owner',
          people,
          apps: apps.filter((r) => s.access.apps.has(String(r.id))),
          tables,
        }
      }),
  },
  read_connector: {
    ...website,
    run: (c, i) =>
      scoped(c, false, async (s) => {
        const r = await connection(s, i.connectionId),
          canManage = manager(s, r.config)
        const operations = r.config.operations.filter((op) => canManage || permitted(s, r.id, op))
        if (!operations.length) return notFound()
        return {
          id: r.id,
          version: r.version,
          config: { ...r.config, operations },
          canManage,
          rotatedAt: r.rotated_at,
          credentialStatus: r.credential ? 'configured' : r.config.auth.kind === 'none' ? 'none' : 'missing',
        }
      }),
  },
  read_connector_activity: {
    ...website,
    run: (c, i) =>
      scoped(c, false, async (s) => {
        const r = await connection(s, i.connectionId)
        if (!manager(s, r.config)) forbidden()
        const rows = await s.tx.unsafe(
          `select id,operation,user_id,principal,app_id,version_id,created_at,status,
      supplied_bytes,request_bytes,response_bytes,duration_ms from platform.connector_calls where connector_id=$1
      order by created_at desc limit 25 offset $2`,
          [r.id, integer(i.offset, 'offset', 0, 100000, 0)],
        )
        const [totals] = await s.tx.unsafe(
          `select count(*) as calls,count(*) filter(where status in ('failed','unknown')) as errors,
       coalesce(sum(response_bytes),0) as bytes from platform.connector_calls where connector_id=$1`,
          [r.id],
        )
        return { rows, totals }
      }),
  },
  prepare_connector: {
    scope: 'workspace',
    write: true,
    run: (c, i) =>
      scoped(c, true, async (s) => {
        const previous = i.connectionId ? await connection(s, i.connectionId) : null
        if (previous ? !manager(s, previous.config) : s.access.orgRole !== 'owner') forbidden()
        if (previous && previous.version !== i.expectedVersion) fail(409, 'stale_version', 'Review current settings')
        const recipe =
          i.recipe === 'resend'
            ? {
                name: 'Resend',
                baseUrl: 'https://api.resend.com',
                auth: { kind: 'bearer' },
                operations: [
                  {
                    id: 'send',
                    name: 'Send email',
                    method: 'POST',
                    path: '/emails',
                    effect: 'write',
                    users: [s.user],
                    apps: [],
                    aiEnabled: true,
                    response: { fields: ['id'] },
                  },
                ],
              }
            : i.config
        const parsed = connectorConfig.safeParse(recipe)
        if (!parsed.success) return invalid(parsed.error.issues[0].message)
        return review(c, s, {
          kind: 'config',
          id: previous?.id ?? randomUUID(),
          expectedVersion: previous?.version ?? 0,
          config: parsed.data,
        })
      }),
  },
  read_connector_review: { scope:'workspace', run: (c, i) => scoped(c, false, async s => {
    const review = await loadReview(s,i)
    if(c.caller.channel !== 'website' && (review.kind !== 'invoke' || !c.caller.channel.startsWith('panel-'))) return forbidden()
    return review
  }) },
  confirm_connector_review: {
    scope:'workspace',write:true,
    run: async (c, i) => {
      const result = await scoped(c, true, async (s) => {
        const r = await loadReview(s, i, true)
        if(c.caller.channel !== 'website' && (r.kind !== 'invoke' || !c.approval)) return forbidden('Approve the request in TrialAgents')
        if (!i.confirmed || i.confirmed !== true || i.digest !== r.digest) invalid('Confirm the reviewed settings')
        if (r.result) return { done: r.result }
        if (r.kind === 'invoke') return { call: r.body }
        const { id, expectedVersion, config } = r.body
        if (!expectedVersion) {
          if (s.access.orgRole !== 'owner') forbidden()
          await s.tx.unsafe('insert into platform.connectors(workspace_id,id,config) values($1,$2,$3::jsonb)', [
            s.workspaceId,
            id,
            JSON.stringify(config),
          ])
        } else {
          const old = await connection(s, id, true)
          if (!manager(s, old.config)) forbidden()
          if (old.version !== expectedVersion) fail(409, 'stale_version', 'Review current settings')
          const clear = old.config.baseUrl !== config.baseUrl || hash(old.config.auth) !== hash(config.auth)
          await s.tx.unsafe(
            `update platform.connectors set config=$2::jsonb,version=version+1,
          credential=case when $3 then null else credential end,sender=case when $3 then null else sender end where id=$1`,
            [id, JSON.stringify(config), clear],
          )
        }
        const done = { id, version: expectedVersion + 1 }
        await s.tx.unsafe('update platform.connector_reviews set result=$2::jsonb where id=$1', [
          i.reviewId,
          JSON.stringify(done),
        ])
        await audit(s, 'connector.approve', {...done,channel:c.caller.channel})
        return { done }
      })
      if (result.call) return callConnector(c, result.call.input, false, result.call)
      return result.done
    },
  },
  replace_connector_credential: {
    ...edit,
    run: (c, i) =>
      scoped(c, true, async (s) => {
        const r = await connection(s, i.connectionId, true)
        if (!manager(s, r.config)) forbidden()
        if (r.version !== i.expectedVersion) fail(409, 'stale_version', 'Refresh the connector')
        const secret = string(i.secret, 8192, 'credential')
        if (/[\r\n]/.test(secret)) invalid('Invalid credential')
        const sender = i.sender ?? r.sender
        if (sender && !/^[^\s<>@]+@[^\s<>@]+\.[^\s<>@]+$/.test(sender)) invalid('Invalid sending address')
        const sealed = connectorVault().seal(secret, s.workspaceId + ':' + r.id)
        await s.tx.unsafe(
          'update platform.connectors set credential=$2,sender=$3,version=version+1,rotated_at=now() where id=$1',
          [r.id, sealed, sender],
        )
        await audit(s, 'connector.credential', { id: r.id })
        return { id: r.id, version: r.version + 1 }
      }),
  },
  disable_connector: {
    ...edit,
    run: (c, i) =>
      scoped(c, true, async (s) => {
        const r = await connection(s, i.connectionId, true)
        if (!manager(s, r.config)) forbidden()
        if (r.version !== i.expectedVersion) fail(409, 'stale_version', 'Refresh the connector')
        await s.tx.unsafe(
          `update platform.connectors set removed=$2,credential=null,config=config||'{"enabled":false}'::jsonb,version=version+1 where id=$1`,
          [r.id, i.remove === true],
        )
        await audit(s, 'connector.disable', { id: r.id })
        return { id: r.id }
      }),
  },
  call_connector: { scope: 'workspace', write: true, run: (c, i) => callConnector(c, i) },
})
