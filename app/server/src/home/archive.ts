// The archive (list_archived_items, delete_archived_item): archived apps, tables and
// fields with whether each can be restored or deleted for good. Only the people who can
// restore an item see it: an app's owners for apps, organization owners for tables and
// fields. Permanent deletion is an organization owner's step on the website; it needs the
// item to be archived and, for a table or a field, empty and unused. What is deleted
// stays as a tombstone, so the log and the history keep their meaning (10.1).
import { fail, notFound } from '../db/errors.js'
import { hasColumn, isLinkList, linkTable, type Catalog, type Column, type Table } from '../catalog/types.js'
import { runInWorkspace } from '../records/context.js'
import type { Context } from '../router/types.js'
import { APP_ROLE, ISO, ME, W } from './input.js'

type Json = Record<string, unknown>
export type ArchiveQuery = { kind: 'apps' | 'automations' | 'tables' | 'fields'; typeId?: string; templateId?: string; summaryOnly: boolean; brief: boolean }

const POLICY = 'Archived items are hidden from search, totals, exports, pickers and default lists. Permanent deletion is an organization owner action on the TrialAgents website.'
const plural = (n: number, one: string) => `${n} ${n === 1 ? one : one + 's'}`

// Deleting is offered to a signed-in person on the website only (13.2).
const onWebsite = (context: Context) => context.caller.channel === 'website' && context.caller.principal === 'person'
const WEBSITE_ONLY = 'Delete permanently on the TrialAgents website'

const answer = (context: Context, query: ArchiveQuery, items: Json[], count = items.length): Json =>
  query.summaryOnly ? { kind: query.kind, workspaceId: context.workspaceId, count, items: [], summaryOnly: true }
    : query.brief && query.kind === 'apps' ? { kind: query.kind, workspaceId: context.workspaceId, count, items, brief: true }
    : { kind: query.kind, workspaceId: context.workspaceId, count, items, policy: POLICY }

// What still uses a table or a field, from the catalog: an app bound to it or another
// field built on it. The first reason is the one shown beside the disabled Delete.
function tableUse(catalog: Catalog, table: Table): string | null {
  for (const app of catalog.apps.values()) {
    if ([...app.bindings.values()].some(b => b.tableId === table.id)) return `Used by ${app.archived ? 'archived app' : 'app'} ${app.name}`
  }
  for (const other of catalog.tables.values()) {
    if (other.id !== table.id && other.columns.some(c => c.targetTableId === table.id)) return 'Referenced by another field'
  }
  return null
}
function fieldUse(catalog: Catalog, table: Table, column: Column): string | null {
  for (const app of catalog.apps.values()) {
    if ([...app.bindings.values()].some(b => [...b.fields.values()].some(f => f.columnId === column.id))) return `Used by ${app.archived ? 'archived app' : 'app'} ${app.name}`
  }
  for (const other of catalog.tables.values()) {
    if (other.columns.some(c => c.id !== column.id && c.derivation && JSON.stringify(c.derivation).includes(column.id))) return 'Referenced by another field'
  }
  return null
}

// How many values a field holds, counted in the workspace's own table.
const valueCount = (table: Table, column: Column): string =>
  isLinkList(column) ? `(select count(*) from ${linkTable(column)})`
    : hasColumn(column) ? `(select count(*) from ${table.physical} where ${column.physical} is not null)` : '0'

const archivedColumns = (table: Table): Column[] => [...table.byId.values()].filter(c => c.archived)

