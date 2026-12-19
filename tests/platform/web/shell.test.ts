import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import path from 'node:path'
import { chromium } from 'playwright'
import { host, closeHost } from '../host.js'
import { homeScenario } from '../ops-home-scenario.js'
import { platformFor } from '../router-host.js'
import { route } from '../../../app/server/src/router/route.js'

after(closeHost)

// Exercise the actual production bundle, operation router and PostgreSQL. Only
// the host identity, billing provider and the Next.js HTTP wrapper are simulated.
test('website on the rebuilt core', async t => {
  const { db } = await host()
  const { owner, member } = await homeScenario(db)
  const platform = platformFor(db, { prices: { startup: 'test-a', business: 'test-b' } })
  let user = owner
  const browser = await chromium.launch({ executablePath: process.env.PLATFORM_CHROMIUM || undefined })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  page.setDefaultTimeout(5000)
  const errors: string[] = []
  const ops: string[] = []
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
      if (result.status >= 400) errors.push(body.op + ' ' + JSON.stringify(result.body))
      return request.fulfill({ status: result.status, json: result.body })
    }
    const asset = pathname === '/' ? 'platform.html' : pathname.replace(/^\/platform-assets\//, '')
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
  await page.getByRole('switch', { name: 'Allow edits' }).click()
  await page.getByRole('button', { name: 'Add row' }).click()
  const row = page.getByRole('dialog', { name: 'Add row to Companies' })
  await row.getByLabel('Name').fill('Browser company')
  await row.getByRole('button', { name: 'Save row' }).click()
  await row.waitFor({ state: 'hidden' })
  await page.reload()
  await page.getByText('Browser company', { exact: true }).first().waitFor()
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
  assert.equal((await page.getByRole('link', {name:'Contact us'}).getAttribute('href'))?.startsWith('mailto:'), true)
  user = member
  await open('access','Profile')
  assert.equal(await page.getByRole('tab', { name: 'Subscription' }).count(), 0)
  for (const op of ['read_account_home', 'read_account_schema', 'read_database_table', 'read_workspace_activity',
    'read_access_grid', 'prepare_workspace_change', 'confirm_workspace_change', 'read_subscription', 'list_members',
    'list_invitation_resources', 'read_assistant_levels', 'prepare_change', 'commit_change']) assert.ok(ops.includes(op), op)
  assert.deepEqual(errors, [])
})
