// Maintain the existing public host and certificate during the Intel cutover.
// Serve the rebuilt site here. Forward only its API, shared sign-in and Next assets.
import express, { type RequestHandler } from 'express'
import { request as upstream } from 'node:https'
import { resolve } from 'node:path'

const host = 'platform.trialagents.com'
const origin = 'https://' + host
const pages = /^\/(?:apps\/[\w./-]{1,200}|shared-app|join-app|join|shared|collect|exchange|report-abuse)?\/?$/
const api = /^\/api\/platform(?:\/(?:upload|external(?:\/[a-zA-Z0-9_.-]+)*|file\/(?:frame|document\/[a-zA-Z0-9_-]+)|webhooks\/resend))?\/?$/
const auth = /^\/api\/auth\/(?:login|signup|logout|request-password-reset|reset-password)$/
const assets = /^\/_next\/static\/[a-zA-Z0-9_./%()[\]@~-]+$/
const csp = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; frame-src https://platform.trialagents.com/api/platform/file/frame https://platform.trialagents.com/platform-assets/catalog/; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'self'"
// Template previews are self-contained documents with inline scripts, which the site's own policy
// blocks. They get this policy instead: no network, and no access to this origin even when opened alone.
const preview = /^\/catalog\/[\w.-]+\.html$/
const previewCsp = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts"

export function platformRoute(path: string, method: string) {
  const read = method === 'GET' || method === 'HEAD'
  if (path.includes('..') || /%2e|%2f|%5c/i.test(path) || path.startsWith('//')) return
  if (read && pages.test(path)) return 'page'
  if (read && ['/auth','/forgot-password','/reset-password'].includes(path)) return 'signin'
  if (read && assets.test(path)) return 'static'
  if (method === 'POST' && auth.test(path)) return 'auth'
  if ((read || method === 'POST') && api.test(path)) return 'api'
}

export function platformFrontDoor(): RequestHandler {
  const router = express.Router()
  const root = resolve('dist/platform-web')
  // The shared signup form uses the full policy paths. Only forward the
  // fixed path, never a return address or the user's query string.
  router.get('/privacy-policy', (_req,res) => res.redirect(302,'https://trialagents.com/privacy-policy'))
  router.get('/terms-of-service', (_req,res) => res.redirect(302,'https://trialagents.com/terms-of-service'))
  // The shared sign-in shell references this script, but Platform isn't an
  // analytics host. Avoid returning the legacy SPA HTML as JavaScript.
  router.get('/analytics.js', (_req,res) => { res.type('js').send('/* Analytics disabled on Platform. */') })
  router.use('/platform-assets', (req, res, next) => {
    if (preview.test(req.path)) res.set('Content-Security-Policy', previewCsp)
    next()
  })
  router.use('/platform-assets', express.static(root, { index: false, redirect: false, fallthrough: false }))
  router.use((req, res, next) => {
    const route = platformRoute(req.path, req.method)
    if (!route) return next()
    if (route === 'page') {
      res.set({ 'Content-Security-Policy': csp, 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex',
        'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' })
      return res.sendFile('platform.html', { root })
    }
    if (route === 'auth' && (req.headers.origin !== origin || !req.is('application/json'))) {
      // Sign out accepts a same-origin POST with no body.
      if (req.path !== '/api/auth/logout' || req.headers.origin !== origin) return res.sendStatus(403)
    }
    // Intel's Next sign-in shell has inline bootstrap scripts. Preserve its own
    // headers instead of applying the older site's script policy to that page.
    if (route === 'signin') res.removeHeader('Content-Security-Policy')
    const headers: Record<string,string> = {}
    for (const key of ['accept','accept-language','content-type','content-length','origin','x-csrf-token','range','if-none-match','authorization']) {
      const value = req.get(key)
      if (value && route !== 'static') headers[key] = value
    }
    // Never forward unrelated cookies, arbitrary forwarding headers or a user-supplied host.
    const session = req.headers.cookie?.split(';').map(s => s.trim()).find(s => s.startsWith('intel_agent_session='))
    if (session && route !== 'static') headers.cookie = session
    const fail = () => {
      if (!res.headersSent) res.status(502).set('Cache-Control','no-store').end('Platform temporarily unavailable')
      else res.destroy()
    }
    const request = upstream({ hostname: 'intel.trialagents.com', port: 443, path: req.originalUrl,
      method: req.method, headers, timeout: 60000 }, response => {
      res.status(response.statusCode ?? 502)
      for (const key of ['content-type','content-length','content-security-policy','content-disposition','content-range',
        'accept-ranges','etag','vary','referrer-policy','x-content-type-options','x-request-id','x-frame-options','x-robots-tag']) {
        const value = response.headers[key]
        if (value) res.setHeader(key,value)
      }
      res.set('Cache-Control', route === 'static' ? response.headers['cache-control'] ?? 'no-cache' : 'private, no-store')
      if (route === 'auth') {
        const cookies = response.headers['set-cookie']?.filter(c => c.startsWith('intel_agent_session=') && !/;\s*domain=/i.test(c))
        if (cookies?.length) res.setHeader('Set-Cookie',cookies)
      }
      response.once('error',fail)
      response.pipe(res)
    })
    request.once('timeout',() => request.destroy())
    request.once('error',fail)
    res.once('close',() => { if (!res.writableEnded) request.destroy() })
    req.pipe(request)
  })
  return (req,res,next) => {
    if (process.env.PLATFORM_WEB_MODE !== 'intel' || req.hostname?.toLowerCase() !== host) return next()
    router(req,res,next)
  }
}
