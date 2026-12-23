// The readers of the workspace log (10.3): one page of the workspace's activity, the
// before and after of one event, and one app's own log. Each is one flight. A page is
// found by position on `seq` (cursor.ts); names of people, apps and projects are read in
// the same statement; column names in `changes` are translated to today's labels through
// the catalog, so the log survives renames.
import type { Database } from '../db/database.js'
import { fail, notFound } from '../db/errors.js'
import type { Session } from '../access/snapshot.js'
import { ARGS, intLiteral, isUuid, uuidLiteral, Values } from '../compiler/values.js'
import { runInWorkspace } from '../records/context.js'
import { cursorKey, seek, writeBefore, type Seek, type Snapshot } from './cursor.js'
import { FULL_SCOPE, LIMITED_SCOPE, logScope, ROW_EVENT, uuidArray, type LogScope } from './scope.js'
import { actionsShownAs, assistantOf, authorizationOf, CATEGORY_SQL, describe, eventFacts, isRowEvent, originOf, outcomeOf, recordChanges, shownAction, type Event } from './present.js'

export type ActivityQuery = {
  offset: number; limit: number; query: string; category: string; outcome: string
  actorId?: string; projectId?: string; appId?: string; resourceId?: string; since?: string; until?: string
  before: Snapshot
}

const ISO = (column: string) => `to_char(${column} at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')`
const W = "(select (j ->> 'workspace')::uuid from a)"
const PERSON = "coalesce(nullif(trim(coalesce(p.first_name, '') || ' ' || coalesce(p.last_name, '')), ''), p.email, 'Unknown')"
// Read with every page: the people of the organization, the apps and the projects by name.
const NAMES = `'people', coalesce((select json_object_agg(p.user_id, ${PERSON}) from platform.org_people() p), '{}'::json),
  'apps', coalesce((select json_agg(json_build_object('id', id, 'name', name, 'project', project_id) order by name, id) from platform.apps where workspace_id = ${W}), '[]'::json),
  'projects', coalesce((select json_agg(json_build_object('id', id, 'name', name, 'archived', archived_at is not null) order by created_at, id) from platform.projects where workspace_id = ${W}), '[]'::json)`
const EVENT = `e.seq, ${ISO('e.at')} as at, e.user_id, e.principal, e.app_id, e.action, ${CATEGORY_SQL} as category, e.table_id, e.row_id, e.detail, e."authorization" as how`

type Names = { people: Record<string, string>; apps: { id: string; name: string; project: string | null }[]; projects: { id: string; name: string; archived: boolean }[] }

// The filters of the Logs screen as predicates over `_audit e`. Ids travel as checked
// literals, so the planner can use the indexes of the log; every text travels in the
// request's values. `hits` are the search's lookups by name, each evaluated once.
function filters(q: ActivityQuery, catalog: { tables: Map<string, unknown> }, values: Values): { where: string[]; hits: string[] } {
  const where: string[] = []
  const hits: string[] = []
  if (q.category === 'automation') where.push('false')          // automations are gone (10.3); the screen still offers the chip
  else if (q.category !== 'all') where.push(`${CATEGORY_SQL} = '${q.category}'`)
  if (q.outcome !== 'all') where.push(`coalesce(e.detail ->> 'outcome', 'succeeded') = ${values.scalar(q.outcome, 'text')}`)
  if (q.actorId) where.push(`e.user_id = ${values.scalar(q.actorId, 'text')}`)
  if (q.appId) where.push(`e.app_id = ${uuidLiteral(q.appId)}`)
  if (q.projectId) {
    const project = uuidLiteral(q.projectId)
    where.push(`(e.app_id in (select id from platform.apps where workspace_id = ${W} and project_id = ${project})
      or (e.app_id is null and e.table_id is null and e.detail ->> 'project' = '${q.projectId.toLowerCase()}')
      or exists (select 1 from _project_rows pr where pr.project_id = ${project} and pr.table_id = e.table_id and pr.row_id = e.row_id))`)
  }
  if (q.resourceId) {
    // A resource is a table, or else a record, an app or a project: each form can use an index.
    const id = uuidLiteral(q.resourceId)
    if (catalog.tables.has(q.resourceId)) where.push(`e.table_id = ${id} and e.row_id is null`)
    else where.push(`((e.table_id = any(${uuidArray(catalog.tables.keys())}) and e.row_id = ${id}) or (e.app_id = ${id} and e.row_id is null)
      or (e.table_id is null and e.row_id is null and e.detail ->> 'project' = '${q.resourceId.toLowerCase()}'))`)
  }
  if (q.since) where.push(`e.at >= ${values.scalar(q.since, 'timestamptz')}`)
  if (q.until) where.push(`e.at <= ${values.scalar(q.until, 'timestamptz')}`)
  if (q.query) {
    const s = '(select s from q)'
    hits.push(`q as materialized (select lower(${values.scalar(q.query, 'text')}) as s)`,
      `hit_apps as materialized (select id from platform.apps where workspace_id = ${W} and strpos(lower(name), ${s}) > 0)`,
      `hit_tables as materialized (select id from platform.tables where workspace_id = ${W} and strpos(lower(label), ${s}) > 0)`,
      `hit_projects as materialized (select id::text as id from platform.projects where workspace_id = ${W} and strpos(lower(name), ${s}) > 0)`,
      `hit_people as materialized (select p.user_id from platform.org_people() p where strpos(lower(${PERSON}), ${s}) > 0)`)
    // An action is found under the name the screen shows and under its own; an id is found as it is.
    const named = actionsShownAs(q.query).map(action => `'${action}'`).join(', ')
    const id = isUuid(q.query) ? ` or e.row_id = ${uuidLiteral(q.query)} or e.app_id = ${uuidLiteral(q.query)}` : ''
    where.push(`(${named ? `e.action in (${named}) or ` : ''}(not ${ROW_EVENT} and strpos(lower(e.action), ${s}) > 0) or e.app_id in (select id from hit_apps) or e.table_id in (select id from hit_tables)
      or e.user_id in (select user_id from hit_people) or (e.app_id is null and e.table_id is null and e.detail ->> 'project' in (select id from hit_projects))
      or e.user_id = ${values.scalar(q.query, 'text')}${id})`)
  }
  return { where, hits }
}

