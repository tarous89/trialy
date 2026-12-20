import { randomUUID, createHash } from 'node:crypto'
import { define } from '../router/route.js'
import { definePreviews } from '../previews/core.js'
import { schemaChange } from '../catalog/change.js'
import { createTable } from '../catalog/ddl.js'
import { requireOwner } from '../database/schema-steps.js'
import { openContext } from '../records/context.js'
import {runInWorkspace} from '../records/context.js'
import { fail, forbidden, invalid, notFound } from '../db/errors.js'
import { known, oneOf, text, uuid } from '../home/input.js'
import type { Context } from '../router/types.js'
import type { Table } from '../catalog/types.js'
import type { Role, Template } from '../catalog/templates.js'

type Json = Record<string,any>
const sha = (s:string) => createHash('sha256').update(s).digest('hex')
const compatible = (r:Role,t:Table) => !t.archived && r.fields.every(f => {
  const column=t.byKey.get(f.key)
  return column && column.kind===f.kind && !column.multiple && (r.readOnly || !column.derivation) &&
    (!f.choices || f.choices.every(choice=>column.choices?.includes(choice)))
}) && (r.readOnly || !t.columns.some(c=>c.required && !r.fields.some(f=>f.key===c.key)))

async function catalog(c:Context,id?:string) {
  const open=await openContext(c.db,c.session,c.workspaceId,{access:true,catalog:true})
  const tables=[...open.catalog.tables.values()].filter(t=>!t.archived && open.access.tables.has(t.id))
  const rows=id==='standard'?[]:id?await c.db.run('select definition from platform.templates where id=$1',[id])
    :await c.db.run("select definition - 'source' - 'defaults' as definition from platform.templates order by definition->>'name'")
  return {open,tables,templates:rows.map(r=>r.definition as Template)}
}

define({
  list_app_templates:{scope:'workspace',run:async c=>{
    const {open,tables,templates}=await catalog(c)
    const contracts=await runInWorkspace(c.db,c.session,c.workspaceId,{},()=>({args:{},statements:[`select coalesce(json_agg(json_build_object('id',b.table_id,'contract',r->>'contract')),'[]'::json) as r
      from platform.app_bindings b join platform.apps a on a.id=b.app_id join platform.app_versions v on v.id=a.current_version_id
      cross join lateral jsonb_array_elements(v.manifest->'roles') r where a.archived_at is null and r->>'role'=b.role and a.workspace_id=(platform.args()->>'workspace')::uuid`],read:([r])=>r as Json[]}))
    const score=(r:Role,t:Table)=>r.contract&&contracts.some(b=>b.id===t.id&&b.contract===r.contract)?2:r.fields.length/Math.max(1,t.columns.length)
    return {canInstall:open.access.orgRole==='owner' && !open.access.archived,
      tables:tables.map(t=>({id:t.id,label:t.label})),
      templates:templates.map(({id,name,version,description,roles})=>({id,name,version,description,
        roles:roles.map(r=>({role:r.role,label:r.label,optional:r.optional,readOnly:r.readOnly,contract:r.contract,
          choices:tables.filter(t=>compatible(r,t)).sort((a,b)=>score(r,b)-score(r,a)||a.label.localeCompare(b.label)).map(t=>({id:t.id,label:t.label,suggested:score(r,t)>=0.6}))}))}))}
  }},
})

function standard(input:Json,tables:Table[]):Template {
  const table=tables.find(t=>t.id===uuid(input.tableId,'tableId'))
  if(!table) return notFound('Table unavailable')
  const kind=oneOf(input.tool,'tool',['tracker','form','visualization'] as const)
  const name=text(input.name,'name',120).trim()
  if(!name) return invalid('Name this app')
  const fields=table.columns.filter(f=>!f.derivation && !f.multiple && ['text','number','date','boolean','select','money'].includes(f.kind))
    .map(f=>({key:f.key,label:f.label,kind:f.kind,...(f.choices&&{choices:f.choices}),required:f.required}))
  if(!fields.length || table.columns.some(f=>f.required && !fields.some(x=>x.key===f.key))) invalid('Choose a table with supported fields')
  const source=JSON.stringify({name,kind,fields})
  return {id:'standard',version:'1.0.0',name,description:'',source,defaults:{},digest:sha(source),
    roles:[{role:'records',contract:'',optional:false,label:table.label,readOnly:kind==='visualization',fields}]}
}

