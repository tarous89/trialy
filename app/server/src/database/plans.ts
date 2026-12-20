import { createHash } from 'node:crypto'
import { schemaChange, type SchemaChange } from '../catalog/change.js'
import { openContext, type Context as Open } from '../records/context.js'
import { scoped, workerTx } from '../services/scope.js'
import { fail, forbidden, invalid, PlatformError, stateOf } from '../db/errors.js'
import type { Database } from '../db/database.js'
import type { Table } from '../catalog/types.js'
import type { PreviewKind } from '../previews/core.js'
import { approvedBy } from './common.js'
import { isObject, uuid } from './input.js'
import { applyMerge, inspectMerge, mergeSpec, tableFor, type Step } from './merge.js'
import { provision, restore, reviewRestore } from './recovery.js'
import { alteration, type Action } from './alter.js'
import { logChange } from './schema-steps.js'

const merges = ['merge_rows', 'merge_tables', 'merge_columns']
const website = [...merges, 'archive_table', 'archive_column', 'unlink_tables', 'restore_merge']
const changed = () => fail(409, 'preview_changed', 'The data changed since review. Prepare a new plan.')
function authorize(open: Open, steps: Step[]) {
  const { catalog, access } = open
  if (access.archived || (access.assistant && access.assistant.data !== 'edit')) forbidden()
  for (const s of steps) {
    if (access.orgRole !== 'owner' && !['create_table', 'add_column'].includes(s.kind))
      forbidden('Only an organization owner can approve this change')
    const app =
      s.kind === 'create_table' ? s.appId : s.kind === 'add_column' ? tableFor(catalog, s.table).originAppId : null
    if (app && !catalog.apps.has(app)) invalid('Choose a workspace app')
    if (
      access.orgRole !== 'owner' &&
      (!app || access.apps.get(app)?.role !== 'owner' || catalog.apps.get(app)?.archived)
    )
      forbidden('Choose a table owned by your app')
  }
}
async function inspect(c: SchemaChange, open: Open, steps: Step[]) {
  const { tx, schema, workspaceId: w } = c,
    { catalog } = open
  authorize(open, steps)
  const actions: Action[] = [],
    refs = new Set<Table>(),
    checks: unknown[] = []
  const report: Step = { rows: 0, counts: {}, invalidValues: 0, uniquenessConflicts: 0, peopleGainingAccess: [] }
  const count = async (t: Table) => {
    if (report.counts[t.id] === undefined)
      report.counts[t.id] = Number((await tx.unsafe('select count(*) n from ' + schema + '.' + t.physical))[0].n)
  }
  for (const s of steps) {
    if (merges.includes(s.kind)) {
      const spec = mergeSpec(catalog, s)
      for (const t of spec.refs) refs.add(t)
      checks.push(await inspectMerge(tx, spec))
      if (spec.rows) report.rows = spec.absorb.length + 1
      if (spec.tables) {
        report.unmappedFields = spec.from.columns.filter((f) => !spec.map.has(f)).map((f) => f.key)
        // Compare the effective rights of members, including origin-app roles
        // and the precedence of per-person and team overrides.
        const members = await tx.unsafe(
          `select m.user_id from platform.workspace_members m where m.workspace_id=$1 and
      not exists(select 1 from platform.org_members o join platform.workspaces w on w.org_id=o.org_id where w.id=$1 and o.user_id=m.user_id and o.role='owner')
      and exists(select 1 from platform.tables t where t.id=$2 and case when t.origin_app_id is not null then
        coalesce((select role from platform.app_members where app_id=t.origin_app_id and user_id=m.user_id),(select team_default_role from platform.apps where id=t.origin_app_id))<>'none'
        else coalesce((select level from platform.table_access where workspace_id=$1 and (table_id=t.id or table_id is null) and (user_id=m.user_id or subject_kind='team')
        order by table_id is null,subject_kind='team' limit 1),'edit')<>'none' end)
      and not exists(select 1 from platform.tables t where t.id=$3 and case when t.origin_app_id is not null then
        coalesce((select role from platform.app_members where app_id=t.origin_app_id and user_id=m.user_id),(select team_default_role from platform.apps where id=t.origin_app_id))<>'none'
        else coalesce((select level from platform.table_access where workspace_id=$1 and (table_id=t.id or table_id is null) and (user_id=m.user_id or subject_kind='team')
        order by table_id is null,subject_kind='team' limit 1),'edit')<>'none' end) order by 1`,
          [w, spec.into.id, spec.from.id],
        )
        report.peopleGainingAccess = members.map((r) => r.user_id)
      }
      actions.push(async () => {
        await provision(c)
        return applyMerge(c, catalog, s)
      })
    } else if (s.kind === 'restore_merge') {
      const request = uuid(s.requestId ?? s.recoveryId, 'requestId')
      const info = await reviewRestore(c, catalog, request)
      for (const k of info.meta.refs) {
        const t = catalog.tables.get(k)
        if (t) refs.add(t)
      }
      report.rows = info.affected
      report.changed = info.changed
      report.fullRevert = !info.changed.length
      checks.push(info.changed)
      actions.push(() => restore(c, catalog, request))
    } else {
      if (s.kind !== 'create_table') await count(tableFor(catalog, s.table, s.kind === 'restore_table'))
      actions.push(await alteration(c, open, s, refs, report))
    }
  }
  for (const t of refs) await count(t)
  const ids = [...refs].map((t) => t.id)
  const views = await tx.unsafe(
    'select id,name,version from platform.views where table_id=any($1::uuid[]) order by id',
    ['{' + ids.join(',') + '}'],
  )
  report.views = views.map((v) => v.name)
  report.apps = [...catalog.apps.values()]
    .filter((a) => !a.archived && [...a.bindings.values()].some((b) => ids.includes(b.tableId)))
    .map((a) => a.name)
    .sort()
  if (!report.rows) report.rows = Object.values<number>(report.counts).reduce((a, b) => a + b, 0)
  report.estimatedMs = 25 * steps.length + Math.ceil(report.rows * 0.2)
  report.background = report.rows > 20000 || report.estimatedMs > 5000
  const digest = createHash('sha256')
    .update(
      JSON.stringify([checks, views.map((v) => [v.id, v.version]), report.invalidValues, report.peopleGainingAccess]),
    )
    .digest('hex')
  return { report, refs, actions, digest }
}

