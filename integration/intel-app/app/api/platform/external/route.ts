import { NextRequest, NextResponse } from 'next/server'
import { PLATFORM_ORIGIN, platformEnabled, platform, websiteCaller } from '@/app/lib/platform/adapter'
export const runtime = 'nodejs'

// Every website operation of the TrialAgents Platform: {op, input, workspace, requestId}.
// ChatGPT and Claude use the MCP routes; an Authorization header is refused here.
const reply = (body: unknown, status = 200, requestId?: string) =>
  NextResponse.json(body, {
    status,
    headers: {
      'Cache-Control': 'private, no-store',
      Vary: 'Cookie',
      ...(requestId ? { 'X-Request-ID': requestId } : {}),
    },
  })
const refuse = (status: number, error: string, message: string) => reply({ error, message }, status)
const allowedOrigin = (request: NextRequest) =>
  request.headers.get('origin') === PLATFORM_ORIGIN ||
  (process.env.NODE_ENV !== 'production' && request.headers.get('origin') === request.nextUrl.origin)
const CAP = 35 * 1024 * 1024

async function readJson(request: NextRequest): Promise<unknown> {
  if (!request.headers.get('content-type')?.startsWith('application/json'))
    throw refuse(415, 'invalid_input', 'Use JSON')
  const reader = request.body?.getReader()
  if (!reader) throw refuse(400, 'invalid_input', 'Missing request body')
  let size = 0
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > CAP) {
      await reader.cancel()
      throw refuse(413, 'too_large', 'The request is too large')
    }
    chunks.push(value)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw refuse(400, 'invalid_input', 'Invalid JSON')
  }
}

import { external, limit, type ExternalRequest } from '@/app/lib/platform/server/src/exchange/external.mjs'
import { errorResponse } from '@/app/lib/platform/server/src/router/route.mjs'
import { createHash } from 'node:crypto'
export async function POST(request: NextRequest) {
  if (!platformEnabled()) return refuse(404, 'not_found', 'Not found')
  if (request.headers.has('authorization') || !allowedOrigin(request))
    return refuse(403, 'forbidden', 'Unexpected request origin')
  try {
    const p = await platform()
    const ip =
      request.headers.get('x-real-ip') ?? request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'unknown'
    await limit(p, 'external:' + createHash('sha256').update(ip).digest('hex'), 240, 900)
    const input = (await readJson(request)) as ExternalRequest
    const result = await external(p, await websiteCaller(request), input)
    if (Buffer.isBuffer(result.body))
      return new NextResponse(new Uint8Array(result.body), {
        headers: {
          ...result.headers,
          'Cache-Control': 'private, no-store',
          'Content-Security-Policy': "default-src 'none'; sandbox",
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
        },
      })
    return reply(result.body)
  } catch (e) {
    if (e instanceof NextResponse) return e
    const r = errorResponse(e)
    return reply(r.body, r.status)
  }
}
