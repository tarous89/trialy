// Apps home (Appendix A: read_account_home, check_account_home): the projects and apps of
// every workspace a person reaches, in one control-plane flight. This is the hottest read
// of the product (section 20: at most 2 flights, 60 ms); nothing here is per workspace or
// per app, and no workspace schema is touched.
import type { Database } from '../db/database.js'
import type { Session } from '../access/snapshot.js'
import { integer, ISO, known, oneOf, text } from './input.js'

export type HomeQuery = { offset: number; limit: number; query: string; projectId: string; kind: string; sort: string }

// `automation` stays an accepted filter (the interface's older builds send it); nothing
// has that kind any more, so it finds nothing.
const KINDS = ['all', 'tracker', 'form', 'visualization', 'automation'] as const

export function homeQuery(input: Record<string, unknown>): HomeQuery {
  known(input, ['offset', 'limit', 'query', 'projectId', 'kind', 'sort'])
  return {
    offset: integer(input.offset, 'offset', 0, 1_000_000, 0), limit: integer(input.limit, 'limit', 1, 100, 20),
    query: text(input.query, 'query', 200), projectId: text(input.projectId, 'projectId', 64),
    kind: oneOf(input.kind, 'kind', KINDS, 'all'), sort: oneOf(input.sort, 'sort', ['updated', 'name'] as const, 'updated'),
  }
}

// The person's workspaces with their role in each organization. The list itself comes
// from begin_control_request, never from an argument.
const SPACES = `spaces as materialized (
    select w.id, w.created_at, m.role
    from platform.workspaces w join platform.org_members m on m.org_id = w.org_id and m.user_id = platform.args()->>'user'
    where w.id = any(platform.visible_workspaces()))`

// Every app of those workspaces with the person's role on it (9.1 rules 2 and 3), read
// once. `shown`: on Home, which leaves out archived apps and the apps of archived projects.
const APPS = `apps as materialized (
    select a.id, a.workspace_id, a.project_id, a.name, a.kind, a.description, a.updated_at, a.placement_version, a.archived_at,
      a.archived_at is null and coalesce(p.archived_at is null, true) as shown,
      case when s.role = 'owner' then 'owner' else coalesce(
        (select am.role from platform.app_members am where am.workspace_id = a.workspace_id and am.app_id = a.id and am.user_id = platform.args()->>'user'),
        nullif(a.team_default_role, 'none')) end as role
    from platform.apps a join spaces s on s.id = a.workspace_id
      left join platform.projects p on p.workspace_id = a.workspace_id and p.id = a.project_id
    where a.deleted_at is null)`

// `kind` and `description` keep the interface's words: an app made of code is "generic".
const HOME_SQL = `with ${SPACES}, ${APPS},
  q as (select platform.args()->'q' as q),
  matches as (
    select a.*, case when a.kind = 'code' then 'generic' else a.kind end as home_kind,
      case when a.description <> '' then a.description when a.kind = 'code' then 'Saved custom interface' else '' end as home_description
    from apps a, q
    where a.shown and a.role is not null
      and (q->>'projectId' = '' or (q->>'projectId' = 'unassigned' and a.project_id is null) or a.project_id::text = q->>'projectId')
      and (q->>'kind' = 'all' or (case when a.kind = 'code' then 'generic' else a.kind end) = q->>'kind')
      and (q->>'query' = '' or position(lower(q->>'query') in lower(a.name || ' ' || a.description)) > 0)),
  page as (
    select m.* from matches m, q
    order by case when q->>'sort' = 'name' then lower(m.name) end, case when q->>'sort' <> 'name' then m.updated_at end desc, m.id
    offset (platform.args()->'q'->>'offset')::int limit (platform.args()->'q'->>'limit')::int)
  select json_build_object(
    'projects', coalesce((select json_agg(json_build_object('id', p.id, 'name', p.name, 'createdAt', ${ISO('p.created_at')}, 'workspaceId', p.workspace_id)
        order by s.created_at, s.id, lower(p.name), p.id)
      from platform.projects p join spaces s on s.id = p.workspace_id where p.archived_at is null), '[]'::json),
    'resources', coalesce((select json_agg(json_build_object('id', m.id, 'name', m.name, 'kind', m.home_kind, 'source', 'component',
        'projectIds', case when m.project_id is null then '[]'::json else json_build_array(m.project_id) end, 'updatedAt', ${ISO('m.updated_at')},
        'description', m.home_description, 'placementVersion', m.placement_version, 'canMove', m.role = 'owner', 'workspaceId', m.workspace_id)
        order by case when q->>'sort' = 'name' then lower(m.name) end, case when q->>'sort' <> 'name' then m.updated_at end desc, m.id)
      from page m, q), '[]'::json),
    'total', (select count(*) from matches),
    'archivedApps', coalesce((select json_object_agg(s.id, (select count(*) from apps a where a.workspace_id = s.id and a.archived_at is not null and a.role = 'owner')) from spaces s), '{}'::json),
    'revision', platform.home_revision()) as r`

type Home = { projects: unknown[]; resources: unknown[]; total: number; archivedApps: Record<string, number>; revision: string }

export async function readHome(db: Database, session: Session, query: HomeQuery): Promise<Home & { nextOffset: number | null }> {
  const [home] = await db.control({ user: session.userId, principal: session.principal, request: session.requestId, q: query }, [HOME_SQL]) as [Home]
  const { projects, resources, total, archivedApps, revision } = home
  const end = query.offset + query.limit
  return { projects, resources, total: Number(total), nextOffset: end < Number(total) ? end : null, archivedApps, revision }
}

// The 30-second re-check (Appendix A §1 item 11): counters only.
export async function homeRevision(db: Database, session: Session): Promise<{ revision: string }> {
  const [revision] = await db.control({ user: session.userId, principal: session.principal, request: session.requestId }, ["select to_json(platform.home_revision()) as r"])
  return { revision: String(revision) }
}
