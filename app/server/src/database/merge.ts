import { invalid } from '../db/errors.js'
import { hasColumn, isLinkList, linkTable, type Catalog, type Column, type Table } from '../catalog/types.js'
import type { SchemaChange } from '../catalog/change.js'
import { archiveColumn, resetSearch } from './schema-steps.js'
import { uuid, isObject } from './input.js'
import type { Transaction } from '../db/database.js'
import { viewFields, type ViewConfig } from './views.js'

export type Step = Record<string, any>
export const tableFor = (catalog: Catalog, key: string, archived = false) => {
  const t = catalog.tables.get(key) ?? catalog.tablesByKey.get(key)
  return t && t.archived === archived ? t : invalid('Choose an available table')
}
export const fieldFor = (t: Table, key: string) =>
  t.byKey.get(key) ??
  [...t.byId.values()].find((c) => c.id === key && !c.archived) ??
  invalid('Choose an available field in ' + t.label)
const entered = (t: Table, key: string) => {
  const f = fieldFor(t, key)
  return f.derivation ? invalid('Choose an entered field') : f
}
const id = (s: string) => "'" + uuid(s, 'id') + "'::uuid"
const same = (a: Column, b: Column) =>
  a.kind === b.kind && a.multiple === b.multiple && a.targetTableId === b.targetTableId