export function listArchived(context: Context, query: ArchiveQuery): Promise<Json> {
  const website = onWebsite(context)
  return runInWorkspace(context.db, context.session, context.workspaceId, {}, ({ catalog, access }) => {
    const owner = access.orgRole === 'owner'
    const removable = (blocked: string | null) => ({ canRestore: true, canDelete: owner && website && !blocked,
      deleteBlockedReason: blocked ?? (!owner ? 'Only an organization owner can delete permanently' : website ? null : WEBSITE_ONLY) })

    if (query.kind === 'apps') {
      return {
        args: { template: query.templateId ?? null },
        statements: [`with ${ME} select coalesce(json_agg(x order by x."archivedAt" desc nulls last, x.name, x.id), '[]'::json) as r from (
          select a.id, a.name, a.version, ${ISO('a.archived_at')} as "archivedAt",
            coalesce((select json_agg(distinct jsonb_build_object('id', t.id, 'name', t.label, 'records', t.row_count)) from platform.app_bindings b
              join platform.tables t on t.workspace_id = b.workspace_id and t.id = b.table_id where b.workspace_id = a.workspace_id and b.app_id = a.id), '[]'::json) as tables
          from platform.apps a
          where a.workspace_id = ${W} and a.archived_at is not null and a.deleted_at is null and ${APP_ROLE} = 'owner'
            and ((platform.args()->>'template') is null or a.template_id = platform.args()->>'template')) x`],
        read: results => {
          const rows = results[0] as { id: string; name: string; version: number; archivedAt: string; tables: Json[] }[]
          return answer(context, query, rows.map(({ tables, ...row }) => ({ kind: 'app', ...row, ...removable(null), ...(query.brief ? {} : { keeps: { tables, automations: 0 } }) })))
        },
      }
    }

    // Automations are not part of the Platform any more; the list stays empty.
    if (query.kind === 'automations' || !owner) return { args: {}, statements: ['select to_json(0) as r'], read: () => answer(context, query, []) }

    if (query.kind === 'tables') {
      // Rows are counted in the tables themselves, archived rows included: a table is
      // deleted only when it holds nothing at all.
      const archived = [...catalog.tables.values()].filter(t => t.archived)
      return {
        args: {},
        statements: [`select coalesce(json_agg(json_build_object('id', t.id, 'name', t.label, 'version', t.version, 'archivedAt', ${ISO('t.archived_at')},
            'fields', (select count(*) from platform.columns c where c.workspace_id = t.workspace_id and c.table_id = t.id and c.deleted_at is null))
            order by t.archived_at desc, t.label, t.id), '[]'::json) as r
          from platform.tables t where t.workspace_id = ${W} and t.archived_at is not null and t.deleted_at is null`,
          `select json_build_object(${archived.map(t => `'${t.id}', (select count(*) from ${t.physical})`).join(', ')}) as r`],
        read: results => {
          const records = results[1] as Record<string, number>
          return answer(context, query, (results[0] as { id: string; name: string; version: number; archivedAt: string; fields: number }[]).map(row => {
            const table = catalog.tables.get(row.id)
            const n = Number(records[row.id] ?? 0)
            const blocked = n > 0 ? `Contains ${plural(n, 'record')}` : table ? tableUse(catalog, table) : 'Unavailable'
            return { kind: 'table', ...row, fields: Number(row.fields), records: n, ...removable(blocked), purgeAt: null }
          }))
        },
      }
    }

    if (!query.typeId) return fail(400, 'table_required', 'Choose a table')
    const table = catalog.tables.get(query.typeId) ?? notFound('Table not found')
    const columns = archivedColumns(table)
    return {
      args: { table: table.id },
      // deleted_at and the time of archiving are not in the catalog; the values are counted in the table itself
      statements: [`select coalesce(json_agg(json_build_object('id', c.id, 'archivedAt', ${ISO('c.archived_at')}, 'deleted', c.deleted_at is not null or t.deleted_at is not null)), '[]'::json) as r
          from platform.columns c join platform.tables t on t.workspace_id = c.workspace_id and t.id = c.table_id
          where c.workspace_id = ${W} and c.table_id = (platform.args()->>'table')::uuid and c.archived_at is not null`,
        `select json_build_object(${columns.map(c => `'${c.id}', ${valueCount(table, c)}`).join(', ')}) as r`],
      read: results => {
        const stored = new Map((results[0] as { id: string; archivedAt: string; deleted: boolean }[]).map(row => [row.id, row]))
        const values = results[1] as Record<string, number>
        return answer(context, query, columns.filter(c => stored.has(c.id) && !stored.get(c.id)!.deleted).map(column => {
          const n = Number(values[column.id] ?? 0)
          const blocked = n > 0 ? `Contains ${plural(n, 'value')}` : fieldUse(catalog, table, column)
          return { kind: 'field', id: table.id, typeId: table.id, tableVersion: table.version, key: column.key, name: column.label, fieldKind: column.kind,
            archivedAt: stored.get(column.id)!.archivedAt, values: n, ...removable(blocked), purgeAt: null }
        }))
      },
    }
  })
}

export type Deletion = { kind: 'app' | 'automation' | 'table' | 'field'; id: string; key?: string }
type Verdict = { state: 'missing' | 'live' | 'blocked' | 'deleted'; n?: number; keeps?: Json[] }

// A tombstone gives its key back, so a new table or field may take the name.
const FREED_KEY = (alias: string) => `left(${alias}.key, 40) || '_x' || left(replace(${alias}.id::text, '-', ''), 12)`

// A refusal read from the cached catalog is answered only after a flight has confirmed the
// catalog is current: the flight's version check reloads a stale one and asks again.
const refuse = (code: string, message: string) => ({ args: {}, statements: ['select 1'], read: (): Json => fail(409, code, message) })

