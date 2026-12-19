// A whole save as one statement (8.2 step 4): data-modifying expressions grouped by table
// and kind of change. The changes of a kind are unpacked once from the request's
// arguments and joined on id and expected version; a column absent from a change keeps
// its value. The statement applies completely or raises (PV003, PV009).
import { hasColumn, isLinkList, linkTable, sqlType, uniqueColumns, uniqueTerm, type Column } from '../catalog/types.js'
import type { TableView } from '../access/rights.js'
import { ARGS, intLiteral, keyLiteral, requestArg, uuidLiteral, Values } from './values.js'

// Values are keyed by physical column name; links by the physical name of their field.
export type RowChange = { id: string; expected?: number; values: Record<string, unknown>; links: Record<string, string[]> }
export type TableChanges = {
  view: TableView
  creates: RowChange[]
  updates: RowChange[]
  archives: { id: string; expected: number }[]
  restores: { id: string; expected: number }[]
}
export type Saved = { n: number; rows: { table: string; kind: 'create' | 'update' | 'archive' | 'restore'; id: string; version: number }[]; revs: Record<string, number> }

const USER = requestArg('user')
const changedRows = (tableId: string, kind: string, from: string) => `select ${tableId} as "table", '${kind}'::text as kind, id, _version as version from ${from}`

function tableStatements(group: TableChanges, n: number, doc: string): { parts: string[]; counted: string[]; rows: string[] } {
  const { view } = group
  const table = view.table
  const T = table.physical
  const tableId = uuidLiteral(table.id)
  const touched = (changes: RowChange[]) => table.columns.filter(c => hasColumn(c) && !c.derivation && changes.some(change => c.physical in change.values))
  const record = (columns: Column[]) => columns.map(c => `, ${c.physical} ${sqlType(c)}`).join('')
  const parts: string[] = []
  const counted: string[] = []
  const rows: string[] = []

  // Unique values are checked before anything is written, so that a duplicate is refused
  // with the field's key and no value ever reaches the database log (7.1 rule 4).
  const written = touched([...group.creates, ...group.updates])
  const keys = table.columns.filter(c => c.uniqueKey && uniqueColumns(table, c).some(part => written.includes(part)))
  let guard = ''
  if (keys.length) {
    const checks = keys.map(key => {
      const partsOfKey = uniqueColumns(table, key)
      // A change that leaves part of a combined key alone is compared with the stored value of that part.
      const incoming = (c: Column) => `coalesce(${uniqueTerm(c, 'c.')}, (select ${uniqueTerm(c, 'o.')} from ${T} o where o.id = c.id))`
      const match = partsOfKey.map(c => `${uniqueTerm(c, 'x.')} = ${incoming(c)}`).join(' and ')
      return `platform.require_unique(exists (select 1 from ${T} x, jsonb_to_recordset(coalesce(${doc} -> 'creates', '[]') || coalesce(${doc} -> 'updates', '[]')) as c(id uuid${record(partsOfKey)})
        where x._archived_at is null and x.id <> c.id and ${match}), ${keyLiteral(key.key)})`
    })
    parts.push(`chk${n} as materialized (select ${checks.join(' and ')} as ok)`)
    guard = ` and (select ok from chk${n})`
  }

  if (group.creates.length) {
    const columns = touched(group.creates)
    parts.push(`i${n} as (insert into ${T}(id${columns.map(c => ', ' + c.physical).join('')}, _created_by, _updated_by)
    select c.id${columns.map(c => ', c.' + c.physical).join('')}, ${USER}, ${USER}
    from jsonb_to_recordset(${doc} -> 'creates') as c(id uuid${record(columns)}) where true${guard} returning id, _version)`)
    counted.push(`i${n}`)
    rows.push(changedRows(tableId, 'create', `i${n}`))
    if (view.projectId) {
      parts.push(`p${n} as (insert into _project_rows(project_id, table_id, row_id) select ${uuidLiteral(view.projectId)}, ${tableId}, id from i${n})`)
    }
  }
  const inProject = view.projectId
    ? ` and exists (select 1 from _project_rows pr where pr.project_id = ${uuidLiteral(view.projectId)} and pr.table_id = ${tableId} and pr.row_id = t.id)`
    : ''
  if (group.updates.length) {
    const columns = touched(group.updates)
    parts.push(`u${n} as (update ${T} t set ${columns.map(c => `${c.physical} = case when e ? '${c.physical}' then c.${c.physical} else t.${c.physical} end, `).join('')}
      _version = t._version + 1, _updated_at = now(), _updated_by = ${USER}
    from jsonb_array_elements(${doc} -> 'updates') e, jsonb_to_record(e) as c(id uuid, expected int${record(columns)})
    where t.id = c.id and t._version = c.expected and t._archived_at is null${inProject}${guard} returning t.id, t._version)`)
    counted.push(`u${n}`)
    rows.push(changedRows(tableId, 'update', `u${n}`))
  }
  const flip = (name: string, key: string, from: string, to: string, kind: string) => {
    parts.push(`${name}${n} as (update ${T} t set _archived_at = ${to}, _version = t._version + 1, _updated_at = now(), _updated_by = ${USER}
    from jsonb_to_recordset(${doc} -> '${key}') as c(id uuid, expected int)
    where t.id = c.id and t._version = c.expected and t._archived_at ${from}${inProject} returning t.id, t._version)`)
    counted.push(`${name}${n}`)
    rows.push(changedRows(tableId, kind, `${name}${n}`))
  }
  if (group.archives.length) flip('x', 'archives', 'is null', 'now()', 'archive')
  if (group.restores.length) flip('y', 'restores', 'is not null', 'null', 'restore')

  // Lists of links: remove what is no longer listed, add what is new, keep the order.
  const linked = table.columns.filter(c => isLinkList(c) && [...group.creates, ...group.updates].some(change => c.physical in change.links))
  linked.forEach((column, k) => {
    const L = linkTable(column)
    const source = `jsonb_to_recordset(${doc} #> '{links,${column.physical}}') as c(id uuid, targets uuid[])`
    parts.push(`ld${n}_${k} as (delete from ${L} l using ${source} where l.source_id = c.id and not (l.target_id = any(c.targets)))`)
    parts.push(`li${n}_${k} as (insert into ${L}(source_id, target_id, position) select c.id, x.target, x.position from ${source}, unnest(c.targets) with ordinality as x(target, position)
    on conflict (source_id, target_id) do update set position = excluded.position where ${L}.position <> excluded.position)`)
  })

  // The number of live rows, kept in the catalog for screens that read no workspace table (9.5).
  const delta = [group.creates.length ? `(select count(*) from i${n})` : '', group.restores.length ? `(select count(*) from y${n})` : '',
    group.archives.length ? `- (select count(*) from x${n})` : ''].filter(Boolean).join(' + ').replace('+ -', '-')
  if (delta) parts.push(`rc${n} as (update platform.tables set row_count = row_count + (${delta.startsWith('-') ? '0 ' + delta : delta}) where id = ${tableId})`)
  return { parts, counted, rows }
}