export function dependent(catalog: Catalog, f: Column) {
  for (const t of catalog.tables.values())
    for (const c of t.byId.values()) {
      const d = c.derivation
      if (
        (d?.kind === 'formula' && d.columns.includes(f.id)) ||
        (d?.kind === 'lookup' && (d.via === f.id || d.column === f.id)) ||
        (d?.kind === 'computed' && d.inputs.includes(f.id)) ||
        (t.id === f.tableId && Array.isArray(c.settings?.uniqueWith) && c.settings.uniqueWith.includes(f.key))
      )
        invalid(c.label + ' depends on ' + f.label)
    }
}
function combine(rule: string | undefined, f: Column, a: string, b: string) {
  const empty = (v: string) => (['text', 'select'].includes(f.kind) && !f.multiple ? `nullif(${v},'')` : v)
  switch (rule ?? 'prefer_non_empty') {
    case 'keep_into':
      return a
    case 'keep_from':
      return b
    case 'prefer_non_empty':
      return `coalesce(${empty(a)},${b})`
    case 'concatenate':
      if (f.kind === 'text' && !f.multiple) return `nullif(concat_ws(' ',${empty(a)},${empty(b)}),'')`
  }
  return invalid('Choose keep_into, keep_from, prefer_non_empty or concatenate for text')
}
const matchPair = (f: Column, v: string) => (f.kind === 'text' ? `lower(nullif(btrim(${v}),''))` : v)
export function mergeSpec(catalog: Catalog, s: Step) {
  const tables = s.kind === 'merge_tables',
    rows = s.kind === 'merge_rows'
  const from = tableFor(catalog, tables ? s.from : s.table),
    into = tables ? tableFor(catalog, s.into) : from
  const map = new Map<Column, Column>()
  let keep = '',
    absorb: string[] = [],
    match = 'false'
  if (tables) {
    if (from === into || !isObject(s.column_map ?? {})) invalid('Choose two different tables and a field map')
    for (const [k, v] of Object.entries(s.column_map ?? {})) {
      if (typeof v !== 'string') return invalid('Choose a target field')
      map.set(fieldFor(from, k), fieldFor(into, v))
    }
    for (const f of from.columns) if (!map.has(f) && into.byKey.has(f.key)) map.set(f, fieldFor(into, f.key))
    if (!map.size || new Set(map.values()).size !== map.size) invalid('Map each source field to a distinct target')
    for (const [a, b] of map) {
      if (!same(a, b) || !!a.derivation !== !!b.derivation)
        invalid('Incompatible fields ' + a.label + ' and ' + b.label)
      if (a.choices?.some((v) => !b.choices?.includes(v))) invalid('The destination needs all options from ' + a.label)
    }
    for (const f of into.columns)
      if (f.required && ![...map.values()].includes(f)) invalid('Map required field ' + f.label)
    if ([...map].some(([a, b]) => a.derivation && b.derivation?.kind !== a.derivation.kind))
      invalid('The mapped calculations are incompatible')
    for (const app of catalog.apps.values())
      for (const binding of app.bindings.values())
        if (binding.tableId === from.id) {
          const missing = [...binding.fields.values()].some((v) => ![...map.keys()].some((f) => f.id === v.columnId))
          if (missing || (!binding.fields.size && from.columns.some((f) => map.get(f)?.key !== f.key)))
            invalid('Missing a field used by ' + app.name)
        }
    const keys = s.match == null ? [] : Array.isArray(s.match) ? s.match : [s.match]
    if (keys.length > 10) invalid('Use up to ten match fields')
    if (keys.length)
      match =
        keys
          .map((key: string) => {
            const a = entered(from, key),
              b = map.get(a)
            if (!b || a.multiple) return invalid('Match on mapped scalar fields')
            return matchPair(a, 's.' + a.physical) + '=' + matchPair(b, 'd.' + b.physical)
          })
          .join(' and ') + ' and d._archived_at is null and s._archived_at is null'
  } else if (rows) {
    keep = uuid(s.keep, 'keep')
    if (!Array.isArray(s.absorb) || !s.absorb.length || s.absorb.length > 100) invalid('Choose 1 to 100 rows to absorb')
    absorb = s.absorb.map((k: unknown) => uuid(k, 'absorb'))
    if (new Set([keep, ...absorb]).size !== 1 + absorb.length) invalid('Choose distinct rows')
    for (const f of from.columns) if (!f.derivation) map.set(f, f)
  } else {
    const a = entered(from, s.from),
      b = entered(from, s.into)
    if (a === b || !same(a, b) || isLinkList(a)) invalid('Choose two compatible fields')
    if (a.choices?.some((v) => !b.choices?.includes(v))) invalid('Combine the choice lists before merging these fields')
    dependent(catalog, a)
    map.set(a, b)
  }
  const rule = (f: Column) => (isObject(s.field_rule) ? s.field_rule[f.key] : (s.field_rule ?? s.rule))
  const values = [...map]
    .filter(([a]) => !a.derivation && hasColumn(a))
    .map(([a, b]) => ({
      a,
      b,
      value: combine(rule(a), b, 'd.' + b.physical, (tables || rows ? 's.' : 'd.') + a.physical),
    }))
  const incoming =
    tables || rows
      ? [...catalog.tables.values()].flatMap((t) =>
          [...t.byId.values()].filter((f) => f.targetTableId === from.id).map((f) => ({ t, f })),
        )
      : []
  const names = Object.fromEntries([...map].map(([a, b]) => [a.key, b.key]))
  const refs = [...new Set([from, into, ...incoming.map((v) => v.t)])]
  const lookups = tables
    ? incoming.flatMap(({ t, f }) =>
        [...t.byId.values()].flatMap((col) => {
          const d = col.derivation
          if (d?.kind !== 'lookup' || d.via !== f.id || !d.column) return []
          const source = from.byId.get(d.column),
            target = source && map.get(source)
          if (!target || !hasColumn(target)) return invalid('Map the field used by lookup ' + col.label)
          return [{ column: col.id, to: target.id }]
        }),
      )
    : []
  return { from, into, tables, rows, map, values, keep, absorb, incoming, names, match, refs, lookups }
}
type Spec = ReturnType<typeof mergeSpec>
export async function inspectMerge(tx: Transaction, spec: Spec) {
  const { from, into, tables, rows, match, keep, absorb, values, names } = spec
  if (rows) {
    const [r] = await tx.unsafe(
      `select count(*) n, md5(string_agg(id::text||':'||_version,',' order by id)) versions from ${from.physical}
   where id=any($1::uuid[]) and _archived_at is null`,
      ['{' + [keep, ...absorb].join(',') + '}'],
    )
    if (Number(r.n) !== absorb.length + 1) invalid('Choose current live rows of this table')
    return r.versions
  }
  const views = await tx.unsafe('select id,name,config from platform.views where table_id=$1', [from.id])
  if (tables)
    for (const v of views)
      if (viewFields(v.config as ViewConfig).some((k) => !Object.hasOwn(names, k)))
        invalid('Map all fields in view ' + v.name)
  let digest
  if (tables) {
    const [check] = await tx.unsafe(`select count(*) n,count(distinct s.id) a,count(distinct d.id) b,
    md5(string_agg(s.id::text||d.id::text,',' order by s.id,d.id)) pairs from ${from.physical} s join ${into.physical} d on ${match}`)
    if (check.n !== check.a || check.n !== check.b) invalid('A match must identify at most one row in each table')
    digest = check.pairs
  }
  for (const { a, b, value } of values) {
    const val = tables ? `case when d.id is null then s.${a.physical} else ${value} end` : value
    const projected = tables
      ? `select ${val} as v from ${from.physical} s left join ${into.physical} d on ${match} where s._archived_at is null`
      : `select ${val} as v from ${into.physical} d where d._archived_at is null`
    if (b.required || b.choices) {
      const [r] = await tx.unsafe(
        `select count(*) n from (${projected}) p where ${b.required ? 'v is null' : 'false'}${b.choices ? ' or not(v ' + (b.multiple ? '<@' : '= any') + ' (array(select jsonb_array_elements_text($1::jsonb))))' : ''}`,
        b.choices ? [JSON.stringify(b.choices)] : [],
      )
      if (Number(r.n)) invalid('Invalid merged values for ' + b.label, { invalidValues: Number(r.n) })
    }
    if (b.uniqueKey) {
      if ((b.settings?.uniqueWith as string[])?.length)
        invalid('Review the composite unique key on ' + b.label + ' first')
      const key = matchPair(b, 'v')
      const [r] = await tx.unsafe(
        `select count(*) n from (select ${key} from (${projected} ${tables ? `union all select d.${b.physical} from ${into.physical} d where d._archived_at is null and not exists(select 1 from ${from.physical} s where ${match})` : ''}) p where v is not null group by 1 having count(*)>1) conflicts`,
      )
      if (Number(r.n)) invalid('Duplicate values for ' + b.label, { uniquenessConflicts: Number(r.n) })
    }
  }
  return digest
}

