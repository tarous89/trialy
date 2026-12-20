import { platform, platformEnabled } from '@/app/lib/platform/adapter'
import { receiveEvent } from '@/app/lib/platform/server/src/services/mail.mjs'
import { errorResponse } from '@/app/lib/platform/server/src/router/route.mjs'
export const runtime = 'nodejs'
export async function POST(request: Request) {
  if (!platformEnabled()) return new Response(null, { status: 404 })
  const reader = request.body?.getReader()
  if (!reader) return new Response(null, { status: 400 })
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > 262144) {
      await reader.cancel()
      return new Response(null, { status: 413 })
    }
    chunks.push(value)
  }
  try {
    const headers = Object.fromEntries(
      ['svix-id', 'svix-timestamp', 'svix-signature'].map((k) => [k, request.headers.get(k) ?? '']),
    )
    await receiveEvent((await platform()).db, Buffer.concat(chunks).toString('utf8'), headers)
    return Response.json({ received: true })
  } catch (error) {
    const r = errorResponse(error)
    return Response.json(r.body, { status: r.status })
  }
}
