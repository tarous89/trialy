// The Database screens: what they change. Every change is prepared, reviewed and
// confirmed through prepare_change and commit_change (ops/previews.ts); the kinds are
// registered here. Rows go through the record engine (records/save.ts), table edits
// through one schema change (catalog/change.ts).
import { definePreviews } from '../previews/core.js'
import { recordPreviews } from '../database/records.js'
import { viewPreviews } from '../database/views.js'
import { planPreview } from '../database/plans.js'
import { define } from '../router/route.js'
import { scoped } from '../services/scope.js'
import { readPreview } from '../previews/core.js'
import { notFound } from '../db/errors.js'
import { schemaPreviews } from '../database/schema-changes.js'

// create_record, update_record, bulk_records, database_changes
definePreviews('data', recordPreviews)
// create_view, update_view
definePreviews('data', viewPreviews)
// create_type, update_type, migrate_type, restore_archived_schema
definePreviews('data', { ...schemaPreviews, schema_change: planPreview })

define({
  schema_job: {
    scope: 'workspace',
    run: async (c, i) => {
      const p = await readPreview(c, i.previewId)
      if (!p?.consumed || p.kind !== 'schema_change') return notFound()
      return p.result
    },
  },
  schema_history: {
    scope: 'workspace',
    run: (c) =>
      scoped(c, false, async ({ tx, catalog, access }) => {
        if (access.orgRole !== 'owner' || access.assistant?.data === 'blocked')
          return { canManage: false, merges: [], archived: [] }
        const archived = [...catalog.tables.values()].flatMap((t) =>
          t.archived
            ? [{ table: t.id, label: t.label, column: '' }]
            : [...t.byId.values()]
                .filter((f) => f.archived)
                .map((f) => ({ table: t.id, label: t.label + ' · ' + f.label, column: f.key })),
        )
        await tx.unsafe('set local role none')
        const [available] = await tx.unsafe("select to_regclass('_merges') is not null as known")
        const merges = available.known
          ? await tx.unsafe(`select request_id as "requestId",expires_at as "expiresAt",
      description->>'source' as source,description->>'target' as target,
      case when description->>'tables'='true' then 'tables' when description->>'rows'='true' then 'rows' else 'columns' end as kind
      from _merges where restored_at is null and expires_at>now() order by expires_at desc limit 100`)
          : []
        return {
          canManage: true,
          archived,
          merges: merges.map((m) => ({ ...m, label: catalog.tables.get(String(m.source))?.label })),
        }
      }),
  },
})
