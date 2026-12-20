import { randomUUID } from 'node:crypto'
import { forbidden, invalid, notFound } from '../db/errors.js'
import { operation } from '../router/route.js'
import type { Caller, Context, Platform } from '../router/types.js'
import { workerTx } from '../services/scope.js'
import type { Transaction } from '../db/database.js'
import { checksum, fail, id } from './core.js'
import { limit, type ExternalRequest } from './external.js'

export async function sharedApp(p: Platform, who: Caller | null, i: ExternalRequest) {
  const hash = i.token && /^[A-Za-z0-9_-]{43}$/.test(i.token) ? checksum(i.token) : null
  const shareId = who && id.safeParse(i.body?.shareId).success ? i.body.shareId : null
  if (!hash && !shareId) return notFound()
  const resolveShare = async (tx: Transaction) => {
    if (hash) {
      await tx.unsafe("select set_config('platform.external_token',$1,true)", [hash])
      const [index] = await tx.unsafe(
        'select workspace_id from platform.exchange_tokens where token_hash=$1 and share_id is not null',
        [hash],
      )
      if (!index) return notFound('This share is unavailable')
      await tx.unsafe("select set_config('platform.workspaces',$1,true)", ['{' + index.workspace_id + '}'])
    }
    const [s] = await tx.unsafe(
      `select s.*,a.name,exists(select 1 from platform.external_identities x where x.user_id=$3 and x.email=lower(s.email)) claimed
    from platform.app_shares s join platform.apps a on a.id=s.app_id join platform.workspaces w on w.id=s.workspace_id
    where (case when $1::text is not null then s.token_hash=$1 else s.id=$2 and s.kind='guest' end)
    and s.revoked_at is null and (s.expires_at is null or s.expires_at>now()) and a.archived_at is null and a.deleted_at is null and w.archived_at is null
    for update of s`,
      [hash, shareId, who?.userId ?? null],
    )
    if (!s) return notFound('This share is unavailable')
    if (s.kind === 'guest') {
      if (!who) return fail(401, 'unauthenticated', 'Sign in to accept this invitation')
      if (s.accepted_by ? who.userId !== s.accepted_by : !(s.claimed || (hash && who.email.toLowerCase() === s.email)))
        return forbidden('Use the account this invitation was sent to')
      if (!s.accepted_by) {
        if (i.path === '/shared-app/accept') {
          await tx.unsafe('update platform.app_shares set accepted_by=$1,accepted_at=now() where id=$2', [
            who.userId,
            s.id,
          ])
          s.accepted_by = who.userId
        } else if (i.path !== '/shared-app') return forbidden('Accept the invitation first')
      }
    }
    return s
  }
  const share = hash ? await p.db.transaction(resolveShare) : await workerTx(p.db, resolveShare)
  const appId = String(share.app_id),
    workspaceId = String(share.workspace_id),
    principal = share.kind === 'guest' ? 'guest' : 'link'
  if (principal === 'link') await limit(p, 'app:' + share.id, 60, 60)
  if (i.path === '/shared-app' || i.path === '/shared-app/accept')
    return {
      appId,
      workspaceId,
      name: share.name,
      accept: principal === 'guest' && !share.accepted_by,
      role: principal === 'link' ? 'viewer' : share.mode,
    }
  if (i.path !== '/shared-app/call') return notFound()
  const { op, input } = i.body ?? {}
  if (op !== 'open_native_app' && op !== 'native_call') return invalid('Unknown operation')
  if (
    op === 'native_call' &&
    ![
      'me',
      'schema',
      'query',
      'queryMany',
      'aggregate',
      'revision',
      ...(principal === 'guest' && share.mode === 'editor' ? ['save'] : []),
    ].includes(input?.method)
  )
    return forbidden()
  const userId = principal === 'guest' ? who!.userId : 'link:' + share.id
  const caller: Caller =
    principal === 'guest'
      ? who!
      : { userId, email: '', firstName: 'Visitor', lastName: '', principal: 'person', channel: 'website' }
  const c: Context = {
    caller,
    platform: p,
    db: p.db,
    workspaceId,
    requestId: randomUUID(),
    session: { appId, shareId: String(share.id), principal, userId },
  }
  const result: any = await operation(op)!.run(
    c,
    op === 'open_native_app'
      ? { appId }
      : { appId, versionId: input.versionId, method: input.method, args: input.args },
  )
  if (op === 'open_native_app')
    return {
      ...result,
      manifest: { ...result.manifest, documents: 'none', connectors: [], email: false, exchange: false },
    }
  return result
}
