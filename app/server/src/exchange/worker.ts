import { randomUUID } from 'node:crypto'
import type { Database } from '../db/database.js'
import { stateOf } from '../db/errors.js'
import { openContext } from '../records/context.js'
import { workerTx } from '../services/scope.js'
import { bridge } from './core.js'
import { sweepExchangeDeadlines, dispatchExchangeNotifications } from './external-exchange.js'
import { runScheduledExchangeBatches } from './exchange-email.js'
import { runExchangeDigests, sweepExchangeRooms, syncExchangeTracking } from './exchange-rooms.js'

// Reuse the reserved-connection transaction so tracked records use the normal
// compiler, validation and audit even in the worker's one-connection pool.
export async function runExchangeJobs(db: Database, report?: (error: unknown) => void) {
  const targets = await workerTx(db, async (tx) => {
    await tx.unsafe("delete from platform.external_rates where window_start<now()-interval '1 day'")
    await tx.unsafe('delete from platform.exchange_verifications where coalesce(session_expires_at,expires_at)<now()')
    await tx.unsafe(`with abandoned as (
    update platform.exchange_files f set removed_at=coalesce(removed_at,now()) where f.blob_id is not null
    and f.slot is null and f.submission_id is null and (f.removed_at is not null or
     (f.created_at<now()-interval '30 days' and not exists(select 1 from platform.exchange_drafts d where d.exchange_id=f.exchange_id and d.updated_at>now()-interval '30 days')))
    and not exists(select 1 from platform.exchange_file_acceptances a where a.file_id=f.id) returning blob_id)
    update platform.blobs set committed=false where id in (select blob_id from abandoned)`)
    await tx.unsafe(`with removed as materialized (
    select f.id,f.blob_id from platform.exchange_files f join platform.blobs b on b.id=f.blob_id
     where f.removed_at is not null and not b.committed for update of f),
   detached as (update platform.exchange_files f set blob_id=null from removed r where f.id=r.id returning r.blob_id),
   deleted as (delete from platform.blobs where id in (select blob_id from detached) returning workspace_id,size),
   totals as (select w.org_id,sum(d.size) n from deleted d join platform.workspaces w on w.id=d.workspace_id group by w.org_id)
   update platform.organizations o set storage_used=greatest(0,storage_used-t.n) from totals t where o.id=t.org_id`)
    await tx.unsafe(`update platform.exchange_emails e set status=m.status,provider_id=m.provider_id,attempts=m.attempts,
    sent_at=case when m.status in ('sent','delivered') then coalesce(e.sent_at,now()) else e.sent_at end,updated_at=now()
    from platform.email_outbox m where m.id=e.id and m.status in ('queued','sent','delivered','failed','complained','bounced','suppressed')
    and (e.status<>m.status or e.attempts<>m.attempts)`)
    return tx.unsafe(`select distinct w.id,w.org_id from platform.workspaces w join platform.exchange_groups g on g.workspace_id=w.id
    where w.archived_at is null and not g.archived and exists(select 1 from platform.exchanges e where e.group_id=g.id)`)
  })
  for (const row of targets) {
    const w = String(row.id),
      session = { userId: 'platform:exchange', principal: 'system' as const, requestId: randomUUID() }
    const args = {
      workspace: w,
      user: session.userId,
      principal: session.principal,
      request: session.requestId,
      write: true,
    }
    try {
      await db.approval(w, async (scoped) => {
        await scoped.request(args, [])
        const open = await openContext(scoped, session, w, { catalog: true, access: true })
        await scoped.transaction(async (tx) => {
          await tx.unsafe("select set_config('platform.args',$1,true)", [JSON.stringify(args)])
          await tx.unsafe('select platform.begin_request()')
          const [lock] = await tx.unsafe('select pg_try_advisory_xact_lock(hashtextextended($1,417)) as ok', [w])
          if (lock.ok) {
            const conn = bridge(tx, w, session.userId, {
              ...open,
              tx,
              manifest: {},
              user: session.userId,
              app: null,
              version: null,
            })
            await sweepExchangeDeadlines(conn)
            await sweepExchangeRooms(conn)
            await dispatchExchangeNotifications(conn)
            await syncExchangeTracking(conn)
            await tx.unsafe('savepoint scheduled_mail')
            try {
              const [blocked] = await tx.unsafe('select platform.exchange_budget_blocked() as blocked')
              if (!blocked.blocked) {
                await runScheduledExchangeBatches(conn)
                await runExchangeDigests(conn)
              }
            } catch (e) {
              if (stateOf(e) !== 'PV007') throw e
              await tx.unsafe('rollback to savepoint scheduled_mail')
              await tx.unsafe('set local role none')
              await tx.unsafe(
                `insert into platform.org_audit(org_id,principal,action)
        select $1,'system','exchange.email_limit' where not exists(select 1 from platform.org_audit
         where org_id=$1 and action='exchange.email_limit' and at>=date_trunc('day',now(),'UTC'))`,
                [row.org_id],
              )
            }
          }
          await tx.unsafe('set local role none')
        })
        await scoped.finishApproval(args, 'select 1')
      })
    } catch (error) {
      if (!report) throw error
      report(error)
    }
  }
}
