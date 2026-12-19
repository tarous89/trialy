// Access requests (decision A5): a team member asks for Viewer or Editor on an app.
// Whoever may grant that role answers; the first answer counts. Approving makes the same
// row in app_members as "People and roles" does; declining is for an owner of the app.
import { HOLDS, RANK, rank, type Role } from './app-roles.js'
import { IN_WORKSPACE, ISO, NAME, W } from './state.js'

const ME = "platform.args()->>'user'"
const APP = "(platform.args()->>'app')::uuid"
const nameOf = (user: string) => `(select ${NAME} from platform.org_people() p where p.user_id = ${user})`

// One request as the statements return it; `x` is a row of app_access_requests.
const REQUEST = `json_build_object('id', x.id, 'appId', x.app_id, 'role', x.requested_role, 'note', x.note, 'status', x.status,
  'createdAt', ${ISO('x.created_at')}, 'decidedAt', ${ISO('x.decided_at')}, 'userId', x.user_id, 'name', coalesce(${nameOf('x.user_id')}, 'Unknown'),
  'decidedById', x.decided_by, 'decidedBy', ${nameOf('x.decided_by')},
  'holds', ${HOLDS('x.user_id', 'x.app_id')}, 'inTeam', exists (select 1 from platform.org_people() p where p.user_id = x.user_id and ${IN_WORKSPACE}))`

export type Stored = {
  id: string; appId: string; role: 'viewer' | 'editor'; note: string | null; status: string; createdAt: string; decidedAt: string | null
  userId: string; name: string; decidedById: string | null; decidedBy: string | null; holds: string; inTeam: boolean
}

// What the person who asked sees of their request.
export const ownShape = (r: Stored) => ({ id: r.id, appId: r.appId, role: r.role, note: r.note, status: r.status, createdAt: r.createdAt, decidedAt: r.decidedAt })
// What someone who may answer sees.
export const openShape = (r: Stored, mine: Role | null) => ({
  ...ownShape(r), userId: r.userId, name: r.name,
  ...(r.decidedById ? { decidedBy: r.decidedBy ?? 'Unknown', decidedById: r.decidedById } : {}),
  canApprove: r.status === 'pending' && rank(mine) >= rank(r.role), canDecline: r.status === 'pending' && mine === 'owner',
})
// A request is moot once the person holds the role or has left the workspace.
export const stillOpen = (r: Stored) => r.status === 'pending' && r.inTeam && rank(r.holds) < rank(r.role)

// The open requests of an app, oldest first, and whether the app can be asked for at all.
export const LIST_SQL = `select json_build_object(
  'available', exists (select 1 from platform.apps ap where ap.workspace_id = ${W} and ap.id = ${APP} and ap.archived_at is null),
  'requests', coalesce((select json_agg(${REQUEST} order by x.created_at, x.id) from platform.app_access_requests x
     where x.workspace_id = ${W} and x.app_id = ${APP} and x.status = 'pending'), '[]'::json)) as r`

export const ONE_SQL = `select ${REQUEST} as r from platform.app_access_requests x
  where x.workspace_id = ${W} and x.app_id = ${APP} and x.id = (platform.args()->>'request')::uuid`

// Asking: platform.args()->'ask' = {app, role, note}. Whether the person already holds the
// role is decided here, not from the cached snapshot. While a request is open, asking
// again returns it, with the role raised when more is asked; at most three new requests
// per app in 24 hours.
export const ASK_SQL = `with a as (select platform.args()->'ask' as g),
pending as (select x.* from platform.app_access_requests x, a where x.app_id = (a.g->>'app')::uuid and x.user_id = ${ME} and x.status = 'pending' for update of x),
guard as (select platform.require(exists (select 1 from platform.apps ap, a where ap.workspace_id = ${W} and ap.id = (a.g->>'app')::uuid and ap.archived_at is null), 'not_found')
    and platform.require((select ${RANK(HOLDS(ME, "(a.g->>'app')::uuid"))} < ${RANK("a.g->>'role'")} from a), 'already_has_access')
    and platform.require(exists (select 1 from pending) or (select count(*) from platform.app_access_requests x, a
    where x.app_id = (a.g->>'app')::uuid and x.user_id = ${ME} and x.created_at > now() - interval '24 hours') < 3, 'request_limit') as ok),
raised as (update platform.app_access_requests x set requested_role = a.g->>'role', note = coalesce(nullif(a.g->>'note', ''), x.note)
  from a, pending, guard where guard.ok and x.id = pending.id and ${RANK("a.g->>'role'")} > ${RANK('pending.requested_role')} returning x.*),
made as (insert into platform.app_access_requests(workspace_id, app_id, user_id, requested_role, note)
  select ${W}, (a.g->>'app')::uuid, ${ME}, a.g->>'role', nullif(a.g->>'note', '') from a, guard where guard.ok and not exists (select 1 from pending)
  on conflict (app_id, user_id) where status = 'pending' do nothing returning *),
x as (select * from raised union all select * from made union all select * from pending where not exists (select 1 from raised))
select json_build_object('request', ${REQUEST}, 'log', case when exists (select 1 from raised) or exists (select 1 from made)
  then platform.log('app.access_requested', jsonb_build_object('requestId', x.id, 'role', x.requested_role), app => x.app_id) end) as r from x limit 1`

// Answering: platform.args()->'decision' = {app, request, approve, mine}. The row is locked,
// so of two answers at once the first counts and the second sees it. Nobody answers their
// own request; a request for more than the caller may grant does not exist for them.
export const DECIDE_SQL = `with a as (select platform.args()->'decision' as g),
q as (select x.* from platform.app_access_requests x, a where x.workspace_id = ${W} and x.app_id = (a.g->>'app')::uuid and x.id = (a.g->>'request')::uuid for update of x),
guard as (select platform.require(coalesce((select q.user_id <> ${ME} and ${RANK("a.g->>'mine'")} >= ${RANK('q.requested_role')} from q), false), 'request_unavailable')
    and platform.require(coalesce((select q.status <> 'pending' or (a.g->>'approve')::boolean or a.g->>'mine' = 'owner' from q), false), 'decline_owner_required') as ok from a),
granted as (insert into platform.app_members(workspace_id, app_id, user_id, role, granted_by)
  select ${W}, q.app_id, q.user_id, q.requested_role, ${ME} from q, guard, a
  where guard.ok and q.status = 'pending' and (a.g->>'approve')::boolean and ${RANK(HOLDS('q.user_id', 'q.app_id'))} < ${RANK('q.requested_role')}
  on conflict (app_id, user_id) do update set role = excluded.role, granted_by = excluded.granted_by, granted_at = now() returning user_id, role),
decided as (update platform.app_access_requests x set status = case when (a.g->>'approve')::boolean then 'approved' else 'declined' end, decided_by = ${ME}, decided_at = now()
  from q, guard, a where guard.ok and x.id = q.id and q.status = 'pending' returning x.*),
x as (select * from decided union all select * from q where not exists (select 1 from decided))
select json_build_object('request', ${REQUEST}, 'alreadyHandled', not exists (select 1 from decided), 'granted', exists (select 1 from granted),
  'log', case when exists (select 1 from decided) then platform.log('app.access_request_decided', jsonb_build_object('requestId', x.id, 'userId', x.user_id, 'role', x.requested_role, 'status', x.status), app => x.app_id) end,
  'roleLog', (select platform.log('app.role_changed', jsonb_build_object('userId', granted.user_id, 'to', granted.role, 'requestId', x.id), app => x.app_id) from granted)) as r
from x, guard where guard.ok limit 1`
