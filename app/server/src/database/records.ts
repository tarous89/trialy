// Record changes that are reviewed before they are saved: one new record, one edit, a
// batch of both (an import), and the edits and deletions of the Database page. Preparing
// checks everything the save will check and works out what the review shows; applying
// hands the changes to the write path of the engine (records/save.ts), which saves them
// completely or not at all.
import crypto from 'node:crypto'
import { fail, notFound, PlatformError } from '../db/errors.js'
import { resolveTable, type TableView } from '../access/rights.js'
import { hasColumn, isLinkList, linkTable } from '../catalog/types.js'
import { ARGS, Values } from '../compiler/values.js'
import { runInWorkspace, type Context as Open } from '../records/context.js'
import { save, type Change } from '../records/save.js'
import { prepare as checkValues } from '../records/validate.js'
import type { Context } from '../router/types.js'
import type { PreviewKind } from '../previews/core.js'
import { filled, NOTHING } from './common.js'
import { isObject, list, Problems, text, uuid, values, version, type Json } from './input.js'
import { locate, type Located } from './locate.js'
import { uniqueCheck, type Candidate, type UniqueCheck } from './uniqueness.js'

type Create = { kind: 'create_record'; typeId: string; data: Json }
type Update = { kind: 'update_record'; recordId: string; expectedVersion: number; data: Json; reason?: string }
type Deletion = { recordId: string; expectedVersion: number }
// What one preview changes. `tableId`: the one table of a Database-page save. `numbered`:
// problems name their row, as an import's do.
type Plan = { changes: (Create | Update)[]; deletions: Deletion[]; tableId: string | null; numbered: boolean; staleMessage: string }
type Issue = { field: string | null; row: number | null; code: string; message: string }
type FieldChange = { typeId: string; recordId: string | null; field: string; label: string; derived: boolean; beforePresent: boolean; before: unknown; afterPresent: boolean; after: unknown }

const SAVE_SIZE = 50   // the engine saves up to 50 changes at once

// ----- reading the interface's operations ----------------------------------------------

function parseWrite(problems: Problems, input: unknown, path: string, updateOnly = false): Create | Update {
  const o = isObject(input) ? input : {}
  if (o.kind === 'create_record' && !updateOnly) return { kind: 'create_record', typeId: uuid(o.typeId, `${path}typeId`), data: values(problems, o.data, `${path}data`) }
  if (o.kind !== 'update_record') problems.add(`${path}kind`, 'Invalid discriminator value')
  const reason = o.reason === undefined || updateOnly ? {} : { reason: text(problems, o.reason, `${path}reason`, 0, 1000) }
  return { kind: 'update_record', recordId: uuid(o.recordId, `${path}recordId`), expectedVersion: version(problems, o.expectedVersion, `${path}expectedVersion`), data: values(problems, o.data, `${path}data`), ...reason }
}

function parse(operation: Json): { operation: Json; plan: Plan } {
  const problems = new Problems()
  let plan: Plan
  let parsed: Json
  if (operation.kind === 'bulk_records') {
    const changes = list(problems, operation.changes, 'changes', 1, 200).map((c, n) => parseWrite(problems, c, `changes.${n}.`))
    parsed = { kind: 'bulk_records', changes }
    plan = { changes, deletions: [], tableId: null, numbered: true, staleMessage: 'A record changed. Refresh and preview again.' }
  } else if (operation.kind === 'database_changes') {
    const tableId = uuid(operation.typeId, 'typeId')
    const updates = list(problems, operation.updates ?? [], 'updates', 0, 100).map((c, n) => parseWrite(problems, c, `updates.${n}.`, true) as Update)
    const deletions = list(problems, operation.deletions ?? [], 'deletions', 0, 100).map((d, n) => {
      const o = isObject(d) ? d : {}
      return { recordId: uuid(o.recordId, `deletions.${n}.recordId`), expectedVersion: version(problems, o.expectedVersion, `deletions.${n}.expectedVersion`) }
    })
    parsed = { kind: 'database_changes', typeId: tableId, updates, deletions }
    plan = { changes: updates, deletions, tableId, numbered: false, staleMessage: 'A record changed. Discard or review your edits before saving again' }
  } else {
    const change = parseWrite(problems, operation, '')
    parsed = change
    plan = { changes: [change], deletions: [], tableId: null, numbered: false, staleMessage: 'The record changed. Refresh and preview again.' }
  }
  problems.throwIfAny()
  const ids = [...plan.changes.flatMap(c => (c.kind === 'update_record' ? [c.recordId] : [])), ...plan.deletions.map(d => d.recordId)]
  if (new Set(ids).size !== ids.length) fail(400, 'invalid_input', 'A save may change a record only once')
  return { operation: parsed, plan }
}

