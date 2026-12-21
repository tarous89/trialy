// The router as a host would call it, for tests: a platform record with stand-ins for the
// shared account system and for Stripe, and callers made from test accounts.
import type { Database } from '../../app/server/src/db/database.js'
import { route } from '../../app/server/src/router/route.js'
import type { Caller, Platform, Response } from '../../app/server/src/router/types.js'
import '../../app/server/src/ops/index.js'

export const CSRF = 'token'

export function platformFor(db: Database, billing?: { sales?: (message: string) => void }): Platform {
  return {
    db, origin: 'https://platform.test', brand: 'TrialAgents', frameUrl: '/api/platform/file/frame?v=test',
    accounts: {
      saveName: async (userId, firstName, lastName) => { await db.run('update public.users set first_name = $2, last_name = $3 where id = $1', [userId, firstName, lastName]) },
      support: async () => 'support-1',
      ...(billing?.sales ? { sales: async (_caller: unknown, message: string) => { billing.sales!(message) } } : {}),
    },
    billing: billing && {
      origin: 'https://platform.test',
      stripe: { request: async path => (path === '/checkout/sessions' ? { url: 'https://stripe.test/checkout' } : {}) },
    },
  }
}

export const caller = (account: { userId: string; email: string; firstName: string; lastName: string }, extra: Partial<Caller> = {}): Caller =>
  ({ ...account, principal: 'person', channel: 'website', csrf: CSRF, ...extra })

export const call = (platform: Platform, who: Caller | null, op: string, input: Record<string, unknown> = {}, extra: { workspace?: string; csrf?: string } = {}): Promise<Response> =>
  route(platform, who, { op, input, workspace: extra.workspace, csrf: extra.csrf ?? CSRF }, error => { console.error(op, error) })
