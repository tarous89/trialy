// The TrialAgents Platform in the Intel app (TECHNICAL_SCOPE.md section 4, Appendix D): the
// shared database client, the shared accounts and sessions, Stripe and the public origin.
// Staged to app/lib/platform/adapter.ts by scripts/stage-app.mjs; edit it in the Platform
// repository, not in Intel.
import { createHash, createHmac } from 'node:crypto'
import net from 'node:net'
import path from 'node:path'
import { getSql } from '@/db'
import postgres from 'postgres'
import { configureClient } from '@/db/client-config.mjs'
import { authenticatedUser, SESSION_COOKIE } from '@/app/lib/auth'
import { stripeRequest } from '@/app/lib/stripe'
import { sendContactNotification } from '@/app/lib/email'
import { Database, type Sql } from './server/src/db/database.mjs'
import { databaseGuard, platformLogin } from './server/src/db/activation.mjs'
import { applySchema } from './server/src/workspace/provision.mjs'
import { route } from './server/src/router/route.mjs'
import { handleStripeEvent, type Billing } from './server/src/account/billing.mjs'
import { stripeConfig } from './server/src/account/stripe-config.mjs'
import type { Caller, Platform, Request as OperationRequest, Response as OperationResponse } from './server/src/router/types.mjs'
import './server/src/ops/index.mjs'

export const PLATFORM_ORIGIN = 'https://platform.trialagents.com'
export const platformEnabled = () => process.env.PLATFORM_ENABLED === 'true'
// The routing rehearsal never accepts a grant, starts a worker or opens a database.
export const platformDiscoveryEnabled = () => platformEnabled() || process.env.PLATFORM_ENABLED === 'preview'

// The key behind CSRF tokens. PLATFORM_CONTEXT_KEY when set; otherwise derived from a
// secret the Intel service already has, so that no new variable is required and no
// constant is written in the code (the convention of the sibling apps).
function derived(label: string): string {
  const secret = process.env.PLATFORM_CONTEXT_KEY?.trim() || process.env.MCP_INTERNAL_SERVICE_TOKEN?.trim() || process.env.DATABASE_URL?.trim()
  if (!secret) throw Object.assign(new Error('The Platform is not configured'), { status: 503 })
  return createHmac('sha256', secret).update(label).digest('base64url')
}

// One flight per request needs TCP no-delay on the database sockets (DECISIONS.md B1).
// Apply this option only to a dedicated pool. Never mutate the sibling client's socket factory.
type SocketOptions = { host: string[]; port: number[]; path?: string }
const noDelaySocket = ({ host, port, path: unixPath }: SocketOptions) => new Promise<net.Socket>((resolve, reject) => {
  const socket = unixPath ? net.connect(unixPath) : net.connect({ host: host[0], port: port[0], noDelay: true })
  socket.once('connect', () => resolve(socket))
  socket.once('error', reject)
})

type State = { platform: Platform; ready: Promise<void> | null; check: () => Promise<void> }
const globalPlatform = globalThis as typeof globalThis & { trialagentsPlatform?: State }

const stripe: Billing['stripe'] = {
  async request(pathname, form, idempotencyKey) {
    const response = await stripeRequest(pathname, form
      ? { method: 'POST', body: new URLSearchParams(form), headers: { 'Content-Type': 'application/x-www-form-urlencoded', ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}) }, signal: AbortSignal.timeout(15_000) }
      : { signal: AbortSignal.timeout(15_000) })
    if (!response.ok) throw Object.assign(new Error('Stripe refused the request'), { status: 502 })
    return response.json()
  },
}

function build(): State {
  const login = platformLogin()
  const sql = login ? configureClient(postgres(login, {
    max: 3, idle_timeout: 20, connect_timeout: 10, prepare: false, onnotice: () => {},
  })) : getSql()
  if (login) (sql.options as unknown as { socket?: unknown }).socket ??= noDelaySocket
  const db = new Database(sql as unknown as Sql)
  const config = stripeConfig()
  const platform: Platform = {
    db, origin: PLATFORM_ORIGIN, brand: 'TrialAgents', frameUrl: '/api/platform/file/frame',
    accounts: {
      // The person's name lives in Intel's shared account record (5.2).
      async saveName(userId, firstName, lastName) {
        await sql`UPDATE users SET first_name=${firstName}, last_name=${lastName}, updated_at=now() WHERE id=${userId}`
        sessions.clear()
      },
      async support(caller, subject, message) {
        const name = [caller.firstName, caller.lastName].filter(Boolean).join(' ') || caller.email
        await sendContactNotification({ name, email: caller.email, message: `[TrialAgents Platform] ${subject}\n\n${message}`, interest: 'general', formType: 'support', source: 'platform_app_support', page: PLATFORM_ORIGIN + '/?tab=access&settings=support' })
        return createHash('sha256').update(caller.userId + Date.now()).digest('hex').slice(0, 32)
      },
      // Enterprise requests reach the admins as TrialAgents Platform sales interest.
      async sales(caller, message) {
        const name = [caller.firstName, caller.lastName].filter(Boolean).join(' ') || caller.email
        await sendContactNotification({ name, email: caller.email, message: `[TrialAgents Platform] Enterprise plan request\n\n${message}`, interest: 'general', formType: 'sales', source: 'platform_sales', page: PLATFORM_ORIGIN + '/?tab=access&settings=subscription' })
      },
    },
    billing: config ? { stripe, origin: PLATFORM_ORIGIN } : undefined,
  }
  return { platform, ready: null, check: databaseGuard(db) }
}

