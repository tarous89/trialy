import { createHash, randomUUID } from 'node:crypto'
import { sdk } from '../../../frames/sdk.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { runInWorkspace, type Context as Open } from '../records/context.js'
import { forbidden, invalid, notFound } from '../db/errors.js'
import { integer, known, oneOf, text, uuid } from '../home/input.js'
import { definePreviews } from '../previews/core.js'
import { resolveTable } from '../access/rights.js'

type Json = Record<string, any>
const sha = (s: string) => createHash('sha256').update(s).digest('hex')
const object = (o: unknown): Json => o && typeof o === 'object' && !Array.isArray(o) ? o : invalid('Expected an object')
const key = (s: unknown): string => typeof s === 'string' && /^[a-zA-Z][\w-]{0,79}$/.test(s) ? s : invalid('Invalid role or field name')

function owner(open: Open, id: string) {
  const app = open.catalog.apps.get(id)
  if (!app || app.archived || !open.access.apps.has(id)) return notFound('App unavailable')
  if (open.access.apps.get(id)?.role !== 'owner') forbidden('Only an app owner can change this app')
  return app
}

// Private initial links. Revisions must match until the installation dialog
// supports changing these links independently of publishing code.
function bindings(open: Open, id: string | null, manifest: Json, connections: Json) {
  const existing = id ? owner(open,id) : null
  const roles = manifest.roles
  if (!Array.isArray(roles) || roles.length > 60) return invalid('Expected up to 60 roles')
  if (existing && (existing.scope !== manifest.scope || roles.length !== existing.bindings.size)) invalid('Changed table connections')
  const seen = new Set<string>()
  let count = 0
  const links = roles.map(r => {
    known(object(r), ['role','fields'])
    const role = key(r.role)
    if (seen.has(role)) invalid('Duplicate role')
    seen.add(role)
    const previous = existing?.bindings.get(role)
    const tableId = uuid(Object.hasOwn(connections,role) ? connections[role] : previous?.tableId, 'tableId')
    const view = resolveTable(open.catalog, open.access, tableId)
    if (!Array.isArray(r.fields) || !r.fields.length || (count += r.fields.length) > 200) invalid('Each role needs fields, up to 200 in total')
    if (existing && (!previous || previous.tableId !== tableId || previous.fields.size !== r.fields.length)) invalid('Changed table connection')
    const fields = new Set<string>()
    return {role, tableId, fields: r.fields.map((f: Json) => {
      known(object(f), ['field','mode','kind'])
      const field = key(f.field)
      if (fields.has(field)) invalid('Duplicate field')
      fields.add(field)
      const mode = oneOf(f.mode,'mode',['read','write'] as const)
      const column = view.byKey.get(field)
      if (!column || column.column.kind !== f.kind) return invalid('Missing or incompatible field ' + field)
      if (mode === 'write' && !column.writable) forbidden('Field is read-only')
      const was = previous?.fields.get(field)
      if (previous && (!was || was.mode !== mode || was.columnId !== column.column.id)) invalid('Changed field connection')
      return {field, mode, columnId:column.column.id}
    }) }
  })
  known(connections, [...seen])
  return links
}

async function write(context: Context, input: Json) {
  known(input, ['appId','expectedVersion','projectId','name','manifest','files','connections'])
  const manifest = object(input.manifest)
  known(manifest,['manifest','runtime','scope','entry','roles'])
  if (manifest.manifest !== 2 || manifest.runtime !== 'native' || manifest.entry !== 'index.html') invalid('Use a native v2 manifest with an index.html entry')
  if (Buffer.byteLength(JSON.stringify(manifest)) > 65536) invalid('Manifest exceeds 64 KiB')
  oneOf(manifest.scope,'scope',['project','workspace'])
  const files = object(input.files)
  if (Object.keys(files).length !== 1 || typeof files['index.html'] !== 'string') invalid('Provide a self-contained index.html')
  const source = files['index.html'] as string
  if (!source.trim() || source.includes('\0') || Buffer.byteLength(source) > 2*1024*1024) invalid('Provide 1 byte to 2 MiB of HTML')
  const document = '<!doctype html><meta charset="utf-8">' + sdk + source.replace(/^\s*<!doctype html>/i,'')
  const creating = input.appId === undefined
  const app = creating ? randomUUID() : uuid(input.appId,'appId')
  const vid = randomUUID()
  const name = text(input.name,'name',120).trim()
  const project = input.projectId == null ? null : uuid(input.projectId,'projectId')
  if (creating && (!name || (!project && manifest.scope === 'project'))) invalid('Choose a name and a project for project-scoped apps')
  if (!creating && (input.name !== undefined || input.projectId !== undefined)) invalid('Change the app name or project separately')
  const expected = creating ? null : integer(input.expectedVersion,'expectedVersion',1,2147483647)
  const content = {source, document, sourceDigest:sha(source), documentDigest:sha(document)}
  return runInWorkspace(context.db, context.session, context.workspaceId, {write:true}, open => {
    if (open.access.assistant && open.access.assistant.apps !== 'edit') forbidden('App editing is disabled')
    const links = bindings(open, creating ? null : app, manifest, object(input.connections ?? {}))
    return {
      args:{app,vid,name,project,creating,expected,manifest,links,...content},
      statements:['select platform.write_native_draft() as r'],
      read: ([result]) => ({...result as Json, url:context.platform.origin + '/apps/' + app + '?workspaceId=' + context.workspaceId + '&draft=' + vid}),
    }
  })
}

