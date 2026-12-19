// Previews (13.1): almost every write that is not a record edit is prepared, shown to the
// person and confirmed. One table, platform.previews; one registry of change kinds. The
// digest binds a preview to the operation, to the access and schema versions it was
// prepared against and to the acting principal: when any of them changed, confirmation
// answers the interface's "changed since review" error and nothing is applied.
import crypto from 'node:crypto'
import { retrySchemaLock } from '../catalog/change.js'
import { fail, invalid, notFound } from '../db/errors.js'
import { runInWorkspace } from '../records/context.js'
import type { Context } from '../router/types.js'

export type Family = 'data' | 'workspace'
type Json = Record<string, unknown>
export type Prepared = { operation: Json; shown?: Json; appId?: string | null }
export type PreviewKind = {
  family: Family
  ttlMinutes?: number        // 7 days unless given (connector and exchange reviews: 15 minutes)
  panel?: boolean            // false: approved on the website only (13.2 item 3)
  // Checks the change, saves nothing, and returns the operation as it will be applied and
  // what the review shows beside it.
  prepare: (context: Context, operation: Json) => Promise<Prepared>
  // Applies a confirmed change. Checks access again: a preview is not a permission.
  apply: (context: Context, operation: Json, preview: { id: string; appId: string | null }) => Promise<Json>
}

const kinds = new Map<string, PreviewKind>()
export function definePreviews(family: Family, defined: Record<string, Omit<PreviewKind, 'family'>>): void {
  for (const [name, kind] of Object.entries(defined)) {
    if (kinds.has(name)) throw new Error(`preview kind ${name} is defined twice`)
    kinds.set(name, { ...kind, family })
  }
}
export const previewKinds = (): string[] => [...kinds.keys()].sort()
// What the lists of waiting reviews need to know of a kind: its family and whether the panel may approve it.
export const previewKindInfo = (name: string): { family: Family; panel: boolean } | undefined => {
  const kind = kinds.get(name)
  return kind && { family: kind.family, panel: kind.panel !== false }
}

const WEEK_MINUTES = 7 * 24 * 60
const HEX64 = /^[0-9a-f]{64}$/
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i

// Keys in a fixed order, so that the same operation always has the same digest.
const canonical = (value: unknown): string =>
  value === null || typeof value !== 'object' ? JSON.stringify(value ?? null)
    : Array.isArray(value) ? `[${value.map(canonical).join(',')}]`
    : `{${Object.keys(value as Json).sort().map(key => `${JSON.stringify(key)}:${canonical((value as Json)[key])}`).join(',')}}`

const digestOf = (operation: Json, versions: { access: number; schema: number }, context: Context): string =>
  crypto.createHash('sha256').update(canonical({ operation, access: versions.access, schema: versions.schema, principal: context.caller.principal, user: context.caller.userId })).digest('hex')

type Stored = {
  principal: Context['caller']['principal']; id: string; kind: string; operation: Json; digest: string; appId: string | null; shown: Json | null; result: Json | null
  current: boolean; expiresAt: string; expired: boolean; consumed: boolean; discarded: boolean; access: number; schema: number
}
const ROW = `json_build_object('principal', p.principal, 'id', p.id, 'kind', p.kind, 'operation', p.operation, 'digest', p.digest, 'appId', p.app_id, 'shown', p.impact, 'result', p.result,
  'expiresAt', to_char(p.expires_at at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'), 'expired', p.expires_at <= now(), 'consumed', p.consumed_at is not null, 'discarded', p.discarded_at is not null,
  'current', p.schema_version=(platform.request_workspace()->>'schemaVersion')::bigint and p.access_version=(platform.request_workspace()->>'accessVersion')::bigint,
  'access', (platform.request_workspace()->>'accessVersion')::bigint, 'schema', (platform.request_workspace()->>'schemaVersion')::bigint)`
const MINE = "p.id = (platform.args()->>'preview')::uuid and p.workspace_id = (platform.args()->>'workspace')::uuid and p.user_id = platform.args()->>'user'"

