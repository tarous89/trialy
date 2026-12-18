// The operation router (section 2, principle 1): the website, the panel and the
// model-visible tools all end in one table of operations with the same access checks.
import type { Database } from '../db/database.js'
import type { Billing } from '../account/billing.js'
import type { Session } from '../access/snapshot.js'

// How a request reached the Platform; recorded with approvals and sends (13.2).
export type Channel = 'website' | 'panel-chatgpt' | 'panel-claude' | 'conversation-chatgpt' | 'conversation-claude'

// The authenticated caller, resolved by the host before the router runs (5.1).
export type Caller = {
  userId: string
  email: string
  firstName: string
  lastName: string
  principal: 'person' | 'chatgpt' | 'claude'
  channel: Channel
  csrf?: string            // website: the token of this session, compared on writes
}

// What the host provides (integration/intel-app/adapter.ts).
export type Platform = {
  db: Database
  origin: string           // https://platform.trialagents.com
  brand: string
  billing?: Billing
}

export type Request = { op: string; input?: Record<string, unknown>; workspace?: string; requestId?: string; csrf?: string }
export type Response = { status: number; body: unknown }

export type Context = {
  platform: Platform
  db: Database
  caller: Caller
  session: Session         // the caller as the data core knows it
  workspaceId: string      // '' for account operations
  requestId: string
}

export type Operation = {
  scope: 'account' | 'workspace'
  write?: boolean          // needs the CSRF token on the website
  website?: boolean        // refused for every caller but a person on the website
  run: (context: Context, input: Record<string, any>) => Promise<unknown>
}
