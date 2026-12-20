// The table editor's changes: a new table, an edited table, a migration that converts
// values from one field into another, and the restore of archived fields. Each is
// reviewed, then applied as one schema change. An organization owner approves them
// (11.3, decision D22). A field that is removed is archived, never dropped.
import { fail, invalid, notFound } from '../db/errors.js'
import {protectFields} from './alter.js'
import { schemaChange, type SchemaChange } from '../catalog/change.js'
import { addColumns, createTable } from '../catalog/ddl.js'
import { uniqueColumns, type Catalog, type Column, type Table } from '../catalog/types.js'
import { compileQuery } from '../compiler/query.js'
import { resolveTable } from '../access/rights.js'
import { openContext, runInWorkspace, type Context as Open } from '../records/context.js'
import type { Context } from '../router/types.js'
import type { PreviewKind } from '../previews/core.js'
import { approvedBy, filled, NOTHING, ownerOnly } from './common.js'
import { columnFor, derivedColumnFor, fieldOf, isDerived, parseFields, sameColumn, type InterfaceField } from './fields.js'
import { isObject, Problems, text, uuid, version, type Json } from './input.js'
import {
  archiveColumn, convert, convertible, convertValue, lockTable, logChange, requireFreeName, requireOwner, resetSearch, restoreColumns, restoreTable, retiredKey,
  setTable, setUnique, tableKey, updateColumn, type Conversion, type TableRow,
} from './schema-steps.js'

const CONCEPTS = ['person', 'organization', 'project', 'location']
const MIGRATION_LIMIT = 200   // a migration is reviewed record by record
type Mapping = { from: string; conversion: Conversion }
type Kind = Omit<PreviewKind, 'family'>

// ----- reading the operations -----------------------------------------------------------

function concept(operation: Json): { concept?: string | null } {
  if (operation.concept === undefined) return {}
  if (operation.concept !== null && !CONCEPTS.includes(operation.concept as string)) invalid('concept: Invalid option')
  return { concept: operation.concept as string | null }
}

function parseTable(operation: Json, existing: boolean): Json {
  const problems = new Problems()
  const name = text(problems, operation.name, 'name', 1, 100)
  const expectedVersion = existing ? version(problems, operation.expectedVersion) : 0
  problems.throwIfAny()
  const fields = parseFields(operation.fields)
  return { kind: operation.kind, ...concept(operation), ...(existing ? { typeId: uuid(operation.typeId, 'typeId'), expectedVersion } : {}), name, fields }
}

function parseMigration(operation: Json): Json {
  const table = parseTable(operation, true)
  const mappings: Record<string, Mapping> = {}
  if (operation.mappings !== undefined && !isObject(operation.mappings)) invalid('mappings: Invalid input: expected record')
  for (const [to, m] of Object.entries((operation.mappings ?? {}) as Json)) {
    if (!isObject(m) || typeof m.from !== 'string' || !['copy', 'text', 'number', 'boolean'].includes(m.conversion as string)) invalid(`mappings.${to}: Invalid input`)
    mappings[to] = { from: (m as Mapping).from, conversion: (m as Mapping).conversion }
  }
  const problems = new Problems()
  const reason = text(problems, typeof operation.reason === 'string' ? operation.reason.trim() : operation.reason, 'reason', 1, 1000)
  problems.throwIfAny()
  const { concept: _concept, ...rest } = table
  return { ...rest, mappings, reason }
}

// ----- what an edit does to each field ----------------------------------------------------

type Diff = {
  kept: { column: Column; field: InterfaceField }[]
  added: InterfaceField[]
  replaced: { column: Column; field: InterfaceField }[]   // same key, another kind of column
  archived: Column[]
}