// The values document of a table's changes, as the statement above unpacks it.
function document(group: TableChanges): Record<string, unknown> {
  const flat = (change: RowChange) => ({ id: change.id, expected: change.expected, ...change.values })
  const links: Record<string, { id: string; targets: string[] }[]> = {}
  for (const change of [...group.creates, ...group.updates]) {
    for (const [physical, targets] of Object.entries(change.links)) (links[physical] ??= []).push({ id: change.id, targets })
  }
  return { creates: group.creates.map(flat), updates: group.updates.map(flat), archives: group.archives, restores: group.restores, links }
}

export function compileSave(groups: TableChanges[], path: (string | number)[], keyed: boolean, people: string[] = []): { statement: string; args: Record<string, unknown> } {
  const values = new Values(path)
  const parts: string[] = []
  const counted: string[] = []
  const rows: string[] = []
  let changes = 0
  // Tables are taken in id order, so that two saves never wait on each other in a circle.
  const ordered = [...groups].sort((a, b) => a.view.table.id.localeCompare(b.view.table.id))
  ordered.forEach((group, n) => {
    const built = tableStatements(group, n, values.json(document(group)))
    parts.push(...built.parts); counted.push(...built.counted); rows.push(...built.rows)
    changes += group.creates.length + group.updates.length + group.archives.length + group.restores.length
  })
  const tables = `array[${ordered.map(g => uuidLiteral(g.view.table.id)).join(', ')}]`
  parts.push(`changed as (${rows.join(' union all ')})`)
  parts.push(`r as (update _rev set rev = rev + 1 where table_id = any(${tables}) returning table_id, rev)`)
  // The stored result of a keyed write holds ids and versions, never values (7.3).
  if (keyed) {
    parts.push(`k as (update platform.request_keys set result = (select jsonb_build_object('rows', coalesce(jsonb_agg(to_jsonb(changed)), '[]'))
      || case when ${requestArg('app')} is null then '{}'::jsonb else jsonb_build_object('undoId',${requestArg('request')}) end from changed)
    where workspace_id = ${requestArg('workspace')}::uuid and user_id = coalesce(${requestArg('user')}, '')
      and scope = (select j #>> '{requestKey,scope}' from a) and key = (select j #>> '{requestKey,key}' from a))`)
  }
  const statement = `with ${ARGS},
${parts.join(',\n')}
select json_build_object(
  'n', platform.require_rows(${counted.map(name => `(select count(*) from ${name})`).join(' + ')}, ${intLiteral(changes)}),
  'rows', coalesce((select json_agg(changed) from changed), '[]'::json),${people.length ? `
  'people', platform.require_people(${values.array(people, 'text')}),` : ''}
  'revs', (select json_object_agg(table_id, rev) from r)) as r`
  return { statement, args: values.doc }
}
