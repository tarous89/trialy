import { NextRequest, NextResponse } from 'next/server'
import { platform, platformEnabled } from '@/app/lib/platform/adapter'
import { emailResource } from '@/app/lib/platform/server/src/exchange/external.mjs'
export const runtime = 'nodejs'
async function handle(request: NextRequest, context: { params: Promise<{ parts: string[] }> }) {
  if (!platformEnabled()) return new NextResponse(null, { status: 404 })
  try {
    const { body, headers } = await emailResource(
      await platform(),
      (await context.params).parts,
      request.method === 'POST',
    )
    return new NextResponse(Buffer.isBuffer(body) ? new Uint8Array(body) : body, {
      headers: {
        ...headers,
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "default-src 'none'; form-action 'self'; frame-ancestors 'none'",
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      },
    })
  } catch {
    return new NextResponse('Link unavailable', { status: 404 })
  }
}
export { handle as GET, handle as POST }
