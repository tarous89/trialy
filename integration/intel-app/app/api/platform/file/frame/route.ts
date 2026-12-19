import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { platformEnabled } from '@/app/lib/platform/adapter'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// The only document the website embeds. No session data or app source in this response.
export async function GET(request: Request) {
  if (!platformEnabled()) return new Response('Unavailable', { status: 404 })
  const html = await readFile(path.join(process.cwd(), 'public/platform-assets', new URL(request.url).searchParams.get('runtime') === 'compat' ? 'compat.html' : 'native.html'), 'utf8')
  const policy = /http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)?.[1]
  if (!policy) return new Response('Unavailable', { status: 503 })
  return new Response(html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Cache-Control': 'public, max-age=0, must-revalidate',
    'Content-Security-Policy': policy + "; frame-ancestors 'self'; sandbox allow-scripts",
    'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer',
  } })
}