// The schema is applied once per process, lazily, under its own advisory lock, so a page
// served before the worker thread has started cannot fail on a missing table.
export async function platform(): Promise<Platform> {
  const state = (globalPlatform.trialagentsPlatform ??= build())
  await state.check()
  state.ready ??= applySchema(state.platform.db, path.join(process.cwd(), 'app/lib/platform/server/schema')).catch(error => { state.ready = null; throw error })
  await state.ready
  return state.platform
}

// Session lookup (5.2): authenticatedUser is one query; its answer is kept for at most
// 30 seconds, keyed by the hash of the session token, so a sign-out or a password change
// takes effect on the Platform within 30 seconds.
const SESSION_CACHE_MS = 30_000
const SESSION_CACHE_ENTRIES = 2_000
type Account = { id: string; email: string; firstName: string; lastName: string; organization?: string | null }
const sessions = new Map<string, { until: number; account: Account | null }>()
type CookieRequest = { cookies: { get(name: string): { value: string } | undefined } }

export async function websiteCaller(request: CookieRequest): Promise<Caller | null> {
  const token = request.cookies.get(SESSION_COOKIE)?.value
  if (!token) return null
  const key = createHash('sha256').update(token).digest('hex')
  let hit = sessions.get(key)
  if (!hit || hit.until < Date.now()) {
    const account = await authenticatedUser(request, true)
    if (sessions.size >= SESSION_CACHE_ENTRIES) sessions.delete(sessions.keys().next().value as string)
    hit = { until: Date.now() + SESSION_CACHE_MS, account }
    sessions.set(key, hit)
  }
  if (!hit.account) return null
  const { id, email, firstName, lastName, organization } = hit.account
  // The CSRF token of this session: an HMAC of the session, never the session itself.
  const csrf = createHmac('sha256', derived('trialagents-platform-csrf')).update(key).digest('base64url')
  return { userId: id, email, firstName: firstName ?? '', lastName: lastName ?? '', organization: organization ?? null, principal: 'person', channel: 'website', csrf }
}

// One operation for a caller the route has authenticated.
export async function runPlatform(caller: Caller | null, request: OperationRequest): Promise<OperationResponse> {
  // The router supplies a validated UUID. Neither the operation name nor database
  // exception text is safe to copy into the shared application log.
  return route(await platform(), caller, request, (_error, requestId) => console.error('[platform] request failed', requestId))
}

// The Stripe webhook branch (5.4): true when the event was the Platform's.
export async function platformWebhook(event: { id?: string; type?: string; data?: { object?: Record<string, unknown> } }): Promise<boolean> {
  const { db, billing } = await platform()
  return billing ? handleStripeEvent(db, billing, event) : false
}

import { readFile } from 'node:fs/promises'
import { introspectAccessToken } from '@/app/lib/oauth-server'
import { platformResource, oauthIssuer, OAUTH_SCOPE } from '@/app/lib/oauth-config'
import { platformHttp, protectedResource } from './mcp/http.mjs'

type Host='claude'|'chatgpt'
async function authorize(token:string,audience:string){
  if (!platformEnabled()) return null
  const info=await introspectAccessToken(token)
  if(!info.active || !info.sub || !String(info.scope).split(' ').includes(OAUTH_SCOPE) || info.resource!==audience)return null
  const [user]=await getSql()`SELECT id,email,first_name AS "firstName",last_name AS "lastName" FROM users WHERE id=${info.sub}`
  return user??null
}
const handlers:Partial<Record<Host,(request:Request)=>Promise<Response>>>={}
export const platformMetadata=(host:Host)=>protectedResource(oauthIssuer()+'/oauth/intel',platformResource(host==='chatgpt'))
export function platformMcp(host:Host,request:Request){
  const handle=handlers[host]??=platformHttp({host,authorize,run:runPlatform,audience:platformResource(host==='chatgpt'),
    readWidget:()=>readFile(path.join(process.cwd(),'public/platform-assets/'+host+'-workspace.html'),'utf8')})
  return handle(request)
}