// The rows of one page, newest first whichever way they were found.
function pageSql(how: Seek, conditions: string, limit: number): string {
  const n = intLiteral(limit)
  const select = `select ${EVENT}, (select coalesce(json_agg(k), '[]'::json) from jsonb_object_keys(coalesce(e.changes, '{}'::jsonb)) k) as changed from _audit e where ${conditions}`
  if (how.kind === 'newer') return `${select} and e.seq > ${intLiteral(how.than)} order by e.seq asc limit ${n}`
  const from = how.kind === 'older' ? ` and e.seq < ${intLiteral(how.than)}` : how.kind === 'from' ? ` and e.seq <= ${intLiteral(how.seq)}` : ''
  return `${select}${from} order by e.seq desc limit ${n}${how.kind === 'skip' ? ` offset ${intLiteral(how.offset)}` : ''}`
}

function shape(event: Event, scope: LogScope, names: Names, tableLabel: (id: string | null) => string | null) {
  const nameOf = (userId: string | null) => (userId ? names.people[userId] ?? null : null)
  const app = event.app_id ? names.apps.find(a => a.id === event.app_id) : undefined
  const project = !event.app_id && typeof event.detail?.project === 'string' ? names.projects.find(p => p.id === event.detail!.project) : undefined
  const row = isRowEvent(event)
  const fields = row && event.table_id ? scope.fields(event.table_id) : new Map<string, string>()
  // in the table's order of fields, whatever order the log holds them in
  const changed = row ? [...fields].filter(([physical]) => event.changed?.includes(physical)).map(([, label]) => label) : eventFacts(event.detail).map(f => f.field)
  const table = tableLabel(event.table_id)
  return {
    id: String(event.seq), created_at: event.at, actor_id: event.user_id, action: shownAction(event.action),
    resource_id: event.row_id ?? (row ? null : event.app_id ?? project?.id ?? event.table_id) ?? null,
    outcome: outcomeOf(event), origin: originOf(event.principal), ...assistantOf(event.principal), category: event.category,
    project_id: app?.project ?? project?.id ?? null,
    resource_name: (row || !event.app_id ? table : null) ?? app?.name ?? project?.name ?? 'Workspace event',
    app_id: app?.id ?? null, app_name: app?.name ?? null,
    actor_name: event.principal === 'system' ? 'TrialAgents' : nameOf(event.user_id),
    changed_fields: [...new Set(changed)],
    has_change_values: row ? changed.length > 0 : scope.full,
    ...authorizationOf(event, nameOf),
  }
}

