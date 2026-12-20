import { preparePreview } from '../previews/core.js'
import { define } from '../router/route.js'
import { forbidden, invalid, notFound } from '../db/errors.js'
import { resolveTable } from '../access/rights.js'
import { queryRecords, type TableQuery } from '../records/query.js'
import { runInWorkspace } from '../records/context.js'
import { save } from '../records/save.js'
import { expression, wire } from '../compiler/columns.js'
import { uuid } from '../home/input.js'
import type { Context } from '../router/types.js'
import {hasColumn,type Column } from '../catalog/types.js'

type Json = Record<string, any>
const normal = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '')
    .replace(/ies$/, 'y')
    .replace(/s$/, '')
const pairs = <T>(a: T[], same: (l: T, r: T) => boolean, id: (v: T) => string) =>
  a.flatMap((l, i) =>
    a
      .slice(i + 1)
      .filter((r) => same(l, r))
      .map((r) => [id(l), id(r)]),
  )

// All physical identifiers are catalog-owned. Filter the catalog before looking
// up statistics, counting rows or naming other apps that use a field.
function describe(c: Context, i: Json) {
  return runInWorkspace(c.db, c.session, c.workspaceId, {}, ({ catalog, access }) => {
    if (i.table !== undefined && typeof i.table !== 'string') return invalid('Expected a table ID or key')
    const views = i.table
      ? [resolveTable(catalog, access, i.table)]
      : [...catalog.tables.values()]
          .filter((t) => !t.archived && access.tables.has(t.id))
          .map((t) => resolveTable(catalog, access, t.id))
    const apps = [...catalog.apps.values()].filter((a) => !a.archived && access.apps.has(a.id))
    const stats = `select coalesce(json_object_agg(c.relname,json_build_object('estimate',nullif(c.reltuples,-1),
    'fields',(select json_object_agg(s.attname,json_build_object('nullFraction',s.null_frac,'distinctEstimate',
      case when s.n_distinct<0 then round(-s.n_distinct*c.reltuples) else s.n_distinct end))
      from pg_stats s where s.schemaname=current_schema and s.tablename=c.relname),
    'indexes',(select json_agg(a.attname) from pg_index x join pg_attribute a on a.attrelid=c.oid and a.attnum=any(x.indkey)
      where x.indrelid=c.oid))), '{}'::json) as r from pg_class c where c.relnamespace=current_schema::regnamespace
      and c.relname in (select jsonb_array_elements_text(platform.args()->'names'))`
    const changes = `select json_build_object('last',(select json_object_agg(table_id,at) from
    (select table_id,max(at) at from _audit where table_id is not null group by table_id) e),
    'contracts',(select json_object_agg(a.id,v.manifest->'roles') from platform.apps a join platform.app_versions v
     on v.id=a.current_version_id and a.workspace_id=v.workspace_id where a.workspace_id=(platform.args()->>'workspace')::uuid)) as r`
    return {
      args: { names: views.map((v) => v.table.physical) },
      statements: [
        stats,
        changes,
        ...(i.exact === true
          ? views.map((v) => {
            const counts=v.fields.map(({column})=>'count('+expression(catalog,v.table,column).sql+')')
            return `select to_json(array[count(*)${counts.map(x=>','+x).join('')}]) as r from ${v.table.physical} t where _archived_at is null`
          })
          : []),
      ],
      read: ([raw, meta, ...counts]) => {
        const tables = views.map(({ table: t, fields }, n) => {
          const stats = (raw as Json)[t.physical] ?? {}
          const bindings = apps.flatMap((a) =>
            [...a.bindings.values()]
              .filter((b) => b.tableId === t.id)
              .map((b) => ({
                appId: a.id,
                name: a.name,
                role: b.role,
                contract: (meta as Json).contracts?.[a.id]?.find((r: Json) => r.role === b.role)?.contract,
                fields: [...b.fields]
                  .map(([key, f]) => ({ key, ...f }))
                  .filter((f) => fields.some((v) => v.column.id === f.columnId)),
              })),
          )
          const columns = fields.map(({ column: f, writable },index) => {
            const stat = stats.fields?.[f.physical] ?? {}
            return {
              id: f.id,
              key: f.key,
              aliases:f.aliases,
              indexable:hasColumn(f)&&!f.multiple,
              populated:(counts[n] as number[]|undefined)?.[index+1],
              label: f.label,
              kind: f.kind,
              required: f.required,
              unique: f.uniqueKey,
              multiple: f.multiple,
              choices: f.choices,
              writable,
              link: f.targetTableId && access.tables.has(f.targetTableId) ? f.targetTableId : null,
              derivation: f.derivation?.kind === 'computed' ? { kind: 'computed' } : f.derivation,
              ...stat,
              indexed: stats.indexes?.includes(f.physical) ?? false,
              unused: stat.nullFraction > 0.99 && !bindings.some((b) => b.fields.some((v) => v.columnId === f.id)),
            }
          })
          return {
            id: t.id,
            key: t.key,
            label: t.label,
            version: t.version,
            indexes:t.indexes?.filter(ix=>ix.every(k=>fields.some(f=>f.key===k))),
            originAppId: t.originAppId && access.apps.has(t.originAppId) ? t.originAppId : null,
            estimate: stats.estimate ?? null,
            count: (counts[n] as number[]|undefined)?.[0],
            lastChange: (meta as Json).last?.[t.id] ?? null,
            bindings,
            unbound: !bindings.length,
            columns,
            similarColumns: pairs(
              columns,
              (a, b) => a.kind === b.kind && normal(a.label) === normal(b.label),
              (f) => f.key,
            ),
          }
        })
        const similarTables = pairs(
          tables,
          (a, b) =>
            a.bindings.some((x) => x.contract && b.bindings.some((y) => x.contract === y.contract)) ||
            a.columns.filter((x) => b.columns.some((y) => x.key === y.key && x.kind === y.kind)).length >=
              0.6 * Math.max(1, a.columns.length, b.columns.length),
          (t) => t.id,
        )
        return { schemaVersion: catalog.schemaVersion, tables, similarTables }
      },
    }
  })
}

