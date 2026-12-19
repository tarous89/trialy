// Sharing one app with someone outside the organization (17.2): by email (the recipient
// accepts and becomes a guest of that app) or by a public read-only link. A share is
// reviewed before it exists: prepare stores the exact configuration in platform.previews,
// confirm creates the row in platform.app_shares. Only an owner of the app shares.
//
// The link's token is made at confirmation and only its hash is stored: the link is shown
// (public) or sent (email) once and cannot be read again.
import crypto from 'node:crypto'
import { fail, invalid, notFound, stateOf, STATE } from '../db/errors.js'
import type { Catalog } from '../catalog/types.js'
import { HOLDS } from './app-roles.js'
import { ISO, W } from './state.js'

type Json = Record<string, unknown>
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const ME = "platform.args()->>'user'"
export const DISCLOSURE = 'The full saved app source and selected bound data will be shared. Edit access permits reviewed changes to the same shared database.'

// Delivery override for host fixtures. In production the confirmation statement
// inserts the invitation and claims email quota in the same transaction.
export type ShareMailer = (message: { workspaceId: string; shareId: string; to: string; appName: string; link: string; days: number; sentBy: string }) => Promise<void>
let mailer: ShareMailer | undefined
export const setShareMailer = (send: ShareMailer | undefined): void => { mailer = send }
export const shareMailer = (): ShareMailer | undefined => mailer

export type ShareConfig = { appId: string; appVersion: number; kind: 'email' | 'public'; email?: string; mode: 'view' | 'edit'; days: number; reviewedSource: true }
export function parseShare(input: Json): ShareConfig {
  if (typeof input.appId !== 'string' || !UUID.test(input.appId)) invalid('appId: Invalid UUID')
  if (!Number.isInteger(input.appVersion) || Number(input.appVersion) < 0) invalid('appVersion: Invalid input: expected number')
  if (input.kind !== 'email' && input.kind !== 'public') invalid('kind: Invalid option: expected one of "email"|"public"')
  const mode = input.mode ?? 'view', days = input.days ?? 30
  if (mode !== 'view' && mode !== 'edit') invalid('mode: Invalid option: expected one of "view"|"edit"')
  if (!Number.isInteger(days) || Number(days) < 1 || Number(days) > 365) invalid('days: Invalid input: expected a number from 1 to 365')
  if (input.reviewedSource !== true) invalid('reviewedSource: Invalid input: expected true')
  if (input.email !== undefined && (typeof input.email !== 'string' || !EMAIL.test(input.email) || input.email.length > 254)) invalid('email: Invalid email address')
  if (input.kind === 'email' && !input.email) invalid(': An invited email is required')
  if (input.kind === 'public' && mode !== 'view') invalid('mode: A public link is read-only')
  return {
    appId: input.appId as string, appVersion: Number(input.appVersion), kind: input.kind as 'email' | 'public',
    ...(input.kind === 'email' ? { email: (input.email as string).toLowerCase() } : {}), mode: mode as 'view' | 'edit', days: Number(days), reviewedSource: true,
  }
}

// What the share will show: the app's bound tables and fields, and which of them a guest
// with edit rights may change.
export const sharedBindings = (catalog: Catalog, config: ShareConfig) => {
  const app = catalog.apps.get(config.appId)
  return [...(app?.bindings.values() ?? [])].map(b => ({
    toolId: config.appId, typeId: b.tableId, fields: [...b.fields.keys()],
    writable: config.mode === 'edit' ? [...b.fields].filter(([, f]) => f.mode === 'write').map(([key]) => key) : [],
    projectId: app?.scope === 'project' ? app.projectId : null,
  }))
}

// Stands for the saved app: its id and the version that is live. A share is confirmed for
// exactly the app that was reviewed.
const SOURCE_HASH = "encode(sha256(convert_to(ap.id::text || ':' || coalesce(ap.current_version_id::text, '') || ':' || ap.version::text, 'utf8')), 'hex')"
const REVIEW = `json_build_object('id', p.id, 'workspace_id', p.workspace_id, 'user_id', p.user_id, 'kind', 'sharing', 'body', p.operation, 'digest', p.digest,
  'expires_at', ${ISO('p.expires_at')}, 'consumed_at', ${ISO('p.consumed_at')}, 'result', p.result, 'assistant', null)`
