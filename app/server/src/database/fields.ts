// Fields as the interface writes them, to and from the catalog's columns. The interface
// keeps its own vocabulary (name, options, targetTypeId, unique, formula by field keys);
// the catalog stores labels, choices, target tables and derivations by column id. What
// the catalog has no column for (the assistant flag, the description, the declared
// checks and the renderer) is carried in `settings`, where the write path already reads
// the declared checks from.
import { fail, invalid } from '../db/errors.js'
import type { NewColumn } from '../catalog/ddl.js'
import type { Catalog, Column, Derivation, FieldKind, Table } from '../catalog/types.js'
import { FIELD_FORMATS, NORMALIZE_RULES, fieldValidationProblems, type Field as CheckedField } from '../../../shared/validation.js'
import { isUuid } from '../compiler/values.js'
import { isObject, type Json } from './input.js'

export const KINDS: FieldKind[] = ['text', 'number', 'money', 'date', 'boolean', 'select', 'relationship', 'person', 'document', 'table', 'field']
const KEY = /^[a-z][a-z0-9_]{0,63}$/
const FORMULA_OPS = ['sum', 'product', 'difference', 'ratio'] as const
const LOOKUP_OPS = ['first', 'sum', 'count', 'min', 'max', 'join'] as const
// The keys a field definition may carry, in the order the interface's own schema lists them.
const FIELD_KEYS = ['key', 'name', 'description', 'kind', 'required', 'ai', 'options', 'targetTypeId', 'unique', 'multiple', 'range', 'format', 'normalize', 'uniqueWith', 'computed', 'lookup', 'renderer', 'formula']
const SETTINGS = ['description', 'range', 'format', 'normalize', 'uniqueWith', 'renderer'] as const

export type InterfaceField = {
  key: string; name: string; kind: FieldKind; required: boolean; ai: boolean
  description?: string; options?: string[]; targetTypeId?: string; unique?: boolean; multiple?: boolean
  range?: { min?: number | string; max?: number | string }; format?: string; normalize?: string[]; uniqueWith?: string[]
  computed?: {fields:string[];source:string}
  lookup?: { reference: string; field: string; aggregate: typeof LOOKUP_OPS[number] }
  renderer?: Json
  formula?: { operator: typeof FORMULA_OPS[number]; fields: string[] }
}

// ----- catalog -> interface -----------------------------------------------------------

function derivationOf(catalog: Catalog, table: Table, d: Derivation | null): Pick<InterfaceField, 'formula' | 'lookup' | 'computed'> {
  if(d?.kind==='computed')return {computed:{fields:d.inputs.map(id=>table.byId.get(id)?.key??id),source:d.body}}
  if (d?.kind === 'formula') return { formula: { operator: d.op, fields: d.columns.map(id => table.byId.get(id)?.key ?? id) } }
  if (d?.kind === 'lookup') {
    const via = table.byId.get(d.via)
    const source = via?.targetTableId && d.column ? catalog.tables.get(via.targetTableId)?.byId.get(d.column) : undefined
    return { lookup: { reference: via?.key ?? d.via, field: source?.key ?? '', aggregate: d.op === 'value' ? 'first' : d.op } }
  }
  return {}
}

// The field as the table editor reads it and sends it back (GET types, record versions).
export function fieldOf(catalog: Catalog, table: Table, column: Column): InterfaceField {
  const s = column.settings ?? {}
  const out: InterfaceField = { ai: s.ai !== false, key: column.key, kind: column.kind, name: column.label, required: column.required }
  if (column.uniqueKey) out.unique = true
  // A reference field always says whether it holds one or several; other kinds only when they hold several.
  if (column.multiple || ['relationship', 'person', 'document'].includes(column.kind)) out.multiple = column.multiple
  if (column.choices) out.options = column.choices
  if (column.targetTableId) out.targetTypeId = column.targetTableId
  for (const key of SETTINGS) if (s[key] !== undefined && s[key] !== null) (out as Json)[key] = s[key]
  return { ...out, ...derivationOf(catalog, table, column.derivation) }
}

// The field as the schema lists read it (read_account_schema, read_workspace_schema,
// read_database_table). `canEditContext` is constant: field descriptions are not edited
// from these lists any more.
export function schemaField(column: Column, access: { readable: boolean; writable: boolean }, withOptions = false): Json {
  return {
    key: column.key, name: column.label, kind: column.kind, description: access.readable ? String(column.settings?.description ?? '') : '', canEditContext: false,
    required: column.required, multiple: column.multiple, targetTypeId: column.targetTableId, derived: !!column.derivation,
    readable: access.readable, writable: access.writable, ...(withOptions ? { options: column.choices ?? [] } : {}),
  }
}

// ----- interface -> catalog -----------------------------------------------------------

const zodPath = (index: number, key?: string) => `fields.${index}${key ? '.' + key : ''}`

