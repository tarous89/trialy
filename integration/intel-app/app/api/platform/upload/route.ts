import type { NextRequest } from 'next/server'
import { randomUUID } from 'node:crypto'
import { platform, platformEnabled, PLATFORM_ORIGIN, websiteCaller } from '@/app/lib/platform/adapter'
import { upload, PART } from '@/app/lib/platform/server/src/services/documents.mjs'
import { errorResponse } from '@/app/lib/platform/server/src/router/route.mjs'
import { uuid, integer } from '@/app/lib/platform/server/src/home/input.mjs'

export const runtime = 'nodejs'
export async function POST(request: NextRequest) {
  if (!platformEnabled()) return new Response(null, { status: 404 })
  const caller = await websiteCaller(request)
  const origin = request.headers.get('origin')
  if (
    !caller?.csrf ||
    caller.csrf !== request.headers.get('x-csrf-token') ||
    (origin !== PLATFORM_ORIGIN && (process.env.NODE_ENV === 'production' || origin !== request.nextUrl.origin))
  )
    return new Response(null, { status: 403 })
  try {
    const q = request.nextUrl.searchParams,
      workspaceId = uuid(q.get('workspaceId'), 'workspaceId')
    const requestId = randomUUID(),
      host = await platform()
    const session = {
      userId: caller.userId,
      principal: caller.principal,
      requestId,
      ...(q.has('appId') && {
        appId: uuid(q.get('appId'), 'appId'),
        nativeVersion: uuid(q.get('versionId'), 'versionId'),
      }),
    }
    const reader = request.body?.getReader()
    if (!reader) return new Response(null, { status: 400 })
    const parts: Uint8Array[] = []
    let size = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > PART) {
        await reader.cancel()
        return new Response(null, { status: 413 })
      }
      parts.push(value)
    }
    const result = await upload(
      { db: host.db, platform: host, caller, requestId, workspaceId, session },
      { action: 'part', uploadId: q.get('uploadId'), offset: integer(q.get('offset'), 'offset', 0, 25 * PART) },
      Buffer.concat(parts),
    )
    return Response.json(result)
  } catch (error) {
    const r = errorResponse(error)
    return Response.json(r.body, { status: r.status })
  }
}
