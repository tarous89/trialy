import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { mkdir } from 'node:fs/promises'
import express from 'express'
import helmet from 'helmet'
import { chromium } from 'playwright'
import { host, closeHost } from '../host.js'
import { homeScenario } from '../ops-home-scenario.js'
import { platformFor } from '../router-host.js'
import { route } from '../../../app/server/src/router/route.js'
import { platformFrontDoor } from '../../../src/server/platform-front-door.js'

after(closeHost)

// The page and its files come from the real front door, behind the same helmet layer as the deployed
// server, so the browser applies the response policies people get. Only the API is answered here.
test('template previews load under the deployed response policies', async t => {
  const { db } = await host()
  const { owner } = await homeScenario(db)
  const platform = platformFor(db, {})
  const mode = process.env.PLATFORM_WEB_MODE
  process.env.PLATFORM_WEB_MODE = 'intel'
  const app = express()
  app.use(helmet({ contentSecurityPolicy: { directives: { defaultSrc: ["'self'"], scriptSrc: ["'self'"] } } }))
  app.use(platformFrontDoor())
  const server = app.listen(0, '127.0.0.1')
  await new Promise(resolve => server.once('listening', resolve))
  t.after(() => {
    server.closeAllConnections()
    server.close()
    if (mode === undefined) delete process.env.PLATFORM_WEB_MODE
    else process.env.PLATFORM_WEB_MODE = mode
  })
  const browser = await chromium.launch({ executablePath: process.env.PLATFORM_CHROMIUM || undefined })
  t.after(() => browser.close())
  const base = 'https://platform.trialagents.com'
  const local = 'http://127.0.0.1:' + (server.address() as AddressInfo).port
  const page = await browser.newPage({ viewport: { width: 1360, height: 900 } })
  page.setDefaultTimeout(8000)
  const errors: string[] = []
  page.on('pageerror', e => errors.push(e.message))
  // The sandbox drops alert(): the Data Room sample announces that it sends nothing.
  page.on('console', m => { if (m.type() === 'error' && !m.text().startsWith("Ignored call to 'alert()'")) errors.push(m.text()) })
  await page.route('**/*', async r => {
    const req = r.request(), url = new URL(req.url())
    if (url.origin !== base) return r.abort()
    if (url.pathname === '/api/platform' && req.method() === 'POST') {
      const result = await route(platform, owner, { ...req.postDataJSON(), csrf: req.headers()['x-csrf-token'] })
      return r.fulfill({ status: result.status, json: result.body })
    }
    if (url.pathname.startsWith('/api/')) return r.fulfill({ json: {} })
    return r.fulfill({ response: await r.fetch({ url: local + url.pathname + url.search, headers: { host: url.host } }) })
  })
  const shots = process.env.PLATFORM_SCREENSHOTS
  const shot = async (name: string) => {
    if (!shots) return
    await mkdir(shots, { recursive: true })
    await page.screenshot({ path: path.join(shots, name + '.png') })
  }
  await page.goto(base + '/?tab=templates')
  const cards = page.locator('.catalog-grid article')
  await cards.first().waitFor()
  const names = await cards.locator('h2').allInnerTexts()
  assert.equal(names.length, 16)
  for (const name of names) {
    await page.getByRole('button', { name: 'View ' + name, exact: true }).click()
    const view = page.getByRole('dialog', { name, exact: true })
    // The app itself is drawn in the dialog, over a full-size screenshot shown while it loads.
    const drawn = view.locator('iframe')
    await drawn.contentFrame().locator('body *:visible').first().waitFor()
    assert.ok((await drawn.contentFrame().locator('body').innerText()).trim().length > 100, name + ' is empty')
    assert.equal(await view.locator('img').evaluate((i: HTMLImageElement) => i.decode().then(() => i.naturalWidth)), 1440)
    if (name === names[0]) await shot('template-view')
    await view.getByRole('button', { name: 'Preview', exact: true }).click()
    const demo = page.getByTitle(name + ' interactive preview').contentFrame()
    await demo.locator('body *:visible').first().waitFor()
    assert.ok((await demo.locator('body').innerText()).trim().length > 100, name + ' preview is empty')
    if (name === names[0]) await shot('template-preview')
    await page.getByRole('button', { name: 'Close preview' }).click()
    await view.getByRole('button', { name: 'Close', exact: true }).click()
  }
  assert.deepEqual(errors, [])
  // Opened on its own, a preview still runs without this site's origin.
  const answer = await page.goto(base + '/platform-assets/catalog/life.contracts.html')
  assert.match(answer!.headers()['content-security-policy'], /sandbox allow-scripts/)
  assert.equal(await page.evaluate(() => origin), 'null')
})