definePreviews('workspace',{
  install_app:{
    async prepare(c,input:Json){
      known(input,['kind','templateId','connections','teamRole','tool','name','tableId','projectId'])
      const {open,tables,templates}=await catalog(c,text(input.templateId,'templateId',100))
      if(open.access.orgRole!=='owner'||(open.access.assistant && open.access.assistant.apps!=='edit')) forbidden('An organization owner with app editing enabled can install apps')
      const simple=input.templateId==='standard'
      const t=simple?standard(input,tables):templates.find(t=>t.id===input.templateId)
      if(!t) return notFound('Template unavailable')
      const connections=simple?{records:input.tableId}:input.connections??{}
      known(connections,t.roles.map(r=>r.role))
      const links=t.roles.map(r=>{
        const target=connections[r.role]
        if(!target) return {role:r.role,tableId:null,label:r.label,mode:r.optional?'skip':'create'}
        const table=tables.find(t=>t.id===target)
        if(!table || !compatible(r,table)) return invalid('Incompatible table for '+r.label)
        return {role:r.role,tableId:table.id,label:table.label,mode:r.readOnly?'read':'write'}
      })
      const teamRole=oneOf(input.teamRole,'teamRole',['none','editor','viewer'] as const,'none')
      const projectId=input.projectId?uuid(input.projectId,'projectId'):null
      return {operation:{kind:'install_app',templateId:t.id,digest:t.digest,links,teamRole,projectId,
        ...(simple&&{standard:t})},shown:{name:t.name,links,teamRole}}
    },
    async apply(c,op:Json,preview) {
      return schemaChange(c.db,c.workspaceId,c.session,async change=>{
        await requireOwner(change)
        const {tx,workspaceId:w}=change
        const simple=op.templateId==='standard'
        const t:Template=simple?op.standard:(await tx.unsafe('select definition from platform.templates where id=$1 and digest=$2',[op.templateId,op.digest]))[0]?.definition as Template
        if(!t || t.digest!==op.digest) return fail(409,'preview_changed','Review the current template')
        if(op.projectId && !(await tx.unsafe('select 1 from platform.projects where workspace_id=$1 and id=$2 and archived_at is null',[w,op.projectId])).length) notFound('Project unavailable')
        const appId=randomUUID(),versionId=randomUUID(),user=c.session.userId
        const runtime=simple?'standard':'compat-v2'
        const config=simple?JSON.parse(t.source):null
        await tx.unsafe('select platform.claim_app_slot()')
        await tx.unsafe(`insert into platform.apps(workspace_id,id,project_id,name,description,kind,runtime,team_default_role,created_by,current_version_id,template_id,template_version)
          values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,[w,appId,op.projectId,t.name,t.description,config?.kind??'code',runtime,op.teamRole,user,versionId,t.id,t.version])
        await tx.unsafe("insert into platform.app_members(workspace_id,app_id,user_id,role,granted_by) values($1,$2,$3,'owner',$3)",[w,appId,user])
        const map:Json={},bindings:Json[]=[]
        for(const r of t.roles){
          const link=op.links.find((l:Json)=>l.role===r.role)
          if(link.mode==='skip') continue
          const tableId:string=link.tableId??(await createTable(change,{key:'app_'+randomUUID().replaceAll('-',''),label:r.label,columns:r.fields,originAppId:appId})).id
          const fields=r.fields.map(f=>f.key)
          const mode=r.readOnly?'read':'write'
          await tx.unsafe('insert into platform.app_bindings(workspace_id,app_id,role,table_id) values($1,$2,$3,$4)',[w,appId,r.role,tableId])
          const bound=await tx.unsafe(`insert into platform.app_binding_columns(workspace_id,app_id,role,field,column_id,mode)
            select $1,$2,$3,key,id,$4 from platform.columns where workspace_id=$1 and table_id=$5 and archived_at is null
            and key in (select jsonb_array_elements_text($6::jsonb))
            order by array_position(array(select jsonb_array_elements_text($6::jsonb)),key) returning field`,[w,appId,r.role,mode,tableId,JSON.stringify(fields)])
          if(bound.length!==fields.length) invalid('The selected table changed')
          map[r.role]={typeId:tableId,fields:Object.fromEntries(fields.map(k=>[k,k])),writableFields:r.readOnly?[]:fields}
          bindings.push({typeId:tableId,fields})
        }
        const content=simple?t.source:JSON.stringify({source:t.source,configuration:{...t.defaults,tableMap:JSON.stringify(map)},bindings})
        const digest=sha(content)
        const inserted=await tx.unsafe('insert into platform.app_blobs(workspace_id,digest,content) values($1,$2,$3) on conflict do nothing returning digest',[w,digest,content])
        if(inserted.length) await tx.unsafe('select platform.claim_storage($1)',[Buffer.byteLength(content)])
        const manifest={manifest:2,runtime,scope:'workspace',exchange:!simple&&/exchange\./.test(t.source),documents:!simple&&/documents\.(list|search|text|quote)/.test(t.source)?'write':'none',roles:t.roles.filter(r=>map[r.role]).map(r=>({role:r.role,contract:r.contract,
          fields:r.fields.map(f=>({field:f.key,kind:f.kind,mode:r.readOnly?'read':'write'}))}))}
        await tx.unsafe('insert into platform.app_versions(id,workspace_id,app_id,author,manifest,source_digest,document_digest) values($1,$2,$3,$4,$5::jsonb,$6,$6)',[versionId,w,appId,user,JSON.stringify(manifest),digest])
        await tx.unsafe("select set_config('search_path',$1,true)",[change.schema+', pg_temp'])
        await tx.unsafe("select platform.log('app.install',$1::jsonb,$2,how=>$3::jsonb)",[JSON.stringify({template:t.id,version:t.version,preview:preview.id,channel:c.caller.channel,token:c.approval?.tokenId,teamRole:op.teamRole,links:op.links}),appId,JSON.stringify({kind:'approval',preview:preview.id,channel:c.caller.channel,token:c.approval?.tokenId})])
        return {appId,versionId,url:c.platform.origin+'/apps/'+appId+'?workspaceId='+w}
      })
    },
  },
})
