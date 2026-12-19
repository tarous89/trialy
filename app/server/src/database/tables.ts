// The lists of tables and fields the Database screens read: across the account, for one
// workspace, and with the full field definitions the table editor works on. A list of a
// workspace is built in process from the catalog and the access snapshot; the one
// statement of its flight reads what the catalog does not hold (concept, creation time).
import type { Database } from '../db/database.js'
import { notFound } from '../db/errors.js'
import { resolveTable, type TableView } from '../access/rights.js'
import type { Session } from '../access/snapshot.js'
import type { Table } from '../catalog/types.js'
import { runInWorkspace, type Context } from '../records/context.js'
import { ISO, W } from './common.js'
import { fieldOf, schemaField } from './fields.js'
import { integer, Problems, uuid, type Json } from './input.js'


export type Meta = Record<string, { concept: string | null; createdAt: string } | undefined>
// What the catalog snapshot does not carry about tables. One small statement, sent in the
// flight of the read that needs it.
export const META_SQL = `select coalesce(json_object_agg(t.id, json_build_object('concept', t.concept, 'createdAt', ${ISO('t.created_at')})), '{}'::json) as r
  from platform.tables t where t.workspace_id = ${W}`

// The view of a table the caller may read, or null. Unlike resolveTable this does not
// refuse: the schema lists show a closed table with `readable: false`.
export function viewOf(open: Pick<Context, 'catalog' | 'access'>, table: Table): TableView | null {
  return !table.archived && open.access.tables.has(table.id) ? resolveTable(open.catalog, open.access, table.id) : null
}

// One table of a schema list. Fields the caller cannot read are still named: the policy of
// these lists is that schema visibility grants nothing else.
export function schemaEntry(open: Pick<Context, 'catalog' | 'access'>, table: Table, meta: Meta, withOptions = false): Json {
  const view = viewOf(open, table)
  return {
    id: table.id, name: table.label, version: table.version, contextVersion: 0, canEditContext: false, concept: meta[table.id]?.concept ?? null, readable: !!view,
    fields: table.columns.map(column => {
      const field = view?.byKey.get(column.key)
      return schemaField(column, { readable: !!field, writable: !!field?.writable && !!view?.canWrite }, withOptions)
    }),
  }
}

const liveTables = (open: Pick<Context, 'catalog'>): Table[] =>
  [...open.catalog.tables.values()].filter(t => !t.archived).sort((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id))

const POLICY = 'Schema visibility grants no access to entries, counts, execution or writes.'

// read_workspace_schema: a page of the workspace's tables by name, or one table.
export async function workspaceSchema(db: Database, session: Session, workspaceId: string, input: Json): Promise<Json> {
  const problems = new Problems()
  const offset = integer(problems, input.offset, 'offset', 0, 1_000_000, 0)
  const limit = integer(problems, input.limit, 'limit', 1, 25, 10)
  problems.throwIfAny()
  const only = input.typeId === undefined ? null : uuid(input.typeId, 'typeId')
  return runInWorkspace(db, session, workspaceId, {}, open => ({
    args: {}, statements: [META_SQL],
    read: results => {
      const all = liveTables(open).filter(t => !only || t.id === only)
      return {
        workspaceId, tables: all.slice(offset, offset + limit).map(t => schemaEntry(open, t, results[0] as Meta)),
        nextOffset: all.length > offset + limit ? offset + limit : null, policy: POLICY,
      }
    },
  }))
}

// GET W/types: the tables the caller may read, with the field definitions the table
// editor sends back when it changes a table. Archived fields are listed apart.
export async function listTables(db: Database, session: Session, workspaceId: string): Promise<Json[]> {
  return runInWorkspace(db, session, workspaceId, {}, open => ({
    args: {}, statements: [META_SQL],
    read: results => {
      const meta = results[0] as Meta
      const created = (t: Table) => meta[t.id]?.createdAt ?? ''
      return liveTables(open).filter(t => viewOf(open, t)).sort((a, b) => created(a).localeCompare(created(b)) || a.label.localeCompare(b.label))
        .map(t => tableRow(open, workspaceId, t, meta))
    },
  }))
}

export function tableRow(open: Pick<Context, 'catalog' | 'access'>, workspaceId: string, table: Table, meta: Meta): Json {
  const view = viewOf(open, table) ?? notFound('Table not found')
  return {
    id: table.id, workspace_id: workspaceId, name: table.label, fields: view.fields.map(f => fieldOf(open.catalog, table, f.column)), version: table.version,
    created_at: meta[table.id]?.createdAt ?? null, concept: meta[table.id]?.concept ?? null, context_version: 0,
    archived_fields: [...table.byId.values()].filter(c => c.archived).map(c => fieldOf(open.catalog, table, c)),
    archived_at: null, archived_by: null, deleted_at: null, origin_app_id: table.originAppId,
  }
}

