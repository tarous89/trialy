import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { host, closeHost, asWorkspace, newAccount, person } from './host.js'
import { caller, platformFor, call } from './router-host.js'
import { homeScenario, logOf } from './ops-home-scenario.js'
import { extractOne } from '../../app/server/src/services/extraction.js'
import { upload } from '../../app/server/src/services/documents.js'
import { client, privateTool } from './assistant-client.js'
after(closeHost)
for (const name of ['chatgpt', 'claude'] as const)
  test(name + ' stateless MCP, three model calls, single-click approval and replay protection', async () => {
    const { db } = await host(),
      platform = platformFor(db),
      user = caller(await newAccount(db))
    await call(platform, user, 'initialize_account')
    const { send, rpc, tool, ok } = client(platform, user, name)
    assert.equal((await send('tools/list', {}, 'wrong')).status, 401)
    const { tools } = await rpc('tools/list')
    assert.equal(tools.length, 20)
    assert.deepEqual(
      tools.filter((t: any) => t._meta?.ui?.visibility?.includes('app')).map((t: any) => t.name),
      [privateTool],
    )
    assert.ok(Buffer.byteLength(JSON.stringify({ tools })) < 30000)
    assert.ok(!tools.some((t: any) => /confirm|approve|begin_approval|commit_change/.test(t.name)))
    const {
      resources: [resource],
    } = await rpc('resources/list')
    const {
      contents: [panel],
    } = await rpc('resources/read', { uri: resource.uri })
    assert.equal(panel.mimeType, 'text/html;profile=mcp-app')
    assert.equal(
      panel.uri,
      'ui://trialagents-platform/' +
        name +
        '-workspace-' +
        createHash('sha256').update(panel.text).digest('hex').slice(0, 12) +
        '.html',
    )
    const { workspace } = await ok('open_workspace', {})
    assert.ok(workspace)
    assert.ok(Buffer.byteLength((await ok('read_guide', { workspace })).guide) < 8192)
    const draft = await ok('write_app_draft', {
      workspace,
      requestKey: randomUUID(),
      name: 'Decision board',
      manifest: { manifest: 2, runtime: 'native', entry: 'index.html', scope: 'workspace', roles: [] },
      files: { 'index.html': '<h1>Decisions</h1>' },
    })
    const previewId = draft.reviewId,
      op = 'confirm_workspace_change'
    const p = await ok(privateTool, { op: 'read_panel_preview', workspace, input: { previewId } })
    const input = { previewId, digest: p.digest, confirmed: true }
    const claim = { op, workspace, input }
    const begin = () => tool(privateTool, { workspace, op: 'begin_approval', input: { op, input } })
    assert.equal((await tool(privateTool, claim)).structuredContent.error, 'approval_required')
    const expired = (await begin())._meta.approvalToken
    await asWorkspace(db, workspace, (tx) =>
      tx.unsafe("update platform.approval_tokens set expires_at=now()-interval '1 second' where workspace_id=$1", [
        workspace,
      ]),
    )
    assert.equal(
      (await tool(privateTool, { ...claim, approvalToken: expired })).structuredContent.error,
      'approval_required',
    )
    const token = await begin(),
      approvalToken = token._meta.approvalToken
    assert.ok(!JSON.stringify([token.content, token.structuredContent]).includes(approvalToken))
    for (const n of [
      op,
      'commit_change',
      'approve_waiting_review',
      'approve_workspace_change',
      'confirm_app_service_review',
      'confirm_connector_review',
      'begin_approval',
      'prepare_exchange',
      'access',
      'write_app',
      'templates',
      'call_connector',
    ]) {
      assert.ok((await tool(n, { ...claim, approvalToken })).isError, n)
    }
    const other = client(platform, user, name === 'chatgpt' ? 'claude' : 'chatgpt')
    assert.ok((await other.tool(privateTool, { ...claim, approvalToken })).isError)
    assert.ok(
      (await tool(privateTool, { ...claim, approvalToken, input: { ...input, digest: '0'.repeat(64) } })).isError,
    )
    const results = await Promise.all([1, 2].map(() => tool(privateTool, { ...claim, approvalToken })))
    assert.equal(results.filter((r) => !r.isError).length, 1, JSON.stringify(results))
    assert.equal(results.find((r) => r.isError).structuredContent.error, 'approval_required')
    const [{ schema_name }] = await db.run('select schema_name from platform.workspaces where id=$1', [workspace])
    const logs = await db.run(`select "authorization" as auth from ${schema_name}._audit where action='app.publish'`)
    assert.equal(logs.length, 1)
    assert.equal((logs[0].auth as any).channel, 'panel-' + name)
    assert.match((logs[0].auth as any).token, /^[a-f0-9]{64}$/)
    const app = await ok(privateTool, { workspace, op: 'open_panel_app', input: { appId: draft.appId } })
    assert.ok(app.websiteOnly && !app.content)
    const source = await ok('read_app', { workspace, appId: draft.appId })
    // Sharing starts on Claude. The person reads and approves the same review in its panel.
    const shareInput = { appId: draft.appId, appVersion: source.version, mode: 'view', days: 7, reviewedSource: true }
    const share =
      name === 'claude'
        ? await ok('prepare_review', { workspace, proposal: { kind: 'app_sharing', audience: 'public', ...shareInput } })
        : { reviewId: ((await call(platform, user, 'prepare_app_sharing', { kind: 'public', ...shareInput }, { workspace })).body as any).id }
    const review = await ok(privateTool, { op: 'read_app_service_review', workspace, input: { reviewId: share.reviewId } })
    const sharing = {
      op: 'confirm_app_service_review',
      input: { reviewId: share.reviewId, digest: review.digest, confirmed: true },
    }
    const permission = await tool(privateTool, { workspace, op: 'begin_approval', input: sharing })
    const link = await ok(privateTool, { workspace, ...sharing, approvalToken: permission._meta.approvalToken })
    assert.match(link.url, /\/shared-app#/)
    const revised = await ok('write_app_draft', {
      workspace,
      requestKey: randomUUID(),
      appId: draft.appId,
      expectedVersion: source.version,
      manifest: source.manifest,
      files: { 'index.html': '<p>New draft</p>' },
    })
    assert.notEqual(revised.versionId, draft.versionId)
  })

for (const assistant of ['chatgpt', 'claude'] as const)
  test(assistant + ' requires effective Data Edit to queue email, even with panel approval', async () => {
    const { db } = await host()
    const { platform, owner, w: workspace, at } = await homeScenario(db)
    const { tool, ok } = client(platform, owner, assistant)
    const setLevel = async (op: 'set_my_assistant_limit' | 'set_assistant_maximum', data: string) => {
      const result = await call(platform, owner, op, { assistant, data, apps: 'edit' }, at)
      assert.equal(result.status, 200, JSON.stringify(result.body))
    }
    const input = {
      sender: 'trialagents',
      to: ['reviewer@example.invalid'],
      subject: 'Review',
      text: 'Example',
      requestKey: randomUUID(),
    }
    const op = 'send_email'
    const send = () => tool(op, { workspace, ...input })
    // An approval obtained before a downgrade must not override current access.
    const token = await tool(privateTool, { workspace, op: 'begin_approval', input: { op, input } })
    const approvalToken = token._meta.approvalToken
    assert.ok(approvalToken)
    await setLevel('set_my_assistant_limit', 'view')
    assert.equal((await send()).structuredContent.error, 'forbidden')
    const panel = await tool(privateTool, { workspace, op, input, approvalToken })
    assert.equal(panel.structuredContent.error, 'forbidden')
    await setLevel('set_my_assistant_limit', 'blocked')
    assert.equal((await send()).structuredContent.error, 'forbidden')
    await setLevel('set_my_assistant_limit', 'edit')
    await setLevel('set_assistant_maximum', 'view')
    assert.equal((await send()).structuredContent.error, 'forbidden')
    const outbox = () =>
      asWorkspace(db, workspace, (tx) =>
        tx.unsafe('select id from platform.email_outbox where workspace_id=$1 and request_key=$2', [
          workspace,
          input.requestKey,
        ]),
      )
    assert.equal((await outbox()).length, 0)
    assert.equal((await logOf(db, workspace, 'email.queued')).length, 0)
    await setLevel('set_assistant_maximum', 'edit')
    const queued = await ok(op, { workspace, ...input })
    assert.equal(queued.status, 'queued')
    assert.equal((await ok(op, { workspace, ...input })).id, queued.id)
    assert.equal((await outbox()).length, 1)
    assert.equal((await logOf(db, workspace, 'email.queued')).length, 1)
  })

test('assistant data, connector, scanned file, email audit and plan limits use the same router', async () => {
  const { db } = await host(),
    { platform, owner, w: workspace, at, tables } = await homeScenario(db)
  const { ok, tool, refused } = client(platform, owner, 'claude')
  const table = tables.companies.id
  const schema = await ok('describe_schema', { workspace, exact: true })
  assert.equal(schema.tables.find((t: any) => t.id === table).count, 3)
  const changes = [' Acme!', 'ACME'].map((name) => ({ table, kind: 'create_record', values: { name } }))
  await ok('save_records', { workspace, changes, requestKey: randomUUID() })
  assert.equal((await ok('query_records', { workspace, table, count: true })).total, 5)
  assert.equal((await ok('find_duplicates', { workspace, table, by: ['name'] })).groups[0].total, 2)
  const web = async (op: string, i: object) => {
    const r = await call(platform, owner, op, { ...i }, at)
    assert.ok(r.status < 400, JSON.stringify(r.body))
    return r.body as any
  }
  const op = {
    name: 'Lookup',
    id: 'lookup',
    method: 'GET',
    path: '/lookup',
    effect: 'read',
    users: [owner.userId],
    apps: [],
    parameters: [],
    aiEnabled: true,
    response: { fields: ['value'] },
  }
  const config = {
    name: 'Study service',
    baseUrl: 'https://service.example.com',
    auth: { kind: 'none' },
    operations: [op, { ...op, id: 'submit', effect: 'write', method: 'POST' }],
  }
  const review = await web('prepare_connector', { config })
  const { id: connectionId } = await web('confirm_connector_review', {
    reviewId: review.reviewId,
    digest: review.digest,
    confirmed: true,
  })
  let requests = 0
  platform.transport = async () => {
    requests++
    return { status: 200, body: '{"value":"accepted"}', bytes: 20, durationMs: 3 }
  }
  const looked = await ok('read_connector', { workspace, connectionId, operation: 'lookup' })
  assert.equal(requests, 1)
  assert.deepEqual((await ok('read_connector', { workspace, resultId: looked.id })).result, { value: 'accepted' })
  const reviews = () =>
    asWorkspace(db, workspace, (tx) => tx.unsafe("select id from platform.connector_reviews where workspace_id=$1", [workspace]))
  const waiting = (await reviews()).length
  await refused('read_connector', { workspace, connectionId, operation: 'submit' }, 'review_required')
  assert.equal((await reviews()).length, waiting, 'a refused write leaves no review behind')
  const proposal = { kind: 'connector_write', connectionId, operation: 'submit', requestKey: randomUUID() }
  await refused('prepare_review', { workspace, proposal: { ...proposal, operation: 'lookup' } }, 'invalid_input')
  const stored = await ok('prepare_review', { workspace, proposal })
  assert.equal(stored.status, 'waiting_for_person')
  assert.equal(stored.digest, undefined)
  assert.equal(requests, 1)
  const { digest } = await ok(privateTool, { workspace, op: 'read_connector_review', input: { reviewId: stored.reviewId } })
  const write = { reviewId: stored.reviewId, digest }
  const confirm = async (op: string, input: any) => {
    const token = await tool(privateTool, { workspace, op: 'begin_approval', input: { op, input } })
    return tool(privateTool, { workspace, op, input, approvalToken: token._meta.approvalToken })
  }
  const accept = (p: any) =>
    confirm('confirm_connector_review', { reviewId: p.reviewId ?? p.id, digest: p.digest, confirmed: true })
  assert.ok((await accept(review)).isError)
  assert.ok(!(await accept(write)).isError)
  assert.equal(requests, 2)
  const part = Buffer.from('89504e470d0a1a0a', 'hex')
  const { uploadId } = await web('begin_document_upload', {
    name: 'scan.png',
    mime: 'image/png',
    size: part.length,
    aiReadable: true,
  })
  await upload(
    { db, platform, session: person(owner.userId), caller: owner, requestId: randomUUID(), workspaceId: workspace },
    { uploadId, action: 'part', offset: 0 },
    part,
  )
  const { versionId } = await web('preview_document_upload', { uploadId })
  for (let n = 0; n < 20 && (await extractOne(db)); n++) {}
  assert.equal(
    (await tool('documents', { workspace, action: 'text', versionId })).structuredContent.error,
    'text_unavailable',
  )
  const scan = await tool('documents', { workspace, action: 'get_original', versionId })
  assert.deepEqual(scan.content[1], { type: 'image', mimeType: 'image/png', data: part.toString('base64') })
  assert.ok(!JSON.stringify(scan.structuredContent).includes(part.toString('base64')))
  await refused('documents', { workspace, action: 'store_text', versionId, pages: [] }, 'invalid_input')
  await ok('save_document_text', { workspace, versionId, pages: [{ page: 1, text: 'cobalt evidence' }] })
  assert.equal(
    (await ok('documents', { workspace, action: 'search', query: 'cobalt' })).results[0].versionId,
    versionId,
  )
  const email = {
    to: ['synthetic-' + randomUUID() + '@example.invalid'],
    sender: 'trialagents',
    subject: 'Test',
    text: 'Example',
    requestKey: randomUUID(),
  }
  const queued = await ok('send_email', { workspace, ...email })
  assert.equal(queued.status, 'queued')
  assert.equal(
    ((await logOf(db, workspace, 'email.queued'))[0].detail as { channel: string }).channel,
    'conversation-claude',
  )
  assert.ok(
    (await tool(privateTool, { workspace, op: 'send_email', input: { ...email, requestKey: randomUUID() } })).isError,
  )
  const bulk = {
    ...email,
    to: Array.from({ length: 15 }, () => [randomUUID(), 'example.invalid'].join('@')),
    requestKey: randomUUID(),
  }
  for (const r of [await tool('send_email', { workspace, ...bulk }), await confirm('send_email', bulk)]) {
    assert.equal(r.structuredContent.error, 'plan_limit')
    assert.match(r.structuredContent.accountUrl, /\/\?tab=access&settings=account$/)
    assert.doesNotMatch(JSON.stringify(r), /upgrade|checkout|price|\$|stripe/i)
  }
})

test('schema reviews bind the person and workspace, and removing fields requires the website', async () => {
  const { db } = await host(),
    { platform, owner, member, w: workspace } = await homeScenario(db)
  const api = client(platform, owner, 'claude')
  const field = (key: string) => ({ key, name: key, kind: 'text' })
  const fields = [field('title'), field('notes')]
  const { schemaVersion } = await api.ok('describe_schema', { workspace })
  const propose = (schemaVersion: number, step: any) => api.ok('plan_schema_change', { workspace, schemaVersion, steps: [step] })
  const read = (reviewId: string) =>
    api.ok(privateTool, { op: 'read_panel_preview', workspace, input: { previewId: reviewId } })
  const proposed = await propose(schemaVersion, { kind: 'create_table', label: 'Review matrix', fields })
  assert.match(proposed.reviewUrl, /platformReview=/)
  assert.equal(proposed.status, 'waiting_for_person')
  assert.equal(proposed.digest, undefined)
  const prepared = await read(proposed.reviewId)
  const op = 'commit_change'
  const claim = async (p: any) => {
    const input = { previewId: p.id, digest: p.digest, confirmed: true }
    const b = await api.tool(privateTool, { op: 'begin_approval', workspace, input: { op, input } })
    return { op, workspace, input, approvalToken: b._meta.approvalToken }
  }
  const first = await claim(prepared)
  const other = await call(platform, owner, 'create_workspace', { name: 'Another' })
  assert.ok(other.status < 400)
  // With two workspaces and no choice, the answer is a question and nothing is opened.
  const which = await api.ok('open_workspace', {})
  assert.equal(which.workspace, undefined)
  assert.match(which.next, /which workspace/)
  const different = which.workspaces.find((w: any) => w.id !== workspace).id
  assert.equal(
    (await api.tool(privateTool, { ...first, workspace: different })).structuredContent.error,
    'approval_required',
  )
  assert.equal(
    (await client(platform, member, 'claude').tool(privateTool, first)).structuredContent.error,
    'approval_required',
  )
  const result = await api.ok(privateTool, first)
  const table = result.objects[0].id
  const now = (await api.ok('describe_schema', { workspace })).schemaVersion
  await api.refused('plan_schema_change', { workspace, schemaVersion: now - 1, steps: [{ kind: 'archive_table', table }] }, 'stale_version')
  const remove = await read((await propose(now, { kind: 'archive_column', table, column: 'notes' })).reviewId)
  assert.ok(remove.websiteOnly)
  const attempt = await claim(remove)
  assert.equal((await api.tool(privateTool, attempt)).structuredContent.error, 'website_required')
  assert.equal((await call(platform, owner, op, attempt.input, { csrf: 'wrong' })).status, 403)
  assert.equal((await call(platform, owner, op, attempt.input)).status, 200)
})

test('plugin packages resolve their skills, endpoints and review tools', async () => {
  const { readFile, readdir } = await import('node:fs/promises')
  const { tools } = await import('../../mcp/' + 'tools.mjs')
  const visible = tools('ui://trialagents-platform/example.html').filter((t: any) => t.name !== privateTool)
  const names = new Set(visible.map((t: any) => t.name))
  assert.equal(names.size, 19)
  for (const name of ['claude', 'chatgpt']) {
    const dir = 'plugins/' + name + '/'
    const json = async (f: string) => JSON.parse(await readFile(dir + f, 'utf8'))
    const manifest = await json(name === 'claude' ? '.claude-plugin/plugin.json' : 'plugin.json')
    const cfg = await json(name === 'claude' ? '.mcp.json' : 'mcp.json')
    const spec = manifest.extensions?.['com.openai']
    const skill = await readFile(dir + (spec?.onboardingSkill ?? 'skills/trialagents/SKILL.md'), 'utf8')
    assert.deepEqual(await readdir(dir + 'skills'), ['trialagents'])
    assert.equal(cfg.mcpServers[manifest.name].url, 'https://mcp.trialagents.com/platform/' + name)
    assert.doesNotMatch(JSON.stringify([manifest, cfg, skill, visible]), /upgrade|checkout|priceCents|\bUSD\b/i)
    if (name === 'chatgpt') {
      assert.equal(spec.onboardingSkill, './skills/trialagents/SKILL.md')
      for (const scenario of spec.review.test_cases.positive)
        for (const tool of scenario.tools_triggered.split(', ')) assert.ok(names.has(tool), tool)
    }
  }
})
