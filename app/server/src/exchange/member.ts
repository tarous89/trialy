import { randomUUID } from 'node:crypto'
import { z } from 'zod'
import { define } from '../router/route.js'
import { definePreviews, type PreviewKind } from '../previews/core.js'
import { invalid, notFound, forbidden } from '../db/errors.js'
import { member, typeAccess, checksum, fail, type Database, type Actor } from './core.js'
import * as x from './external-exchange.js'
import { listExchangeQuestions } from './exchange-rooms.js'
import { redactExchangeLinks } from './exchange-email.js'
import { workerTx } from '../services/scope.js'
import { retryKey, keyReused } from '../records/retry.js'

async function checked<T>(run: () => Promise<T>) {
  try {
    return await run()
  } catch (e) {
    if (e instanceof z.ZodError) return invalid(e.issues[0].message)
    throw e
  }
}
const fingerprint = (value: unknown) =>
  checksum(
    JSON.stringify(value, (_, v) =>
      v && typeof v === 'object' && !Array.isArray(v)
        ? Object.fromEntries(
            Object.keys(v)
              .sort()
              .map((k) => [k, v[k]]),
          )
        : v,
    ),
  )
const kinds: Record<string, Omit<PreviewKind, 'family'>> = {}
for (const schema of x.exchangeOperations) {
  kinds[schema.shape.kind.value] = {
    ttlMinutes: 15,
    prepare: (c, input) =>
      checked(() =>
        member(c, true, async (db, a, w) => {
          const op = schema.parse(input)
          const appId = await x.exchangeOperationApp(db, w, op)
          if (db.app && db.app !== appId) return forbidden()
          const review = await x.exchangeReview(db, a, w, op)
          const warning =
            'A shared version remains available to the recipient even if its document permissions change. Remove it from the exchange or revoke access to stop sharing.'
          const shown = {
            ...review,
            review,
            ...(['create_exchange_group', 'share_exchange_documents', 'replace_exchange_document'].includes(op.kind)
              ? { warning, effect: review.effect + ' ' + warning }
              : {}),
          }
          return {
            operation: { ...op, reviewHash: fingerprint(review), nativeVersion: db.scope?.version ?? null },
            appId,
            shown: a.origin === 'human' ? shown : redactExchangeLinks(shown),
          }
        }),
      ),
    apply: (c, { reviewHash, nativeVersion, ...input }, preview) =>
      checked(() =>
        member(
          nativeVersion
            ? { ...c, session: { ...c.session, appId: preview.appId, nativeVersion: String(nativeVersion) } }
            : c,
          true,
          async (db, a, w) => {
            const op = schema.parse(input)
            if ((await x.exchangeOperationApp(db, w, op)) !== preview.appId || (db.app && db.app !== preview.appId))
              return forbidden()
            if (fingerprint(await x.exchangeReview(db, a, w, op)) !== reviewHash)
              fail(409, 'preview_changed', 'The exchange changed. Review it again.')
            const result = await x.commitExchangeOperation(db, { ...a, actionConfirmed: true }, w, op, {
              previewId: preview.id,
              channel: c.caller.channel, token:c.approval?.tokenId,
            })
            if (op.kind === 'create_exchange_group') {
              const snapshot = op.config.typeId ? (await typeAccess(db, a, w, op.config.typeId)).type : null
              await db.query('update platform.exchange_groups set form_snapshot=$2,mode=$3 where id=$1', [
                result.groupId,
                JSON.stringify(snapshot),
                x.exchangeMode(op.config),
              ])
            }
            return a.origin === 'human' ? result : redactExchangeLinks(result)
          },
        ),
      ),
  }
}
definePreviews('workspace', kinds)
const reads: Record<string, (db: Database, a: Actor, w: string, i: any) => Promise<unknown>> = {
  list_exchanges: x.listExchanges,
  list_exchange_submissions: x.listExchangeSubmissions,
  list_exchange_messages: x.listExchangeMessages,
  list_exchange_responses: x.listExchangeResponses,
  list_exchange_questions: listExchangeQuestions,
  read_exchange_series: x.exchangeSeries,
  read_exchange_email_default: x.exchangeEmailDefault,
  prepare_exchange_email: x.prepareExchangeEmailBatch,
  read_exchange_emails: x.readExchangeEmails,
  preview_exchange_content: x.previewExchangeContent,
  list_exchange_notifications: (d, a, w, i) => x.listExchangeNotifications(d, a, w, !!i.markRead),
}
for (const [name, fn] of Object.entries(reads))
  define({
    [name]: {
      scope: 'workspace',
      write: ['prepare_exchange_email', 'list_exchange_notifications', 'list_exchange_messages'].includes(name),
      run: (c, i) =>
        checked(() =>
          member(c, name === 'prepare_exchange_email', async (d, a, w) => {
            const result = await fn(d, a, w, i)
            return a.origin === 'human' ? result : redactExchangeLinks(result)
          }),
        ),
    },
  })
