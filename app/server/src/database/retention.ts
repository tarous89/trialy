// Daily Phase 7 retention. Keep catalog tombstones so audit rows can still
// resolve names. Never cascade a physical drop into a live dependency.
import { randomUUID } from 'node:crypto'
import type { Database } from '../db/database.js'
import { schemaChange } from '../catalog/change.js'
import { hasColumn, linkTable, type Column } from '../catalog/types.js'
import { workerTx } from '../services/scope.js'
import { logChange } from './schema-steps.js'
const expired = "archived_at<now()-interval '90 days' and deleted_at is null"
export async function expireSchema(db: Database, only?: string) {
  const spaces = await db.run(
    'select id,schema_name from platform.workspaces where ($1::uuid is null or id=$1) and archived_at is null',
    [only ?? null],
  )
  for (const { id, schema_name } of spaces) {
    const w = String(id),
      s = String(schema_name)
    if (!/^ws_[a-f0-9]+$/.test(s)) throw Error('Invalid schema')
    const [present] = await db.run(`select to_regclass('${s}._merges') is not null as known`)
    const due = present.known ? ` or exists(select 1 from ${s}._merges where expires_at<=now())` : ''
    const [pending] = await workerTx(db, (tx) =>
      tx.unsafe(
        `select 1 where exists(select 1 from platform.columns where workspace_id=$1 and ${expired})
     or exists(select 1 from platform.tables where workspace_id=$1 and ${expired})${due}`,
        [w],
      ),
    )
    if (!pending) continue
    await schemaChange(db, w, { principal: 'system', userId: 'system', requestId: randomUUID() }, async (c) => {
      const { tx } = c
      await tx.unsafe("set local statement_timeout='60s'")
      if (present.known) {
        const merges = await tx.unsafe(
          `select request_id,description->>'source' as source,description->>'rows' as rows,restored_at from ${s}._merges where expires_at<=now()`,
        )
        for (const m of merges) {
          if (m.rows === 'true' && !m.restored_at) {
            const [t] = await tx.unsafe(
              'select physical_name from platform.tables where id=$1 and deleted_at is null',
              [m.source],
            )
            if (t) {
              await tx.unsafe(
                `delete from ${s}._project_rows p using ${s}._merge_map m,${s}.${t.physical_name} r where m.request_id=$1 and p.table_id=$2 and p.row_id=m.old_id and r.id=m.old_id and r._archived_at is not null`,
                [m.request_id, m.source],
              )
              await tx.unsafe(
                `delete from ${s}.${t.physical_name} r using ${s}._merge_map m where m.request_id=$1 and r.id=m.old_id and r._archived_at is not null`,
                [m.request_id],
              )
            }
          }
          for (const rel of ['_merge_map', '_recovery', '_merges'])
            await tx.unsafe(`delete from ${s}.${rel} where request_id=$1`, [m.request_id])
        }
      }
      const columns = await tx.unsafe(
        `select f.*,t.physical_name as parent from (select * from platform.columns where workspace_id=$1 and ${expired}) f
     join platform.tables t on t.id=f.table_id and t.deleted_at is null where not exists(select 1 from platform.app_binding_columns b where b.column_id=f.id)
     order by f.derivation is null`,
        [w],
      )
      for (const f of columns) {
        const col = { ...f, physical: f.physical_name } as unknown as Column
        if (col.multiple && col.kind === 'relationship') await tx.unsafe(`drop table ${s}.${linkTable(col)}`)
        else if (hasColumn(col)) await tx.unsafe(`alter table ${s}.${f.parent} drop column ${col.physical}`)
        await tx.unsafe(
          "update platform.columns set deleted_at=now(),key='retired_'||replace(id::text,'-','') where id=$1",
          [f.id],
        )
        await tx.unsafe('update platform.tables set version=version+1 where id=$1', [f.table_id])
        await logChange(c, 'schema.column.expire', String(f.table_id), { column: f.id }, { kind: 'retention' })
      }
      const tables = await tx.unsafe(
        `select * from platform.tables t where workspace_id=$1 and ${expired}
    and not exists(select 1 from platform.app_bindings where table_id=t.id)
    and not exists(select 1 from platform.columns where target_table_id=t.id and table_id<>t.id and deleted_at is null)`,
        [w],
      )
      for (const t of tables) {
        const lists = await tx.unsafe(
          "select physical_name from platform.columns where table_id=$1 and multiple and kind='relationship' and deleted_at is null",
          [t.id],
        )
        for (const l of lists) await tx.unsafe(`drop table ${s}.l_${String(l.physical_name).slice(2)}`)
        await tx.unsafe(`drop table ${s}.${t.physical_name}`)
        await tx.unsafe(`delete from ${s}._project_rows where table_id=$1`, [t.id])
        await tx.unsafe(`delete from ${s}._rev where table_id=$1`, [t.id])
        await tx.unsafe('update platform.columns set deleted_at=now() where table_id=$1', [t.id])
        await tx.unsafe(
          "update platform.tables set deleted_at=now(),key='retired_'||replace(id::text,'-','') where id=$1",
          [t.id],
        )
        await logChange(c, 'schema.table.expire', String(t.id), {}, { kind: 'retention' })
      }
    })
  }
}
