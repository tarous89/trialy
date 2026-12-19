// Step 1 of the write path (8.2): values are checked in process against the catalog with
// the shared rules of app/shared/validation.ts, and turned into what the save statement
// unpacks: values by physical column name, lists of links by field.
import { checkValue, normalizeValue, parseValue, type Field, type ValidationIssue } from '../../../shared/validation.js'
import { isLinkList } from '../catalog/types.js'
import type { FieldAccess, TableView } from '../access/rights.js'
import { fail } from '../db/errors.js'
import { isUuid } from '../compiler/values.js'

export type Prepared = { values: Record<string, unknown>; links: Record<string, string[]>; people: string[] }
type Issue = Omit<ValidationIssue, 'row'>

const MAX_TEXT = 50_000
const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)

const asField = ({ key, column }: FieldAccess): Field => ({
  key, name: column.label, kind: column.kind, required: column.required, multiple: column.multiple, options: column.choices ?? undefined,
  unique: column.uniqueKey, ...(column.settings as Partial<Field> | null ?? {}),
})

function checkOne(access: FieldAccess, field: Field, view: TableView, value: unknown): Issue[] {
  const { column } = access
  const issue = (code: string, message: string): Issue[] => [{ field: field.key, code, message }]
  if (typeof value === 'string' && value.length > MAX_TEXT) return issue('invalid_value', `${field.name} is too long`)
  if (typeof value === 'string' && value.includes('\u0000')) return issue('invalid_value', `${field.name} contains a character that cannot be stored`)
  if (column.kind === 'relationship') {
    if (!isUuid(value) || !column.targetTableId || !view.readable(column.targetTableId)) return issue('invalid_reference', 'Related record is unavailable')
    return []
  }
  if (column.kind === 'document') return isUuid(value) ? [] : issue('invalid_reference', 'Document version is unavailable')
  return checkValue({ ...field, multiple: false }, value)
}

// data holds the caller's field keys. partial: an update, where an absent field keeps its value.
export function prepare(view: TableView, data: Record<string, unknown>, partial: boolean): { prepared: Prepared; issues: Issue[] } {
  const prepared: Prepared = { values: {}, links: {}, people: [] }
  const issues: Issue[] = []
  for (const key of Object.keys(data)) {
    if (!view.byKey.get(key)?.writable) fail(400, 'invalid_field', 'A field is unavailable or unknown', { field: key })
  }
  for (const access of view.fields) {
    if (!access.writable) {
      if (!partial && access.column.required && !access.column.derivation) fail(403, 'required_field_unavailable', 'A required creation field is unavailable')
      continue
    }
    const field = asField(access)
    const { column } = access
    if (partial && !(access.key in data)) continue
    const parsed = parseValue(field, data[access.key])
    if ('issue' in parsed) { issues.push(parsed.issue); continue }
    let value = normalizeValue(field, parsed.value)
    if (blank(value)) {
      if (column.required) issues.push({ field: field.key, code: 'required_field', message: `${field.name} is required` })
      else if (isLinkList(column)) prepared.links[column.physical] = []
      else prepared.values[column.physical] = null
      continue
    }
    if (column.multiple) {
      if (!Array.isArray(value)) value = [value]
      const list = value as unknown[]
      if (list.length > 100 || new Set(list).size !== list.length || list.some(x => !['string', 'number'].includes(typeof x))) {
        issues.push({ field: field.key, code: 'invalid_value', message: 'Use up to 100 distinct values' }); continue
      }
      const found = list.flatMap(item => checkOne(access, field, view, item))
      if (found.length) { issues.push(...found); continue }
      if (isLinkList(column)) prepared.links[column.physical] = list as string[]
      else prepared.values[column.physical] = list
      if (column.kind === 'person') prepared.people.push(...(list as string[]))
      continue
    }
    if (Array.isArray(value)) { issues.push({ field: field.key, code: 'invalid_value', message: `${field.name} takes one value` }); continue }
    const found = checkOne(access, field, view, value)
    if (found.length) { issues.push(...found); continue }
    prepared.values[column.physical] = value
    if (column.kind === 'person') prepared.people.push(value as string)
  }
  return { prepared, issues }
}

// Every problem is reported; the error carries the first one's code and message (as today).
export function throwIssues(issues: (Issue & { row?: number | null })[]): void {
  if (!issues.length) return
  const first = issues[0]
  fail(first.status ?? 400, first.code, first.message, { issues: issues.map(({ status: _status, ...i }) => ({ row: null, ...i })) })
}
