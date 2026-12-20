import { randomUUID } from 'node:crypto'
import { collection } from './collection.js'
import { sharedApp } from './shared-app.js'
import { z } from 'zod'
import type { Caller, Platform } from '../router/types.js'
import { invalid, notFound, forbidden } from '../db/errors.js'
import { deliverOne } from '../services/mail.js'
import { bridge, checksum, fail, id, originalFile } from './core.js'
import { addExternalExchange, type Routes } from './recipient.js'
import { workerTx } from '../services/scope.js'
export type ExternalRequest = { path: string; method?: string; token?: string; session?: string; body?: any }
export type ExternalResponse = { body: any; headers: Record<string, string> }
type Handler = Parameters<Routes['get']>[1]
const routes = (service: Parameters<typeof addExternalExchange>[1], method: string, path: string) => {
  let selected: Handler | undefined
  const params: Record<string, string> = {}
  const route = (verb: string) => (pattern: string, fn: Handler) => {
    if (verb !== method) return
    const parts = pattern.split('/'),
      values = path.split('/')
    if (parts.length !== values.length || parts.some((p, i) => !p.startsWith(':') && p !== values[i])) return
    parts.forEach((p, i) => {
      if (p.startsWith(':')) params[p.slice(1)] = values[i]
    })
    selected = fn
  }
  addExternalExchange({ get: route('GET'), post: route('POST'), delete: route('DELETE') }, service)
  if (!selected) return notFound()
  return { fn: selected, params }
}
export async function limit(p: Platform, key: string, max: number, seconds: number) {
  const [r] = await p.db.run(
    `insert into platform.external_rates as r(key,window_start,hits) values($1,now(),1)
 on conflict(key) do update set hits=case when r.window_start<now()-make_interval(secs=>$2) then 1 else r.hits+1 end,
 window_start=case when r.window_start<now()-make_interval(secs=>$2) then now() else r.window_start end returning hits`,
    [key, seconds],
  )
  if (Number(r.hits) > max) fail(429, 'rate_limit', 'Please try again later')
}
export async function external(p: Platform, caller: Caller | null, i: ExternalRequest): Promise<ExternalResponse> {
  if (caller && (caller.channel !== 'website' || caller.principal !== 'person')) return forbidden()
  if (typeof i?.path !== 'string' || i.path.length > 2000) return invalid('Invalid path')
  if (i.path === '/report-abuse') {
    const reason = z.string().trim().min(1).max(2000).safeParse(i.body?.reason)
    if (!reason.success) return invalid('Please describe the issue')
    const mail = id.safeParse(i.body?.emailId)
    await workerTx(p.db, (tx) =>
      tx.unsafe(
        `with matched as (insert into platform.exchange_abuse(workspace_id,exchange_id,reason)
    select e.workspace_id,e.exchange_id,$2 from platform.exchange_emails e where e.id=$1 returning 1)
    insert into platform.external_reports(reason) select $2 where not exists(select 1 from matched)`,
        [mail.success ? mail.data : null, reason.data],
      ),
    )
    return { body: { received: true }, headers: {} }
  }
  if (i.path.startsWith('/shared-app')) return { body: await sharedApp(p, caller, i), headers: {} }
  const url = new URL(i.path, p.origin),
    method = i.method ?? 'GET'
  if (!i.token || !/^[A-Za-z0-9_-]{43}$/.test(i.token)) return notFound('This link is unavailable')
  const hash = checksum(i.token)
  if (url.pathname === '/external-data') return { body: await collection(p, hash, method, url, i.body), headers: {} }
  const result = await p.db.transaction(async (raw) => {
    await raw.unsafe("select set_config('platform.external_token',$1,true)", [hash])
    const [index] = await raw.unsafe('select * from platform.exchange_tokens where token_hash=$1', [hash])
    if (!index?.exchange_id) return notFound('This link is unavailable')
    const workspace = String(index.workspace_id),
      user = caller?.userId ?? 'recipient:' + index.exchange_id
    const claims = caller
      ? (await raw.unsafe('select email from platform.external_identities where user_id=$1', [user])).map((r) =>
          String(r.email),
        )
      : []
    const args = {
      workspace,
      principal: 'recipient',
      user,
      group: index.group_id,
      exchange: index.exchange_id,
      request: randomUUID(),
    }
    await raw.unsafe("select set_config('platform.args',$1,true)", [JSON.stringify(args)])
    await raw.unsafe('select platform.begin_request()')
    const db = bridge(raw, workspace, user)
    const [g] = (
      await db.query(
        `select g.*,e.recipient_emails from platform.exchange_groups g join platform.exchanges e on e.group_id=g.id
   join platform.exchange_workspace($1) w on w.id=g.workspace_id where e.id=$2 and not g.archived and e.revoked_at is null
   and (g.kind<>'room' or e.expires_at is null or e.expires_at>now())
   and (g.app_id is null or exists(select 1 from platform.apps a where a.id=g.app_id and a.archived_at is null and a.deleted_at is null)) for update of g`,
        [workspace, index.exchange_id],
      )
    ).rows
    if (!g) return notFound('This link is unavailable')
    const archive: any[] = []
    const service = {
      db,
      claims,
      signedIn: !!caller,
      verified: undefined as string | undefined,
      archive: async () => archive,
    }
    const { fn, params } = routes(service, method, url.pathname)
    const answer: ExternalResponse = { body: null, headers: {} }
    try {
      await fn(
        {
          get: (n) => (n === 'x-trialy-exchange' ? i.token! : (i.session ?? '')),
          params,
          query: Object.fromEntries(url.searchParams),
          body: i.body,
        },
        {
          json: (body) => {
            answer.body = body
          },
          set: (k, v) => {
            answer.headers[k] = v
          },
          send: (bytes) => {
            answer.body = bytes
          },
        },
      )
    } catch (e) {
      if (e instanceof z.ZodError) return invalid(e.issues[0].message)
      throw e
    }
    await raw.unsafe('set local role none')
    if (caller && service.verified)
      await raw.unsafe(
        "insert into platform.external_identities(user_id,email,method) values ($1,$2,'exchange_code') on conflict(user_id,email) do update set verified_at=now()",
        [user, service.verified],
      )
    if (method === 'GET' && url.pathname === '/external-exchange') {
      answer.body.signedIn = !!caller
      answer.body.claimed = claims.some((email) => g.recipient_emails.includes(email))
    }
    // Series entries can span invitations. Only attach them after a verified page read.
    if (g.series && answer.body?.series?.archive === archive) {
      await raw.unsafe("select set_config('platform.principal','system',true)")
      archive.push(
        ...(await raw.unsafe(
          `select g.title,e.created_at as "sentAt",'/exchange#'||e.link_token link from platform.exchanges e
    join platform.exchange_groups g on g.id=e.group_id where g.series=$1 and g.app_id is not distinct from $2 and g.id<>$3
    and not g.archived and e.revoked_at is null and (e.expires_at is null or e.expires_at>now())
    and e.recipient_emails ?| array(select jsonb_array_elements_text($4::jsonb)) order by e.created_at desc limit 50`,
          [g.series, g.app_id, g.id, JSON.stringify(g.recipient_emails)],
        )),
      )
    }
    return { answer, verification: db.verification }
  })
  if (result.answer.body?.invalidCode) fail(400, 'code_invalid', 'That code is not right')
  if (result.verification) await deliverOne(p.db, { transport: p.transport }, result.verification).catch(() => false)
  return result.answer
}