function diff(catalog: Catalog, table: Table, fields: InterfaceField[], migration: boolean): Diff {
  const out: Diff = { kept: [], added: [], replaced: [], archived: table.columns.filter(c => !fields.some(f => f.key === c.key)) }
  for (const field of fields) {
    const column = table.byKey.get(field.key)
    if (!column) {
      if ([...table.byId.values()].some(c => c.archived && c.key === field.key)) fail(409, 'conflict', `An archived field already uses the key "${field.key}". Restore it or choose another key.`)
      out.added.push(field)
    } else if (sameColumn(fieldOf(catalog, table, column), field)) out.kept.push({ column, field })
    else if (migration) out.replaced.push({ column, field })
    else fail(409, 'migration_required', `${column.label} changes its kind. Use a migration to convert its values.`)
  }
  // A calculation is a column generated from other columns: those must stay as they are.
  const leaving = [...out.archived, ...out.replaced.map(r => r.column)]
  for (const { column } of out.kept) {
    const d = column.derivation
    const needs = d?.kind === 'formula' ? d.columns : d?.kind === 'lookup' ? [d.via] : d?.kind==='computed'?d.inputs:[]
    if (needs.some(id => leaving.some(c => c.id === id))) fail(409, 'migration_required', `${column.label} is calculated from a field this change removes`)
  }
  if (fields.length && !fields.some(f => !isDerived(f))) invalid('fields: A table needs at least one field that is entered')
  return out
}

type Step = { to: string; from: Column; how: Conversion }
function conversions(table: Table, fields: InterfaceField[], mappings: Record<string, Mapping>): Step[] {
  return Object.entries(mappings).map(([to, m]) => {
    const from = table.byKey.get(m.from)
    const field = fields.find(f => f.key === to)
    if (!from || !field || isDerived(field)) return fail(400, 'invalid_mapping', 'Choose current source fields and editable destination fields')
    if (!convertible(from, { kind: field.kind, multiple: field.multiple ?? false }, m.conversion)) fail(400, 'invalid_conversion', `${from.label} cannot be converted into ${field.name} this way`)
    return { to, from, how: m.conversion }
  })
}

// The table of an edit as the catalog has it, for the person who may change it.
function editable(open: Open, operation: Json, includeArchived = false): Table {
  ownerOnly(open)
  const table = open.catalog.tables.get(String(operation.typeId))
  if (!table || (open.access.assistant && !open.access.tables.has(table.id)) || (table.archived && !includeArchived)) return notFound('Table not found')
  if (table.version !== operation.expectedVersion) fail(409, 'stale_version', 'Table changed; preview again')
  return table
}

const readable = (open: Open) => (tableId: string) => open.access.tables.has(tableId)
// Checks every new column against the catalog without creating anything.
function checkColumns(open: Open, fields: InterfaceField[], ownTableId?: string): void {
  for (const f of fields.filter(f => !isDerived(f))) columnFor(f, open.catalog, readable(open), ownTableId)
  const all=ownTableId?[...fields,...(open.catalog.tables.get(ownTableId)?.columns??[]).map(c=>fieldOf(open.catalog,open.catalog.tables.get(ownTableId)!,c))]:fields
  for(const f of fields.filter(f=>f.lookup))derivedColumnFor(f,all,Object.fromEntries(all.map(v=>[v.key,v.key])),open.catalog)
}

// ----- applying -----------------------------------------------------------------------------

const actorOf = (context: Context) => ({ userId: context.session.userId, principal: context.session.principal, requestId: context.requestId })

// New columns: the entered ones first, then the calculated ones, which refer to them by id.
export async function addFields(change: SchemaChange, open: Open, tableId: string, all: InterfaceField[], added: InterfaceField[], ids: Record<string, string>): Promise<Record<string, string>> {
  const plain = added.filter(f => !isDerived(f))
  if (plain.length) Object.assign(ids, await addColumns(change, tableId, plain.map(f => columnFor(f, open.catalog, readable(open), tableId))))
  const derived = added.filter(f=>isDerived(f)&&!f.computed)
  if (derived.length) Object.assign(ids, await addColumns(change, tableId, derived.map(f => derivedColumnFor(f, all, ids, open.catalog))))
  const pending=added.filter(f=>f.computed)
  if(pending.length){
    const {translate}=await import('./calculate.js')
    while(pending.length){
      const n=pending.findIndex(f=>f.computed!.fields.every(k=>Object.hasOwn(ids,k)&&!pending.some(p=>p.key===k)))
      if(n<0)return invalid('Missing or circular calculation input')
      const [f]=pending.splice(n,1),c=f.computed!
      const inline=c.fields.some(k=>all.some(x=>x.key===k&&isDerived(x)))
      Object.assign(ids,await addColumns(change,tableId,[{key:f.key,label:f.name,kind:f.kind,derivation:{
        kind:'computed',inputs:c.fields.map(k=>ids[k]),body:c.source,sql:translate(f,all),inline
      }}]))
    }
  }
  return ids
}