// What the two families answer (Appendix A §2; recorded fixtures previews-*.json).
function shownPreview(family: Family, context: Context, stored: Pick<Stored, 'id' | 'kind' | 'operation' | 'digest' | 'shown' | 'expiresAt'>): Json {
  const shown = stored.shown ?? {}
  if (family === 'data') {
    // Website review flags stay in the stored impact, outside the legacy REST summary.
    const { review = '', websiteOnly: _website, removed: _removed, ...summary } = shown
    return { id: stored.id, digest: stored.digest, workspaceId: context.workspaceId, expiresAt: stored.expiresAt, status: 'preview', summary: { ...stored.operation, ...summary }, review }
  }
  return { id: stored.id, workspaceId: context.workspaceId, workspaceFoundation: true, temporary: true, reviewState: 'ready', body: stored.operation, fieldChanges: [], ...shown, digest: stored.digest }
}

export async function preparePreview(family: Family, context: Context, operation: unknown): Promise<Json> {
  if (!operation || typeof operation !== 'object' || Array.isArray(operation)) invalid('operation: expected an object')
  const kind = kinds.get(String((operation as Json).kind))
  if (!kind || kind.family !== family) invalid('kind: this change is not available')
  const prepared = await kind!.prepare(context, operation as Json)
  const id = crypto.randomUUID()
  return runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, open => {
    const digest = digestOf(prepared.operation, { access: open.access.accessVersion, schema: open.catalog.schemaVersion }, context)
    return {
      args: { preview: { id, kind: (operation as Json).kind, operation: prepared.operation, shown: prepared.shown ?? null, appId: prepared.appId ?? null, digest, minutes: kind!.ttlMinutes ?? WEEK_MINUTES } },
      statements: [`with p as (insert into platform.previews(id, workspace_id, user_id, principal, app_id, kind, operation, digest, access_version, schema_version, impact, expires_at)
        select (a->>'id')::uuid, (platform.args()->>'workspace')::uuid, platform.args()->>'user', platform.args()->>'principal', (a->>'appId')::uuid, a->>'kind', a->'operation', a->>'digest',
          (platform.request_workspace()->>'accessVersion')::bigint, (platform.request_workspace()->>'schemaVersion')::bigint, nullif(a->'shown', 'null'), now() + make_interval(mins => (a->>'minutes')::int)
        from (select platform.args()->'preview' as a) x returning *) select ${ROW} as r from p`],
      read: results => shownPreview(family, context, results[0] as Stored),
    }
  })
}

async function load(context: Context, previewId: unknown, claim: boolean): Promise<Stored | undefined> {
  if (typeof previewId !== 'string' || !UUID.test(previewId)) invalid('previewId: Invalid UUID')
  return runInWorkspace(context.db, context.session, context.workspaceId, { write: claim }, () => ({
    args: { preview: previewId },
    // A concurrent click waits for the receipt. A disconnect rolls back the
    // change and releases the row lock without a separate recovery job.
    statements: [`select ${ROW} as r from platform.previews p where ${MINE}${claim ? ' for update' : ''}`],
    read: results => results[0] as Stored | undefined,
  }))
}

const gone = (family: Family): never => family === 'data' ? fail(410, 'preview_expired', 'Preview expired; prepare it again') : fail(409, 'preview_expired', 'Preview unavailable')

// A person approves on the website (session and CSRF, checked by the router) or in the
// panel with an approval token; a model-visible tool never confirms (13.2).
function mayApprove(context: Context, kind: PreviewKind, stored: Stored): void {
  const { channel } = context.caller
  if (channel === 'website') return
  if (channel === 'conversation-chatgpt' || channel === 'conversation-claude') fail(403, 'human_required', 'A person approves this change in TrialAgents')
  if (kind.panel === false || stored.shown?.websiteOnly === true) fail(403, 'website_required', 'Approve this change on the TrialAgents website', { reviewUrl: context.platform.origin })
  if (!context.approval) fail(403, 'approval_required', 'Approve this change in TrialAgents')
}