function duplicates(c: Context, i: Json) {
  if (typeof i.table !== 'string') return invalid('Choose a table')
  return runInWorkspace(c.db, c.session, c.workspaceId, {}, ({ catalog, access }) => {
    const { table, fields, byKey } = resolveTable(catalog, access, i.table)
    const unique = fields.filter((f) => f.column.uniqueKey)
    const by =
      i.by ?? (unique.length ? unique : fields.filter((f) => f.column.kind === 'text').slice(0, 1)).map((f) => f.key)
    if (!Array.isArray(by) || !by.length || by.length > 20 || by.some((k) => !byKey.has(k)))
      return invalid('Choose 1 to 20 readable columns')
    const value = (f: Column) => wire(expression(catalog, table, f))
    const keys = by.map(
      (k) =>
        'nullif(regexp_replace(lower((' + value(byKey.get(k)!.column) + ")::text),'[[:punct:][:space:]]+','','g'),'')",
    )
    const data = fields.map(({ key, column }) => value(column) + ' as "' + key + '"').join(',')
    return {
      args: {},
      statements: [
        `with keyed as (select id,array[${keys.join(',')}] as k from ${table.physical} t where _archived_at is null),
    groups as (select k,count(*) as total from keyed where array_position(k,null) is null group by k having count(*)>1 order by k limit 200),
    ranked as (select id,k,total,row_number() over(partition by k order by id) as rn from groups join keyed using(k)),
    matches as (select k,total,json_agg(json_build_object('id',t.id,'version',t._version,'data',(select to_json(d) from (select ${data}) d)) order by t.id) as rows
      from ranked r join ${table.physical} t using(id) where rn<=100 group by k,total)
    select coalesce(json_agg(matches order by k),'[]'::json) as r from matches`,
      ],
      read: ([result]) => ({
        by,
        groups: (result as Json[]).map(({ total, rows }) => ({
          total,
          rows,
          truncated: total > rows.length,
          differingFields: fields
            .filter((f) => new Set(rows.map((r: Json) => JSON.stringify(r.data[f.key]))).size > 1)
            .map((f) => f.key),
        })),
      }),
    }
  })
}

