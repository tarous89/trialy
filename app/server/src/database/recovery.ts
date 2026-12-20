// Before/after images stay in PostgreSQL, separate from the size-limited audit log.
// A source id is unique within a merge. Several absorbed rows may share a survivor.
import type { SchemaChange } from '../catalog/change.js'
import { hasColumn, linkTable, type Catalog, type Table } from '../catalog/types.js'
import { fail, invalid } from '../db/errors.js'
import { uuid } from './input.js'
import { restoreColumns, restoreTable, resetSearch, requireFreeName } from './schema-steps.js'
import { retarget, type mergeSpec } from './merge.js'
type Spec = ReturnType<typeof mergeSpec>
type Image = { name: string; key: string[]; where: string; table?: string }
type Recovery = {
  tables: boolean
  rows: boolean
  source: string
  target: string
  fields: string[]
  links: [string, string][]
  images: Image[]
  refs: string[]
}
const id = (s: string) => "'" + uuid(s, 'id') + "'::uuid"
export async function provision(c: SchemaChange) {
  const { tx, schema: s, role } = c
  await tx.unsafe(`create table if not exists ${s}._merge_map(request_id uuid,old_id uuid,new_id uuid,inserted boolean,primary key(request_id,old_id));
 create index if not exists merge_target on ${s}._merge_map(request_id,new_id);
 create table if not exists ${s}._recovery(request_id uuid,relation text,k jsonb,before_data jsonb,after_data jsonb,primary key(request_id,relation,k));
 create table if not exists ${s}._merges(request_id uuid primary key,description jsonb,expires_at timestamptz default now()+interval '90 days',restored_at timestamptz);
 revoke all on ${s}._merge_map,${s}._recovery,${s}._merges from ${role}`)
}
const key = (im: Image, alias = 'r') => 'jsonb_build_array(' + im.key.map((k) => alias + '.' + k).join(',') + ')'
export async function capture(c: SchemaChange, spec: Spec) {
  const { schema: s, actor, tx } = c,
    { from, into, tables, rows, values, incoming, refs, map } = spec
  const rid = id(actor.requestId!),
    m = `${s}._merge_map where request_id=${rid}`
  const old = `(select old_id from ${m})`,
    next = `(select new_id from ${m})`
  const images = new Map<string, Image>()
  function add(name: string, keys: string[], where: string, table?: string) {
    const prev = images.get(name)
    images.set(name, { name, key: keys, table, where: prev ? '(' + prev.where + ') or (' + where + ')' : where })
  }
  const data = (t: Table, w: string) => add(s + '.' + t.physical, ['id'], w, t.id)
  if (rows || tables) {
    data(into, 'id in ' + next)
    if (rows) data(from, 'id in ' + old)
    add(s + '._project_rows', ['project_id', 'table_id', 'row_id'], `table_id=${id(into.id)} and row_id in ${next}`)
    for (const [, b] of map)
      if (b.kind === 'relationship' && b.multiple)
        add(s + '.' + linkTable(b), ['source_id', 'target_id'], 'source_id in ' + next)
    for (const { t, f } of incoming) {
      const w = (col: string) => `${col} in ${old} or ${col} in ${next}`
      if (f.multiple) add(s + '.' + linkTable(f), ['source_id', 'target_id'], w('target_id'))
      else data(t, w(f.physical))
    }
  } else data(from, '_archived_at is null')
  if (!rows) {
    if (spec.lookups.length)
      add('platform.columns', ['id'], 'id in (' + spec.lookups.map((l) => id(l.column)).join(',') + ')')
    const both = `(${id(from.id)},${id(into.id)})`
    add('platform.views', ['id'], 'table_id in ' + both)
    add(
      'platform.app_binding_columns',
      ['app_id', 'role', 'field'],
      `column_id in (select id from platform.columns where table_id in ${both})`,
    )
    add('platform.app_bindings', ['app_id', 'role'], 'table_id in ' + both)
  }
  const meta: Recovery = {
    source: from.id,
    target: into.id,
    refs: refs.map((t) => t.id),
    tables,
    rows,
    fields: values.flatMap(({ a, b }) => [a.id, b.id]),
    links: incoming.map(({ t, f }) => [t.id, f.id]),
    images: [...images.values()],
  }
  await tx.unsafe(`insert into ${s}._merges(request_id,description) values(${rid},$1::jsonb)`, [JSON.stringify(meta)])
  for (const im of images.values())
    await tx.unsafe(
      `insert into ${s}._recovery(request_id,relation,k,before_data) select ${rid},$1,${key(im)},to_jsonb(r) from ${im.name} r where ${im.where}`,
      [im.name],
    )
  return async () => {
    for (const im of images.values())
      await tx.unsafe(
        `insert into ${s}._recovery(request_id,relation,k,after_data) select ${rid},$1,${key(im)},to_jsonb(r) from ${im.name} r where ${im.where}
    on conflict(request_id,relation,k) do update set after_data=excluded.after_data`,
        [im.name],
      )
    await tx.unsafe(`delete from ${s}._recovery where request_id=${rid} and before_data=after_data`)
  }
}
export async function reviewRestore(c: SchemaChange, catalog: Catalog, request: string) {
  const { schema: s, tx } = c,
    rid = id(request)
  const [exists] = await tx.unsafe(`select to_regclass('${s}._merges') is not null as known`)
  if (!exists.known) return invalid('No merge is available to restore')
  const [entry] = await tx.unsafe(
    `select description from ${s}._merges where request_id=${rid} and expires_at>now() and restored_at is null`,
  )
  if (!entry) return fail(409, 'recovery_unavailable', 'This merge has expired or was already restored')
  const meta = entry.description as Recovery,
    source = catalog.tables.get(meta.source),
    target = catalog.tables.get(meta.target)
  if (!source || !target) return invalid('The merged table is unavailable')
  const changed: string[] = []
  const fields = meta.fields.map((k) => source.byId.get(k))
  if ((meta.tables && !source.archived) || (!meta.tables && !meta.rows && !fields[0]?.archived))
    invalid('The archived item is already restored')
  for (const [t, f] of meta.links)
    if (catalog.tables.get(t)?.byId.get(f)?.targetTableId !== target.id) changed.push('Link ' + f)
  for (const im of meta.images) {
    const [present] = await tx.unsafe('select to_regclass($1) is not null as present', [im.name])
    if (!present.present) {
      changed.push(im.name)
      continue
    }
    const bad = await tx.unsafe(
      `select b.k from ${s}._recovery b left join ${im.name} r on ${key(im)}=b.k
    where b.request_id=${rid} and b.relation=$1 and to_jsonb(r) is distinct from b.after_data limit 101`,
      [im.name],
    )
    for (const r of bad) changed.push((im.table ?? im.name) + ' ' + (r.k as string[]).join('/'))
  }
  // A redirected FK must go back to the source table. Even a new reference
  // to a pre-existing destination row would prevent that. Other FKs only
  // need checking for references to rows the inverse would delete.
  if (meta.tables)
    for (const t of catalog.tables.values())
      for (const f of t.byId.values())
        if (f.targetTableId === target.id) {
          const rel = s + '.' + (f.multiple ? linkTable(f) : t.physical),
            col = f.multiple ? 'target_id' : f.physical
          const k = f.multiple ? 'jsonb_build_array(r.source_id,r.target_id)' : 'jsonb_build_array(r.id)'
          const redirected = meta.links.some(([, field]) => field === f.id)
          const atRisk = redirected
            ? `r.${col} is not null`
            : `r.${col} in (select new_id from ${s}._merge_map where request_id=${rid} and inserted)`
          const [added] = await tx.unsafe(
            `select 1 from ${rel} r where ${atRisk} and not exists(
             select 1 from ${s}._recovery b where b.request_id=${rid} and b.relation=$1 and b.k=${k} and b.after_data is not null) limit 1`,
            [rel],
          )
          if (added) changed.push('New link ' + f.key)
        }
  const [count] = await tx.unsafe(`select count(*) n from ${s}._recovery where request_id=${rid}`)
  return { meta, source, target, changed: changed.sort(), affected: Number(count.n), fields }
}
export async function restore(c: SchemaChange, catalog: Catalog, request: string) {
  const { schema: s, tx } = c,
    rid = id(request)
  const { meta, source, target, changed, fields } = await reviewRestore(c, catalog, request)
  if (meta.tables) {
    await requireFreeName(c, source.label, source.id)
    await restoreTable(c, source.id)
  } else if (!meta.rows) {
    await restoreColumns(c, [fields[0]!.id])
    await resetSearch(c, { ...source, searchable: [...source.searchable] }, [], [fields[0]!])
    await tx.unsafe('update platform.columns set aliases=array_remove(aliases,$1) where id=$2', [
      fields[0]!.key,
      fields[1]!.id,
    ])
  }
  if (!changed.length) {
    const links = meta.tables
      ? meta.links.map(([t, f]) => ({ t: catalog.tables.get(t)!, f: catalog.tables.get(t)!.byId.get(f)! }))
      : []
    for (const { t, f } of links) await retarget(c, t, f, source, true)
    for (const im of meta.images) {
      const saved = `(select * from ${s}._recovery where request_id=${rid} and relation=$1)`
      const before = `from ${saved} b cross join lateral jsonb_populate_record(null::${im.name},b.before_data) o`
      const match = im.key.map((k) => 'r.' + k + '=o.' + k).join(' and ')
      if (im.table) {
        const t = catalog.tables.get(im.table)!
        const cols = [...t.byId.values()].filter((f) => !f.derivation && hasColumn(f)).map((f) => f.physical)
        // First release any unique key now held by the survivor.
        const update = `update ${im.name} r set ${[...cols, '_archived_at'].map((k) => k + '=o.' + k).join(',')},_version=r._version+1,_updated_at=now(),_updated_by=current_setting('platform.user')
     ${before} where ${match} and b.before_data is not null`
        if (meta.rows) {
          await tx.unsafe(update + ' and r._archived_at is null', [im.name])
          await tx.unsafe(update + ' and r._archived_at is not null', [im.name])
        } else await tx.unsafe(update, [im.name])
      } else if (im.name.startsWith('platform.')) {
        const set =
          im.name === 'platform.columns'
            ? 'derivation=o.derivation'
            : im.name === 'platform.views'
              ? 'table_id=o.table_id,config=o.config,version=r.version+1'
              : im.name === 'platform.app_bindings'
                ? 'table_id=o.table_id'
                : 'column_id=o.column_id'
        await tx.unsafe(`update ${im.name} r set ${set} ${before} where ${match}`, [im.name])
      } else {
        await tx.unsafe(`delete from ${im.name} r using ${saved} b where ${key(im)}=b.k`, [im.name])
        await tx.unsafe(`insert into ${im.name} select o.* ${before} where b.before_data is not null`, [im.name])
      }
    }
    for (const { t, f } of links) await retarget(c, t, f, source, false)
    if (meta.tables)
      await tx.unsafe(
        `delete from ${s}.${target.physical} where id in(select new_id from ${s}._merge_map where request_id=${rid} and inserted)`,
      )
  } else if (meta.rows) {
    // No changes to the survivor or its connections. Only unarchive absorbed rows.
    await tx.unsafe(`update ${s}.${source.physical} set _archived_at=null,_version=_version+1,_updated_at=now(),_updated_by=current_setting('platform.user')
    where _archived_at is not null and id in(select old_id from ${s}._merge_map where request_id=${rid})`)
  }
  await tx.unsafe(`update ${s}._merges set restored_at=now() where request_id=${rid}`)
  return { reverted: !changed.length, changed, restored: true }
}
