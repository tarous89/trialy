import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { newTable, newAccount, newWorkspace, host, closeHost, asWorkspace } from './host.js'
import { platformFor, call, caller } from './router-host.js'
import { runExchangeJobs } from '../../app/server/src/exchange/worker.js'
import { external, emailResource } from '../../app/server/src/exchange/external.js'
after(closeHost)
test('signed-in proof, address isolation, code attempts, access gates and immediate revocation', async (t) => {
  const { db } = await host(),
    w = await newWorkspace(db),
    p = platformFor(db)
  const owner = caller({ userId: w.owner, email: w.owner + '@example.invalid', firstName: 'Test', lastName: 'Owner' })
  await db.run("insert into public.users(id,email,first_name,last_name) values ($1,$2,'Test','Owner')", [
    w.owner,
    owner.email,
  ])
  const account = caller(await newAccount(db)),
    other = caller(await newAccount(db))
  const run = async (op: string, input: any) => {
    const r = await call(p, owner, op, input, { workspace: w.workspaceId })
    assert.equal(r.status, 200, op + JSON.stringify(r.body).slice(0, 350))
    return r.body as any
  }
  const change = async (operation: any) => {
    const { id, digest } = await run('prepare_workspace_change', { operation })
    return run('confirm_workspace_change', { previewId: id, digest, confirmed: true })
  }
  const { groupId } = await change({
    kind: 'create_exchange_group',
    config: { title: 'Private room', kind: 'room', verifyEmail: true },
  })
  const {
    exchanges: [e],
  } = await change({ kind: 'invite_exchange', groupId, recipients: [{ emails: [account.email] }] })
  const token = e.url.split('#')[1]
  const shared = async (who = account) => ((await call(p, who, 'list_shared_with_me')).body as any).items
  const visit = async (path = '', body?: any, who: typeof owner | null = account) =>
    (await external(p, who, { token, path: '/external-exchange' + path, method: body ? 'POST' : 'GET', body })).body
  assert.equal((await shared()).length, 0)
  assert.equal((await visit()).verification.verified, false)
  await assert.rejects(visit('/questions', { body: 'Hello' }), { code: 'verification_required' })
  p.transport = async () => {
    throw Error('Network disabled for tests')
  }
  const { verificationId, ...sent } = await visit('/verify', { email: account.email })
  assert.deepEqual(sent, { sent: true })
  const sql = (q: string) => asWorkspace(db, w.workspaceId, (tx) => tx.unsafe(q))
  const [{ text }] = await sql("select text from platform.exchange_emails where email_type='verification'")
  const code = String(text).match(/\b\d{6}\b/)![0]
  await assert.rejects(visit('/verify/confirm', { verificationId, code: code === '000000' ? '111111' : '000000' }), {
    code: 'code_invalid',
  })
  assert.equal((await sql('select attempts from platform.exchange_verifications'))[0].attempts, 1)
  await visit('/verify/confirm', { verificationId, code })
  assert.equal((await visit()).mode, 'room')
  assert.equal((await visit()).verification.verified, true)
  assert.equal((await visit('', undefined, null)).verification.verified, false)
  assert.equal((await visit('', undefined, other)).verification.verified, false)
  assert.equal((await shared())[0].title, 'Private room')
  assert.equal((await shared(other)).length, 0)
  assert.equal((await db.run('select * from platform.org_members where user_id=$1', [account.userId])).length, 0)
  await visit('/questions', { body: 'Can you clarify?' })
  assert.equal((await run('list_exchanges', { groupId })).groups.length, 1)
  await runExchangeJobs(db)
  assert.ok((await sql('select * from platform.exchange_notifications')).length)
  await change({ kind: 'revoke_exchange', exchangeId: e.id, reason: 'Ended' })
  await assert.rejects(visit(), { code: 'not_found' })
  assert.equal((await shared()).length, 0)
})