type Version = { name:string; versionId:string; version:number; draft:boolean; initial:boolean; manifest:Json; digest:string; author:string; content:string; enabled:boolean }
function load(context: Context, app: string, draft?: string, kind: 'source'|'document'|'review'='document') {
  return runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
    const role = open.access.apps.get(app)?.role
    if (!role || (open.access.assistant && (role !== 'owner' || open.access.assistant.apps === 'blocked'))) return notFound('App unavailable')
    if (draft || kind !== 'document') owner(open,app)
    return {
      args:{app,draft:draft ?? null,owner:role === 'owner'},
      statements:[`select json_build_object('name',a.name,'versionId',v.id,'version',a.version,'draft',v.id is distinct from a.current_version_id,
        'initial',a.current_version_id is null,'manifest',v.manifest,'digest',v.document_digest,'author',v.author,
        'enabled',coalesce(p.enabled,true),'content',${kind === 'review' ? 'null' : 'b.content'}) as r
        from platform.apps a join platform.app_versions v on v.workspace_id=a.workspace_id and v.app_id=a.id
          and v.id=case when platform.args()->>'draft' is not null then a.draft_version_id
            when a.current_version_id is null and (platform.args()->>'owner')::boolean then a.draft_version_id else a.current_version_id end
        ${kind === 'review' ? '' : 'join platform.app_blobs b on b.workspace_id=a.workspace_id and b.digest=v.' + kind + '_digest'}
        left join platform.native_policy p on p.workspace_id=a.workspace_id
        where a.workspace_id=(platform.args()->>'workspace')::uuid and a.id=(platform.args()->>'app')::uuid and a.runtime='native'
          and a.deleted_at is null and a.archived_at is null and (platform.args()->>'draft' is null or v.id=(platform.args()->>'draft')::uuid)`],
      read: ([row]) => {
        if (!row) return notFound('App unavailable')
        const v = row as Version
        if (!v.enabled && kind !== 'source') forbidden('Native apps are disabled for this workspace')
        if (kind === 'review') bindings(open,app,v.manifest,{})
        const connections = [...open.catalog.apps.get(app)!.bindings.values()].map(b => ({
          role:b.role, tableId:b.tableId, table:open.catalog.tables.get(b.tableId)?.label,
          fields:[...b.fields].map(([field,f]) => ({field,mode:f.mode})),
        }))
        return {...v,connections:role === 'owner' ? connections : [],appRole:role}
      },
    }
  })
}

define({
  write_app:{scope:'workspace',write:true,run:write},
  read_app:{scope:'workspace',run:async (c,i) => {
    const {content, ...meta} = await load(c,uuid(i.appId,'appId'),i.draft ? uuid(i.draft,'draft') : undefined,'source')
    return {...meta,files:{'index.html':content}}
  }},
  open_native_app:{scope:'workspace',website:true,run:(c,i) => load(c,uuid(i.appId,'appId'),i.draft ? uuid(i.draft,'draft') : undefined)},
  set_native_apps:{scope:'workspace',website:true,write:true,run:(c,i) => runInWorkspace(c.db,c.session,c.workspaceId,{write:true},open => {
    if (open.access.orgRole !== 'owner') forbidden()
    if (typeof i.enabled !== 'boolean') invalid('Choose enabled or disabled')
    return {args:{enabled:i.enabled}, statements:[`with p as (
      insert into platform.native_policy(workspace_id,enabled) values((platform.args()->>'workspace')::uuid,(platform.args()->>'enabled')::boolean)
      on conflict(workspace_id) do update set enabled=excluded.enabled returning enabled)
      select json_build_object('enabled',enabled,'log',platform.log('workspace.native_apps',jsonb_build_object('enabled',enabled))) as r from p`],
      read:([row])=>row}
  })},
})

definePreviews('workspace',{
  publish_app:{
    panel:false,
    async prepare(c,input) {
      known(input,['kind','appId','versionId','teamRole'])
      const appId = uuid(input.appId,'appId'), versionId = uuid(input.versionId,'versionId')
      const v = await load(c,appId,versionId,'review')
      const teamRole = v.initial ? oneOf(input.teamRole,'teamRole',['editor','viewer','none'] as const,'editor') : null
      return {appId, operation:{kind:'publish_app',appId,versionId,teamRole,digest:v.digest},
        shown:{name:v.name,connections:v.connections,initial:v.initial,author:v.author}}
    },
    async apply(c,op,preview) {
      const app = uuid(op.appId,'appId')
      return runInWorkspace(c.db,c.session,c.workspaceId,{write:true},open => {
        owner(open,app)
        return {args:{app,vid:op.versionId,teamRole:op.teamRole,how:{kind:'approval',preview:preview.id,channel:c.caller.channel}},
          statements:['select platform.publish_native() as r'], read:([row])=>row as Json}
      })
    },
  },
})
