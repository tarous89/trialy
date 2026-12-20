import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'
import path from 'node:path'
import { readFile } from 'node:fs/promises'
import { newAccount, newWorkspace, host, asWorkspace, closeHost } from '../host.js'
import { caller, platformFor, call } from '../router-host.js'
import { external } from '../../../app/server/src/exchange/external.js'
import { errorResponse } from '../../../app/server/src/router/route.js'
after(closeHost)
test('recipient browser claims, returns through Shared with me, and loses the room immediately', async (t) => {
  const { db } = await host(),
    w = await newWorkspace(db),
    p = platformFor(db)
  p.transport = async () => {
    throw Error('Network disabled for tests')
  }
  const owner = caller({ userId: w.owner, email: w.owner + '@example.invalid', firstName: 'Test', lastName: 'Owner' })
  await db.run("insert into public.users(id,email,first_name,last_name) values ($1,$2,'Test','Owner')", [
    w.owner,
    owner.email,
  ])
  const account = caller(await newAccount(db))
  const invoke = async (op: string, input: any) => {
    const result = await call(p, owner, op, input, { workspace: w.workspaceId })
    assert.equal(result.status, 200, JSON.stringify(result.body).slice(0, 200))
    return result.body as any
  }
  const change = async (operation: any) => {
    const { id, digest } = await invoke('prepare_workspace_change', { operation })
    return invoke('confirm_workspace_change', { previewId: id, digest, confirmed: true })
  }
  const { groupId } = await change({
    kind: 'create_exchange_group',
    config: { title: 'Review package', summary: 'Confidential materials', kind: 'room', verifyEmail: true },
  })
  const {
    exchanges: [e],
  } = await change({ kind: 'invite_exchange', groupId, recipients: [{ emails: [account.email] }] })
  const browser = await chromium.launch({ executablePath: process.env.PLATFORM_CHROMIUM || undefined })
  t.after(() => browser.close())
  const page = await browser.newPage(),
    root = path.resolve('dist/platform-web'),
    errors: string[] = []
  page.setDefaultTimeout(7000)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route('**/*', async (r) => {
    const req = r.request(),
      url = new URL(req.url()),
      name = url.pathname
    if (url.origin !== p.origin) return r.abort()
    if (name === '/api/platform/file/frame') {
      const body = await readFile(path.join(root, 'compat.html'), 'utf8')
      return r.fulfill({
        contentType: 'text/html',
        body,
        headers: {
          'Content-Security-Policy':
            /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(body)![1] +
            "; frame-ancestors 'self'; sandbox allow-scripts",
        },
      })
    }
    if (name === '/api/platform/external') {
      if (req.headers().origin !== p.origin) errors.push('External request missing the website origin')
      try {
        return await r.fulfill({ json: (await external(p, account, req.postDataJSON())).body })
      } catch (e) {
        const res = errorResponse(e)
        return r.fulfill({ status: res.status, json: res.body })
      }
    }
    if (name === '/api/platform') {
      const { op, input } = req.postDataJSON(),
        res = await call(p, account, op, input)
      return r.fulfill({ status: res.status, json: res.body })
    }
    const asset = path.resolve(root, name.startsWith('/platform-assets/') ? name.slice(17) : 'platform.html')
    if (!asset.startsWith(root + path.sep)) return r.abort()
    return r.fulfill({ path: asset })
  })
  await page.goto(p.origin + '/exchange#' + e.url.split('#')[1])
  await page.getByLabel('Email address', { exact: true }).fill(account.email)
  await page.getByRole('button', { name: 'Send code' }).click()
  await page.locator('.xp-code').waitFor()
  const [{ text }] = await asWorkspace(db, w.workspaceId, (tx) =>
    tx.unsafe("select text from platform.exchange_emails where email_type='verification'"),
  )
  await page.locator('.xp-code').fill(String(text).match(/\b\d{6}\b/)![0])
  await page.getByRole('button', { name: 'Continue' }).click()
  await page.getByText('Confidential materials').first().waitFor()
  await page.evaluate(() => sessionStorage.clear())
  await page.goto(p.origin + '/shared')
  await page.getByRole('link', { name: 'Review package' }).click()
  await page.getByText('Confidential materials').first().waitFor()
  await change({ kind: 'revoke_exchange', exchangeId: e.id, reason: 'Ended' })
  await page.reload()
  await page.getByText('This link is unavailable').first().waitFor()
  const { templates } = await invoke('list_app_templates', {})
  const { appId } = await change({
    kind: 'install_app',
    templateId: templates.find((t: any) => t.name === 'Programs').id,
  })
  const review = await invoke('prepare_app_sharing', {
    appId,
    appVersion: 1,
    kind: 'public',
    mode: 'view',
    days: 7,
    reviewedSource: true,
  })
  const link = await invoke('confirm_app_service_review', {
    reviewId: review.id,
    digest: review.digest,
    confirmed: true,
  })
  await page.goto(link.url)
  await page.locator('iframe[aria-busy="false"]').waitFor({ timeout: 12000 })
  const surface = page.frameLocator('iframe[title="Programs"]').locator('#surface')
  assert.ok((await surface.innerText()).trim())
  await invoke('revoke_app_share', { shareId: link.id })
  await page.reload()
  await page.getByText('This share is unavailable').first().waitFor()
  assert.deepEqual(errors, [])
})
