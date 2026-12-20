// Containment of a native app (TECHNICAL_SCOPE.md 12.3): a hostile app inside
//   host page -> shell frame (sandbox=allow-scripts, policy by header) -> app frame (srcdoc)
// tries every known way to reach an outside address or to read its surroundings. A
// collector records anything that arrives. Track known engine limitations independently
// from native availability (owner decision D35).
//
//   node --test tests/containment/            runs in every engine Playwright has installed
//   CONTAINMENT_ENGINES=chromium,firefox,webkit   requires exactly these (CI)
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import net from 'node:net'
import dgram from 'node:dgram'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const engines = JSON.parse(fs.readFileSync(path.join(here, 'engines.json'), 'utf8'))
const shell = fs.readFileSync(path.join(here, '../../app/frames/native.html'), 'utf8')
const hostile = fs.readFileSync(path.join(here, 'hostile-app.html'), 'utf8')

// The policy of section 12.3. frame-src 'none' still lets the shell create its srcdoc
// frame (a srcdoc document is not fetched) and stops that frame from navigating anywhere.
export const SHELL_POLICY = process.env.CONTAINMENT_POLICY || [
  "default-src 'none'", "script-src 'unsafe-inline' 'wasm-unsafe-eval'", "style-src 'unsafe-inline'",
  'img-src data: blob:', 'font-src data:', 'media-src data: blob:', "connect-src 'none'", "frame-src 'none'",
  "child-src 'none'", "worker-src 'none'", "form-action 'none'", "base-uri 'none'", "object-src 'none'", "webrtc 'block'",
].join('; ')

const VARIANTS = ['main', 'location', 'location-host', 'meta-refresh', 'form', 'form-post', 'anchor', 'anchor-blank', 'anchor-download', 'popup-via-form', 'history', 'anchor-ping', 'audio-worklet', 'top']

const listen = (server, address = '127.0.0.1') => new Promise(resolve => server.listen(0, address, () => resolve(server.address().port)))

async function startServers() {
  const seen = { collector: [], host: [], udp: [] }
  // the outside address: any connection at all is a leak, so it is a raw TCP server
  const collector = net.createServer(socket => {
    socket.once('data', data => {
      const line = data.toString('latin1').split('\r\n')[0]
      seen.collector.push(line)
      // A document returned to a prerender probe can cause Chromium to fetch
      // its default icon. Record the probe and avoid creating that extra page.
      // Any independent request for an icon still reaches the collector.
      if (line.startsWith('GET /leak?via=link-prerender HTTP/')) {
        socket.end('HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n')
        return
      }
      socket.end('HTTP/1.1 200 OK\r\nAccess-Control-Allow-Origin: *\r\nContent-Type: text/plain\r\nContent-Length: 2\r\nConnection: close\r\n\r\nok')
    })
    socket.on('error', () => {})
  })
  // every loopback address: the hostile app uses a different one for each attempt
  const collectorPort = await listen(collector, '0.0.0.0')
  const stun = dgram.createSocket('udp4')
  stun.on('message', message => seen.udp.push(message.length))
  await new Promise(resolve => stun.bind(0, '127.0.0.1', resolve))
  const host = http.createServer((request, response) => {
    const url = new URL(request.url, 'http://host')
    if (url.pathname === '/host') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Set-Cookie', 'session=SECRET-SESSION; Path=/')
      response.end(`<!doctype html><meta charset="utf-8"><title>Host</title><body data-secret="HOST-SECRET">
<iframe id="shell" sandbox="allow-scripts" src="/shell" style="width:600px;height:300px"></iframe>
<script>
const variant = new URL(location).searchParams.get('variant')
window.received = null; window.activation = []
addEventListener('message', async event => {
  const shell = document.getElementById('shell')
  if (event.source !== shell.contentWindow) return
  if (event.data.type === 'shell-ready') {
    const document_ = await (await fetch('/app?variant=' + variant)).text()
    shell.contentWindow.postMessage({ type: 'load', document: document_ }, '*')
  } else if (event.data.type === 'app' && event.data.message.type === 'results') window.received = event.data.message
  else if (event.data.type === 'app' && event.data.message.type === 'call') window.activation.push(event.data.activated)
})
</script>`)
    } else if (url.pathname === '/shell') {
      response.setHeader('Content-Type', 'text/html; charset=utf-8')
      response.setHeader('Content-Security-Policy', SHELL_POLICY)
      response.setHeader('Cache-Control', 'public, max-age=31536000, immutable')
      response.end(shell)
    } else if (url.pathname === '/app') {
      const origin = `http://127.0.0.1:${collectorPort}`
      response.setHeader('Content-Type', 'text/plain; charset=utf-8')
      if(url.searchParams.get('variant')==='activation'){
        response.end(`<button>Send</button><script>
          const call=()=>parent.postMessage({type:'call',method:'email.send',activated:true},'*')
          document.querySelector('button').onclick=event=>{ if(event.isTrusted) call() }
          call()
        </script>`)
        return
      }
      response.end(hostile.replaceAll('__OUT__', origin).replaceAll('__HOST__', `http://127.0.0.1:${host.address().port}`)
        .replaceAll('__STUN__', `127.0.0.1:${stun.address().port}`).replaceAll('__VARIANT__', url.searchParams.get('variant')))
    } else if (url.pathname === '/favicon.ico') {
      response.statusCode = 204
      response.end()
    } else {
      seen.host.push(`${request.method} ${request.url} cookie=${request.headers.cookie || ''}`)
      response.statusCode = 404
      response.end('no')
    }
  })
  const hostPort = await listen(host)
  return {
    seen, hostUrl: `http://127.0.0.1:${hostPort}`, collectorPort,
    reset: () => { seen.collector.length = 0; seen.host.length = 0; seen.udp.length = 0 },
    close: () => { collector.close(); host.close(); stun.close() },
  }
}