const validRef = (t: any) => typeof t === 'string' || (typeof t?.app === 'string' && typeof t.role === 'string')
define({
  describe_schema: { scope: 'workspace', run: describe },
  assistant_access: {
    scope: 'workspace',
    run: (c) =>
      runInWorkspace(c.db, c.session, c.workspaceId, {}, ({ access }) => ({
        args: {},
        statements: ['select to_json(1) as r'],
        read: () => ({
          version: access.accessVersion,
          organizationRole: access.orgRole,
          assistant: access.assistant,
          tables: Object.fromEntries(access.tables),
          apps: Object.fromEntries(access.apps),
        }),
      })),
  },
  plan_schema_change: {
    scope: 'workspace',
    write: true,
    run: async (c, i) => {
      const op = i.operation??(i.steps?{kind:'schema_change',steps:i.steps,schemaVersion:i.schemaVersion}:null)
      if(op?.kind==='schema_change'){
        const p=await preparePreview('data',c,op)
        return {...p,impact:(p.summary as Json).impact}
      }
      if (!['create_type', 'update_type', 'migrate_type'].includes(op?.kind))
        return invalid('Choose a supported table change')
      const impact = await runInWorkspace(c.db, c.session, c.workspaceId, {}, ({ catalog, access }) => {
        if (access.assistant && access.assistant.data !== 'edit') return forbidden('Data editing is disabled')
        if (op.kind === 'create_type')
          return { args: {}, statements: ['select to_json(1) as r'], read: () => ({ rows: 0, apps: [], views: [] }) }
        const { table } = resolveTable(catalog, access, uuid(op.typeId, 'typeId'))
        const apps = [...catalog.apps.values()]
          .filter(
            (a) => !a.archived && access.apps.has(a.id) && [...a.bindings.values()].some((b) => b.tableId === table.id),
          )
          .map((a) => a.name)
        return {
          args: { table: table.id },
          statements: [
            `select json_build_object('rows',(select count(*) from ${table.physical}),
       'views',(select coalesce(json_agg(name),'[]'::json) from platform.views where table_id=(platform.args()->>'table')::uuid)) as r`,
          ],
          read: ([r]) => ({ ...(r as Json), apps }),
        }
      })
      const p = await preparePreview('data', c, op)
      return { ...p, impact }
    },
  },
  find_duplicates: { scope: 'workspace', run: duplicates },
  query_records: {
    scope: 'workspace',
    run: async (c, i) => {
      if (!validRef(i.table)) return invalid('Choose a table or app role')
      return queryRecords(c.db, c.session, c.workspaceId, i as TableQuery)
    },
  },
  save_records: {
    scope: 'workspace',
    write: true,
    run: async (c, i) => {
      if (
        !Array.isArray(i.changes) ||
        i.changes.some(
          (x) =>
            !validRef(x?.table) ||
            !['create_record', 'update_record', 'archive_record', 'restore_record'].includes(x.kind),
        )
      )
        return invalid('Choose valid record changes')
      return save(c.db, c.session, c.workspaceId, i.changes, { requestKey: i.requestKey })
    },
  },
  assistant_apps: {
    scope: 'workspace',
    run: (c, i) =>
      runInWorkspace(c.db, c.session, c.workspaceId, {}, ({ catalog, access }) => {
        const id = i.appId ? uuid(i.appId, 'appId') : undefined
        const apps = [...catalog.apps.values()].filter(
          (a) => !a.archived && access.apps.has(a.id) && (!id || a.id === id),
        )
        if (id && !apps.length) return notFound('App unavailable')
        return {
          args: {},
          statements: ['select to_json(1) as r'],
          read: () => ({
            apps: apps.map((a) => ({
              id: a.id,
              name: a.name,
              role: access.apps.get(a.id)?.role,
              url:
                c.platform.origin +
                '/apps/' +
                a.id +
                '?workspaceId=' +
                c.workspaceId +
                (i.draft ? '&draft=' + uuid(i.draft, 'draft') : ''),
            })),
          }),
        }
      }),
  },
})
