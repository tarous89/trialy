import type { Database } from '../db/database.js'
import { workerTx } from './scope.js'

export async function maintain(db: Database) {
  return workerTx(db, async (tx) => {
    await tx.unsafe(`with expired as (
      delete from platform.blobs where id in (select id from platform.blobs where not committed and
        created_at<now()-interval '1 hour' order by created_at for update skip locked limit 20)
        returning workspace_id,size), totals as (
      select w.org_id,sum(e.size) as n from expired e join platform.workspaces w on w.id=e.workspace_id group by w.org_id)
      update platform.organizations o set storage_used=greatest(0,storage_used-t.n) from totals t where o.id=t.org_id`)
    await tx.unsafe(`update platform.connector_calls set status='unknown',payload=null,lease=null,lease_until=null
      where status='running' and lease_until<now()`)
    await tx.unsafe(`delete from platform.connector_reviews where expires_at<now()`)
    await tx.unsafe(`delete from platform.approval_tokens where expires_at<now()`)
    await tx.unsafe(`delete from platform.request_keys where created_at<now()-interval '7 days'`)
    await tx.unsafe(`delete from platform.previews where expires_at<now()-interval '7 days' and (result->>'status') is distinct from 'applying'`)
    const [stats] = await tx.unsafe(`select
      (select count(*) from platform.email_outbox where status='queued' and not_before<now()-interval '2 minutes') as email,
      (select count(*) from platform.document_versions where extraction='pending' and created_at<now()-interval '30 minutes') as extraction,
      (exists(select 1 from platform.document_versions where extraction='pending' and (lease_until is null or lease_until<now())) or exists(select 1 from platform.previews where kind='schema_change' and consumed_at is not null and result->>'status'='applying')) as heavy`)
    return stats
  })
}

export async function measure(db: Database) {
  const workspaces = await db.run('select id,schema_name from platform.workspaces')
  for (const w of workspaces) {
    if (!/^ws_[0-9a-f]+$/.test(String(w.schema_name))) throw Error('Invalid workspace schema')
    await workerTx(db, (tx) =>
      tx.unsafe(
        `insert into platform.service_metrics
      select $1,(now() at time zone 'utc')::date,count(*),pg_total_relation_size('${w.schema_name}._audit'),
      coalesce((select sum(size) from platform.blobs where workspace_id=$1),0)+
      coalesce((select sum(octet_length(content)) from platform.app_blobs where workspace_id=$1),0)
      from ${w.schema_name}._audit on conflict(workspace_id,day) do update set
      audit_bytes=excluded.audit_bytes,audit_rows=excluded.audit_rows,file_bytes=excluded.file_bytes`,
        [w.id],
      ),
    )
  }
  // Acquire the same row lock as claim_storage before computing a fresh total.
  for (const o of await db.run('select id from platform.organizations')) {
    await workerTx(db, async (tx) => {
      const locked = await tx.unsafe('select id from platform.organizations where id=$1 for update skip locked', [o.id])
      if (!locked.length) return
      await tx.unsafe(
        `update platform.organizations set storage_used=(
        select coalesce(sum(bytes),0) from (
          select b.size as bytes from platform.blobs b join platform.workspaces w on w.id=b.workspace_id where w.org_id=$1
          union all select octet_length(b.content) from platform.app_blobs b join platform.workspaces w on w.id=b.workspace_id where w.org_id=$1
        ) files) where id=$1`,
        [o.id],
      )
    })
  }
}
