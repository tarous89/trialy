// A stand-in for a chat host: it shows the built panel in a sandboxed frame, passes its tool
// calls to the server and hands over tool results, the way both hosts do.
import assert from 'node:assert/strict'
import { readFile, mkdir } from 'node:fs/promises'
import type { Browser } from 'playwright'
import type { Host } from '../assistant-client.js'

export const sizes = { desktop: { width: 1280, height: 900 }, phone: { width: 390, height: 844 } }
export type Size = keyof typeof sizes

export async function openPanel(browser: Browser, name: Host, size: Size, call: (tool: string, args: any) => Promise<any>, theme = 'light') {
  const html = await readFile('dist/platform-web/' + name + '-workspace.html', 'utf8')
  assert.ok(Buffer.byteLength(html) < 1400000)
  const shots = process.env.PLATFORM_SCREENSHOTS
  const page = await browser.newPage({ viewport: sizes[size], deviceScaleFactor: shots ? 2 : 1 })
  const ops: string[] = [],
    errors: string[] = []
  page.setDefaultTimeout(10000)
  page.on('pageerror', (e) => errors.push(e.message))
  await page.exposeFunction('invokePanel', (n: string, args: any) => {
    if (n !== 'platform_workspace_request') errors.push('model tool from the panel: ' + n)
    ops.push(args.op)
    return call(n, args)
  })
  // The panel is self-contained: any request to the network is an error.
  await page.route('**/*', (r) => {
    errors.push(r.request().url())
    return r.abort()
  })
  await page.route('https://host.test/', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html>' }))
  await page.goto('https://host.test/')
  await page.setContent(`<style>body{margin:0}</style><iframe title="Platform" sandbox="allow-scripts allow-forms" style="border:0;display:block;width:100vw;height:100vh"></iframe><script>
    const frame=document.querySelector('iframe')
    window.links=[];window.context=[]
    window.show=result=>frame.contentWindow.postMessage({jsonrpc:'2.0',method:'ui/notifications/tool-result',params:result},'*')
    addEventListener('message',async e=>{
     if(e.source!==frame.contentWindow)return
     const {id,method,params}=e.data
     const reply=result=>e.source.postMessage({jsonrpc:'2.0',id,result},'*')
     if(method==='ui/initialize')reply({protocolVersion:params.protocolVersion,hostInfo:{name:'Test host',version:'1'},hostCapabilities:{serverTools:{},openLinks:{},updateModelContext:{text:{}}},hostContext:{theme:'${theme}',displayMode:'inline',availableDisplayModes:['inline','fullscreen']}})
     else if(method==='ui/notifications/initialized')window.ready=true
     else if(method==='tools/call')reply(await invokePanel(params.name,params.arguments))
     else if(method==='ui/open-link'){window.links.push(params.url);reply({})}
     else if(method==='ui/update-model-context'){window.context.push(params);reply({})}
     else if(method==='ui/request-display-mode')reply({mode:params.mode})
    })
   </script>`)
  await page.evaluate((html) => {
    document.querySelector('iframe')!.srcdoc = html
  }, html)
  await page.waitForFunction(() => (window as any).ready)
  const frame = page.frameLocator('iframe').first()
  const button = (label: string | RegExp, exact = true) => frame.getByRole('button', { name: label, exact }).first()
  return {
    page,
    frame,
    ops,
    errors,
    button,
    show: (r: any) => page.evaluate((r) => (window as any).show(r), r),
    text: () => frame.locator('body').innerText(),
    /** Press a button that leaves for the website, and return the address it asked the host to open. */
    async link(label: string) {
      await page.evaluate(() => ((window as any).links = []))
      await button(label).click()
      await page.waitForFunction(() => (window as any).links.length)
      return page.evaluate(() => (window as any).links[0] as string)
    },
    context: () => page.evaluate(() => (window as any).context as any[]),
    async menu(label: string) {
      if (size === 'phone') await button('Menu').click()
      await frame.getByRole('navigation', { name: 'Screens' }).getByRole('button', { name: label, exact: true }).click()
      await frame.getByRole('heading', { level: 1 }).first().waitFor()
    },
    /** A picture for a person to look at, and a check that nothing is cut off at this width. */
    async shot(label: string) {
      await frame.getByText('Loading…', { exact: true }).waitFor({ state: 'detached' })
      const over = await frame.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth)
      assert.ok(over <= 1, `${name} ${size} ${label} is ${over}px too wide`)
      if (!shots) return
      await mkdir(shots, { recursive: true })
      const height = await frame.locator('html').evaluate((el) => el.scrollHeight)
      await page.setViewportSize({ ...sizes[size], height: Math.min(2600, Math.max(sizes[size].height, height)) })
      await page.screenshot({ path: `${shots}/${name}-${size}-${label}.png` })
      await page.setViewportSize(sizes[size])
    },
  }
}
