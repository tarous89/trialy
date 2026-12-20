import type { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { platform, platformEnabled, websiteCaller } from '@/app/lib/platform/adapter'
import { documentPart } from '@/app/lib/platform/server/src/services/documents.mjs'
import { errorResponse } from '@/app/lib/platform/server/src/router/route.mjs'
import { uuid } from '@/app/lib/platform/server/src/home/input.mjs'
export const runtime = 'nodejs'
export async function GET(request: NextRequest, { params }: { params: Promise<{ versionId: string }> }) {
  if (!platformEnabled()) return new Response(null, { status: 404 })
  const caller = await websiteCaller(request)
  if (!caller) return new Response(null, { status: 401 })
  try {
    const host = await platform(),
      { versionId } = await params,
      requestId = randomUUID()
    const workspaceId = uuid(request.nextUrl.searchParams.get('workspaceId'), 'workspaceId')
    const c = {
      platform: host,
      db: host.db,
      workspaceId,
      requestId,
      caller,
      session: { userId: caller.userId, principal: caller.principal, requestId },
    }
    const first = await documentPart(c, versionId, 0)
    let offset = 0
    const stream = new ReadableStream<Uint8Array>({
      async pull(controller) {
        const part = offset === 0 ? first : await documentPart(c, versionId, offset)
        offset += part.bytes.length
        controller.enqueue(new Uint8Array(part.bytes))
        if (offset === first.size) controller.close()
      },
    })
    return new Response(stream, {
      headers: {
        'Cache-Control': 'private, no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Type': first.mime,
        'Content-Length': String(first.size),
        'Content-Security-Policy': "sandbox; default-src 'none'",
        'Content-Disposition': "attachment; filename*=UTF-8''" + encodeURIComponent(first.filename),
      },
    })
  } catch (error) {
    const r = errorResponse(error)
    return Response.json(r.body, { status: r.status })
  }
}
