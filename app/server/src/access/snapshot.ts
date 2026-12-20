// The access snapshot (9.1, 9.2): what one person, acting as one principal, may reach in
// one workspace. Computed from one statement, cached in process within 8 MiB for at most
// 24 hours, and validated on every request by the access version (9.3).
import { ByteCache } from '../db/lru.js'
import type { Database } from '../db/database.js'

export type Level = 'view' | 'edit'
export type AppRole = 'owner' | 'editor' | 'viewer'
export type AssistantLevel = 'edit' | 'view' | 'blocked'
export type Principal = 'person' | 'chatgpt' | 'claude' | 'system' | 'guest' | 'link' | 'recipient'
export type Session = { userId: string; principal: Principal; shareId?:string; linkId?:string; appId?: string | null; nativeVersion?: string; requestId?: string }

export type AccessSnapshot = {
  workspaceId: string
  userId: string
  principal: Principal
  accessVersion: number
  orgRole: 'owner' | 'member' | null
  archived: boolean
  assistant: null | { data: AssistantLevel; apps: AssistantLevel }
  apps: Map<string, { role: AppRole; projectId: string | null }>
  tables: Map<string, Level>            // direct access, as on the Database page
}

const SNAPSHOT_SQL = `select json_build_object(
  'workspace', platform.request_workspace(),
  'member', exists (select 1 from platform.workspace_members where workspace_id = w.id and user_id = u.id),
  'limits', (select json_object_agg(assistant, json_build_object('data', data_level, 'apps', apps_level)) from platform.assistant_limits where workspace_id = w.id and user_id = u.id),
  'apps', coalesce((select json_agg(x) from (select id, team_default_role, project_id from platform.apps where workspace_id = w.id and archived_at is null) x), '[]'::json),
  'appRoles', coalesce((select json_agg(x) from (select app_id, role from platform.app_members where workspace_id = w.id and user_id = u.id) x), '[]'::json),
  'tables', coalesce((select json_agg(x) from (select id, origin_app_id from platform.tables where workspace_id = w.id and archived_at is null) x), '[]'::json),
  'tableAccess', coalesce((select json_agg(x) from (select table_id, subject_kind, level from platform.table_access
     where workspace_id = w.id and (subject_kind = 'team' or user_id = u.id)) x), '[]'::json)) as r
from (select (platform.visible_workspaces())[1] as id) w, (select current_setting('platform.user') as id) u`

type Loaded = {
  workspace: { accessVersion: number; archived: boolean; orgRole: 'owner' | 'member' | null; maxima: Record<string, { data: AssistantLevel; apps: AssistantLevel }> }
  member: boolean
  limits: Record<string, { data: AssistantLevel; apps: AssistantLevel }> | null
  apps: { id: string; team_default_role: 'editor' | 'viewer' | 'none'; project_id: string | null }[]
  appRoles: { app_id: string; role: AppRole | 'none' }[]
  tables: { id: string; origin_app_id: string | null }[]
  tableAccess: { table_id: string | null; subject_kind: 'team' | 'user'; level: 'none' | Level }[]
}

const ORDER: AssistantLevel[] = ['blocked', 'view', 'edit']
const lower = (a: AssistantLevel, b: AssistantLevel): AssistantLevel => (ORDER.indexOf(a) <= ORDER.indexOf(b) ? a : b)

