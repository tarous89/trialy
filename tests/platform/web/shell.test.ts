import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import { host, closeHost } from '../host.js'
import { homeScenario } from '../ops-home-scenario.js'
import { call, platformFor } from '../router-host.js'
import { route } from '../../../app/server/src/router/route.js'

after(closeHost)

// Exercise the actual production bundle, operation router and PostgreSQL. Only
// the host identity, billing provider and the Next.js HTTP wrapper are simulated.
test('website on the rebuilt core', async t => {
  const { db } = await host()
  const { owner, member, w, tables } = await homeScenario(db)
  const platform = platformFor(db, {})
  let user = owner
  const browser = await chromium.launch({ executablePath: process.env.PLATFORM_CHROMIUM || undefined })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  const ops: string[] = []
  let installedId: string | undefined
  page.on('pageerror', e => errors.push(e.message))
  const base = 'https://platform.test'
  const root = path.resolve('dist/platform-web')
  await page.route('**/*', async request => {
    const req = request.request()
    const { origin, pathname } = new URL(req.url())
    if (origin === base && pathname === '/api/platform' && req.method() === 'POST') {
      const body = req.postDataJSON()
      ops.push(body.op)
      const result = await route(platform, user, { ...body, csrf: req.headers()['x-csrf-token'] })
      if (body.op === 'confirm_workspace_change' && result.status === 200)
        installedId = (result.body as { appId?: string }).appId
      if (result.status >= 400) errors.push(body.op + ' ' + JSON.stringify(result.body))
      return request.fulfill({ status: result.status, json: result.body })
    }
    // Intel answers whether the signed-in person has connected each assistant (Connectors, Access).
    if (origin === base && /^\/api\/account\/(chatgpt|claude)$/.test(pathname) && new URL(req.url()).searchParams.get('product') === 'platform')
      return request.fulfill({ json: { connected: pathname.endsWith('chatgpt') } })
    if (origin === base && pathname === '/api/platform/file/frame') {
      const body = await readFile(path.join(root, 'native.html'), 'utf8')
      const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(body)![1]
      return request.fulfill({ contentType: 'text/html', body, headers: { 'Content-Security-Policy': policy + "; frame-ancestors 'self'; sandbox allow-scripts" } })
    }
    const asset = pathname === '/' || pathname.startsWith('/apps/') ? 'platform.html' : pathname.replace(/^\/platform-assets\//, '')
    if (origin === base && path.resolve(root, asset).startsWith(root + path.sep)) {
      const file = path.resolve(root, asset)
      if (await readFile(file).catch(() => null)) return request.fulfill({ path: file })
    }
    errors.push('Unexpected request ' + pathname)
    return request.abort()
  })
  const open = async (tab: string, label: string) => {
    await page.goto(base + '/?tab=' + tab)
    await page.getByText(label, { exact: false }).first().waitFor({ timeout: 5000 })
    await page.waitForLoadState('networkidle')
    assert.deepEqual(errors, [], tab + ': ' + errors.join(', '))
    if (process.env.PLATFORM_SCREENSHOTS) {
      await mkdir(process.env.PLATFORM_SCREENSHOTS, { recursive: true })
      await page.screenshot({ path: path.join(process.env.PLATFORM_SCREENSHOTS, tab.replace('&settings=', '-') + (user === member ? '-member' : '') + '.png') })
    }
  }
  await open('home','Study tracker')
  assert.equal(await page.getByRole('button', { name: 'Automations' }).count(), 0)
  assert.equal(ops.filter(op => op === 'read_account_home').length, 1)
  await page.getByRole('button', { name: 'New', exact: true }).click()
  await page.getByRole('menuitem', { name: 'Project' }).click()
  await page.getByText('Workspace members can see this project.', { exact: false }).waitFor()
  await page.getByLabel('Name', { exact: true }).fill('Browser project')
  await page.getByRole('button', { name: 'Create project' }).click()
  await page.getByText('Browser project', { exact: true }).first().waitFor({ timeout: 5000 })
  await open('database','Synthetic Company 01')
  // An assistant's panel links to one table of one workspace.
  await page.goto(`${base}/?workspaceId=${w}&tab=database&tableId=${tables.studies.id}`)
  await page.locator('.ty-db-table-name[aria-current=true]', { hasText: 'Studies' }).waitFor()
  await page.goto(`${base}/?workspaceId=${w}&tab=database&tableId=00000000-0000-4000-8000-000000000000`)
  await page.getByText('Synthetic Company 01').first().waitFor()
  await page.getByRole('switch', { name: 'Allow edits' }).click()
  await page.getByRole('button', { name: 'Add row' }).click()
  const row = page.getByRole('dialog', { name: 'Add row to Companies' })
  await row.getByLabel('Name').fill('Browser company')
  await row.getByRole('button', { name: 'Save row' }).click()
  await row.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByText('Browser company', { exact: true }).first().waitFor()
  // Nothing about merges shows until there is one to undo.
  assert.equal(await page.getByText('Schema tools').count(), 0)
  assert.equal(await page.getByRole('region', { name: 'Recent merges' }).count(), 0)
  // An assistant proposes a merge. The person approves it on the website and can undo it from Database.
  const assistant = { ...owner, principal: 'chatgpt' as const, channel: 'conversation-chatgpt' as const }
  const ask = async (op: string, input: Record<string, unknown>) => {
    const r = await call(platform, assistant, op, input, { workspace: w })
    assert.equal(r.status, 200, JSON.stringify(r.body))
    return r.body as any
  }
  const { schemaVersion } = await ask('describe_schema', {})
  const { rows } = await ask('query_records', { table: tables.companies.id })
  const merge = await ask('plan_schema_change', { operation: { kind: 'schema_change', schemaVersion,
    steps: [{ kind: 'merge_rows', table: tables.companies.id, keep: rows[0].id, absorb: [rows[1].id], field_rule: 'keep_into' }] } })
  const approve = async (steps: string) => {
    await page.getByText(steps, { exact: false }).first().waitFor()
    await page.getByRole('button', { name: 'Approve change' }).click()
    await page.getByText('Change saved', { exact: true }).waitFor()
  }
  await page.goto(base + '/?workspaceId=' + w + '&platformReview=' + merge.id)
  await approve('merge rows ·')
  assert.equal((await ask('query_records', { table: tables.companies.id })).rows.length, rows.length - 1)
  await page.getByRole('link', { name: 'Return to Database' }).click()
  await page.getByRole('region', { name: 'Recent merges' }).getByRole('button', { name: 'Review undo' }).click()
  await approve('restore merge ·')
  assert.equal((await ask('query_records', { table: tables.companies.id })).rows.length, rows.length)
  await open('connectors','Add connector')
  await page.getByRole('button',{name:'Add connector'}).click()
  await page.getByRole('button',{name:'Save changes'}).waitFor()
  // Follow the same review link an assistant gives the person. The page must show
  // the exact destination and body before the single approved request leaves.
  const sent: string[] = []
  platform.transport = async req => {
    sent.push(req.url)
    return { status: 200, body: '{"accepted":true}', bytes: 17, durationMs: 1 }
  }
  const prepare = await call(platform, owner, 'prepare_connector', { config: {
    name: 'Browser review', baseUrl: 'https://service.example.com', auth: { kind: 'none' },
    operations: [{ id: 'submit', name: 'Submit', method: 'POST', path: '/submit', effect: 'write',
      users: [owner.userId], apps: [], aiEnabled: true, parameters: [{ name: 'note', kind: 'text' }],
      response: { fields: ['accepted'] } }],
  } }, { workspace: w })
  const { reviewId, digest } = prepare.body as { reviewId: string; digest: string }
  const approved = await call(platform, owner, 'confirm_connector_review', { reviewId, digest, confirmed: true }, { workspace: w })
  const proposal = await call(platform, { ...owner, principal: 'chatgpt', channel: 'conversation-chatgpt' },
    'call_connector', { connectionId: (approved.body as { id: string }).id, operation: 'submit',
      parameters: { note: 'Review this payload' }, requestKey: 'browser-review' }, { workspace: w })
  assert.equal(proposal.status, 200)
  await page.goto((proposal.body as { reviewUrl: string }).reviewUrl)
  const review = page.getByRole('dialog', { name: 'Review connector action' })
  await review.getByText('https://service.example.com/submit', { exact: true }).waitFor()
  await review.getByText('Review this payload', { exact: false }).waitFor()
  assert.equal(sent.length, 0)
  await review.getByRole('button', { name: 'Approve and send once' }).click()
  await review.waitFor({ state: 'hidden' })
  assert.deepEqual(sent, ['https://service.example.com/submit'])
  await open('logs','Database changes')
  await open('access-control','Can view')
  await open('access','Profile')
  await page.getByRole('tab', {name:'Team'}).click()
  await page.getByText('Invite a colleague').waitFor()
  await page.waitForLoadState('networkidle')
  await open('access&settings=subscription','Current subscription')
  for (const plan of ['Startup', 'Business', 'Enterprise']) {
    await page.getByRole('heading', { name: plan, exact: true }).waitFor({ timeout: 3000 })
  }
  // Enterprise: the team is told, and the person reads that it will be in touch, without leaving the page
  await page.getByRole('button', { name: 'Contact sales' }).click()
  await page.getByRole('status').filter({ hasText: 'The TrialAgents team will be in touch' }).waitFor()
  assert.equal(await page.getByRole('link', { name: /Contact/ }).count(), 0)
  // Use the real nested sandbox, SDK, router, approval and write path.
  const draft = await call(platform, owner, 'write_app', {
    name: 'Browser sponsors', connections: { sponsors: tables.companies.id },
    manifest: { manifest: 2, runtime: 'native', scope: 'workspace', entry: 'main.tsx', email: true,
      roles: [{ role: 'sponsors', fields: [{ field: 'name', kind: 'text', mode: 'write' }] }] },
    files: { 'label.ts':'export const label = "Add sponsor"', 'theme.css':'button { color: navy }',
    'main.tsx': `import {createRoot} from 'react-dom/client'
      import {flushSync} from 'react-dom'
      import {label} from './label'
      import './theme.css'
      import trialagents from '@trialagents/app'
      const root=createRoot(document.querySelector('#root'))
      flushSync(()=>root.render(<><button disabled>{label}</button><output/></>))
      const button = document.querySelector('button'), out = document.querySelector('output')
      trialagents.me().then(me => { button.disabled = !me.writable; out.textContent = me.appRole })
      button.onclick = async () => {
        await trialagents.save([{role:'sponsors', kind:'create_record', values:{name:'From sandbox'}}])
        await trialagents.email.send({sender:'trialagents',to:['test@example.invalid'],subject:'Browser cancellation',text:'Test only'})
        out.textContent = (await trialagents.query('sponsors')).rows[0].data.name
      }
    ` },
  }, { workspace: w })
  assert.equal(draft.status, 200)
  const { url, appId } = draft.body as {url:string; appId:string}
  await page.goto(url)
  const inner = page.frameLocator('iframe[title="Browser sponsors"]').frameLocator('iframe[title="App content"]')
  await inner.getByText('owner', { exact:true }).waitFor()
  assert.ok(await inner.getByRole('button').isDisabled())
  await page.getByLabel('Team access after publication').selectOption('viewer')
  await page.getByRole('button', { name:'Review publication' }).click()
  await page.getByText('name (write)', { exact:false }).waitFor()
  await page.getByRole('button', { name:'Publish app' }).click()
  await page.waitForURL(base + '/apps/' + appId + '?workspaceId=' + w)
  await inner.getByRole('button').click()
  await inner.getByText('From sandbox').waitFor()
  const outgoing = page.getByRole('status').filter({ hasText: 'Browser cancellation' })
  assert.match(await outgoing.innerText(), /test@example.invalid/)
  await outgoing.getByRole('button', { name: 'Cancel' }).click()
  await page.getByText('Email cancelled', { exact: true }).waitFor()
  const published = page.url()
  await open('templates','App templates')
  assert.equal(await page.locator('.catalog-grid article').count(),16)
  await page.getByRole('button',{name:'Build from a table'}).click()
  await page.getByLabel('App name').fill('Company tracker')
  await page.getByRole('combobox',{name:'Table',exact:true}).selectOption(tables.companies.id)
  // Installation commits a schema change, navigates to a new document and then
  // fetches the app's role. Verify each step before interacting with the tracker.
  const installation = page.waitForResponse(response => {
    const req = response.request()
    return req.url() === base + '/api/platform' && req.method() === 'POST' &&
      req.postDataJSON().op === 'confirm_workspace_change'
  })
  await page.getByRole('button',{name:'Install app'}).click()
  const receipt = await installation
  assert.equal(receipt.status(), 200, errors.join(', '))
  assert.ok(installedId, 'Installation returned no app id')
  await page.waitForURL(base + '/apps/' + installedId + '?workspaceId=' + w)
  await page.getByText('Company tracker', {exact: true}).first().waitFor()
  const addRecord = page.getByRole('button',{name:'Add record'})
  await addRecord.or(page.getByRole('alert')).first().waitFor()
  assert.deepEqual(errors, [], 'Tracker startup: ' + errors.join(', '))
  await addRecord.click()
  await page.locator('.standard-view form input').first().fill('Tracker sponsor')
  await page.getByRole('button',{name:'Save record'}).click()
  await page.getByRole('cell',{name:'Tracker sponsor'}).waitFor()
  user = member
  await page.goto(published)
  await inner.getByText('viewer', { exact:true }).waitFor()
  assert.ok(await inner.getByRole('button').isDisabled())
  await open('access','Profile')
  assert.equal(await page.getByRole('tab', { name: 'Subscription' }).count(), 0)
  // On phones the drawer occupies most of the viewport. It must not cover
  // the landing screen, a chosen destination or the project creation form.
  user = owner
  await page.setViewportSize({ width: 390, height: 844 })
  const drawer = page.locator('#ty-navigation-drawer')
  const expand = page.getByRole('button', { name: 'Expand navigation' })
  await expand.waitFor()
  await page.goto(base + '/?tab=home')
  await page.getByText('Study tracker', {exact:false}).first().waitFor()
  await expand.click()
  await drawer.getByRole('button', { name: 'Database', exact: true }).click()
  await drawer.waitFor({ state: 'hidden' })
  await page.getByText('Browser company', {exact:true}).first().waitFor()
  await expand.click()
  await drawer.getByRole('button', { name: 'New', exact:true }).click()
  await drawer.getByRole('menuitem', { name: 'Project' }).click()
  await drawer.waitFor({ state: 'hidden' })
  await page.getByRole('textbox', {name:'Name',exact:true}).waitFor()
  await page.setViewportSize({ width: 1360, height: 900 })
  await drawer.waitFor()
  for (const op of ['read_account_home', 'read_account_schema', 'read_database_table', 'read_workspace_activity',
    'read_access_grid', 'prepare_workspace_change', 'confirm_workspace_change', 'read_subscription', 'list_members',
    'list_invitation_resources', 'prepare_change', 'commit_change']) assert.ok(ops.includes(op), op)
  assert.deepEqual(errors, [])
})
