import { createHash, randomUUID } from 'node:crypto'
import { buildApp } from './build.js'
import { CLAIM_KEY, STORE_KEY, keyed, retryKey } from '../records/retry.js'
import { define } from '../router/route.js'
import type { Context } from '../router/types.js'
import { openContext, runInWorkspace, type Context as Open } from '../records/context.js'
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
      const previousId=previous?.fields.get(field)?.columnId
      const column = previousId?view.fields.find(f=>f.column.id===previousId):view.byKey.get(field)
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
  known(input, ['appId','expectedVersion','projectId','name','manifest','files','connections','requestKey'])
  const manifest = object(input.manifest)
  known(manifest,['manifest','runtime','scope','entry','roles','documents','connectors','email','exchange'])
  if (manifest.manifest !== 2 || manifest.runtime !== 'native') invalid('Use a native v2 manifest')
  if (Buffer.byteLength(JSON.stringify(manifest)) > 65536) invalid('Manifest exceeds 64 KiB')
  oneOf(manifest.scope,'scope',['project','workspace'])
  if(manifest.documents!==undefined)oneOf(manifest.documents,'documents',['none','read','write'])
  if(manifest.exchange!==undefined&&typeof manifest.exchange!=='boolean')invalid('Invalid exchange permission')
  if(manifest.email!==undefined&&typeof manifest.email!=='boolean')invalid('Invalid email permission')
  if(manifest.connectors!==undefined&&(!Array.isArray(manifest.connectors)||manifest.connectors.length>30||
    manifest.connectors.some((v:Json)=>!v||!uuid(v.connectionId,'connectionId')||typeof v.operation!=='string')))invalid('Invalid connector permission')
  const files = object(input.files)
  const creating = input.appId === undefined
  const app = creating ? randomUUID() : uuid(input.appId,'appId')
  const vid = randomUUID()
  const name = creating ? text(input.name,'name',120).trim() : ''
  const project = input.projectId == null ? null : uuid(input.projectId,'projectId')
  if (creating && (!name || (!project && manifest.scope === 'project'))) invalid('Choose a name and a project for project-scoped apps')
  if (!creating && (input.name !== undefined || input.projectId !== undefined)) invalid('Change the app name or project separately')
  const expected = creating ? null : integer(input.expectedVersion,'expectedVersion',1,2147483647)
  // Reject inaccessible drafts and disabled editors before taking a compiler slot.
  // The write transaction independently validates access against current versions.
  const before=await openContext(context.db,context.session,context.workspaceId)
  if (before.access.assistant && before.access.assistant.apps !== 'edit') forbidden('App editing is disabled')
  bindings(before,creating ? null : app,manifest,object(input.connections ?? {}))
  const {source,document} = await buildApp(files,manifest.entry)
  const content = {source, document, sourceDigest:sha(source), documentDigest:sha(document)}
  // A retry with the same key answers with the draft that the first call saved.
  const requestKey = retryKey(context.session, 'draft', input.requestKey, {...input, requestKey:undefined})
  const saved = (result: Json) => ({...result, url:context.platform.origin + '/apps/' + result.appId + '?workspaceId=' + context.workspaceId + '&draft=' + result.versionId})
  return keyed(context, requestKey, saved, () => runInWorkspace(context.db, context.session, context.workspaceId, {write:true, requestKey}, open => {
    if (open.access.assistant && open.access.assistant.apps !== 'edit') forbidden('App editing is disabled')
    const links = bindings(open, creating ? null : app, manifest, object(input.connections ?? {}))
    return {
      args:{app,vid,name,project,creating,expected,manifest,links,...content},
      statements:requestKey ? [CLAIM_KEY, 'select platform.write_native_draft() as r', STORE_KEY(`(select jsonb_build_object('appId',a.id,'versionId',a.draft_version_id,'version',a.version,'draft',true)
        from platform.apps a where a.workspace_id=(platform.args()->>'workspace')::uuid and a.id=(platform.args()->>'app')::uuid)`)] : ['select platform.write_native_draft() as r'],
      read: results => saved(results[requestKey ? 1 : 0] as Json),
    }
  }))
}

