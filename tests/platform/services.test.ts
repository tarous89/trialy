import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomBytes, randomUUID } from 'node:crypto'
import https from 'node:https'
import { once } from 'node:events'
import { generate } from 'selfsigned'
import { Webhook } from 'svix'
import { host, closeHost, newWorkspace, asWorkspace } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { applyEvents, deliverOne, receiveEvent } from '../../app/server/src/services/mail.js'
import { backgroundCall } from '../../app/server/src/services/dispatch.js'
import { createHttpsTransport, publicAddress } from '../../app/server/src/services/transport.js'
after(closeHost)

test('native HTTPS, scoped connectors, reviews, both senders, cancellation, outbox limits and signed events', async (t) => {
  const { db } = await host(),
    w = await newWorkspace(db),
    platform = platformFor(db)
  const owner = caller({ userId: w.owner, email: 'actor@example.invalid', firstName: 'A', lastName: 'Test' })
  const assistant = { ...owner, principal: 'chatgpt' as const, channel: 'conversation-chatgpt' as const }
  const run = async (op: string, input: any, status = 200, who = owner) => {
    const r = await call(platform, who, op, input, { workspace: w.workspaceId })
    assert.equal(r.status, status, op + ' ' + JSON.stringify(r.body).slice(0, 250))
    return r.body as any
  }
  const tls = await generate([{ name: 'commonName', value: 'localhost' }])
  const inbox: any[] = [],
    calls: string[] = [],
    held: number[] = []
  const server = https.createServer({ key: tls.private, cert: tls.cert }, async (req, res) => {
    held.push((db.governor as any).held)
    const chunks: Buffer[] = []
    for await (const b of req) chunks.push(b)
    if (req.url === '/emails') {
      const id = randomUUID()
      inbox.push({ id, message: JSON.parse(Buffer.concat(chunks).toString()), key: req.headers['idempotency-key'] })
      res.end(JSON.stringify({ id }))
    } else {
      calls.push(req.url!)
      res.end(JSON.stringify({ value: 'accepted', other: 'omit' }))
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => server.close())
  const addr = server.address()
  if (!addr || typeof addr === 'string') throw Error('Missing local port')
  // Only the test transport routes the pinned socket to our own TLS endpoint.
  const transport = createHttpsTransport({
    lookup: (async () => [{ address: '93.184.216.34', family: 4 }]) as any,
    request: ((url: URL, options: any, cb: any) =>
      https.request(
        {
          ...options,
          host: '127.0.0.1',
          servername: 'localhost',
          port: addr.port,
          ca: tls.cert,
          path: url.pathname + url.search,
        },
        cb,
      )) as typeof https.request,
  })
  platform.transport = transport
  for (const ip of ['127.0.0.1', '::1', '169.254.169.254', '10.1.1.1']) assert.equal(publicAddress(ip), false)
  const confirm = (p: any) =>
    run('confirm_connector_review', { reviewId: p.reviewId, digest: p.digest, confirmed: true })
  const op = {
    name: 'Lookup',
    id: 'lookup',
    method: 'GET',
    path: '/lookup',
    effect: 'read',
    users: [w.owner],
    apps: [] as string[],
    parameters: [{ name: 'term', kind: 'text' }],
    aiEnabled: true,
    response: { fields: ['value'] },
  }
  const config = {
    name: 'Study service',
    baseUrl: 'https://service.example.com',
    auth: { kind: 'none' },
    operations: [
      op,
      { ...op, id: 'submit', effect: 'write', method: 'POST' },
      { ...op, id: 'later', execution: 'background' },
    ],
  }
  const connector = await confirm(await run('prepare_connector', { config }))
  const connectionId = connector.id
  const draft = await run('write_app', {
    name: 'Service app',
    manifest: {
      manifest: 2,
      runtime: 'native',
      entry: 'index.html',
      scope: 'workspace',
      roles: [],
      email: true,
      connectors: config.operations.map((o) => ({ connectionId, operation: o.id })),
    },
    files: { 'index.html': '<p>Test services</p>' },
  })
  const { appId, versionId } = draft
  const publish = await run('prepare_workspace_change', { operation: { kind: 'publish_app', appId, versionId } })
  await run('confirm_workspace_change', { previewId: publish.id, digest: publish.digest, confirmed: true })
  for (const item of config.operations) item.apps = [appId]
  await confirm(await run('prepare_connector', { connectionId, expectedVersion: 1, config }))
  const sdk = (method: string, args: any[], activated = false, status = 200) =>
    run('native_call', { appId, versionId, method, args, activated }, status)
  const args = [connectionId, 'lookup', { term: 'alpha' }, { requestKey: randomUUID() }]
  const read = await sdk('connectors.call', args)
  assert.deepEqual(read.result, { value: 'accepted' })
  assert.equal((await sdk('connectors.call', args)).replayed, true)
  assert.deepEqual(calls, ['/lookup?term=alpha'])
  assert.deepEqual(held, [0])
  assert.equal((await sdk('connectors.call', [connectionId, 'submit', {}], false, 403)).error, 'user_action_required')
  const review = await run(
    'call_connector',
    { connectionId, operation: 'submit', parameters: { term: 'beta' }, requestKey: randomUUID() },
    200,
    assistant,
  )
  assert.equal(review.status, 'review_required')
  assert.equal(calls.length, 1)
  assert.equal((await confirm(review)).status, 'succeeded')
  const later = await sdk('connectors.call', [connectionId, 'later', {}])
  assert.equal(later.status, 'queued')
  await Promise.all([backgroundCall(db, transport), backgroundCall(db, transport)])
  assert.equal(calls.length, 3)
  const msg = {
    sender: 'trialagents',
    to: ['outside-' + randomUUID() + '@example.invalid'],
    subject: 'A test message',
    text: 'Local only',
    requestKey: randomUUID(),
  }
  await sdk('email.send', [msg], false, 403)
  const appMail = await sdk('email.send', [msg], true)
  const delivery = { transport, key: randomUUID() }
  assert.equal(await deliverOne(db, delivery, appMail.id), false)
  await run('cancel_email', { id: appMail.id })
  const sent = []
  for (let n = 0; n < 10; n++) sent.push(await run('send_email', { ...msg, requestKey: randomUUID() }))
  assert.equal((await run('send_email', { ...msg, requestKey: randomUUID() }, 402)).error, 'plan_limit')
  const queued = () =>
    asWorkspace(db, w.workspaceId, (tx) => tx.unsafe("select id from platform.email_outbox where status='queued'"))
  assert.equal((await queued()).length, 10)
  const resend = await confirm(await run('prepare_connector', { recipe: 'resend' }, 200, assistant))
  process.env.PLATFORM_CONNECTOR_ENCRYPTION_KEY = randomBytes(32).toString('base64')
  const secret = randomUUID()
  await run('replace_connector_credential', {
    connectionId: resend.id,
    expectedVersion: 1,
    secret,
    sender: 'customer@example.invalid',
  })
  assert.ok(!JSON.stringify(await run('read_connector', { connectionId: resend.id })).includes(secret))
  await run(
    'call_connector',
    { connectionId: resend.id, operation: 'send', parameters: {}, requestKey: randomUUID() },
    400,
    assistant,
  )
  const own = await run('send_email', { ...msg, sender: resend.id, requestKey: randomUUID() })
  assert.equal((await queued()).length, 11)
  const races = await Promise.all([deliverOne(db, delivery, sent[0].id), deliverOne(db, delivery, sent[0].id)])
  assert.equal(races.filter(Boolean).length, 1)
  await deliverOne(db, delivery, own.id)
  assert.equal(inbox.length, 2)
  assert.equal(inbox[0].message.reply_to, owner.email)
  assert.match(inbox[0].message.from, / via TrialAgents <no-reply@mail\.trialagents\.com>$/)
  assert.equal(inbox[1].message.from, 'customer@example.invalid')
  assert.equal(inbox[1].key, 'platform/' + own.id)
  assert.equal(
    Number(
      (await db.run('select external_emails from platform.org_usage where org_id=$1', [w.orgId]))[0].external_emails,
    ),
    10,
  )
  const wh = 'whsec_' + randomBytes(32).toString('base64'),
    id = randomUUID(),
    date = new Date()
  const raw = JSON.stringify({
    type: 'email.bounced',
    created_at: date.toISOString(),
    data: { email_id: inbox[0].id, to: msg.to },
  })
  const headers = {
    'svix-id': id,
    'svix-timestamp': String(Math.floor(date.getTime() / 1000)),
    'svix-signature': new Webhook(wh).sign(id, date, raw),
  }
  await assert.rejects(receiveEvent(db, raw + ' ', headers, wh))
  await receiveEvent(db, raw, headers, wh)
  await receiveEvent(db, raw, headers, wh)
  assert.equal(await applyEvents(db), 1)
  await deliverOne(db, delivery, sent[1].id)
  assert.equal(inbox.length, 2)
  assert.equal((await run('send_email', { ...msg, requestKey: randomUUID() }, 409)).error, 'suppressed')
})
