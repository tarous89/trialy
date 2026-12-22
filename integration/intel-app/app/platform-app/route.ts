import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { NextRequest } from 'next/server'
import { PLATFORM_ORIGIN, platformEnabled } from '@/app/lib/platform/adapter'
export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The TrialAgents Platform on platform.trialagents.com: proxy.ts rewrites "/" and the page
// routes of the single-page app here. The page signs visitors in through /auth when the API
// answers 401. Scripts come from this origin only; frames only from the app frame route and the
// template previews (self-contained documents in a sandboxed frame).
const csp = (origin: string) => ["default-src 'self'", "script-src 'self'", "style-src 'self' 'unsafe-inline'", "img-src 'self' data: blob:", "font-src 'self' data:",
  "connect-src 'self'", `frame-src ${origin}/api/platform/file/frame ${origin}/platform-assets/catalog/`, "object-src 'none'", "base-uri 'none'", "form-action 'self'", "frame-ancestors 'self'"].join('; ')
let page: Promise<string> | undefined

export async function GET(request: NextRequest) {
  if (!platformEnabled()) return new Response('Unavailable', { status: 404 })
  const host = (request.headers.get('x-forwarded-host')?.split(',')[0] ?? request.headers.get('host') ?? '').trim().toLowerCase().replace(/:\d+$/, '')
  if (process.env.NODE_ENV === 'production' && host !== new URL(PLATFORM_ORIGIN).host) return Response.redirect(PLATFORM_ORIGIN + '/', 308)
  page ??= readFile(path.join(process.cwd(), 'public/platform-assets/platform.html'), 'utf8').catch(error => { page = undefined; throw error })
  return new Response(await page, { headers: {
    'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'private, no-store', 'Content-Security-Policy': csp(process.env.NODE_ENV === 'production' ? PLATFORM_ORIGIN : request.nextUrl.origin),
    'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff', 'X-Robots-Tag': 'noindex' } })
}