// An edit or a migration of one table, as one schema change.
async function applyEdit(context: Context, operation: Json, previewId: string): Promise<Json> {
  const fields = operation.fields as InterfaceField[]
  const mappings = (operation.mappings ?? {}) as Record<string, Mapping>
  const migration = operation.kind === 'migrate_type'
  const open = await openContext(context.db, context.session, context.workspaceId, { catalog: true, access: true })
  const table = editable(open, operation)
  const plan = diff(open.catalog, table, fields, migration)
  protectFields(open,table,[...plan.archived,...plan.replaced.map(x=>x.column)])
  const steps = conversions(table, fields, mappings)
  return schemaChange(context.db, context.workspaceId, actorOf(context), async change => {
    await requireOwner(change)
    const row = await lockTable(change, table.id, Number(operation.expectedVersion))
    if (String(operation.name) !== row.label) await requireFreeName(change, String(operation.name), table.id)
    for (const { column } of plan.replaced) await archiveColumn(change, column, retiredKey(column.key))
    await resetSearch(change, row, [...plan.archived, ...plan.replaced.map(r => r.column)], [])
    const ids = Object.fromEntries(table.columns.map(c => [c.key, c.id]))
    await addFields(change, open, table.id, fields, [...plan.added, ...plan.replaced.map(r => r.field)], ids)
    for (const { column, field } of plan.kept) {
      await updateColumn(change, column, field, fields.indexOf(field))
      const before = fieldOf(open.catalog, table, column)
      if (!!before.unique !== !!field.unique || JSON.stringify(before.uniqueWith ?? []) !== JSON.stringify(field.uniqueWith ?? [])) {
        const others = (field.uniqueWith ?? []).map(key => table.byKey.get(key)).filter((c): c is Column => !!c)
        await setUnique(change, row, column, field.unique ? uniqueColumns({ byKey: new Map(others.map(c => [c.key, c])) }, { ...column, settings: { uniqueWith: field.uniqueWith } }) : null)
      }
    }
    const physical = await change.tx.unsafe('select id, physical_name from platform.columns where table_id = $1', [table.id])
    const converted = await convert(change, row, steps.map(s => {
      const field = fields.find(f => f.key === s.to)!
      return { from: s.from, how: s.how, to: { kind: field.kind, multiple: field.multiple ?? false, physical: String(physical.find(p => p.id === ids[s.to])!.physical_name) } }
    }))
    // archived last: a field that is removed may be the source of a conversion
    for (const column of plan.archived) await archiveColumn(change, column)
    for (const field of [...plan.added, ...plan.replaced.map(r => r.field)]) await change.tx.unsafe('update platform.columns set position = $2 where id = $1', [ids[field.key], fields.indexOf(field)])
    const next = row.version + 1
    await setTable(change, table.id, { label: String(operation.name), version: next, ...('concept' in operation ? { concept: operation.concept as string | null } : {}) })
    await logChange(change, migration ? 'table.migrate' : 'table.update', table.id, {
      name: operation.name, added: plan.added.map(f => f.key), archived: plan.archived.map(c => c.key), replaced: plan.replaced.map(r => r.column.key),
      ...(migration ? { mappings, reason: operation.reason, records: converted.length } : {}),
    }, approvedBy(context, previewId))
    return { objects: [{ id: table.id, kind: 'type', version: next }, ...converted.map(r => ({ id: r.id, kind: 'record', version: r.version }))] }
  })
}