// Rules 1 to 5 of section 9.1, in that order. Returns null when the workspace gate fails.
export function compute(workspaceId: string, session: Session, loaded: Loaded): AccessSnapshot | null {
  const { workspace } = loaded
  const owner = workspace.orgRole === 'owner'
  if (session.principal !== 'system' && !owner && !(workspace.orgRole === 'member' && loaded.member)) return null
  const all = owner || session.principal === 'system'

  const apps = new Map<string, { role: AppRole; projectId: string | null }>()
  const own = new Map(loaded.appRoles.map(r => [r.app_id, r.role]))
  for (const app of loaded.apps) {
    // A person's own row wins over the team default; `none` is a row too ("No access").
    const given = all ? 'owner' : own.get(app.id) ?? app.team_default_role
    const role: AppRole | null = given === 'none' ? null : given
    if (role) apps.set(app.id, { role, projectId: app.project_id })
  }

  // Table access: the most specific rule wins (person and table, team and table, person
  // and all tables, team and all tables); with no rule a member may edit (D23).
  const rule = (tableId: string | null, kind: 'user' | 'team') => loaded.tableAccess.find(r => r.table_id === tableId && r.subject_kind === kind)?.level
  const tables = new Map<string, Level>()
  for (const table of loaded.tables) {
    let level: 'none' | Level
    if (all) level = 'edit'
    else if (table.origin_app_id) {
      const role = apps.get(table.origin_app_id)?.role
      level = !role ? 'none' : role === 'viewer' ? 'view' : 'edit'
    } else level = rule(table.id, 'user') ?? rule(table.id, 'team') ?? rule(null, 'user') ?? rule(null, 'team') ?? 'edit'
    if (level !== 'none') tables.set(table.id, level)
  }

  // An assistant: the lower of the organization's maximum and the person's own limit.
  let assistant: AccessSnapshot['assistant'] = null
  if (session.principal === 'chatgpt' || session.principal === 'claude') {
    const maximum = workspace.maxima[session.principal]
    const limit = loaded.limits?.[session.principal] ?? { data: 'edit', apps: 'edit' }
    assistant = { data: lower(maximum.data, limit.data), apps: lower(maximum.apps, limit.apps) }
    if (assistant.data === 'blocked') tables.clear()
    else if (assistant.data === 'view') for (const id of tables.keys()) tables.set(id, 'view')
  }
  return { workspaceId, userId: session.userId, principal: session.principal, accessVersion: Number(workspace.accessVersion),
    orgRole: workspace.orgRole, archived: workspace.archived, assistant, apps, tables }
}

const cache = new ByteCache<AccessSnapshot | null>(8 * 1024 * 1024, 24 * 60 * 60 * 1000)
const keyOf = (workspaceId: string, session: Session) => `${workspaceId}:${session.userId}:${session.principal}`

export async function loadSnapshot(db: Database, workspaceId: string, session: Session, fresh = false): Promise<AccessSnapshot | null> {
  if(session.principal==='recipient'){
    if(!session.linkId)return null
    const {results}=await db.request({workspace:workspaceId,user:session.userId,principal:'recipient',link:session.linkId},[
      `select json_build_object('workspace',platform.request_workspace(),'typeId',l.configuration->'input'->>'typeId',
       'write',l.kind='form' and l.configuration->>'intake'='direct') as r from platform.external_links l
       where l.id=(platform.args()->>'link')::uuid and l.revoked_at is null and l.expires_at>now() for share`])
    const r=results[0] as {workspace:Loaded['workspace'];typeId:string;write:boolean}
    if(!r||r.workspace.archived)return null
    return {workspaceId,userId:session.userId,principal:'recipient',accessVersion:Number(r.workspace.accessVersion),
      orgRole:null,archived:false,assistant:null,apps:new Map(),tables:new Map([[r.typeId,r.write?'edit':'view']])}
  }
  if(session.principal==='guest'||session.principal==='link'){
    const {results}=await db.request({workspace:workspaceId,user:session.userId,principal:session.principal,share:session.shareId,app:session.appId},[
      `select json_build_object('workspace',platform.request_workspace(),'mode',s.mode,'app',s.app_id,
       'tables',array(select table_id from platform.app_bindings where app_id=s.app_id)) as r
       from platform.app_shares s where s.id=(platform.args()->>'share')::uuid`])
    const r=results[0] as {workspace:Loaded['workspace'];app:string;mode:'editor'|'viewer';tables:string[]}
    if(!r||r.workspace.archived)return null
    const role=session.principal==='link'?'viewer':r.mode
    return {workspaceId,userId:session.userId,principal:session.principal,accessVersion:Number(r.workspace.accessVersion),
      orgRole:null,archived:false,assistant:null,apps:new Map([[r.app,{role,projectId:null}]]),
      tables:new Map(r.tables.map(t=>[t,role==='editor'?'edit':'view']))}
  }
  const key = keyOf(workspaceId, session)
  if (!fresh) {
    const hit = cache.get(key)
    if (hit !== undefined) return hit
  }
  const { results } = await db.request({ workspace: workspaceId, user: session.userId, principal: session.principal }, [SNAPSHOT_SQL])
  const snapshot = compute(workspaceId, session, results[0] as Loaded)
  // A refusal is kept only briefly: a person just added must not wait for the cache.
  if (snapshot && !db.inApproval) cache.set(key, snapshot, 400 + JSON.stringify(results[0]).length * 2)
  return snapshot
}

export const forgetSnapshot = (workspaceId: string, session: Session): void => cache.delete(keyOf(workspaceId, session))
export const snapshotCacheBytes = (): number => cache.bytes