// ----- the interface's words for the engine's refusals -----------------------------------

function refuse(issues: Issue[], numbered: boolean): void {
  if (!issues.length) return
  const first = issues[0]
  fail(first.code === 'duplicate_value' ? 409 : 400, first.code, numbered && first.row ? `Row ${first.row}: ${first.message}` : first.message, { issues, issueCount: issues.length })
}

function translated(error: unknown, plan: Pick<Plan, 'numbered' | 'staleMessage'>): unknown {
  if (!(error instanceof PlatformError)) return error
  if (error.code === 'invalid_field') return new PlatformError(403, 'field_read_only', 'Editing is restricted for one or more fields')
  if (error.code === 'forbidden') return new PlatformError(403, 'field_read_only', 'This table is read-only')
  if (error.code === 'stale_value') return new PlatformError(409, 'stale_version', plan.staleMessage, error.details)
  if (error.code === 'conflict') {
    const issue = { field: (error.details?.field as string | null) ?? null, row: null, code: 'duplicate_value', message: error.message }
    return new PlatformError(409, 'duplicate_value', error.message, { issues: [issue], issueCount: 1 })
  }
  const issues = error.details?.issues as Issue[] | undefined
  if (issues?.length) return new PlatformError(error.status, error.code, plan.numbered && issues[0].row ? `Row ${issues[0].row}: ${issues[0].message}` : error.message, { issues, issueCount: issues.length })
  return error
}

// ----- preparing ---------------------------------------------------------------------------

const blank = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && v.length === 0)
const same = (a: unknown, b: unknown) => JSON.stringify(blank(a) ? null : a) === JSON.stringify(blank(b) ? null : b)

// The values of one change as the engine will store them, by field key, and its problems.
function checked(view: TableView, data: Json, partial: boolean, row: number | null): { byKey: Json; byColumn: Json; issues: Issue[] } {
  const { prepared, issues } = checkValues(view, data, partial)
  const byKey: Json = {}
  for (const f of view.fields) {
    const stored = isLinkList(f.column) ? prepared.links[f.column.physical] : prepared.values[f.column.physical]
    if (stored !== undefined) byKey[f.key] = stored
  }
  return { byKey, byColumn: prepared.values, issues: issues.map(issue => ({ field: issue.field, row, code: issue.code, message: issue.message })) }
}

function fieldChanges(view: TableView, recordId: string | null, before: Json, after: Json): FieldChange[] {
  return view.fields.filter(f => f.key in after && !same(before[f.key], after[f.key])).map(f => ({
    typeId: view.table.id, recordId, field: f.key, label: f.column.label, derived: !!f.column.derivation,
    beforePresent: !blank(before[f.key]), before: before[f.key] ?? null, afterPresent: true, after: after[f.key] ?? null,
  }))
}

// True when a live record links to one of the given records of `view`'s table.
function dependents(open: Open, view: TableView, ids: string[], path: (string | number)[]): { statement: string; args: Json } | null {
  const values_ = new Values(path)
  const targets = values_.array(ids, 'uuid')
  const links = [...open.catalog.tables.values()].filter(t => !t.archived).flatMap(t => t.columns.filter(c => c.kind === 'relationship' && c.targetTableId === view.table.id && !c.derivation).map(c =>
    isLinkList(c) ? `exists (select 1 from ${linkTable(c)} l join ${t.physical} s on s.id = l.source_id where s._archived_at is null and l.target_id = any(${targets}))`
      : hasColumn(c) ? `exists (select 1 from ${t.physical} s where s._archived_at is null and s.${c.physical} = any(${targets}))` : 'false'))
  return links.length ? { statement: `with ${ARGS} select to_json(${links.join(' or ')}) as r`, args: values_.doc } : null
}

