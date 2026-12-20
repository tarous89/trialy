import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright'
import { host, closeHost, newAccount } from '../host.js'
import { platformFor, caller, call } from '../router-host.js'
import { route } from '../../../app/server/src/router/route.js'
import type { Request } from '../../../app/server/src/router/types.js'
const { invoke } = await import('../../../mcp/' + 'tools.mjs')
after(closeHost)

test('both built panels use only private calls, publish once and link plan limits to settings', async (t) => {
  const browser = await chromium.launch({ executablePath: process.env.PLATFORM_CHROMIUM || undefined })
  t.after(() => browser.close())
  const { db } = await host(),
    platform = platformFor(db)
  for (const name of ['chatgpt', 'claude'] as const) {
    const user = caller(await newAccount(db))
    const workspace = ((await call(platform, user, 'initialize_account')).body as any).workspaces[0].id
    const run = (r: Request, panel: boolean) =>
      route(platform, { ...user, principal: name, channel: panel ? `panel-${name}` : `conversation-${name}` }, r)
    const origin = 'https://platform.trialagents.com'
    const html = await readFile('dist/platform-web/' + name + '-workspace.html', 'utf8')
    assert.ok(Buffer.byteLength(html) < 1400000)
    const page = await browser.newPage({ viewport: { width: 420, height: 740 } })
    const ops: string[] = [],
      errors: string[] = []
    page.setDefaultTimeout(10000)
    page.on('pageerror', (e) => errors.push(e.message))
    await page.exposeFunction('invokePanel', (n: string, args: Request) => {
      if (n !== 'platform_workspace_request') errors.push(n)
      ops.push(args.op)
      return invoke(n, args, run, origin)
    })
    await page.route('**/*', (r) => {
      errors.push(r.request().url())
      return r.abort()
    })
    await page.route('https://host.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
    await page.goto('https://host.test/')
    await page.setContent(`<iframe title="Platform" sandbox="allow-scripts" style="border:0;width:400px;height:690px"></iframe><script>
    const frame=document.querySelector('iframe')
    window.show=result=>frame.contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:result},'*')
    addEventListener('message',async e=>{
     if(e.source!==frame.contentWindow)return
     const {id,method,params}=e.data
     const reply=result=>e.source.postMessage({jsonrpc:'2.0',id,result},'*')
     if(method==='ui/initialize')reply({protocolVersion:params.protocolVersion,hostInfo:{name:'Test host',version:'1'},hostCapabilities:{serverTools:{},openLinks:{}},hostContext:{theme:'light',displayMode:'fullscreen'}})
     else if(method==='ui/notifications/initialized')window.ready=true
     else if(method==='tools/call')reply(await invokePanel(params.name,params.arguments))
     else if(method==='ui/open-link'){window.link=params.url;reply({})}
    })
   </script>`)
    await page.evaluate((html) => {
      document.querySelector('iframe')!.srcdoc = html
    }, html)
    await page.waitForFunction(() => (window as any).ready)
    const frame = page.frameLocator('iframe').first()
    const show = async (r: any) => page.evaluate((r) => (window as any).show(r), r)
    const draft = await invoke(
      'write_app',
      {
        workspace,
        name: 'Trial notes',
        manifest: { manifest: 2, runtime: 'native', entry: 'index.html', scope: 'workspace', roles: [] },
        files: { 'index.html': '<p>Notes</p>' },
      },
      run,
      origin,
    )
    page.on('console', (m) => {
      if (m.type() === 'error') console.log(m.text().slice(0, 200))
    })
    await show(draft)
    await frame.getByRole('button', { name: 'Approve and publish' }).click()
    await frame.getByText('App published', { exact: true }).waitFor()
    assert.deepEqual(ops, ['read_panel_preview', 'begin_approval', 'confirm_workspace_change'])
    await frame.getByText('View apps').click()
    await frame.getByRole('button', { name: /Trial notes/ }).click()
    await frame.getByText('This app opens on the website').waitFor()
    await show(await invoke('templates', { workspace }, run, origin))
    await frame.getByRole('button', { name: 'Review installation' }).first().waitFor()
    assert.equal(await frame.getByRole('button', { name: 'Review installation' }).count(), 16)
    await frame.getByRole('button', { name: 'Review installation' }).first().click()
    await frame.getByRole('button', { name: 'Approve and install' }).click()
    await frame.getByText('App installed', { exact: true }).waitFor()
    await frame.getByText('View apps').click()
    await frame.locator('.row').filter({ hasNotText: 'Trial notes' }).first().click()
    await frame
      .locator('iframe[aria-busy=false]')
      .waitFor()
      .catch(async (e) => {
        console.log(errors, ops, await frame.locator('body').innerText())
        throw e
      })
    assert.ok(ops.includes('native_call'))
    const limited = await invoke(
      'write_app',
      { workspace, manifest: {}, files: {} },
      async () => ({
        status: 402,
        body: { error: 'plan_limit', message: 'Your Free plan allows 3 apps.', details: { price: 1 } },
      }),
      origin,
    )
    await show(limited)
    await frame.getByText('Open account settings').click()
    await page.waitForFunction(() => (window as any).link)
    assert.equal(await page.evaluate(() => (window as any).link), origin + '/?tab=access&settings=account')
    assert.doesNotMatch(await frame.locator('body').innerText(), /price|checkout|upgrade|\$/i)
    assert.deepEqual(errors, [])
    await page.close()
  }
})