const MINE = `p.workspace_id = ${W} and p.user_id = ${ME} and p.kind = 'app_sharing' and p.expires_at > now() and p.discarded_at is null`

// platform.args()->'share' = {id, body}: the configuration with its bindings.
export const PREPARE_SQL = `with a as (select platform.args()->'share' as g),
ap as (select ap.* from platform.apps ap, a where ap.workspace_id = ${W} and ap.id = (a.g->'body'->>'appId')::uuid and ap.archived_at is null),
body as (select a.g->'body' || jsonb_build_object('sourceHash', ${SOURCE_HASH}, 'disclosure', '${DISCLOSURE}') as b
  from a left join ap on true where platform.require(ap.id is not null, 'not_found') and platform.require(ap.version = (a.g->'body'->>'appVersion')::int, 'app_changed')),
p as (insert into platform.previews(id, workspace_id, user_id, principal, app_id, kind, operation, digest, access_version, schema_version, expires_at)
  select (a.g->>'id')::uuid, ${W}, ${ME}, platform.args()->>'principal', (body.b->>'appId')::uuid, 'app_sharing', body.b, encode(sha256(convert_to(body.b::text, 'utf8')), 'hex'),
    (platform.request_workspace()->>'accessVersion')::bigint, (platform.request_workspace()->>'schemaVersion')::bigint, now() + interval '1 day' from a, body returning *)
select json_build_object('id', p.id, 'digest', p.digest, 'body', p.operation) as r from p`

export const REVIEW_SQL = `select ${REVIEW} as r from platform.previews p where p.id = (platform.args()->>'review')::uuid and ${MINE}`

// platform.args()->'confirm' = {review, digest, tokenHash}. The review row is locked, so a
// second confirmation waits and then returns what the first one made.
export const CONFIRM_SQL = `with a as (select platform.args()->'confirm' as g),
p as (select p.* from platform.previews p, a where p.id = (a.g->>'review')::uuid and ${MINE} for update of p),
guard as (select platform.require(coalesce((select p.digest = a.g->>'digest' from p), false), 'share_review') as ok from a),
fresh as (select p.* from p, guard where guard.ok and p.consumed_at is null),
ap as (select ap.*, ${SOURCE_HASH} as source_hash from platform.apps ap, fresh where ap.workspace_id = ${W} and ap.id = (fresh.operation->>'appId')::uuid and ap.archived_at is null),
checks as (select platform.require(exists (select 1 from ap), 'not_found')
    and platform.require(coalesce((select ${HOLDS(ME, 'ap.id')} = 'owner' from ap), true), 'app_owner_required')
    and platform.require(coalesce((select ap.source_hash = fresh.operation->>'sourceHash' from ap), true), 'app_changed')
    and platform.require(fresh.operation->>'kind' <> 'email' or not exists (select 1 from platform.app_shares s where s.workspace_id = ${W} and s.app_id = (fresh.operation->>'appId')::uuid
      and s.kind = 'guest' and s.email = fresh.operation->>'email' and s.revoked_at is null and (s.accepted_at is not null or s.expires_at > now())), 'already_shared') as ok from fresh),
share as (insert into platform.app_shares(workspace_id, app_id, kind, email, token_hash, mode, expires_at)
  select ${W}, ap.id, case fresh.operation->>'kind' when 'email' then 'guest' else 'link' end, fresh.operation->>'email', a.g->>'tokenHash',
    case fresh.operation->>'mode' when 'edit' then 'editor' else 'viewer' end, now() + make_interval(days => (fresh.operation->>'days')::int)
  from fresh, checks, ap, a where checks.ok returning *),
mail as (insert into platform.email_outbox(workspace_id,id,user_id,principal,sender,request_key,digest,payload,external_count,not_before)
  select share.workspace_id,gen_random_uuid(),platform.args()->>'user',platform.args()->>'principal','trialagents','share:'||share.id,share.token_hash,
   jsonb_build_object('organization',info->>'name','to',jsonb_build_array(share.email),'subject','Invitation to '||ap.name,
     'text','You have been invited to '||ap.name||'. Sign in with this address to accept. '||(a.g->>'invitation')),
   (info->>'outside')::int,now() from share,ap,a, lateral (select platform.email_info(jsonb_build_array(share.email)) info) i
   where share.kind='guest' and a.g->>'invitation' is not null and platform.claim_external_emails((info->>'outside')::int)>=0),
done as (update platform.previews p set consumed_at = now(), result = jsonb_build_object('id', share.id, 'kind', fresh.operation->>'kind')
    || case when fresh.operation->>'kind' = 'email' then jsonb_build_object('email', share.email, 'status', 'invitation_queued') else jsonb_build_object('url', null) end
  from share, fresh where p.id = fresh.id returning p.result)
select json_build_object('result', coalesce((select result from done), (select result from p)), 'created', exists (select 1 from share),
  'appName', (select name from ap), 'days', (select (operation->>'days')::int from fresh),
  'log', (select platform.log('app.shared', jsonb_build_object('shareId', share.id, 'kind', fresh.operation->>'kind', 'email', share.email, 'mode', fresh.operation->>'mode'), app => share.app_id, how => platform.args()->'how') from share, fresh)) as r
from guard where guard.ok`