type Version = { name:string; versionId:string; version:number; draft:boolean; initial:boolean; manifest:Json; digest:string; author:string; content:string; enabled:boolean }
function load(context: Context, app: string, draft?: string, kind: 'source'|'document'|'review'='document') {
  return runInWorkspace(context.db, context.session, context.workspaceId, {}, open => {
    const role = open.access.apps.get(app)?.role
    if (!role || (kind !== 'document' && open.access.assistant && (role !== 'owner' || open.access.assistant.apps === 'blocked'))) return notFound('App unavailable')
    if (draft || kind !== 'document') owner(open,app)
    return {
      args:{app,draft:draft ?? null,owner:role === 'owner'},
      statements:[`select json_build_object('name',a.name,'versionId',v.id,'version',a.version,'draft',v.id is distinct from a.current_version_id,
        'initial',a.current_version_id is null,'manifest',v.manifest,'digest',v.document_digest,'author',v.author,
        'enabled',a.runtime <> 'native' or coalesce(p.enabled,true),'content',${kind === 'review' ? 'null' : kind==='document' && context.caller.channel!=='website' ? "case when a.runtime in ('standard','compat-v2') then b.content end" : 'b.content'}) as r
        from platform.apps a join platform.app_versions v on v.workspace_id=a.workspace_id and v.app_id=a.id
          and v.id=case when platform.args()->>'draft' is not null then a.draft_version_id
            when a.current_version_id is null and (platform.args()->>'owner')::boolean then a.draft_version_id else a.current_version_id end
        ${kind === 'review' ? '' : 'join platform.app_blobs b on b.workspace_id=a.workspace_id and b.digest=v.' + kind + '_digest'}
        left join platform.native_policy p on p.workspace_id=a.workspace_id
        where a.workspace_id=(platform.args()->>'workspace')::uuid and a.id=(platform.args()->>'app')::uuid and (${kind === 'document' ? 'true' : "a.runtime='native'"})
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
  read_guide:{scope:'workspace',run:async c=>{
    await openContext(c.db,c.session,c.workspaceId)
    return {guide:`Use write_app_draft with name, files, connections, requestKey and a manifest like
{"manifest":2,"runtime":"native","entry":"main.tsx","scope":"workspace","roles":[{"role":"items","fields":[{"field":"name","kind":"text","mode":"write"}]}]}.
Map each role to its table ID in connections. The default preview is read-only. An owner tests it on the website and approves in the panel or on the website. To revise, supply appId and expectedVersion with the same roles and connections.
Use index.html, JS, JSX, TS or TSX as entry. Script entries get a root div with id="root". Use relative imports or react 19.3.0, react-dom 19.3.0 (including react-dom/client), recharts 3.5.1, lucide-react 0.555.0, date-fns 4.1.0, htm 3.1.1, @trialagents/app and @trialagents/kit.css. CSS, JSON and local PNG, JPEG, GIF, WebP, SVG and WOFF2 assets are bundled. Send binary files as {base64:string}. Maximum 200 files, 2 MiB source and 3 MiB built document.
Import the default SDK from @trialagents/app or use window.trialagents. Await me(), schema(), query(role,options), queryMany([{role,...options}]), aggregate(role,options), save([{kind:"create_record",role:"items",values:{name:"Example"}}],{requestKey}), undo.list(), undo.run(undoId), state.get(), state.set(value), notice(kind,message), navigate(route) or openRecord(role,id). Use id and expectedVersion on updates. Subscribe with on("data",handler). Limits are 20 requests per second, 12 queries per batch, 50 changes per save, 1 MiB per message and 4 KiB of personal state.
Do not rely on network, cookies, localStorage, IndexedDB, workers, downloads, pop-ups or navigating forms. Declare documents as read or write, connectors as an array of {connectionId,operation}, and email as true when needed. Use documents.list/search/text/quote/upload, connectors.list/call and email.send. Writes to external services and email require a recent user action. For declared exchange access use exchange.list, exchange.listMessages, exchange.listSubmissions and reviewed changes. Only publish trusted code. Browser isolation has known limitations.`}
  }},
  write_app:{scope:'workspace',write:true,run:write},
  read_app:{scope:'workspace',run:async (c,i) => {
    const {content, ...meta} = await load(c,uuid(i.appId,'appId'),i.draft ? uuid(i.draft,'draft') : undefined,'source')
    return {...meta,files:content.startsWith('{')?JSON.parse(content):{'index.html':content}}
  }},
  open_panel_app:{scope:'workspace',run:async(c,i)=>{
    if(!c.caller.channel.startsWith('panel-')) return forbidden()
    const id=uuid(i.appId,'appId'),draft=i.draft?uuid(i.draft,'draft'):undefined
    const v=await load(c,id,draft)
    if(v.manifest.runtime==='native')return {name:v.name,version:v.version,appRole:v.appRole,websiteOnly:true,url:c.platform.origin+'/apps/'+id+'?workspaceId='+c.workspaceId+(draft?'&draft='+draft:'')}
    return v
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
    async prepare(c,input) {
      known(input,['kind','appId','versionId','teamRole'])
      const appId = uuid(input.appId,'appId'), versionId = uuid(input.versionId,'versionId')
      const v = await load(c,appId,versionId,'review')
      const teamRole = v.initial ? oneOf(input.teamRole,'teamRole',['editor','viewer','none'] as const,'editor') : null
      return {appId, operation:{kind:'publish_app',appId,versionId,teamRole,digest:v.digest},
        shown:{name:v.name,connections:v.connections,initial:v.initial,author:v.author,permissions:{documents:v.manifest.documents??'none',email:!!v.manifest.email,connectors:v.manifest.connectors??[],exchange:!!v.manifest.exchange}}}
    },
    async apply(c,op,preview) {
      const app = uuid(op.appId,'appId')
      return runInWorkspace(c.db,c.session,c.workspaceId,{write:true},open => {
        owner(open,app)
        if(open.access.assistant && open.access.assistant.apps!=='edit') forbidden('App editing is disabled')
        return {args:{app,vid:op.versionId,teamRole:op.teamRole,how:{kind:'approval',preview:preview.id,channel:c.caller.channel,token:c.approval?.tokenId}},
          statements:['select platform.publish_native() as r'], read:([row])=>row as Json}
      })
    },
  },
})