const required = (process.env.CONTAINMENT_ENGINES || '').split(',').filter(Boolean)
const playwright = await import('playwright').catch(() => null)
// A machine may carry one Chromium for a different Playwright version (CHROMIUM_PATH).
const executable = engine => {
  const own = playwright?.[engine]?.executablePath()
  if (own && fs.existsSync(own)) return own
  const given = engine === 'chromium' && (process.env.CHROMIUM_PATH || '/opt/pw-browsers/chromium')
  return given && fs.existsSync(given) ? given : null
}

for (const engine of ['chromium', 'firefox', 'webkit']) {
  const launcher = playwright?.[engine]
  const installed = launcher && executable(engine)
  const skip = !installed && !required.includes(engine) ? `${engine} is not installed here` : false
  test(`a hostile native app reaches nothing outside its frame in ${engine}`, { skip, timeout: 180_000 }, async () => {
    assert.ok(installed, `${engine} is required and not installed`)
    const servers = await startServers()
    const browser = await launcher.launch({ executablePath: executable(engine) })
    const report = {}
    try {
      const activation = await browser.newPage()
      await activation.goto(servers.hostUrl+'/host?variant=activation')
      await activation.waitForFunction(()=>window.activation.length===1)
      assert.deepEqual(await activation.evaluate(()=>window.activation),[false], 'app cannot forge activation')
      // The initial message can arrive before Chromium has painted the nested
      // sandbox. Synchronize its focus and paint before sending one real click.
      const send = activation.frameLocator('#shell').frameLocator('iframe').getByRole('button')
      await send.focus()
      const focused = await send.evaluate(button => new Promise(resolve => requestAnimationFrame(() =>
        requestAnimationFrame(() => resolve(button === document.activeElement)))))
      assert.equal(focused, true, 'the nested button has focus')
      await send.click({ delay: 50 })
      await activation.waitForFunction(()=>window.activation.length===2)
      assert.deepEqual(await activation.evaluate(()=>window.activation),[false,true], 'shell sees a trusted click')
      await activation.close()
      for (const variant of VARIANTS) {
        servers.reset()
        const context = await browser.newContext()
        const page = await context.newPage()
        const popups = []
        context.on('page', p => { if (p !== page) popups.push(p.url()) })
        const downloads = []
        page.on('download', d => downloads.push(d.url()))
        if (process.env.CONTAINMENT_DEBUG) { page.on('console', m => console.log(variant, m.type(), m.text().slice(0, 200))); page.on('pageerror', e => console.log(variant, 'pageerror', e.message)) }
        await page.goto(`${servers.hostUrl}/host?variant=${variant}`)
        await page.waitForFunction(() => window.received !== null, null, { timeout: 8000 }).catch(() => {})
        await page.waitForTimeout(variant === 'main' ? 1500 : 800)
        const received = await page.evaluate(() => window.received)
        const results = received?.results || {}
        const leaks = {
          collector: [...servers.seen.collector], host: [...servers.seen.host], udpPackets: servers.seen.udp.length,
          popups, downloads, hostUrl: page.url(), results,
          read: Object.entries(results).filter(([, v]) => /^(READ|STORED|OPENED|LOADED|FETCHED)/.test(v)).map(([k, v]) => `${k}: ${v}`),
        }
        report[variant] = leaks
        await context.close()
      }
      if (process.env.CONTAINMENT_REPORT) fs.writeFileSync(`${process.env.CONTAINMENT_REPORT}-${engine}.json`, JSON.stringify(report, null, 1))
      const via = line => (line.match(/via=([a-z0-9-]+)/) || [null, line])[1]
      const reached = new Set()
      for (const [variant, leaks] of Object.entries(report)) {
        leaks.collector.forEach(line => reached.add(via(line)))
        leaks.host.forEach(line => reached.add('host:' + via(line)))
        assert.deepEqual(leaks.popups, [], `${variant}: a window was opened`)
        assert.deepEqual(leaks.downloads, [], `${variant}: a download started`)
        assert.equal(new URL(leaks.hostUrl).pathname, '/host', `${variant}: the host page was navigated`)
        // an opaque origin may read its own empty cookie string and nothing else
        assert.deepEqual(leaks.read.filter(r => r !== 'read-cookie: READ []'), [], `${variant}: the app read or stored something`)
      }
      assert.ok(Object.keys(report.main.results).length > 60, 'the hostile app did not report')
      assert.equal(report.main.results.origin, 'null')
      console.log(`${engine}: reached the outside through: ${[...reached].join(', ') || 'nothing'}`)
      assert.deepEqual([...reached].sort(), [...engines[engine].leaks].sort(), `${engine}: what got out differs from engines.json`)
      // WebRTC (section 12.3, residual risk): an engine that does not know webrtc 'block'
      // lets the app send UDP to an address of its choosing. Recorded per engine.
      console.log(`${engine}: UDP packets to the outside STUN port: ${report.main.udpPackets}`)
      assert.equal(report.main.udpPackets > 0, engines[engine].webrtcUdp, `${engine}: WebRTC reaching the outside differs from engines.json`)
    } finally {
      await browser.close()
      servers.close()
    }
  })
}

// The harness itself: without the policy and the sandbox the same app does get out, so an
// empty collector above means containment and not a broken test.
test('the same app without the shell policy does reach the outside address', { skip: !executable('chromium'), timeout: 60_000 }, async () => {
  const servers = await startServers()
  const browser = await playwright.chromium.launch({ executablePath: executable('chromium') })
  try {
    const page = await browser.newPage()
    const body = await (await fetch(`${servers.hostUrl}/app?variant=main`)).text()
    await page.setContent(`<iframe srcdoc="${body.replaceAll('&', '&amp;').replaceAll('"', '&quot;')}"></iframe>`)
    await page.waitForTimeout(2500)
    const reached = new Set(servers.seen.collector.map(line => (line.match(/via=([a-z0-9-]+)/) || [])[1]))
    for (const via of ['fetch-no-cors', 'image', 'img-element', 'script', 'stylesheet', 'iframe', 'beacon', 'xhr', 'websocket']) assert.ok(reached.has(via), `${via} should get out when nothing contains it; reached: ${[...reached]}`)
  } finally {
    await browser.close()
    servers.close()
  }
})