type Plan = {
  kind: 'schema_change'
  steps: Step[]
  schemaVersion: number
  accessVersion: number
  checks: string
  background: boolean
}
export const planPreview: Omit<PreviewKind, 'family'> = {
  prepare: async (ctx, op) => {
    const steps = op.steps as Step[]
    if (
      !Array.isArray(steps) ||
      !steps.length ||
      steps.length > 25 ||
      steps.some((s) => !isObject(s) || typeof s.kind !== 'string')
    )
      invalid('Give 1 to 25 schema steps')
    if (steps.length > 1 && steps.some((s) => merges.includes(s.kind) || s.kind === 'restore_merge'))
      invalid('Review each merge or recovery separately')
    return scoped(ctx, false, async (open) => {
      authorize(open, steps)
      const { tx, catalog, access } = open
      const version = op.schemaVersion ?? op.schema_version
      if (version !== undefined && version !== catalog.schemaVersion)
        fail(409, 'stale_version', 'The schema changed. Read it again.')
      await tx.unsafe("set local role none; set local statement_timeout='5s'")
      const { report, digest } = await inspect(
        {
          tx,
          schema: String((await tx.unsafe('select current_schema as s'))[0].s),
          workspaceId: ctx.workspaceId,
          role: '',
          actor: ctx.session,
          schemaVersion: catalog.schemaVersion,
        },
        open,
        steps,
      )
      return {
        operation: {
          kind: 'schema_change',
          steps,
          schemaVersion: catalog.schemaVersion,
          accessVersion: access.accessVersion,
          checks: digest,
          background: report.background,
        },
        shown: { websiteOnly: steps.some((s) => website.includes(s.kind)), impact: report },
      }
    })
  },
  apply: async (ctx, op, p) => {
    const plan = op as Plan,
      how = approvedBy(ctx, p.id)
    if (plan.background) return { status: 'applying', requestId: ctx.requestId, how }
    return execute(ctx.db, ctx.workspaceId, ctx.session, ctx.requestId, plan, how)
  },
}
async function execute(
  db: Database,
  w: string,
  session: Open['session'],
  requestId: string,
  plan: Plan,
  how: Step,
  job?: string,
) {
  const open = await openContext(db, session, w, { catalog: true, access: true })
  return schemaChange(db, w, { ...session, requestId }, async (c) => {
    const { tx, schema } = c
    await tx.unsafe(job ? "set local statement_timeout='60s'" : "set local statement_timeout='5s'")
    if (
      job &&
      !(
        await tx.unsafe("select 1 from platform.previews where id=$1 and result->>'status'='applying' for update", [
          job,
        ])
      ).length
    )
      return changed()
    const [v] = await tx.unsafe(
      'select w.access_version+o.access_version as a from platform.workspaces w join platform.organizations o on w.org_id=o.id where w.id=$1',
      [w],
    )
    if (
      c.schemaVersion !== plan.schemaVersion ||
      Number(v.a) !== plan.accessVersion ||
      open.access.accessVersion !== plan.accessVersion ||
      open.catalog.schemaVersion !== plan.schemaVersion
    )
      return changed()
    await tx.unsafe(`set local search_path=${schema}, public`)
    const { actions, refs, report, digest } = await inspect(c, open, plan.steps).catch((e) => {
      if (e instanceof PlatformError && e.status === 400) return changed()
      throw e
    })
    if (plan.checks !== digest) return changed()
    if (report.background && !job) return { status: 'applying', requestId, how }
    const objects: unknown[] = []
    for (const action of actions) {
      const item = await action()
      if (isObject(item)) objects.push(item)
    }
    for (const t of refs) {
      await tx.unsafe(
        `update platform.tables set version=version+1,row_count=(select count(*) from ${schema}.${t.physical} where _archived_at is null) where id=$1`,
        [t.id],
      )
      await tx.unsafe(`update ${schema}._rev set rev=rev+1 where table_id=$1`, [t.id])
    }
    await logChange(
      c,
      'schema.change',
      [...refs][0]?.id ?? (objects[0] as Step).id,
      { plan, impact: report, objects },
      how,
    )
    const result = { status: 'saved', objects, requestId, impact: report }
    if (job)
      await tx.unsafe('update platform.previews set result=$2::jsonb where id=$1', [
        job,
        JSON.stringify({ ...result, previewId: job }),
      ])
    return result
  }).catch((e) => {
    if (['23505', '23503', '23514', '42804', '22003'].includes(stateOf(e) ?? ''))
      return fail(409, 'schema_conflict', 'The proposed changes conflict with existing values or links.')
    throw e
  })
}

// The consumed preview is the durable queue. On a worker crash the mutation and
// receipt roll back together. The exclusive lock serializes competing workers.
export async function applyPendingSchema(db: Database) {
  const [p] = await workerTx(db, (tx) =>
    tx.unsafe(`select id,workspace_id,user_id,operation,result from platform.previews
  where consumed_at is not null and kind='schema_change' and result->>'status'='applying' order by consumed_at limit 1`),
  )
  if (!p) return false
  const { requestId, how } = p.result as Step
  try {
    await execute(
      db,
      String(p.workspace_id),
      { userId: String(p.user_id), principal: 'person' },
      requestId,
      p.operation as Plan,
      how,
      String(p.id),
    )
  } catch (e) {
    if (e instanceof PlatformError && e.code === 'busy') return false
    await workerTx(db, (tx) =>
      tx.unsafe(`update platform.previews set result=$2::jsonb where id=$1 and result->>'status'='applying'`, [
        p.id,
        JSON.stringify({ status: 'failed', code: e instanceof PlatformError ? e.code : 'schema_conflict', requestId }),
      ]),
    )
    if (!(e instanceof PlatformError)) throw e
  }
  return true
}