type Review = { fieldChanges: FieldChange[]; merged: Json | null; later: { view: TableView; candidates: Candidate[] }[] }

// One read flight: the records being changed as they are now, whether a new record
// repeats a unique value, and whether a record to delete is still linked to.
async function review(context: Context, plan: Plan): Promise<Review> {
  const numbered = (n: number) => (plan.numbered ? n + 1 : null)
  const first = await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
    const issues: Issue[] = []
    const changes: FieldChange[][] = plan.changes.map(() => [])
    const fixed = plan.tableId ? resolveTable(open.catalog, open.access, plan.tableId) : null
    if (fixed && !fixed.canWrite) fail(403, 'field_read_only', 'This table is read-only')
    const creating = new Map<string, { view: TableView; candidates: Candidate[] }>()
    plan.changes.forEach((change, n) => {
      if (change.kind !== 'create_record') return
      const view = resolveTable(open.catalog, open.access, change.typeId)
      if (!view.canWrite) fail(403, 'field_read_only', 'This table is read-only')
      const values_ = checked(view, change.data, false, numbered(n))
      issues.push(...values_.issues)
      changes[n] = fieldChanges(view, null, {}, values_.byKey)
      if (!creating.has(view.table.id)) creating.set(view.table.id, { view, candidates: [] })
      creating.get(view.table.id)!.candidates.push({ n, id: null, values: values_.byColumn })
    })
    refuse(issues, plan.numbered)
    const existing = [...plan.changes.flatMap(c => (c.kind === 'update_record' ? [c.recordId] : [])), ...plan.deletions.map(d => d.recordId)]
    const rows = locate(open, existing, ['rows'], fixed ? [fixed.table.id] : undefined)
    const unique = [...creating.values()].map(({ view, candidates }, n) => uniqueCheck(view, candidates, ['unique', n])).filter((u): u is UniqueCheck => !!u)
    const linked = fixed && plan.deletions.length ? dependents(open, fixed, plan.deletions.map(d => d.recordId), ['linked']) : null
    const statements = [...rows.statements, ...unique.map(u => u.statement), ...(linked ? [linked.statement] : [])]
    return {
      args: { rows: rows.args, unique: unique.map(u => u.args), linked: linked?.args ?? {} }, statements: statements.length ? statements : [NOTHING],
      read: (results): Review => {
        const found = rows.read(results.slice(0, rows.statements.length))
        const current = (recordId: string, expected: number): Located => {
          const located = found.get(recordId)
          if (!located || located.row.archived) return notFound('Record not found')
          if (!located.view.canWrite) fail(403, 'field_read_only', 'This table is read-only')
          if (located.row.version !== expected) fail(409, 'stale_version', plan.staleMessage)
          return located
        }
        let merged: Json | null = null
        const later = new Map<string, { view: TableView; candidates: Candidate[] }>()
        plan.changes.forEach((change, n) => {
          if (change.kind !== 'update_record') return
          const { view, row } = current(change.recordId, change.expectedVersion)
          const values_ = checked(view, change.data, true, numbered(n))
          issues.push(...values_.issues)
          changes[n] = fieldChanges(view, row.id, row.data, values_.byKey)
          merged = filled({ ...row.data, ...values_.byKey })
          if (!later.has(view.table.id)) later.set(view.table.id, { view, candidates: [] })
          later.get(view.table.id)!.candidates.push({ n, id: row.id, values: values_.byColumn })
        })
        for (const deletion of plan.deletions) current(deletion.recordId, deletion.expectedVersion)
        refuse(issues, plan.numbered)
        unique.forEach((check, n) => duplicates(check.read(results[rows.statements.length + n]), [...creating.values()][n].view, plan))
        if (linked && results[statements.length - 1] === true) fail(409, 'record_dependencies', 'This record has linked work. Resolve the links before deleting')
        return { fieldChanges: changes.flat(), merged, later: [...later.values()] }
      },
    }
  })
  // An edit that touches a unique key is compared with the other records in a second
  // flight: its table is only known once the record has been found.
  const checks = first.later.map(({ view, candidates }, n) => ({ view, check: uniqueCheck(view, candidates, ['unique', n]) }))
  const asked = checks.filter((c): c is { view: TableView; check: UniqueCheck } => !!c.check)
  if (asked.length) {
    await runInWorkspace(context.db, context.session, context.workspaceId, {}, () => ({
      args: { unique: checks.map(c => c.check?.args ?? {}) }, statements: asked.map(c => c.check.statement),
      read: results => asked.forEach((c, n) => duplicates(c.check.read(results[n]), c.view, plan)),
    }))
  }
  return first
}