function rewrite(config: ViewConfig, names: Record<string, string>) {
  const key = (s: string) => (Object.hasOwn(names, s) ? names[s] : s)
  const next = { ...config }
  for (const k of ['dateField', 'endDateField', 'groupBy', 'metric'] as const) if (config[k]) next[k] = key(config[k]!)
  if (config.sort) next.sort = { ...config.sort, field: key(config.sort.field) }
  if (config.columns) next.columns = [...new Set(config.columns.map(key))]
  if (config.filters) next.filters = config.filters.map((f) => ({ ...f, field: key(f.field) }))
  if (config.renderers)
    next.renderers = Object.fromEntries(Object.entries(config.renderers).map(([k, v]) => [key(k), v]))
  return next
}
export async function retarget(c: SchemaChange, t: Table, f: Column, target: Table, drop: boolean) {
  const { tx, schema } = c,
    rel = schema + '.' + (f.multiple ? linkTable(f) : t.physical),
    col = f.multiple ? 'target_id' : f.physical
  if (drop) {
    const [fk] = await tx.unsafe(
      `select quote_ident(conname) as name from pg_constraint where conrelid=$1::regclass and contype='f'
   and conkey=array[(select attnum from pg_attribute where attrelid=$1::regclass and attname=$2)]`,
      [rel, col],
    )
    if (!fk) return invalid('The link constraint has changed')
    await tx.unsafe(`alter table ${rel} drop constraint ${fk.name}`)
  } else {
    await tx.unsafe(
      `alter table ${rel} add foreign key(${col}) references ${schema}.${target.physical} on delete ${f.multiple ? 'cascade' : 'set null'}`,
    )
    await tx.unsafe('update platform.columns set target_table_id=$1 where id=$2', [target.id, f.id])
  }
}
export async function applyMerge(c: SchemaChange, catalog: Catalog, s: Step) {
  const spec = mergeSpec(catalog, s)
  const { tables, rows, from, into, match, keep, absorb, incoming, map, values, names } = spec
  const { schema, tx, actor } = c,
    req = id(actor.requestId!),
    src = schema + '.' + from.physical,
    dst = schema + '.' + into.physical
  const ids = `(select * from ${schema}._merge_map where request_id=${req})`
  const touch = "_version=d._version+1,_updated_at=now(),_updated_by=current_setting('platform.user')"
  if (tables)
    await tx.unsafe(
      `insert into ${schema}._merge_map select ${req},s.id,coalesce(d.id,gen_random_uuid()),d.id is null from ${src} s left join ${dst} d on ${match}`,
    )
  else if (rows)
    await tx.unsafe(`insert into ${schema}._merge_map select ${req},unnest($1::uuid[]),$2,false`, [
      '{' + absorb.join(',') + '}',
      keep,
    ])
  const { capture } = await import('./recovery.js')
  const finish = await capture(c, spec)
  const set = values
    .map((v) => v.b.physical + '=' + v.value)
    .concat(touch)
    .join(',')
  if (tables) {
    await tx.unsafe(`insert into ${dst}(id,_created_at,_created_by,_updated_by,_archived_at${values.map((v) => ',' + v.b.physical).join('')})
   select m.new_id,s._created_at,s._created_by,current_setting('platform.user'),s._archived_at${values.map((v) => ',s.' + v.a.physical).join('')}
   from ${src} s join ${ids} m on m.old_id=s.id where m.inserted`)
    await tx.unsafe(
      `update ${dst} d set ${set} from ${src} s join ${ids} m on m.old_id=s.id where d.id=m.new_id and not m.inserted`,
    )
  } else if (rows) {
    await tx.unsafe(`update ${src} d set _archived_at=now(),${touch} where id in(select old_id from ${ids})`)
    for (const a of absorb)
      await tx.unsafe(`update ${dst} d set ${set} from ${src} s where d.id=$1 and s.id=$2`, [keep, a])
  } else await tx.unsafe(`update ${dst} d set ${set} where d._archived_at is null`)
  if (tables || rows) {
    await tx.unsafe(
      `insert into ${schema}._project_rows select project_id,${id(into.id)},new_id from ${schema}._project_rows p join ${ids} m on p.row_id=m.old_id where p.table_id=${id(from.id)} on conflict do nothing`,
    )
    for (const [a, b] of map)
      if (isLinkList(a))
        await tx.unsafe(
          `insert into ${schema}.${linkTable(b)} select new_id,target_id,position from ${schema}.${linkTable(a)} l join ${ids} m on l.source_id=m.old_id on conflict do nothing`,
        )
    for (const { t, f } of incoming) {
      if (tables) await retarget(c, t, f, into, true)
      if (f.multiple) {
        const l = schema + '.' + linkTable(f)
        await tx.unsafe(`with gone as (delete from ${l} l using ${ids} m where l.target_id=m.old_id returning l.source_id,m.new_id,l.position)
     insert into ${l} select source_id,new_id,min(position) from gone group by source_id,new_id on conflict do nothing`)
      } else
        await tx.unsafe(
          `update ${schema}.${t.physical} d set ${f.physical}=m.new_id,${touch} from ${ids} m where d.${f.physical}=m.old_id`,
        )
      if (tables) await retarget(c, t, f, into, false)
    }
  }
  if (!rows) {
    for (const [a, b] of map)
      await tx.unsafe('update platform.app_binding_columns set column_id=$1 where column_id=$2', [b.id, a.id])
    for (const v of await tx.unsafe('select id,config from platform.views where table_id=$1', [from.id])) {
      if (!tables && !viewFields(v.config as ViewConfig).some((k) => Object.hasOwn(names, k))) continue
      await tx.unsafe('update platform.views set table_id=$1,config=$2::jsonb,version=version+1 where id=$3', [
        into.id,
        JSON.stringify(rewrite(v.config as ViewConfig, names)),
        v.id,
      ])
    }
    if (tables) {
      for (const l of spec.lookups)
        await tx.unsafe(
          "update platform.columns set derivation=jsonb_set(derivation,'{column}',to_jsonb($1::text)) where id=$2",
          [l.to, l.column],
        )
      await tx.unsafe('update platform.app_bindings set table_id=$1 where table_id=$2', [into.id, from.id])
      await tx.unsafe('update platform.tables set archived_at=now() where id=$1', [from.id])
    } else {
      const [{ a, b }] = values
      await tx.unsafe('update platform.columns set aliases=array_append(aliases,$1) where id=$2', [a.key, b.id])
      await archiveColumn(c, a)
      await resetSearch(c, { ...from, searchable: [...from.searchable] }, [a], [])
    }
  }
  await finish()
  return { recoveryId: actor.requestId }
}