async function scenario() {
  const { db } = await host(),
    w = await newWorkspace(db),
    p = platformFor(db)
  const owner = caller({ userId: w.owner, email: w.owner + '@example.invalid', firstName: 'Test', lastName: 'Owner' })
  await db.run("insert into public.users(id,email,first_name,last_name) values ($1,$2,'Test','Owner')", [
    w.owner,
    owner.email,
  ])
  const run = async (op: string, input: any) => {
    const r = await call(p, owner, op, input, { workspace: w.workspaceId })
    assert.equal(r.status, 200, op + JSON.stringify(r.body).slice(0, 350))
    return r.body as any
  }
  const confirm = ({ id, digest }: any) => run('confirm_workspace_change', { previewId: id, digest, confirmed: true })
  const change = async (operation: any) => confirm(await run('prepare_workspace_change', { operation }))
  const sql = (q: string) => asWorkspace(db, w.workspaceId, (tx) => tx.unsafe(q))
  return { db, w, p, owner, run, confirm, change, sql }
}
test('request and public collection, screened files, shared originals and approved record writes', async () => {
  const { db, w, p, sql, change, run } = await scenario()
  const table = await newTable(db, w, {
    key: 'responses',
    label: 'Responses',
    columns: [{ key: 'answer', kind: 'text', label: 'Answer' }],
  })
  const config = { typeId: table.id, fields: ['answer'] }
  const { groupId } = await change({ kind: 'create_exchange_group', config: { ...config, title: 'Request' } })
  const {
    exchanges: [e],
  } = await change({ kind: 'invite_exchange', groupId, recipients: [{ emails: ['one@example.invalid'] }], days: 7 })
  const token = e.url.split('#')[1]
  const visit = async (path = '', body?: any) =>
    (await external(p, null, { token, path: '/external-exchange' + path, method: body ? 'POST' : 'GET', body })).body
  const batch = await run('prepare_exchange_email', { groupId, emailType: 'invitation' })
  await change({ kind: 'send_exchange_email', batchId: batch.batchId, digest: batch.digest })
  assert.equal(
    (await sql("select external_count from platform.email_outbox where request_key like 'exchange:%'"))[0]
      .external_count,
    1,
  )
  assert.equal((await visit()).form.fields[0].key, 'answer')
  const second = await run('prepare_exchange_email', { groupId, emailType: 'reminder' })
  const assistant = caller(
    { userId: w.owner, email: w.owner + '@example.invalid', firstName: 'Test', lastName: 'Owner' },
    { principal: 'chatgpt', channel: 'conversation-chatgpt' },
  )
  const sent = await call(
    p,
    assistant,
    'send_exchange_email',
    { batchId: second.batchId, digest: second.digest },
    { workspace: w.workspaceId },
  )
  assert.equal(sent.status, 200, JSON.stringify(sent.body))
  const file = {
    filename: 'memo.txt',
    mime: 'text/plain',
    base64: Buffer.from('Important response').toString('base64'),
  }
  await assert.rejects(visit('/files', { ...file, filename: 'memo.png', mime: 'image/png' }), {
    code: 'file_screening',
  })
  const draftFile = await visit('/files', file)
  await external(p, null, { token, path: '/external-exchange/files/' + draftFile.id, method: 'DELETE' })
  await runExchangeJobs(db)
  assert.equal((await sql('select * from platform.blobs')).length, 0)
  const { id: fileId } = await visit('/files', file)
  const data = { answer: 'Approved' },
    body = { data, confirmed: true, nonce: crypto.randomUUID() }
  const { id: submissionId } = await visit('/submit', body)
  assert.equal((await visit('/submit', body)).id, submissionId)
  await change({ kind: 'accept_exchange_submission', submissionId, data })
  const { versionId } = await change({ kind: 'accept_exchange_file', fileId })
  assert.ok(versionId)
  assert.equal(
    (await sql('select 1 from platform.exchange_files f join platform.document_versions d on f.blob_id=d.blob_id'))
      .length,
    1,
  )
  assert.equal((await sql('select * from platform.blobs')).length, 1)
  const disclosure = await change({
    kind: 'create_exchange_group',
    config: { title: 'Documents', kind: 'room', documents: [versionId], gate: 'acknowledgement' },
  })
  const invite = await change({
    kind: 'invite_exchange',
    groupId: disclosure.groupId,
    recipients: [{ emails: ['one@example.invalid'] }],
  })
  const protectedToken = invite.exchanges[0].url.split('#')[1]
  const reader = caller(await newAccount(db))
  await db.run(
    "insert into platform.external_identities(user_id,email,method) values ($1,'one@example.invalid','exchange_code')",
    [reader.userId],
  )
  const download = () =>
    external(p, reader, { token: protectedToken, path: '/external-exchange/documents/' + versionId })
  await assert.rejects(download())
  await external(p, reader, {
    token: protectedToken,
    path: '/external-exchange/acknowledge',
    method: 'POST',
    body: { name: 'Reviewer', email: 'one@example.invalid', accepted: true },
  })
  await sql('update platform.documents set archived=true')
  assert.equal((await download()).body.toString(), 'Important response')
  await change({ kind: 'revoke_exchange', exchangeId: invite.exchanges[0].id, reason: 'End access' })
  await assert.rejects(download(), { code: 'not_found' })
  const link = await change({
    kind: 'create_collection_link',
    config: {
      ...config,
      days: 2,
      kind: 'form',
      name: 'Open form',
      fileRequest: { label: 'Notes', required: false, maxFiles: 1 },
    },
  })
  const collect = async (input?: any) =>
    (
      await external(p, null, {
        token: link.path.split('#')[1],
        path: '/external-data?page=0',
        method: input ? 'POST' : 'GET',
        body: input,
      })
    ).body
  assert.equal((await collect()).name, 'Open form')
  const { id } = await collect({ ...body, files: [file] })
  assert.equal((await collect(body)).id, id)
  assert.equal((await run('list_collection_responses', {})).responses[0].id, id)
  await change({ kind: 'accept_collection_response', submissionId: id, data })
  await change({ kind: 'revoke_collection_link', linkId: link.id, reason: 'Done' })
  await assert.rejects(collect(), { code: 'not_found' })
  const direct = await change({
    kind: 'create_collection_link',
    config: { ...config, days: 2, kind: 'form', name: 'Direct', intake: 'direct' },
  })
  await external(p, null, { token: direct.path.split('#')[1], path: '/external-data', method: 'POST', body })
  assert.equal(
    (await sql('select record_id from platform.collection_submissions where record_id is not null')).length,
    2,
  )
  const [{ id: viewId }] = await asWorkspace(db, w.workspaceId, (tx) =>
    tx.unsafe(
      "insert into platform.views(workspace_id,table_id,name,kind,config,created_by) values ($1,$2,'Recent','table','{}',$3) returning id",
      [w.workspaceId, table.id, w.owner],
    ),
  )
  const view = await change({
    kind: 'create_collection_link',
    config: { ...config, days: 2, kind: 'view', name: 'View', viewId },
  })
  const publicView = { token: view.path.split('#')[1], path: '/external-data' }
  assert.equal((await external(p, null, publicView)).body.total, 3)
  await assert.rejects(external(p, null, { ...publicView, method: 'POST', body }), { code: 'forbidden' })
})
test('public and addressed app access are bounded by share, app and current role', async () => {
  const { db, w, p, sql, change, run, confirm } = await scenario()
  const guest = caller(await newAccount(db)),
    other = caller(await newAccount(db))
  const { templates } = await run('list_app_templates', {})
  const { appId, versionId } = await change({
    kind: 'install_app',
    templateId: templates.find((t: any) => t.name === 'Data Room').id,
  })
  const sdk = (method: string, arg: unknown) =>
    run('native_call', { appId, versionId, method, args: [arg], activated: true })
  assert.equal((await sdk('exchange.list', {})).groups.length, 0)
  const preview = (await sdk('exchange.createGroup', { title: 'Shared room', kind: 'room' })).exchangePreview
  await confirm(preview)
  assert.equal((await sdk('exchange.list', {})).groups.length, 1)
  const share = async (options: any) => {
    const { id, digest } = await run('prepare_app_sharing', {
      appId,
      appVersion: 1,
      reviewedSource: true,
      days: 7,
      ...options,
    })
    return run('confirm_app_service_review', { reviewId: id, digest, confirmed: true })
  }
  const link = await share({ kind: 'public', mode: 'view' })
  const visit = async (token: string, who: typeof guest | null, path: string, body: any = {}) =>
    (await external(p, who, { token, path, body })).body
  const publicToken = link.url.split('#')[1]
  const native = (token: string, who: typeof guest | null, method: string, args: any[] = []) =>
    visit(token, who, '/shared-app/call', { op: 'native_call', input: { method, args, versionId } })
  assert.equal((await native(publicToken, null, 'me')).principal, 'link')
  const { roles } = await native(publicToken, null, 'schema')
  assert.equal((await native(publicToken, null, 'query', [roles[0].role, {}])).rows.length, 0)
  await assert.rejects(native(publicToken, null, 'save', []), { code: 'forbidden' })
  await run('revoke_app_share', { shareId: link.id })
  await assert.rejects(native(publicToken, null, 'me'), { code: 'not_found' })
  const { id } = await share({ kind: 'email', email: guest.email, mode: 'edit' })
  const [{ payload }] = await sql("select payload from platform.email_outbox where request_key like 'share:%'")
  const token = (payload as any).text.split('#')[1]
  await assert.rejects(visit(token, other, '/shared-app/accept'), { code: 'forbidden' })
  assert.equal((await visit(token, guest, '/shared-app/accept')).accept, false)
  assert.equal((await native(token, guest, 'me')).writable, true)
  assert.equal((await native(token, guest, 'me')).principal, 'guest')
  await assert.rejects(native(token, guest, 'exchange.list', [{}]), { code: 'forbidden' })
  const schema = await native(token, guest, 'schema')
  // Binding and column order is unspecified. Organizations requires only a name.
  const editable = schema.roles.find((r: any) => r.role === 'organizations')
  assert.ok(editable?.fields.some((f: any) => f.field === 'name' && f.mode === 'write' && f.kind === 'text'))
  const saved = await native(token, guest, 'save', [
    [{ kind: 'create_record', role: editable.role, values: { name: 'From a guest' } }],
  ])
  assert.equal(saved.rows.length, 1)
  assert.equal((await db.run('select * from platform.org_members where user_id=$1', [guest.userId])).length, 0)
  await run('revoke_app_share', { shareId: id })
  await assert.rejects(native(token, guest, 'me'), { code: 'not_found' })
})

