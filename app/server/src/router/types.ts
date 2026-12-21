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
  organization?: string | null   // the organization name the account was created with
  csrf?: string            // website: the token of this session, compared on writes
}

// What the host does with the shared account system (5.2): the Platform never writes it.
export type Accounts = {
  saveName: (userId: string, firstName: string, lastName: string) => Promise<void>
  support: (caller: Caller, subject: string, message: string) => Promise<string>
  // An Enterprise request to the TrialAgents team (their sales inbox); support is the fallback.
  sales?: (caller: Caller, message: string) => Promise<void>
}

// What the host provides (integration/intel-app/adapter.ts).
export type Platform = {
  db: Database
  origin: string           // https://platform.trialagents.com
  brand: string
  frameUrl: string         // the app frame document (12.3), under /api/platform/file/
  accounts: Accounts
  billing?: Billing
  transport?: import('../services/transport.js').ConnectorTransport
}

export type Request = { op: string; approvalToken?: string; input?: Record<string, unknown>; workspace?: string; requestId?: string; csrf?: string }
export type Response = { status: number; body: unknown }

export type Context = {
  platform: Platform
  db: Database
  caller: Caller           // for a public operation without a session: the anonymous caller
  session: Session         // the caller as the data core knows it
  workspaceId: string      // '' for account operations
  requestId: string
  approval?: { tokenId: string }   // a panel approval token that was presented and is valid (13.2 item 2)
}

export type Operation = {
  scope: 'account' | 'workspace'
  write?: boolean          // needs the CSRF token on the website
  website?: boolean        // refused for every caller but a person on the website
  public?: boolean         // answers without a signed-in caller
  status?: number          // the status of a successful answer when it is not 200
  run: (context: Context, input: Record<string, any>) => Promise<unknown>
}