// Reads a list of field definitions as the table editor sends it. Defaults are filled in
// (`required` false, `ai` true), unknown keys are refused, and the declared checks are
// checked themselves. The answer keeps the interface's key order, because it is shown back.
export function parseFields(input: unknown): InterfaceField[] {
  if (!Array.isArray(input)) invalid('fields: Invalid input: expected array, received ' + (input === undefined ? 'undefined' : typeof input))
  const raw = input as unknown[]
  if (raw.length < 1) invalid('fields: Too small: expected array to have >=1 items')
  if (raw.length > 100) invalid('fields: Too big: expected array to have <=100 items')
  const fields = raw.map((entry, n) => {
    if (!isObject(entry)) return invalid(`${zodPath(n)}: Invalid input: expected object`)
    let f: Json = entry
    const unknown = Object.keys(f).find(key => !FIELD_KEYS.includes(key))
    if (unknown) invalid(`${zodPath(n)}: Unrecognized key: "${unknown}"`)
    if (typeof f.key !== 'string' || !KEY.test(f.key)) invalid(`${zodPath(n, 'key')}: Invalid string: must match pattern /^[a-z][a-z0-9_]{0,63}$/`)
    if (typeof f.name !== 'string' || f.name.length < 1 || f.name.length > 100) invalid(`${zodPath(n, 'name')}: expected 1 to 100 characters`)
    if (!KINDS.includes(f.kind as FieldKind)) invalid(`${zodPath(n, 'kind')}: Invalid option: expected one of ${KINDS.map(k => `"${k}"`).join('|')}`)
    for (const flag of ['required', 'ai', 'unique', 'multiple']) if (f[flag] !== undefined && typeof f[flag] !== 'boolean') invalid(`${zodPath(n, flag)}: Invalid input: expected boolean`)
    if (f.description !== undefined && (typeof f.description !== 'string' || f.description.trim().length > 2000)) invalid(`${zodPath(n, 'description')}: expected up to 2000 characters`)
    if (f.options !== undefined && (!Array.isArray(f.options) || f.options.length > 100 || f.options.some(o => typeof o !== 'string' || o.length > 100))) invalid(`${zodPath(n, 'options')}: expected up to 100 options of up to 100 characters`)
    if (f.targetTypeId !== undefined && !isUuid(f.targetTypeId)) invalid(`${zodPath(n, 'targetTypeId')}: Invalid UUID`)
    if (f.format !== undefined && !(FIELD_FORMATS as readonly unknown[]).includes(f.format)) invalid(`${zodPath(n, 'format')}: Invalid option`)
    if (f.normalize !== undefined && (!Array.isArray(f.normalize) || f.normalize.length > 4 || f.normalize.some(r => !(NORMALIZE_RULES as readonly unknown[]).includes(r)))) invalid(`${zodPath(n, 'normalize')}: Invalid option`)
    if (f.uniqueWith !== undefined && (!Array.isArray(f.uniqueWith) || f.uniqueWith.length > 4 || f.uniqueWith.some(k => typeof k !== 'string' || !KEY.test(k)))) invalid(`${zodPath(n, 'uniqueWith')}: expected up to 4 field keys`)
    if (f.range !== undefined) {
      const ok = isObject(f.range) && Object.keys(f.range).every(k => k === 'min' || k === 'max')
        && Object.values(f.range as Json).every(v => v === undefined || (typeof v === 'number' && Number.isFinite(v)) || (typeof v === 'string' && v.length <= 10))
      if (!ok) invalid(`${zodPath(n, 'range')}: Invalid input`)
    }
    if (f.renderer !== undefined && (!isObject(f.renderer) || JSON.stringify(f.renderer).length > 12_000)) invalid(`${zodPath(n, 'renderer')}: Invalid input`)
    if (f.formula !== undefined) {
      const formula = f.formula as Json
      const ok = isObject(formula) && (FORMULA_OPS as readonly unknown[]).includes(formula.operator) && Array.isArray(formula.fields)
        && formula.fields.length >= 2 && formula.fields.length <= 10 && formula.fields.every(k => typeof k === 'string')
      if (!ok) invalid(`${zodPath(n, 'formula')}: Invalid input`)
    }
    if (f.lookup !== undefined) {
      const lookup = f.lookup as Json
      const ok = isObject(lookup) && typeof lookup.reference === 'string' && typeof lookup.field === 'string'
        && (lookup.aggregate === undefined || (LOOKUP_OPS as readonly unknown[]).includes(lookup.aggregate))
      if (!ok) invalid(`${zodPath(n, 'lookup')}: Invalid input`)
      f = { ...f, lookup: { reference: lookup.reference, field: lookup.field, aggregate: lookup.aggregate ?? 'first' } }
    }
    // The parser runs only after the declaration and input list have been bounded.
    if (f.computed !== undefined) {
      const c=f.computed
      if(!isObject(c)||!Array.isArray(c.fields)||c.fields.length>20||c.fields.some(k=>typeof k!=='string'||!KEY.test(k))||
         typeof c.source!=='string'||!c.source.trim()||c.source.length>4096||f.multiple||f.lookup||f.formula||
         !['text','number','money','date','boolean'].includes(String(f.kind))) invalid('Invalid calculation or result kind')
    }
    const filled: Json = { ...f, required: f.required ?? false, ai: f.ai ?? true, ...(typeof f.description === 'string' ? { description: f.description.trim() } : {}) }
    return Object.fromEntries(FIELD_KEYS.filter(key => filled[key] !== undefined).map(key => [key, filled[key]])) as InterfaceField
  })
  if (new Set(fields.map(f => f.key)).size !== fields.length) invalid('fields: Duplicate field keys')
  const problems = fieldValidationProblems(fields as CheckedField[])
  if (problems.length) invalid(problems.map(p => `fields: ${p}`).join('; '))
  for (const f of fields) {
    if (f.kind === 'relationship' && !f.targetTypeId) invalid(`fields: ${f.name} needs a table to link to`)
    if ((f.formula || f.lookup || f.computed) && (f.required || f.unique)) invalid(`fields: ${f.name} is calculated and cannot be required or unique`)
    if (f.formula && f.formula.fields.some(key => !fields.some(x => x.key === key && (x.kind === 'number' || x.kind === 'money') && !x.multiple && !x.formula && !x.lookup && !x.computed))) {
      invalid(`fields: ${f.name} adds up fields that are not single numbers of this table`)
    }
    if (f.lookup && !fields.some(x => x.key === f.lookup!.reference && x.kind === 'relationship' && !x.lookup)) invalid(`fields: ${f.name} looks up through a field that is not a link`)
  }
  return fields
}