// ----- across the account ---------------------------------------------------------------

// The access rules of section 9.1 in SQL, for the one read that spans workspaces and so
// cannot use the per-workspace snapshot: an owner edits everything; an app's own table
// follows the role on that app; any other table follows the most specific access rule and
// is open for editing without one; an assistant is capped by its Data level.
const LEVEL = `case
    when p.owner then 'edit'
    when p.origin_app_id is not null then (
      select case r.role when 'none' then 'none' when 'viewer' then 'view' else 'edit' end
      from (select coalesce((select m.role from platform.app_members m where m.workspace_id = p.workspace_id and m.app_id = a.id and m.user_id = me.id), a.team_default_role) as role
            from platform.apps a where a.workspace_id = p.workspace_id and a.id = p.origin_app_id and a.archived_at is null) r)
    else coalesce(
      (select x.level from platform.table_access x where x.workspace_id = p.workspace_id and x.table_id = p.id and x.subject_kind = 'user' and x.user_id = me.id),
      (select x.level from platform.table_access x where x.workspace_id = p.workspace_id and x.table_id = p.id and x.subject_kind = 'team'),
      (select x.level from platform.table_access x where x.workspace_id = p.workspace_id and x.table_id is null and x.subject_kind = 'user' and x.user_id = me.id),
      (select x.level from platform.table_access x where x.workspace_id = p.workspace_id and x.table_id is null and x.subject_kind = 'team'),
      'edit')
  end`

const ACCOUNT_SQL = `with me as (select platform.args()->>'user' as id, platform.args()->>'principal' as principal),
ws as (
  select w.id, w.archived_at is not null as archived,
    coalesce((select m.role from platform.org_members m where m.org_id = w.org_id and m.user_id = me.id), '') = 'owner' as owner,
    case when me.principal in ('chatgpt', 'claude') then (
      select case when 'blocked' in (x.most, x.own) then 'blocked' when 'view' in (x.most, x.own) then 'view' else 'edit' end
      from (select case me.principal when 'chatgpt' then w.chatgpt_data_max else w.claude_data_max end as most,
              coalesce((select l.data_level from platform.assistant_limits l where l.workspace_id = w.id and l.user_id = me.id and l.assistant = me.principal), 'edit') as own) x)
    else 'edit' end as cap
  from platform.workspaces w, me where w.id = any(platform.visible_workspaces())),
p as (
  select t.id, t.workspace_id, t.label, t.version, t.concept, t.origin_app_id, ws.archived, ws.owner, ws.cap
  from platform.tables t join ws on ws.id = t.workspace_id where t.archived_at is null
  order by t.label, t.id limit (platform.args()->>'limit')::int + 1 offset (platform.args()->>'offset')::int),
e as (
  select p.*, case when p.cap = 'blocked' or l.level is null or l.level = 'none' then 'none' when p.cap = 'view' then 'view' else l.level end as level
  from p cross join me cross join lateral (select ${LEVEL} as level) l)
select coalesce(json_agg(json_build_object(
  'id', e.id, 'name', e.label, 'version', e.version, 'contextVersion', 0, 'canEditContext', false, 'concept', e.concept, 'readable', e.level <> 'none',
  'fields', (select coalesce(json_agg(json_build_object(
      'key', c.key, 'name', c.label, 'kind', c.kind, 'description', case when e.level <> 'none' then coalesce(c.settings->>'description', '') else '' end, 'canEditContext', false,
      'required', c.required, 'multiple', c.multiple, 'targetTypeId', c.target_table_id, 'derived', c.derivation is not null,
      'readable', e.level <> 'none', 'writable', e.level = 'edit' and not e.archived and c.derivation is null) order by c.position, c.key), '[]'::json)
    from platform.columns c where c.workspace_id = e.workspace_id and c.table_id = e.id and c.archived_at is null),
  'workspaceId', e.workspace_id) order by e.label, e.id), '[]'::json) as r
from e`

// read_account_schema: the tables of every workspace the person can reach, by name. One
// control-plane flight; no workspace schema is read.
export async function accountSchema(db: Database, session: Session, input: Json): Promise<Json> {
  const problems = new Problems()
  const offset = integer(problems, input.offset, 'offset', 0, 1_000_000, 0)
  const limit = integer(problems, input.limit, 'limit', 1, 25, 10)
  problems.throwIfAny()
  const [tables] = await db.control({ user: session.userId, principal: session.principal, offset, limit }, [ACCOUNT_SQL]) as [Json[]]
  return { tables: tables.slice(0, limit), nextOffset: tables.length > limit ? offset + limit : null }
}
