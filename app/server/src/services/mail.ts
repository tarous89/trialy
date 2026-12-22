import { randomUUID } from 'node:crypto'
import { Webhook } from 'svix'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import type { Database } from '../db/database.js'
import { fail, forbidden, invalid } from '../db/errors.js'
import { uuid } from '../home/input.js'
import { connection, operation, rate, valid } from './connectors.js'
import { outbound } from './dispatch.js'
import { connectorVault } from './secrets.js'
import { httpsTransport } from './transport.js'
import { workerTx, scoped, audit, string, hash, type Json } from './scope.js'

function address(v: unknown) {
  const email = string(v, 254, 'email address').trim().toLowerCase()
  if (!/^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/.test(email)) invalid('Invalid email address')
  return email
}

export function sendEmail(c: Context, i: Json, activated = false) {
  return scoped(c, true, async (s) => {
    if (c.caller.channel.startsWith('panel-') && !c.approval) forbidden('Approve this send in the panel')
    if (!s.access.orgRole || (s.access.assistant && s.access.assistant.data !== 'edit')) forbidden()
    if (s.app && !s.manifest.email) forbidden('Email is not declared')
    if (s.app && !activated) fail(403, 'user_action_required', 'Use a button in the app to send an email')
    if (!Array.isArray(i.to) || !i.to.length || i.to.length > 20) return invalid('Choose 1 to 20 recipients')
    const to = [...new Set<string>(i.to.map(address))]
    const key = string(i.requestKey, 128, 'request key')
    const sender = i.sender === 'trialagents' ? i.sender : uuid(i.sender, 'sender')
    const subject = string(i.subject, 500, 'subject')
    if (/[\r\n]/.test(subject)) invalid('Invalid subject')
    const body = {
      to,
      subject,
      text: string(i.text, 100000, 'text'),
      ...(i.html && { html: string(i.html, 100000, 'html') }),
    }
    if (Buffer.byteLength(JSON.stringify(body)) > 250000) invalid('Email too large')
    const digest = hash([sender, body, s.app, s.version, s.session.principal])
    const { tx, user, workspaceId: w } = s
    await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [w + user + key])
    const [existing] = await tx.unsafe(
      'select id,status,digest from platform.email_outbox where user_id=$1 and request_key=$2',
      [user, key],
    )
    if (existing) {
      if (existing.digest !== digest) fail(409, 'key_reused', 'Use a new request key')
      return { id: existing.id, status: existing.status, replayed: true }
    }
    const id = randomUUID()
    let outside = 0,
      callId = null,
      payload: Json
    if (sender === 'trialagents') {
      const [row] = await tx.unsafe('select platform.email_info($1::jsonb) as info', [JSON.stringify(to)])
      const info = row.info as Json
      if (info.blocked) fail(409, 'suppressed', 'A recipient cannot receive email')
      outside = info.outside
      await tx.unsafe('select platform.claim_external_emails($1)', [outside])
      payload = {
        ...body,
        organization: String(info.name).replace(/[<>\r\n"]/g, ' '),
        reply_to: address(c.caller.email),
      }
    } else {
      const row = await connection(s, sender, true)
      const op = row.config.operations.find((o) => o.method === 'POST' && o.path === '/emails')
      if (
        new URL(row.config.baseUrl).origin !== 'https://api.resend.com' ||
        row.config.auth.kind !== 'bearer' ||
        !op ||
        !row.sender
      )
        return invalid('Configure a Resend connection with a sending address')
      operation(s, row, op.id)
      await rate(s, sender, row.config)
      callId = randomUUID()
      await tx.unsafe(
        `insert into platform.connector_calls(workspace_id,id,connector_id,connector_version,operation,user_id,principal,
        app_id,version_id,status,request_key,digest,supplied_bytes) values($1,$2,$3,$4,$5,$6,$7,$8,$9,'queued',$10,$11,$12)`,
        [
          w,
          callId,
          sender,
          row.version,
          op.id,
          user,
          s.session.principal,
          s.app,
          s.version,
          'email:' + id,
          digest,
          Buffer.byteLength(JSON.stringify(body)),
        ],
      )
      payload = { ...body, from: address(row.sender), connectorVersion: row.version }
    }
    const [saved] = await tx.unsafe(
      `insert into platform.email_outbox(workspace_id,id,user_id,principal,app_id,version_id,sender,
      call_id,request_key,digest,payload,external_count,not_before)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::jsonb,$12,now()+$13::int*interval '1 second') returning not_before`,
      [
        w,
        id,
        user,
        s.session.principal,
        s.app,
        s.version,
        sender,
        callId,
        key,
        digest,
        JSON.stringify(payload),
        outside,
        s.app ? 10 : 0,
      ],
    )
    await audit(s, 'email.queued', { id, sender, recipients: to.length, externalCount: outside, channel:c.caller.channel, token:c.approval?.tokenId })
    return { id, status: 'queued', notBefore: saved.not_before, to, subject }
  })
}

define({
  send_email: { scope: 'workspace', write: true, run: (c, i) => sendEmail(c, i) },
  cancel_email: {
    scope: 'workspace',
    website: true,
    write: true,
    run: (c, i) =>
      scoped(c, true, async (s) => {
        const [r] = await s.tx.unsafe('select platform.cancel_mail($1) as cancelled', [uuid(i.id, 'id')])
        if (!r.cancelled) return fail(409, 'too_late', 'The cancellation period ended')
        await audit(s, 'email.cancelled', { id: i.id })
        return { cancelled: true }
      }),
  },
  email_activity: {
    scope: 'workspace',
    website: true,
    run: (c) =>
      scoped(c, false, async (s) => ({
        rows: await s.tx.unsafe(
          'select id,app_id,version_id,sender,created_at,status,external_count from platform.email_outbox where user_id=$1 order by created_at desc limit 100',
          [s.user],
        ),
      })),
  },
})

export type Delivery = { transport?: typeof httpsTransport; key?: string; from?: string }
export async function deliverOne(db: Database, options: Delivery = {}, only?: string) {
  const lease = randomUUID()
  const [m] = await workerTx(db, (tx) =>
    tx.unsafe(
      `update platform.email_outbox set status='sending',lease=$1,
    lease_until=now()+interval '60 seconds',attempts=attempts+1 where id=(
      select id from platform.email_outbox where ($2::uuid is null or id=$2) and
       ((status='queued' and not_before<=now()) or (status='sending' and lease_until<now()))
      order by not_before for update skip locked limit 1) returning *`,
      [lease, only ?? null],
    ),
  )
  if (!m) return false
  let status = 'queued',
    providerId: string | null = null
  try {
    const { organization, connectorVersion, ...body } = m.payload as Json
    let token: string | undefined
    if (m.sender === 'trialagents') {
      const [blocked] = await db.run(
        'select 1 from platform.mail_blocked where address in (select jsonb_array_elements_text($1::jsonb)) limit 1',
        [JSON.stringify(body.to)],
      )
      if (blocked) {
        status = 'suppressed'
        return true
      }
      token = options.key ?? process.env.RESEND_API_KEY
      const from = options.from ?? process.env.AUTH_FROM_EMAIL
      if (!from || !token) throw Error('Missing sender')
      body.from = String(organization).replace(/[<>"\r\n]/g,' ') + (String(m.request_key).startsWith('exchange:')?' <':' via TrialAgents <') + address(from.match(/<([^>]+)>/)?.[1] ?? from) + '>'
    } else {
      const [r] = await workerTx(db, (tx) =>
        tx.unsafe(
          'select config,credential from platform.connectors where id=$1 and version=$2 and workspace_id=$3 and not removed',
          [m.sender, connectorVersion, m.workspace_id],
        ),
      )
      if (!r?.credential || !valid(r.config as any)) {
        status = 'failed'
        return true
      }
      token = connectorVault().open(String(r.credential), m.workspace_id + ':' + m.sender)
    }
    if (Date.now() - new Date(String(m.created_at)).getTime() > 23 * 3600000) {
      status = 'unknown'
      return true
    }
    const result = await outbound(() =>
      (options.transport ?? httpsTransport)({
        url: 'https://api.resend.com/emails',
        method: 'POST',
        timeoutMs: 10000,
        headers: {
          authorization: 'Bearer ' + token,
          'content-type': 'application/json',
          'idempotency-key': 'platform/' + m.id,
        },
        body: JSON.stringify(body),
      }),
    )
    if (result.status >= 200 && result.status < 300) {
      const id = JSON.parse(result.body).id
      if (typeof id === 'string' && id) {
        providerId = id
        status = 'sent'
      }
    } else if (result.status < 500 && ![408, 409, 429].includes(result.status)) status = 'failed'
  } catch {
    // Do not log request data, credentials, or provider responses.
  } finally {
    if (status === 'queued' && Number(m.attempts) >= 8) status = 'failed'
    await workerTx(db, async (tx) => {
      const changed = await tx.unsafe(
        `update platform.email_outbox set status=$3,provider_id=$4,
        not_before=now()+interval '15 seconds'*power(2,attempts-1),lease=null,lease_until=null
        where id=$1 and lease=$2 returning id`,
        [m.id, lease, status, providerId],
      )
      if (changed.length && m.call_id)
        await tx.unsafe('update platform.connector_calls set status=$2 where id=$1', [m.call_id, status])
    })
  }
  return true
}

export async function receiveEvent(
  db: Database,
  raw: string,
  headers: Record<string, string>,
  secret = process.env.PLATFORM_RESEND_WEBHOOK_SECRET,
) {
  if (!secret) return fail(503, 'unavailable', 'Webhook is not configured')
  if (Buffer.byteLength(raw) > 262144) return invalid('Event too large')
  try {
    new Webhook(secret).verify(raw, headers)
  } catch {
    return forbidden('Invalid signature')
  }
  const event = JSON.parse(raw)
  if (
    !['email.delivered', 'email.bounced', 'email.complained', 'email.failed', 'email.suppressed'].includes(event.type)
  )
    return
  const to = event.data?.to
  if (!Array.isArray(to) || !to.length) return invalid('Missing recipients')
  await db.run(
    `insert into platform.mail_events(id,provider_id,kind,recipients,happened_at)
    values($1,$2,$3,$4::jsonb,$5) on conflict do nothing`,
    [headers['svix-id'], event.data.email_id, event.type.slice(6), JSON.stringify(to.map(address)), event.created_at],
  )
}
export async function applyEvents(db: Database) {
  return workerTx(db, async (tx) => {
    const events = await tx.unsafe(`select e.* from platform.mail_events e where not e.processed
      and exists(select 1 from platform.email_outbox m where m.provider_id=e.provider_id and m.sender='trialagents')
      order by e.happened_at for update skip locked limit 50`)
    for (const e of events) {
      await tx.unsafe(
        `update platform.email_outbox set status=$2,event_at=$3 where provider_id=$1
        and sender='trialagents' and (event_at is null or event_at<=$3) and status not in ('bounced','complained','suppressed')`,
        [e.provider_id, e.kind, e.happened_at],
      )
      if (['complained', 'bounced', 'suppressed'].includes(String(e.kind)))
        await tx.unsafe(
          `insert into platform.mail_blocked(address,reason)
        select address,$2 from jsonb_array_elements_text($1::jsonb) address on conflict do nothing`,
          [JSON.stringify(e.recipients), e.kind],
        )
      await tx.unsafe('update platform.mail_events set processed=true where id=$1', [e.id])
    }
    return events.length
  })
}
