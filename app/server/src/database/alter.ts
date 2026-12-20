import { invalid } from '../db/errors.js'
import { addIndex, createTable, rebuildSearch } from '../catalog/ddl.js'
import type { SchemaChange } from '../catalog/change.js'
import { hasColumn, sqlType, uniqueTerm, type Table, type Column } from '../catalog/types.js'
import { addFields } from './schema-changes.js'
import { parseFields, fieldOf, columnFor, isDerived, derivedColumnFor, type InterfaceField } from './fields.js'
import {
  archiveColumn,
  resetSearch,
  restoreColumns,
  restoreTable,
  requireFreeName,
  setUnique,
  tableKey,
} from './schema-steps.js'
import { fieldFor, tableFor, dependent, type Step } from './merge.js'
import type { Context as Open } from '../records/context.js'
import { viewFields, type ViewConfig } from './views.js'

function label(v: unknown) {
  return typeof v === 'string' && v.trim() && v.length <= 100
    ? v.trim()
    : invalid('Give a name of up to 100 characters')
}
function field(v: Step): Step {
  if (!v || typeof v !== 'object') return invalid('Give a column definition')
  const { label, ...f } = v
  return { ...f, name: f.name ?? label }
}
const keys = (t: Table, input: unknown) => {
  if (!Array.isArray(input) || input.some((k) => typeof k !== 'string') || new Set(input).size !== input.length)
    return invalid('Choose different field keys')
  return input.map((k) => fieldFor(t, k))
}
function checkBound(open: Open, t: Table, f?: Column) {
  const used = [...open.catalog.apps.values()].filter((a) =>
    [...a.bindings.values()].some(
      (b) => b.tableId === t.id && (!f || !b.fields.size || [...b.fields.values()].some((v) => v.columnId === f.id)),
    ),
  )
  if (used.length)
    invalid('Reconnect apps before removing or replacing this field or table', { apps: used.map((a) => a.name) })
}
export function protectFields(open: Open, t: Table, leaving: Column[]) {
  for (const f of leaving) {
    checkBound(open, t, f)
    dependent(open.catalog, f)
  }
}
async function validate(open: Open, fields: InterfaceField[], table?: Table) {
  if (fields.some((f) => f.computed)) (await import('./calculate.js')).validateCalculations(fields)
  const ids = Object.fromEntries(fields.map((f) => [f.key, f.key]))
  for (const f of fields) {
    if (!isDerived(f)) columnFor(f, open.catalog, (k) => open.access.tables.has(k), table?.id)
    if (f.lookup || f.formula) derivedColumnFor(f, fields, ids, open.catalog)
  }
}
export type Action = () => Promise<unknown>
export async function alteration(
  c: SchemaChange,
  open: Open,
  s: Step,
  refs: Set<Table>,
  report: Step,
): Promise<Action> {
  const { tx, schema } = c,
    { catalog } = open
  if (s.kind === 'create_table') {
    const name = label(s.label ?? s.name),
      raw = s.columns ?? s.fields
    if (!Array.isArray(raw)) return invalid('Give the table fields')
    const fields = parseFields(raw.map(field))
    await requireFreeName(c, name)
    if (
      s.key !== undefined &&
      (typeof s.key !== 'string' ||
        !/^[a-z][a-z0-9_]{0,63}$/.test(s.key) ||
        [...catalog.tables.values()].some((t) => t.key === s.key))
    )
      invalid('Choose an unused table key')
    await validate(open, fields)
    return async () => {
      const t = await createTable(c, {
        key: s.key ?? (await tableKey(c, name)),
        label: name,
        originAppId: s.appId,
        columns: fields
          .filter((f) => !isDerived(f))
          .map((f) => columnFor(f, catalog, (k) => open.access.tables.has(k))),
      })
      await addFields(c, open, t.id, fields, fields.filter(isDerived), t.columnIds)
      return { id: t.id, kind: 'type' }
    }
  }
  const t = tableFor(catalog, s.table, s.kind === 'restore_table')
  refs.add(t)
  const rel = schema + '.' + t.physical
  // Another step in the same transaction may already have changed the
  // search column. Never rebuild it from the preview's original field list.
  async function currentTable() {
    const [row] = await tx.unsafe('select searchable from platform.tables where id=$1', [t.id])
    return { ...t, searchable: row.searchable as string[] }
  }
  if (s.kind === 'rename_table') {
    const name = label(s.label ?? s.name)
    await requireFreeName(c, name, t.id)
    return () => tx.unsafe('update platform.tables set label=$1 where id=$2', [name, t.id])
  }
  if (s.kind === 'restore_table') {
    await requireFreeName(c, t.label, t.id)
    return () => restoreTable(c, t.id)
  }
  if (s.kind === 'archive_table') {
    checkBound(open, t)
    if (
      [...catalog.tables.values()].some(
        (x) => !x.archived && x !== t && x.columns.some((f) => f.targetTableId === t.id),
      )
    )
      invalid('Unlink the table first')
    return () => tx.unsafe('update platform.tables set archived_at=now() where id=$1', [t.id])
  }
  const current = t.columns.map((f) => fieldOf(catalog, t, f))
  if (s.kind === 'add_column' || s.kind === 'link_tables') {
    const v = field(
      typeof s.column === 'object' ? s.column : { key: s.key ?? s.column, label: s.label, kind: s.fieldKind },
    )
    if (s.kind === 'link_tables')
      Object.assign(v, {
        kind: 'relationship',
        targetTypeId: tableFor(catalog, s.target ?? s.into).id,
        multiple: s.multiple ?? v.multiple ?? false,
      })
    const all = parseFields([...current, v]),
      added = all.at(-1)!
    if ([...t.byId.values()].some((x) => x.key === added.key)) invalid('Field key already used')
    if (added.required && report.counts[t.id]) invalid('Populate this column before making it required')
    await validate(open, all, t)
    return () => addFields(c, open, t.id, all, [added], Object.fromEntries(t.columns.map((x) => [x.key, x.id])))
  }
  if (s.kind === 'restore_column') {
    const f = [...t.byId.values()].find((x) => x.archived && (x.key === s.column || x.id === s.column))
    if (!f) return invalid('Choose an archived field')
    return async () => {
      await restoreColumns(c, [f.id])
      await resetSearch(c, await currentTable(), [], [f])
    }
  }
  if (['add_index', 'drop_index', 'set_searchable'].includes(s.kind)) {
    const cols = keys(t, s.columns ?? s.keys),
      names = cols.map((f) => f.key)
    if (s.kind === 'set_searchable') {
      if (cols.length > 12 || cols.some((f) => f.derivation || f.multiple || !['text', 'select'].includes(f.kind)))
        invalid('Choose up to 12 entered text or choice fields')
      return async () => {
        await rebuildSearch(
          c,
          t.physical,
          cols.map((f) => f.physical),
          true,
        )
        await tx.unsafe('update platform.tables set searchable=$1::uuid[] where id=$2', [
          '{' + cols.map((f) => f.id).join(',') + '}',
          t.id,
        ])
      }
    }
    if (!cols.length || cols.length > 4 || cols.some((f) => !hasColumn(f) || f.multiple))
      invalid('Choose one to four stored fields')
    const indexes = t.indexes ?? [],
      exists = indexes.some((ix) => ix.join() === names.join())
    if (s.kind === 'add_index') {
      if (!exists && indexes.length >= 8) invalid('At most eight indexes per table')
      return () => addIndex(c, t.id, names)
    }
    if (!exists) invalid('This index does not exist')
    return async () => {
      const [ix] = await tx.unsafe(
        `select indexrelid::regclass::text as name from pg_index i where indrelid=$1::regclass and not indisunique and
    (select string_agg(a.attname,',' order by n) from unnest(i.indkey) with ordinality u(att,n) join pg_attribute a on a.attrelid=i.indrelid and attnum=att)=$2`,
        [rel, [...cols.map((f) => f.physical), 'id'].join(',')],
      )
      if (!ix) invalid('This index changed')
      await tx.unsafe('drop index ' + ix.name)
      await tx.unsafe('update platform.tables set indexes=$1::jsonb where id=$2', [
        JSON.stringify(indexes.filter((ix) => ix.join() !== names.join())),
        t.id,
      ])
    }
  }
  const f = fieldFor(t, s.column),
    p = f.physical
  if (s.kind === 'rename_column') {
    const name = label(s.label ?? s.name)
    return () => tx.unsafe('update platform.columns set label=$1 where id=$2', [name, f.id])
  }
  if (['archive_column', 'unlink_tables', 'set_derivation', 'change_kind'].includes(s.kind)) {
    protectFields(open, t, [f])
    if (t.indexes?.some((ix) => ix.includes(f.key))) invalid('Remove the index on ' + f.label + ' first')
    if (s.kind === 'unlink_tables' && f.kind !== 'relationship') invalid('Choose a link')
    if (s.kind === 'archive_column' || s.kind === 'unlink_tables') {
      for (const v of await tx.unsafe('select name,config from platform.views where table_id=$1', [t.id]))
        if (viewFields(v.config as ViewConfig).includes(f.key)) invalid('Update view ' + v.name + ' first')
      return async () => {
        await archiveColumn(c, f)
        await resetSearch(c, await currentTable(), [f], [])
      }
    }
    if (s.kind === 'set_derivation') {
      if (!f.derivation || !s.derivation)
        invalid('Choose a calculated field and its new formula, lookup or computation')
      const all = parseFields(
        current.map((x) => (x.key === f.key ? { key: f.key, name: f.label, kind: f.kind, ...s.derivation } : x)),
      )
      const next = all.find((x) => x.key === f.key)
      if (!next || !isDerived(next) || next.kind !== f.kind) return invalid('Keep the same result kind')
      await validate(open, all, t)
      return async () => {
        const ids = Object.fromEntries(t.columns.map((x) => [x.key, x.id]))
        const spec = next.computed
          ? {
              kind: 'computed',
              inputs: next.computed.fields.map((k) => ids[k]),
              body: next.computed.source,
              sql: (await import('./calculate.js')).translate(next, all),
              inline: next.computed.fields.some((k) => !!t.byKey.get(k)?.derivation),
            }
          : derivedColumnFor(next, all, ids, catalog).derivation!
        if (hasColumn(f)) await tx.unsafe(`alter table ${rel} drop column ${p}`)
        await tx.unsafe('update platform.columns set derivation=$1::jsonb where id=$2', [JSON.stringify(spec), f.id])
        const def = (await import('../catalog/ddl.js')).definition(
          c,
          (k) => t.byId.get(k)!.physical,
          () => invalid('Not a calculation'),
          {
            id: f.id,
            physical: p,
            column: { key: f.key, label: f.label, kind: f.kind, derivation: spec as Column['derivation'] & {} },
          },
        )
        if (def) await tx.unsafe('alter table ' + rel + ' add column ' + def)
      }
    }
    const kind = s.to ?? s.newKind
    if (
      f.multiple ||
      f.derivation ||
      !['text', 'number', 'date', 'boolean', 'money'].includes(kind) ||
      !['text', 'number', 'date', 'boolean', 'money', 'select'].includes(f.kind)
    )
      invalid('Choose a scalar conversion')
    const raw = f.kind === 'date' ? 'platform.iso_day(' + p + ')' : p + '::text'
    const expr =
      kind === 'text'
        ? raw
        : kind === 'money'
          ? 'platform.calc_money(platform.calc_number(' + raw + '))'
          : 'platform.calc_' + kind + '(' + raw + ')'
    const [check] = await tx.unsafe(`select count(*) n from ${rel} where ${p} is not null and (${expr}) is null`)
    report.invalidValues += Number(check.n)
    if (Number(check.n) && (s.on_invalid !== 'empty' || f.required))
      invalid('Some values cannot be converted', { invalidValues: Number(check.n) })
    if (f.uniqueKey) await uniqueness(expr, kind)
    return async () => {
      const row = await currentTable()
      if (f.uniqueKey) await setUnique(c, row, f, null)
      await resetSearch(c, row, [f], [])
      await tx.unsafe(`alter table ${rel} alter column ${p} type ${sqlType({ kind })} using ${expr}`)
      await tx.unsafe('update platform.columns set kind=$1,choices=null where id=$2', [kind, f.id])
      if (f.uniqueKey) await setUnique(c, row, { ...f, kind }, [{ ...f, kind }])
      await resetSearch(c, row, [], [{ ...f, kind }])
    }
  }
  async function uniqueness(sql: string, kind: Column['kind']) {
    const [r] = await tx.unsafe(
      `select count(*) n from (select ${uniqueTerm({ physical: '(' + sql + ')', kind })} from ${rel} where _archived_at is null and (${sql}) is not null group by 1 having count(*)>1) d`,
    )
    if (Number(r.n)) invalid('Duplicate values in ' + f.label, { uniquenessConflicts: Number(r.n) })
  }
  if (f.derivation) invalid('Calculated fields cannot have this constraint')
  if (s.kind === 'set_choices') {
    const choices = s.choices
    if (
      f.kind !== 'select' ||
      !Array.isArray(choices) ||
      !choices.length ||
      choices.length > 100 ||
      choices.some((k) => typeof k !== 'string' || !k.trim() || k.length > 100)
    )
      invalid('Choose valid options')
    const [r] = await tx.unsafe(
      `select 1 from ${rel} where _archived_at is null and not (${f.multiple ? p + ' <@' : p + ' = any'} (array(select jsonb_array_elements_text($1::jsonb)))) limit 1`,
      [JSON.stringify(choices)],
    )
    if (r) invalid('Existing values use a removed choice')
    return () => tx.unsafe('update platform.columns set choices=$1::jsonb where id=$2', [JSON.stringify(choices), f.id])
  }
  const enabled = s.value ?? (s.kind === 'set_required' ? s.required : s.unique)
  if (typeof enabled !== 'boolean') return invalid('Choose true or false')
  if (s.kind === 'set_required') {
    const empty = !hasColumn(f)
      ? `not exists(select 1 from ${schema}.l_${p.slice(2)} where source_id=r.id)`
      : p +
        ' is null' +
        (f.multiple ? ' or cardinality(' + p + ')=0' : f.kind === 'text' ? ' or btrim(' + p + ")=''" : '')
    if (enabled && (await tx.unsafe(`select 1 from ${rel} r where _archived_at is null and (${empty}) limit 1`)).length)
      invalid('Fill empty values before requiring this field')
    return () => tx.unsafe('update platform.columns set required=$1 where id=$2', [enabled, f.id])
  }
  if (s.kind === 'set_unique') {
    if (f.multiple || !['text', 'number', 'money', 'date', 'select'].includes(f.kind)) invalid('Choose a scalar key')
    if (enabled) await uniqueness(p, f.kind)
    return () => setUnique(c, { ...t }, f, enabled ? [f] : null)
  }
  return invalid('Unsupported schema step')
}