function duplicates(taken: { n: number; field: string }[], view: TableView, plan: Plan): void {
  refuse(taken.map(t => ({ field: t.field, row: plan.numbered ? t.n + 1 : null, code: 'duplicate_value', message: `${view.byKey.get(t.field)?.column.label ?? 'This value'} must be unique` })), plan.numbered)
}

async function prepare(context: Context, input: Json): Promise<{ operation: Json; shown: Json }> {
  const { operation, plan } = parse(input)
  try {
    const reviewed = await review(context, plan)
    // The review of a single edit shows the whole record as it will be; the stored
    // operation keeps only the fields that were edited, so nothing else is overwritten.
    const shown: Json = { ...(operation.kind === 'update_record' && reviewed.merged ? { data: reviewed.merged } : {}), ...(reviewed.fieldChanges.length ? { fieldChanges: reviewed.fieldChanges } : {}) }
    return { operation, shown: { ...shown, review: JSON.stringify({ ...operation, ...shown }) } }
  } catch (error) { throw translated(error, plan) }
}

// ----- applying ----------------------------------------------------------------------------

// The id of a record a preview creates is derived from the preview, so that confirming
// again after a failure asks for the same save and the request key answers it (7.3).
function createdId(previewId: string, n: number): string {
  const hex = crypto.createHash('sha256').update(`${previewId}:${n}`).digest('hex')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

async function apply(context: Context, input: Json, preview: { id: string }): Promise<Json> {
  const { plan } = parse(input)
  try {
    const updates = plan.changes.flatMap(c => (c.kind === 'update_record' ? [c.recordId] : []))
    // The older operations name a record without its table: one flight finds it.
    const tables = plan.tableId || !updates.length ? null : await runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
      const rows = locate(open, updates, ['rows'])
      return { args: { rows: rows.args }, statements: rows.statements.length ? rows.statements : [NOTHING], read: results => rows.read(results) }
    })
    const tableOf = (recordId: string): string => plan.tableId ?? tables?.get(recordId)?.view.table.id ?? notFound('Record not found')
    const changes: Change[] = [
      ...plan.changes.map((c, n): Change => c.kind === 'create_record'
        ? { kind: 'create_record', table: c.typeId, id: createdId(preview.id, n), values: c.data }
        : { kind: 'update_record', table: tableOf(c.recordId), id: c.recordId, expectedVersion: c.expectedVersion, values: c.data }),
      ...plan.deletions.map((d): Change => ({ kind: 'archive_record', table: plan.tableId!, id: d.recordId, expectedVersion: d.expectedVersion })),
    ]
    const versions = new Map<string, number>()
    // More changes than one save holds are saved in order, each part completely or not at
    // all; a part that was saved before answers from its request key.
    for (let at = 0; at < changes.length; at += SAVE_SIZE) {
      const saved = await save(context.db, context.session, context.workspaceId, changes.slice(at, at + SAVE_SIZE), { requestKey: `preview:${preview.id}:${at / SAVE_SIZE}` })
      for (const row of saved.rows) versions.set(row.id, row.version)
    }
    return {
      objects: changes.map(change => {
        const id = (change as { id: string }).id
        return { id, kind: 'record', version: versions.get(id) ?? null, ...(change.kind === 'archive_record' ? { state: 'archived' } : {}) }
      }),
    }
  } catch (error) { throw translated(error, plan) }
}

const kind: Omit<PreviewKind, 'family'> = { prepare, apply }
export const recordPreviews: Record<string, Omit<PreviewKind, 'family'>> = { create_record: kind, update_record: kind, bulk_records: kind, database_changes: kind }