export async function activityPage(db: Database, session: Session, workspaceId: string, q: ActivityQuery) {
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const scope = logScope(catalog, access)
    const values = new Values(['log'])
    const { where, hits } = filters(q, catalog, values)
    // A cursor is good for the reader and the filters it was made for, and for nothing else.
    const { before: _, offset: __, limit: ___, ...asked } = q
    const key = cursorKey([session.userId, session.principal, access.accessVersion, asked])
    const anchor = q.before.key === key ? q.before.anchor : undefined
    const how = seek(q.offset, q.limit, anchor)
    // The snapshot: nothing newer than the first read. Pages of one snapshot do not shift.
    const head = q.before.anchor?.head
    const snapshot = head !== undefined ? `e.seq <= ${intLiteral(head)}` : q.before.time ? `e.at <= ${values.scalar(q.before.time, 'timestamptz')}` : 'true'
    const conditions = [scope.visible, ...where, snapshot].join(' and ')
    // Inside a snapshot the total of an append-only log is fixed: it is counted once.
    const total = anchor ? 'null::bigint' : `(select count(*) from _audit e where ${conditions})`
    return {
      args: { log: values.doc },
      statements: [`with ${[ARGS, ...hits, `page as (${pageSql(how, conditions, q.limit)})`].join(',\n')}
select json_build_object('rows', coalesce((select json_agg(p order by p.seq desc) from page p), '[]'::json), 'total', ${total},
  'head', coalesce((select max(seq) from _audit), 0), 'now', ${ISO('now()')}, ${NAMES}) as r`],
      read(results) {
        const got = results[0] as Names & { rows: Event[]; total: number | null; head: number; now: string }
        const count = anchor ? anchor.total : Number(got.total)
        const tableLabel = (id: string | null) => (id && scope.readable(id) ? catalog.tables.get(id)?.label ?? null : null)
        const rows = got.rows.map(event => ({ ...shape(event, scope, got, tableLabel), total_count: count }))
        const next = q.offset + rows.length
        const position = { head: head ?? Number(got.head), total: count, offset: q.offset, next, first: Number(got.rows[0]?.seq ?? 0), last: Number(got.rows.at(-1)?.seq ?? 0) }
        return {
          total: count, rows, nextOffset: rows.length > 0 && next < count ? next : null,
          before: writeBefore(q.before.time ?? got.now, position, key),
          scope: scope.full ? FULL_SCOPE : LIMITED_SCOPE,
          apps: got.apps.filter(a => scope.full || access.apps.has(a.id)).map(a => ({ id: a.id, name: a.name })),
          projects: got.projects.filter(p => scope.full || !p.archived).map(p => ({ id: p.id, name: p.name })),
        }
      },
    }
  })
}

// The before and after of one event. The event must be one the reader sees in the list.
// A row change shows the fields readable today; any other event shows its named facts to
// the full view only.
export async function activityChanges(db: Database, session: Session, workspaceId: string, seq: number) {
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const scope = logScope(catalog, access)
    return {
      args: {},
      statements: [`select (select row_to_json(x) from (select e.action, e.table_id, e.changes, e.detail from _audit e where e.seq = ${intLiteral(seq)} and ${scope.visible}) x) as r`],
      read(results) {
        const event = results[0] as Pick<Event, 'action' | 'table_id' | 'changes' | 'detail'> | null
        if (!event) return notFound('Event unavailable')
        if (isRowEvent(event)) return { changes: recordChanges(event.changes, event.table_id ? scope.fields(event.table_id) : new Map()) }
        return { changes: scope.full ? eventFacts(event.detail) : [] }
      },
    }
  })
}

// One app's log, for its owners (an organization owner owns every app): what was done to
// the app and what was changed through it. `after` is the `seq` the previous page ended
// at; the answer's nextOffset is that position, which the Activity list hands back.
export async function appLog(db: Database, session: Session, workspaceId: string, appId: string, after: number, limit: number) {
  return runInWorkspace(db, session, workspaceId, {}, ({ catalog, access }) => {
    const scope = logScope(catalog, access)
    const role = access.apps.get(appId)?.role ?? (scope.full && catalog.apps.has(appId) ? 'owner' : undefined)   // an owner also reads an archived app's log
    if (!role) return notFound('App unavailable')
    if (role !== 'owner' || access.assistant?.apps === 'blocked') return fail(403, 'app_owner_required', 'Only an owner of this app can see its activity')
    const app = uuidLiteral(appId)
    const readable = uuidArray([...catalog.tables.keys()].filter(id => scope.readable(id)))
    return {
      args: {},
      statements: [`with ${ARGS}, page as (select ${EVENT}, case when ${ROW_EVENT} and e.table_id = any(${readable}) then e.changes end as changes
    from _audit e where e.app_id = ${app}${after > 0 ? ` and e.seq < ${intLiteral(after)}` : ''} order by e.seq desc limit ${intLiteral(limit + 1)})
select json_build_object('rows', coalesce((select json_agg(p order by p.seq desc) from page p), '[]'::json),
  'name', (select name from platform.apps where workspace_id = ${W} and id = ${app}), ${NAMES}) as r`],
      read(results) {
        const got = results[0] as Names & { rows: Event[]; name: string | null }
        if (got.name === null) return notFound('App unavailable')
        const nameOf = (userId: string | null) => (userId ? got.people[userId] ?? null : null)
        const page = got.rows.slice(0, limit)
        const rows = page.map(event => {
          const table = isRowEvent(event) && scope.readable(event.table_id) ? catalog.tables.get(event.table_id!) : undefined
          const changes = table ? recordChanges(event.changes, scope.fields(table.id)) : []
          return {
            id: String(event.seq), at: event.at, actorId: event.user_id, actorName: event.principal === 'system' ? 'TrialAgents' : nameOf(event.user_id),
            origin: originOf(event.principal), ...assistantOf(event.principal), action: shownAction(event.action), description: describe(event, nameOf, table?.label ?? null),
            ...(changes.length ? { changes } : {}),
          }
        })
        return { appId, name: got.name, rows, nextOffset: got.rows.length > limit ? Number(page.at(-1)!.seq) : null }
      },
    }
  })
}