const checkOnly = (context: Context, check: (open: Open) => void): Promise<null> =>
  runInWorkspace(context.db, context.session, context.workspaceId, {}, open => { check(open); return { args: {}, statements: [NOTHING], read: () => null } })

async function validate(fields:unknown){
  if((fields as InterfaceField[]).some(f=>f.computed)) (await import('./calculate.js')).validateCalculations(fields as InterfaceField[])
}

export const schemaPreviews: Record<string, Kind> = {
  create_type: {
    prepare: async (context, operation) => {
      const prepared = parseTable(operation, false)
      await validate(prepared.fields)
      await checkOnly(context, open => { ownerOnly(open); checkColumns(open, prepared.fields as InterfaceField[]) })
      return { operation: prepared }
    },
    apply: async (context, operation, preview) => {
      const fields = operation.fields as InterfaceField[]
      const open = await openContext(context.db, context.session, context.workspaceId, { catalog: true, access: true })
      ownerOnly(open)
      return schemaChange(context.db, context.workspaceId, actorOf(context), async change => {
        await requireOwner(change)
        await requireFreeName(change, String(operation.name))
        const created = await createTable(change, { key: await tableKey(change, String(operation.name)), label: String(operation.name), columns: fields.filter(f => !isDerived(f)).map(f => columnFor(f, open.catalog, readable(open))) })
        const ids = await addFields(change, open, created.id, fields, fields.filter(isDerived), { ...created.columnIds })
        for (const [position, field] of fields.entries()) await change.tx.unsafe('update platform.columns set position = $2 where id = $1', [ids[field.key], position])
        // a new table starts at version 1 whatever the steps above did to it
        await setTable(change, created.id, { label: String(operation.name), version: 1, concept: (operation.concept as string | null | undefined) ?? null })
        await logChange(change, 'table.create', created.id, { name: operation.name, fields: fields.map(f => f.key) }, approvedBy(context, preview.id))
        return { objects: [{ id: created.id, kind: 'type', version: 1, name: operation.name }] }
      })
    },
  },

  update_type: {
    prepare: async (context, operation) => {
      const prepared = parseTable(operation, true)
      await validate(prepared.fields)
      let removed:string[] = []
      await checkOnly(context, open => {
        const plan = diff(open.catalog, editable(open, prepared), prepared.fields as InterfaceField[], false)
        removed=plan.archived.map(f=>f.key)
        protectFields(open,editable(open,prepared),plan.archived)
        checkColumns(open, plan.added, String(prepared.typeId))
      })
      return { operation: prepared, shown: { calculationPreview: [], ...(removed.length && {websiteOnly:true,removed}) } }
    },
    apply: (context, operation, preview) => applyEdit(context, operation, preview.id),
  },

  migrate_type: {
    prepare: async (context, operation) => {
      const prepared = parseMigration(operation)
      await validate(prepared.fields)
      const fields = prepared.fields as InterfaceField[]
      // One flight: every record of the table, live and archived, to show what each will hold.
      const shown = await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
        const table = editable(open, prepared)
        const plan = diff(open.catalog, table, fields, true)
        protectFields(open,table,[...plan.archived,...plan.replaced.map(x=>x.column)])
        checkColumns(open, [...plan.added, ...plan.replaced.map(r => r.field)], table.id)
        const steps = conversions(table, fields, prepared.mappings as Record<string, Mapping>)
        const view = resolveTable(open.catalog, open.access, table.id)
        const pages = [0, 100].map((offset, n) => compileQuery(open.catalog, view, { archived: 'all', limit: 100, offset, count: n === 0 }, ['q', n]))
        return {
          args: { q: pages.map(p => p.args) }, statements: pages.flatMap(p => p.statements),
          read: results => {
            const first = pages[0].read(results.slice(0, 2))
            if ((first.total ?? 0) > MIGRATION_LIMIT) fail(409, 'migration_limit', `A migration converts up to ${MIGRATION_LIMIT} records at once`)
            const rows = [...first.rows, ...pages[1].read(results.slice(2)).rows]
            const kept = new Set(plan.kept.map(k => k.field.key))
            const records = rows.map(row => {
              const data: Json = {}
              for (const f of fields.filter(f => !isDerived(f))) {
                const step = steps.find(s => s.to === f.key)
                const value = step ? convertValue(row.data[step.from.key], step.how) : { ok: true, value: kept.has(f.key) ? row.data[f.key] ?? null : null }
                if (!value.ok) fail(400, 'invalid_conversion', `${step!.from.label} holds values that cannot be converted into ${f.name}`)
                data[f.key] = value.value
              }
              return { id: row.id, version: row.version, before: filled(row.data), data, state: row.archived ? 'archived' : 'draft' }
            })
            return { ...(plan.archived.length+plan.replaced.length>0&&{websiteOnly:true}), beforeFields: view.fields.map(f => fieldOf(open.catalog, table, f.column)), records }
          },
        }
      })
      return { operation: prepared, shown }
    },
    apply: (context, operation, preview) => applyEdit(context, operation, preview.id),
  },

  restore_archived_schema: {
    prepare: async (context, operation) => {
      const problems = new Problems()
      const expectedVersion = version(problems, operation.expectedVersion)
      problems.throwIfAny()
      const keys = operation.fields === undefined ? null : parseKeys(operation.fields)
      const prepared: Json = { kind: 'restore_archived_schema', typeId: uuid(operation.typeId, 'typeId'), expectedVersion, ...(keys ? { fields: keys } : {}) }
      const shown = await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
        const { table, columns } = restorable(open, prepared)
        return { args: {}, statements: [NOTHING], read: () => ({
          fields: columns.map(c => ({ key: c.key, name: c.label })), tableName: table.label, tableArchived: table.archived,
          retains: 'Record values were never removed. Restored fields return to Database, pickers and exports.',
        }) }
      })
      return { operation: prepared, shown }
    },
    apply: async (context, operation, preview) => {
      const open = await openContext(context.db, context.session, context.workspaceId, { catalog: true, access: true })
      const { table, columns } = restorable(open, operation)
      return schemaChange(context.db, context.workspaceId, actorOf(context), async change => {
        await requireOwner(change)
        const row: TableRow = await lockTable(change, table.id, Number(operation.expectedVersion), true)
        if (columns.length) await restoreColumns(change, columns.map(c => c.id))
        if (row.archived) { await requireFreeName(change, row.label, table.id); await restoreTable(change, table.id) }
        await resetSearch(change, row, [], columns)
        await setTable(change, table.id, { label: row.label, version: row.version + 1 })
        const restoredFields = columns.map(c => ({ key: c.key, name: c.label }))
        await logChange(change, 'table.restore', table.id, { fields: restoredFields.map(f => f.key), table: row.archived }, approvedBy(context, preview.id))
        return { objects: [{ id: table.id, kind: 'type', restoredFields, tableRestored: row.archived, name: row.label }] }
      })
    },
  },
}

function parseKeys(input: unknown): string[] {
  if (!Array.isArray(input) || input.length < 1 || input.length > 200 || input.some(k => typeof k !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(k))) invalid('fields: expected 1 to 200 field keys')
  return input as string[]
}

// The archived fields a restore brings back: the ones named, or all of them.
function restorable(open: Open, operation: Json): { table: Table; columns: Column[] } {
  const table = editable(open, operation, true)
  const archived = [...table.byId.values()].filter(c => c.archived)
  if (!archived.length && !table.archived) fail(409, 'not_archived', 'Nothing archived to restore')
  const keys = operation.fields as string[] | undefined
  if (keys?.some(key => !archived.some(c => c.key === key))) fail(404, 'field_unavailable', 'Field unavailable')
  return { table, columns: keys ? archived.filter(c => keys.includes(c.key)) : archived }
}
