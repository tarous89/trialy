import { NextRequest, NextResponse } from 'next/server'
import { PLATFORM_ORIGIN, platformEnabled, runPlatform, websiteCaller } from '@/app/lib/platform/adapter'
export const runtime = 'nodejs'

// Every website operation of the TrialAgents Platform: {op, input, workspace, requestId}.
// ChatGPT and Claude use the MCP routes; an Authorization header is refused here.
const reply = (body: unknown, status = 200, requestId?: string) => NextResponse.json(body, { status, headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie', ...(requestId ? { 'X-Request-ID': requestId } : {}) } })
const refuse = (status: number, error: string, message: string) => reply({ error, message }, status)
const allowedOrigin = (request: NextRequest) => request.headers.get('origin') === PLATFORM_ORIGIN || (process.env.NODE_ENV !== 'production' && request.headers.get('origin') === request.nextUrl.origin)
const CAP = 24 * 1024 * 1024

async function readJson(request: NextRequest): Promise<unknown> {
  if (!request.headers.get('content-type')?.startsWith('application/json')) throw refuse(415, 'invalid_input', 'Use JSON')
  const reader = request.body?.getReader()
  if (!reader) throw refuse(400, 'invalid_input', 'Missing request body')
  let size = 0
  const chunks: Uint8Array[] = []
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > CAP) { await reader.cancel(); throw refuse(413, 'too_large', 'The request is too large') }
    chunks.push(value)
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw refuse(400, 'invalid_input', 'Invalid JSON') }
}

export async function POST(request: NextRequest) {
  if (!platformEnabled()) return refuse(404, 'not_found', 'Not found')
  try {
    if (request.headers.get('authorization')) return refuse(401, 'unauthenticated', 'Connect TrialAgents from the assistant')
    if (!allowedOrigin(request)) return refuse(403, 'forbidden', 'Unexpected request origin')
    const body = await readJson(request) as { op?: unknown; input?: unknown; workspace?: unknown; requestId?: unknown }
    if (!body || typeof body !== 'object' || typeof body.op !== 'string') return refuse(400, 'invalid_input', 'Name an operation')
    const caller = await websiteCaller(request)
    const answer = await runPlatform(caller, {
      op: body.op, input: body.input as Record<string, unknown> | undefined,
      workspace: typeof body.workspace === 'string' ? body.workspace : undefined,
      requestId: typeof body.requestId === 'string' ? body.requestId : undefined,
      csrf: request.headers.get('x-csrf-token') ?? undefined,
    })
    return reply(answer.body, answer.status)
  } catch (error) {
    if (error instanceof NextResponse) return error
    if (error instanceof Error && 'status' in error && error.status === 503)
      return refuse(503, 'unavailable', 'Platform is temporarily unavailable.')
    console.error('[platform] website request failed')
    return refuse(500, 'unavailable', 'TrialAgents could not complete the request. Try again.')
  }
}