export async function confirmPreview(family: Family, context: Context, input: { previewId?: unknown; digest?: unknown; confirmed?: unknown }): Promise<Json> {
  if (input.confirmed !== true) invalid('confirmed: Invalid input: expected true')
  if (typeof input.digest !== 'string' || !HEX64.test(input.digest)) invalid('digest: expected 64 hexadecimal characters')
  return retrySchemaLock(() => context.db.approval(context.workspaceId, async db => {
    const scoped = { ...context, db, platform: { ...context.platform, db } }
    const stored = await load(scoped, input.previewId, true)
    if (!stored || stored.discarded) return gone(family)
    const kind = kinds.get(stored.kind)
    if (!kind || kind.family !== family) return gone(family)
    mayApprove(scoped, kind, stored)
    if (context.caller.channel.startsWith('panel-') && stored.principal !== context.session.principal) {
      fail(403,'website_required','Open this review on the website')
    }
    if (stored.consumed) {
      if (stored.result && stored.digest === input.digest) return stored.result
      return gone(family)
    }
    if (stored.expired) return gone(family)
    const now = digestOf(stored.operation, { access: Number(stored.access), schema: Number(stored.schema) }, {
      ...scoped, caller: { ...scoped.caller, principal: stored.principal }
    })
    if (now !== stored.digest || input.digest !== stored.digest) {
      fail(409, family === 'data' ? 'preview_mismatch' : 'preview_changed', family === 'data' ? 'Preview changed; review it again' : 'This changed since it was reviewed. Review it again.')
    }
    const applied = await kind.apply(scoped, stored.operation, { id: stored.id, appId: stored.appId })
    const result: Json = family === 'data'
      ? { status: 'saved', previewId: stored.id, ...applied, savedAt: new Date().toISOString() }
      : { workspaceId: context.workspaceId, workspaceFoundation: true, status: 'saved', ...applied }
    await db.finishApproval({ workspace: context.workspaceId, user: context.caller.userId, principal: context.caller.principal, preview: stored.id, result, write: true, request:context.requestId,
      how:{kind:'approval',preview:stored.id,channel:context.caller.channel,token:context.approval?.tokenId} },
      `with u as (update platform.previews p set consumed_at = now(), result = platform.args()->'result' where ${MINE}
        and p.consumed_at is null and p.discarded_at is null returning 1) select platform.require_rows(count(*), 1)${context.approval ? ", platform.log('preview.approve',how=>platform.args()->'how')" : ''} from u`)
    return result
  }))
}

export async function discardPreview(family: Family, context: Context, input: { previewId?: unknown }): Promise<Json> {
  if (typeof input.previewId !== 'string' || !UUID.test(input.previewId)) invalid('previewId: Invalid UUID')
  const discarded = await runInWorkspace(context.db, context.session, context.workspaceId, { write: true }, () => ({
    args: { preview: input.previewId },
    statements: [`with u as (update platform.previews p set discarded_at = now() where ${MINE} and p.consumed_at is null and p.discarded_at is null returning 1) select to_json(count(*)) as r from u`],
    read: results => Number(results[0]) > 0,
  }))
  if (family === 'data') return discarded ? { status: 'discarded' } : notFound('Preview not found')
  return { discarded }
}

// One stored preview, for the screens that show a review again (installation, waiting reviews).
export async function readPreview(context: Context, previewId: unknown): Promise<(Stored & { family: Family }) | undefined> {
  const stored = await load(context, previewId, false)
  const kind = stored && kinds.get(stored.kind)
  return stored && kind ? { ...stored, family: kind.family } : undefined
}

// The workspace of a data preview: /api/previews/:id carries no workspace (Appendix A §3b).
export async function previewWorkspace(context: Context, previewId: unknown, committing = false): Promise<string> {
  if (typeof previewId !== 'string' || !UUID.test(previewId)) invalid('previewId: Invalid UUID')
  const [workspaceId] = await context.db.control({ user: context.caller.userId, principal: context.caller.principal, preview: previewId },
    ["select to_json(p.workspace_id) as r from platform.previews p where p.id = (platform.args()->>'preview')::uuid and p.user_id = platform.args()->>'user' and p.workspace_id = any(platform.visible_workspaces())"])
  if (typeof workspaceId === 'string') return workspaceId
  return committing ? gone('data') : notFound('Preview not found')
}