export function deleteArchived(context: Context, input: Deletion): Promise<Json> {
  if (input.kind === 'automation') return notFound('Automation not found')
  const how = { kind: 'direct', channel: context.caller.channel }
  return runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, ({ catalog, access }) => {
    if (access.orgRole !== 'owner') fail(403, 'owner_required', 'Only an organization owner can delete archived items permanently')

    if (input.kind === 'app') {
      return {
        args: { item: input.id, how },
        // The app's tables and records stay; its bindings go, so that nothing counts the app as a user of them.
        statements: [`with app as (select a.id, a.name, a.archived_at from platform.apps a where a.workspace_id = ${W} and a.id = (platform.args()->>'item')::uuid and a.deleted_at is null),
          keeps as (select coalesce(jsonb_agg(distinct jsonb_build_object('id', t.id, 'name', t.label, 'records', t.row_count)), '[]'::jsonb) as k from platform.app_bindings b
            join platform.tables t on t.workspace_id = b.workspace_id and t.id = b.table_id where b.workspace_id = ${W} and b.app_id = (select id from app)),
          gone as (update platform.apps a set deleted_at = now(), version = a.version + 1 from app where a.workspace_id = ${W} and a.id = app.id and app.archived_at is not null returning a.id, a.name),
          unbound as (delete from platform.app_bindings b using gone where b.workspace_id = ${W} and b.app_id = gone.id returning 1)
          select json_build_object('state', case when not exists (select 1 from app) then 'missing' when not exists (select 1 from gone) then 'live' else 'deleted' end,
            'keeps', (select k from keeps),
            'log', (select platform.log('app.delete', jsonb_build_object('name', g.name, 'keeps', (select k from keeps)), g.id, how => platform.args()->'how') from gone g)) as r`],
        read: results => {
          const verdict = results[0] as Verdict
          if (verdict.state === 'missing') notFound('App not found')
          if (verdict.state === 'live') fail(409, 'not_archived', 'Archive the app before deleting it permanently')
          return { status: 'deleted', kind: 'app', id: input.id, keeps: verdict.keeps ?? [] }
        },
      }
    }

    const table = catalog.tables.get(input.id) ?? notFound('Table not found')
    const verdictOf = (results: unknown[], what: string): Verdict => {
      const verdict = results[0] as Verdict
      if (verdict.state === 'missing') notFound(what)
      if (verdict.state === 'blocked') fail(409, 'in_use', `Contains ${plural(Number(verdict.n), input.kind === 'table' ? 'record' : 'value')}`)
      return verdict
    }

    if (input.kind === 'table') {
      if (!table.archived) return refuse('not_archived', 'Only archived tables can be deleted permanently')
      const used = tableUse(catalog, table)
      if (used) return refuse('in_use', used)
      return {
        args: { item: table.id, how },
        statements: [`with n as (select count(*) as n from ${table.physical}),
          gone as (update platform.tables t set deleted_at = now(), version = t.version + 1, key = ${FREED_KEY('t')} from n
            where t.workspace_id = ${W} and t.id = (platform.args()->>'item')::uuid and t.archived_at is not null and t.deleted_at is null and n.n = 0 returning t.id, t.label)
          select json_build_object('n', (select n from n), 'state', case when exists (select 1 from gone) then 'deleted' when (select n from n) > 0 then 'blocked' else 'missing' end,
            'log', (select platform.log('schema.table.delete', jsonb_build_object('name', g.label), about_table => g.id, how => platform.args()->'how') from gone g)) as r`],
        read: results => { verdictOf(results, 'Table not found'); return { status: 'deleted', kind: 'table', id: table.id } },
      }
    }

    const column = archivedColumns(table).find(c => c.key === input.key) ?? notFound('Archived field not found')
    const used = fieldUse(catalog, table, column)
    if (used) return refuse('in_use', used)
    return {
      args: { item: column.id, key: column.key, how },
      statements: [`with n as (select ${valueCount(table, column)} as n),
        gone as (update platform.columns c set deleted_at = now(), key = ${FREED_KEY('c')} from n
          where c.workspace_id = ${W} and c.id = (platform.args()->>'item')::uuid and c.archived_at is not null and c.deleted_at is null and n.n = 0 returning c.id, c.table_id, c.label)
        select json_build_object('n', (select n from n), 'state', case when exists (select 1 from gone) then 'deleted' when (select n from n) > 0 then 'blocked' else 'missing' end,
          'log', (select platform.log('schema.column.delete', jsonb_build_object('name', g.label, 'key', platform.args()->>'key'), about_table => g.table_id, how => platform.args()->'how') from gone g)) as r`],
      read: results => { verdictOf(results, 'Archived field not found'); return { status: 'deleted', kind: 'field', id: table.id, key: column.key } },
    }
  })
}