export const LIST_SQL = `select coalesce((select json_agg(x) from (select s.id, case s.kind when 'guest' then 'email' else 'public' end as kind, s.email,
    case s.mode when 'editor' then 'edit' else 'view' end as mode, ${ISO('s.expires_at')} as expires_at, ${ISO('s.revoked_at')} as revoked_at, ${ISO('s.accepted_at')} as accepted_at
  from platform.app_shares s where s.workspace_id = ${W} and s.app_id = (platform.args()->>'app')::uuid order by s.created_at desc, s.id limit 100) x), '[]'::json) as r`

// Revoking raises the access version (trigger), so an open guest session ends at once.
export const REVOKE_SQL = `with s as (select s.* from platform.app_shares s where s.workspace_id = ${W} and s.id = (platform.args()->>'share')::uuid for update of s),
guard as (select platform.require(exists (select 1 from s), 'share_unavailable')
    and platform.require(coalesce((select ${HOLDS(ME, 's.app_id')} = 'owner' from s), true), 'share_owner_required') as ok),
u as (update platform.app_shares x set revoked_at = now() from s, guard where guard.ok and x.id = s.id and x.revoked_at is null returning x.id, x.app_id)
select json_build_object('revoked', true, 'log', (select platform.log('app.share_revoked', jsonb_build_object('shareId', u.id), app => u.app_id) from u)) as r from guard where guard.ok`

export const newToken = (): { token: string; hash: string } => {
  const token = crypto.randomBytes(32).toString('base64url')
  return { token, hash: crypto.createHash('sha256').update(token).digest('hex') }
}

// Guards of the sharing statements, in the interface's words.
export async function shareGuards<T>(run: () => Promise<T>): Promise<T> {
  try { return await run() } catch (error) {
    if (stateOf(error) !== STATE.guard) throw error
    const code = (error as Error).message
    if (code === 'not_found') notFound('Component not found')
    if (code === 'app_changed') fail(409, 'app_changed', 'Review the current app')
    if (code === 'share_review') fail(409, 'share_review', 'Sharing review unavailable')
    if (code === 'already_shared') fail(409, 'already_shared', 'This email already has an active invitation or share')
    if (code === 'app_owner_required') fail(403, 'app_owner_required', 'Only an owner of this app can share it')
    if (code === 'share_unavailable') notFound('Share unavailable')
    if (code === 'share_owner_required') fail(403, 'app_owner_required', 'Only an owner of this app can manage its shares')
    throw error
  }
}
