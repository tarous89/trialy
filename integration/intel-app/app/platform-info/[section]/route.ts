import { platformInformation } from '@/app/lib/platform/shared/platform-information.mjs'

export const dynamic = 'force-dynamic'

export async function GET(_request: Request, context: { params: Promise<{ section: string }> }) {
  if (process.env.PLATFORM_ENABLED === 'false') return new Response(null, { status: 404 })
  const page = platformInformation((await context.params).section)
  if (!page) return new Response(null, { status: 404 })
  if ('location' in page) return Response.redirect(page.location, 302)
  return new Response(page.html, { headers: {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
  } })
}