test('an update keeps the series opt-out, report path and personal link separate', async () => {
  const { p, change, run, sql } = await scenario()
  const { groupId } = await change({
    kind: 'create_exchange_group',
    config: { title: 'April', kind: 'room', series: 'newsletter', content: { html: '<p>New milestones</p>' } },
  })
  const {
    exchanges: [e],
  } = await change({ kind: 'invite_exchange', groupId, recipients: [{ emails: ['one@example.invalid'] }] })
  const batch = await run('prepare_exchange_email', { groupId, emailType: 'update' })
  await change({ kind: 'send_exchange_email', batchId: batch.batchId, digest: batch.digest })
  const [{ id, payload }] = await sql('select id,payload from platform.email_outbox')
  assert.match((payload as any).headers['List-Unsubscribe'], /platform\/external\/unsubscribe/)
  const page = await external(p, null, { token: e.url.split('#')[1], path: '/external-exchange' })
  assert.ok(page.body.update)
  await emailResource(p, ['unsubscribe', String(id)], false)
  assert.equal((await sql('select * from platform.exchange_unsubscribes')).length, 0)
  for (let n = 0; n < 2; n++) await emailResource(p, ['unsubscribe', String(id)], true)
  assert.equal((await sql('select * from platform.exchange_unsubscribes')).length, 1)
  assert.equal((await sql("select * from platform.exchange_events where kind='unsubscribed'")).length, 1)
  await external(p, null, {
    path: '/report-abuse',
    method: 'POST',
    body: { emailId: id, reason: 'Unexpected message' },
  })
  assert.equal((await sql('select * from platform.exchange_abuse')).length, 1)
})