export const isDerived = (f: InterfaceField): boolean => !!(f.formula || f.lookup || f.computed)

function settingsOf(f: InterfaceField): Json | undefined {
  const out: Json = {}
  if (f.ai === false) out.ai = false
  for (const key of SETTINGS) if (f[key] !== undefined && f[key] !== '') out[key] = f[key]
  return Object.keys(out).length ? out : undefined
}

// A column of the catalog for a field that is entered by people. A link must name a
// table of this workspace that the caller can see.
export function columnFor(f: InterfaceField, catalog: Catalog, readable: (tableId: string) => boolean, ownTableId?: string): NewColumn {
  if (f.targetTypeId && f.targetTypeId !== ownTableId) {
    const target = catalog.tables.get(f.targetTypeId)
    if (!target || target.archived || !readable(target.id)) fail(400, 'invalid_reference', `${f.name} links to a table that is unavailable`)
  }
  return {
    key: f.key, label: f.name, kind: f.kind, multiple: f.multiple ?? false, required: f.required, uniqueKey: f.unique ?? false,
    choices: f.options, targetTableId: f.targetTypeId, settings: settingsOf(f),
  }
}

// The derivation of a calculated field, by column ids. `columnIds` are this table's
// columns by key (new ones included); the source of a lookup is found in the linked table.
export function derivedColumnFor(f: InterfaceField, fields: InterfaceField[], columnIds: Record<string, string>, catalog: Catalog): NewColumn {
  const base = { key: f.key, label: f.name, multiple: false, required: false, settings: settingsOf(f) }
  if (f.formula) {
    return { ...base, kind: 'number', derivation: { kind: 'formula', op: f.formula.operator, columns: f.formula.fields.map(key => columnIds[key] ?? invalid(`fields: ${f.name} adds up an unknown field`)) } }
  }
  const via = fields.find(x => x.key === f.lookup!.reference)!
  const source = catalog.tables.get(via.targetTypeId ?? '')?.byKey.get(f.lookup!.field)
  if (source && (source.multiple||source.derivation?.kind==='lookup'||source.derivation?.kind==='computed'&&source.derivation.inline)) invalid('Choose a single stored value for the lookup')
  if (f.lookup!.aggregate==='sum'&&source&&!['number','money'].includes(source.kind)) invalid('Only numeric values can be added')
  if (!source && f.lookup!.aggregate !== 'count') invalid(`fields: ${f.name} looks up a field the linked table does not have`)
  const op = f.lookup!.aggregate === 'first' && !via.multiple ? 'value' : f.lookup!.aggregate
  return { ...base, kind: f.kind, derivation: { kind: 'lookup', via: columnIds[via.key], column: source?.id ?? null, op } }
}

// What of an existing field a table edit may change in place: the label, whether it is
// required, its options, the assistant flag and the declared checks. Everything else is a
// different column and goes through a migration.
export function sameColumn(before: InterfaceField, after: InterfaceField): boolean {
  const shape = (f: InterfaceField) => JSON.stringify([f.kind, f.multiple ?? false, f.targetTypeId ?? null, f.formula ?? null, f.lookup ?? null, f.computed?.fields, f.computed?.source])
  return shape(before) === shape(after)
}
export const settingsFor = settingsOf