// The image capability is for one published update only. An unsubscribe
// credential is a random email ID and never reveals its recipient address.
export async function emailResource(p: Platform, parts: string[], apply: boolean): Promise<ExternalResponse> {
  const [kind, token, version] = parts
  return workerTx(p.db, async (tx) => {
    if (
      kind === 'image' &&
      !apply &&
      parts.length === 3 &&
      id.safeParse(version).success &&
      /^[\w-]{43}$/.test(token)
    ) {
      const [g] = await tx.unsafe(
        `select g.workspace_id from platform.exchange_groups g join platform.workspaces w on w.id=g.workspace_id
    where g.image_token=$1 and not g.archived and w.archived_at is null
    and (g.app_id is null or exists(select 1 from platform.apps a where a.id=g.app_id and a.archived_at is null and a.deleted_at is null))
    and exists(select 1 from jsonb_array_elements(g.content->'images') i where i->>'versionId'=$2)`,
        [token, version],
      )
      if (!g) return notFound()
      const file = await originalFile(bridge(tx, String(g.workspace_id), 'image'), version)
      if (!/^image\/(png|jpeg|gif|webp)$/.test(file.mime)) return notFound()
      return {
        body: file.bytes,
        headers: { 'Content-Type': file.mime, 'Cross-Origin-Resource-Policy': 'cross-origin' },
      }
    }
    if (kind !== 'unsubscribe' || parts.length !== 2 || !id.safeParse(token).success) return notFound()
    const [m] = await tx.unsafe(
      `select e.*,g.app_id,g.series from platform.exchange_emails e join platform.exchange_groups g on g.id=e.group_id
   where e.id=$1 and g.series is not null and e.email_type not in ('verification','workspace_notification')`,
      [token],
    )
    if (!m) return notFound()
    if (apply)
      await tx.unsafe(
        `with opted_out as (insert into platform.exchange_unsubscribes(workspace_id,app_id,series,email,group_id,exchange_id,email_id)
   values ($1,$2,$3,$4,$5,$6,$7) on conflict do nothing returning workspace_id,exchange_id,email_id)
   insert into platform.exchange_events(id,workspace_id,exchange_id,kind,detail)
   select gen_random_uuid(),workspace_id,exchange_id,'unsubscribed',jsonb_build_object('emailId',email_id)
   from opted_out where exchange_id is not null`,
        [m.workspace_id, m.app_id, m.series, m.to_email, m.group_id, m.exchange_id, m.id],
      )
    return {
      body: apply
        ? 'You are unsubscribed from this series.'
        : '<title>Unsubscribe</title><form method="post"><button>Unsubscribe from this series</button></form>',
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cross-Origin-Resource-Policy': 'same-origin' },
    }
  })
}
