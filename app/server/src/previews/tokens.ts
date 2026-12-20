import { createHash, randomBytes } from 'node:crypto'
import { fail, forbidden, invalid } from '../db/errors.js'
import { runInWorkspace } from '../records/context.js'
import type { Context } from '../router/types.js'

const hash = (s: string) => createHash('sha256').update(s).digest('hex')
const approvals = new Set([
  'commit_change',
  'confirm_workspace_change',
  'approve_workspace_change',
  'approve_waiting_review',
  'confirm_connector_review',
  'confirm_app_service_review',
  'send_email',
  'send_exchange_email',
])
const sends = new Set(['send_email', 'send_exchange_email'])
type Input = Record<string, any>
function binding(op: string, i: Input) {
  if (!approvals.has(op)) return forbidden()
  if (sends.has(op)) return hash(JSON.stringify([op, i]))
  if (typeof i.digest !== 'string' || !/^[0-9a-f]{64}$/.test(i.digest)) return invalid('Expected the review digest')
  return hash(JSON.stringify([op, i.previewId ?? null, i.reviewId ?? null, i.digest]))
}

export function beginApproval(c: Context, i: Input) {
  if (!c.caller.channel.startsWith('panel-')) return forbidden()
  const token = randomBytes(32).toString('base64url')
  const digest = binding(i.op, i.input ?? i)
  return runInWorkspace(c.db, c.session, c.workspaceId, { write: true }, () => ({
    args: { hash: hash(token), digest, channel: c.caller.channel },
    statements: [
      `with t as (insert into platform.approval_tokens(token_hash,workspace_id,user_id,digest,channel,expires_at)
      select a->>'hash',(a->>'workspace')::uuid,a->>'user',a->>'digest',a->>'channel',clock_timestamp()+interval '2 minutes'
      from (select platform.args() a) j returning 1) select to_json(count(*)) as r from t`,
    ],
    read: () => ({ approvalToken: token }),
  }))
}

// Claim in one conditional UPDATE. A failed operation also burns the token.
// The audit identifier is a second hash, never a usable bearer or its database key.
export async function claimApproval(c: Context, op: string, input: Input, token: unknown) {
  const refused = () => fail(403, 'approval_required', 'Review this change again in the panel')
  if (!c.caller.channel.startsWith('panel-') || typeof token !== 'string' || token.length !== 43) return refused()
  const key = hash(token),
    digest = binding(op, input)
  return runInWorkspace(c.db, c.session, c.workspaceId, { write: true }, () => ({
    args: { hash: key, digest, channel: c.caller.channel },
    statements: [
      `with t as (update platform.approval_tokens set used_at=clock_timestamp()
      where token_hash=platform.args()->>'hash' and workspace_id=(platform.args()->>'workspace')::uuid
      and user_id=platform.args()->>'user' and digest=platform.args()->>'digest' and channel=platform.args()->>'channel'
      and used_at is null and expires_at>clock_timestamp() returning 1) select to_json(count(*)) as r from t`,
    ],
    read: ([n]) => (Number(n) === 1 ? { tokenId: hash(key) } : refused()),
  }))
}