define({
  send_exchange_update: {
    scope:'workspace',write:true,run:(c,i)=>checked(()=>member(c,true,async(db,a,w)=>{
      if(!c.caller.channel.startsWith('conversation-'))return forbidden()
      const {requestKey:_key,...message}=i
      const schema=x.exchangeOperations.find(s=>s.shape.kind.value===i.kind)
      if(!schema||!['invite_exchange','publish_exchange_clarification','publish_exchange_answer','reply_exchange','reply_exchanges'].includes(i.kind))return invalid('Choose an invitation or a message to send')
      const op=schema.parse(message)
      if(('notify' in op && !op.notify)||('records' in op && op.records))return invalid('Review non-send changes separately')
      await x.exchangeOperationApp(db,w,op)
      // One send per key: the claim, the message and its emails commit together.
      const key=retryKey(c.session,'exchange',i.requestKey,op)
      const row=[w,a.userId,key?.scope,key?.key]
      if(key&&!(await db.query('insert into platform.request_keys(workspace_id,user_id,scope,key,digest) values($1,$2,$3,$4,$5) on conflict do nothing returning key',[...row,key.digest])).rows.length){
        const [seen]=(await db.query('select digest,result from platform.request_keys where workspace_id=$1 and user_id=$2 and scope=$3 and key=$4',row)).rows
        if(seen?.digest!==key.digest)return keyReused()
        return {status:'already_sent',replayed:true,...seen.result}
      }
      const sent=redactExchangeLinks(await x.commitExchangeOperation(db,{...a,actionConfirmed:true},w,op,{channel:c.caller.channel,request:c.requestId})) as any
      if(key)await db.query('update platform.request_keys set result=$5::jsonb where workspace_id=$1 and user_id=$2 and scope=$3 and key=$4',[...row,JSON.stringify({
        kind:op.kind,messageId:sent.messageId,groupId:sent.groupId,messageIds:sent.messages?.map((m:any)=>m.messageId),exchangeIds:sent.exchanges?.map((e:any)=>e.id??e.exchangeId)})])
      return sent
    }))
  },
  // A send is a separate operation. It grants no ability to confirm a preview.
  send_exchange_email: {
    scope: 'workspace',
    write: true,
    run: (c, i) =>
      checked(() =>
        member(c, true, async (db, a, w) => {
          if (c.caller.channel.startsWith('panel-') && !c.approval) return forbidden('Approve this send in the panel')
          const schema = x.exchangeOperations.find((s) => s.shape.kind.value === 'send_exchange_email')!
          const op = schema.parse({ kind: 'send_exchange_email', batchId: i.batchId, digest: i.digest })
          await x.exchangeOperationApp(db, w, op)
          return x.commitExchangeOperation(db, { ...a, actionConfirmed: true }, w, op, {
            channel: c.caller.channel,
            request: c.requestId,token:c.approval?.tokenId,
          })
        }),
      ),
  },
  reject_external: {
    scope: 'workspace',
    write: true,
    website: true,
    run: (c, i) =>
      member(c, true, async (d, a, w) => {
        i = { ...i, objectKind: i.kind ?? i.objectKind }
        const table =
          i.objectKind === 'exchange_file'
            ? 'exchange_files'
            : i.objectKind === 'exchange_submission'
              ? 'exchange_submissions'
              : invalid('Unknown item')
        const [g] = (
          await d.query(
            'select g.* from platform.' +
              table +
              ' t join platform.exchanges e on e.id=t.exchange_id join platform.exchange_groups g on g.id=e.group_id where t.id=$1 for update of g',
            [i.objectId],
          )
        ).rows
        if (!g) return notFound()
        await x.reviewAuthority(d, a, w, g.app_id)
        if (typeof i.reason !== 'string' || !i.reason.trim() || i.reason.length > 1000)
          return invalid('Please provide a reason')
        await d.query(
          'insert into platform.external_rejections(id,workspace_id,object_kind,object_id,reason,rejected_by) values ($1,$2,$3,$4,$5,$6) on conflict do nothing',
          [randomUUID(), w, i.objectKind, i.objectId, i.reason, a.userId],
        )
        return { rejected: true }
      }),
  },
  list_shared_with_me: {
    scope: 'account',
    website: true,
    run: (c) =>
      workerTx(c.db, async (tx) => ({
        items: await tx.unsafe(
          `
 with mine as (select email from platform.external_identities where user_id=$1)
 select o.name organization,g.title,case when g.content is not null then 'update' else g.kind end kind,
 case when e.expires_at<=now() then 'ended' else 'active' end state,e.expires_at as "endDate",'/exchange#'||e.link_token link
 from platform.exchanges e join platform.exchange_groups g on g.id=e.group_id
 join platform.workspaces w on w.id=e.workspace_id join platform.organizations o on o.id=w.org_id
 where exists(select 1 from mine where e.recipient_emails ? mine.email) and e.revoked_at is null and not g.archived and w.archived_at is null
 and (g.app_id is null or exists(select 1 from platform.apps a where a.id=g.app_id and a.archived_at is null and a.deleted_at is null))
 and (g.kind<>'room' or e.expires_at is null or e.expires_at>now())
 union all select o.name,a.name,'app',case when s.accepted_by is null then 'invited' else 'active' end,s.expires_at,'/shared-app?id='||s.id
 from platform.app_shares s join platform.apps a on a.id=s.app_id join platform.workspaces w on w.id=s.workspace_id join platform.organizations o on o.id=w.org_id
 where s.kind='guest' and (s.accepted_by=$1 or (s.accepted_by is null and lower(s.email) in (select email from mine))) and s.revoked_at is null
 and (s.expires_at is null or s.expires_at>now()) and a.archived_at is null and a.deleted_at is null and w.archived_at is null order by 1,2`,
          [c.caller.userId],
        ),
      })),
  },
})
