// The frame never chooses a router operation, app id, principal or table id.
// Only the trusted host adds the identity of the version it opened.
import {appExchangeRead,appExchangeReads,appExchangeWrites} from '../exchange/external-exchange.js'
import {member} from '../exchange/core.js'
import {preparePreview} from '../previews/core.js'
import {sendEmail} from '../services/mail.js'
import {callConnector} from '../services/dispatch.js'
import {listConnections} from '../services/connectors.js'
import { documents,upload } from '../services/documents.js'
import { randomUUID } from 'node:crypto'
import { listUndo,undo } from '../records/undo.js'
import { define } from '../router/route.js'
import { fail, invalid, forbidden } from '../db/errors.js'
import { known, oneOf, uuid } from '../home/input.js'
import { resolveTable } from '../access/rights.js'
import { runInWorkspace } from '../records/context.js'
import { queryMany, queryRecords, aggregateRecords } from '../records/query.js'
import { save, type Change } from '../records/save.js'

const object = (o: any) => o && typeof o === 'object' && !Array.isArray(o) ? o : invalid('Expected an object')
const W = "(platform.args()->>'workspace')::uuid"
const A = "(platform.args()->>'app')::uuid"
const U = "platform.args()->>'user'"

define({
  native_call: {scope:'workspace', write:true, run:async (c,input) => {
    known(input,['appId','versionId','method','args','activated'])
    const app = uuid(input.appId,'appId')
    if (c.caller.channel!=='website') {
      if(!c.caller.channel.startsWith('panel-') || !['me','schema','revision','query','queryMany','aggregate','save','state.get','state.set','undo.list','undo.run','documents.list','documents.search','documents.text','documents.quote'].includes(input.method)) return forbidden()
      await runInWorkspace(c.db,c.session,c.workspaceId,{},()=>({
        args:{id:app,vid:uuid(input.versionId,'versionId')},
        statements:[`select to_json(1) as r from platform.apps where id=(platform.args()->>'id')::uuid
          and current_version_id=(platform.args()->>'vid')::uuid and runtime in ('standard','compat-v2')`],
        read:([ok])=>ok || forbidden()
      }))
    }
    const session = {...c.session, requestId:randomUUID(), appId:app, nativeVersion:uuid(input.versionId,'versionId')}
    const table = (role: unknown) => ({app,role:typeof role === 'string' && role.length <= 80 ? role : invalid('Invalid role')})
    const {method,args} = input
    if (!Array.isArray(args) || Buffer.byteLength(JSON.stringify(input)) > 1048576) invalid('Invalid app message')
    const [arg, options] = args
    const base = [c.db,session,c.workspaceId] as const
    const context={...c,session}
    if(typeof method==='string'&&method.startsWith('exchange.')){
      if((appExchangeReads as readonly string[]).includes(method)){
        return member(context,method==='exchange.prepareEmail',(d,a,w)=>appExchangeRead(d,a,w,app,method,object(arg??{})))
      }
      const kind=appExchangeWrites[method]
      if(!kind)return fail(400,'capability_unavailable','Unknown exchange operation')
      if(!input.activated)return forbidden('Use an app control to request this change')
      const body=object(arg)
      if(body.records)return invalid('Review record changes separately')
      const op=kind==='create_exchange_group'?{kind,config:{...body,appId:app}}:{...body,kind}
      return {exchangePreview:await preparePreview('workspace',context,op)}
    }
    switch (method) {
      case 'email.send':return sendEmail(context,object(arg),input.activated===true)
      case 'connectors.list':return listConnections(context)
      case 'connectors.call':return callConnector(context,{connectionId:arg,operation:options,parameters:args[2],requestKey:args[3]?.requestKey??randomUUID(),records:args[3]?.records},input.activated===true)
      case 'documents.list':
      case 'documents.search':
      case 'documents.quote':
      case 'documents.text':
        return documents(context,{...object(arg??{}),action:method.slice(10)})
      case 'documents.begin':
      case 'documents.abort':
      case 'documents.finish':
        return upload(context,{...object(arg),action:method.slice(10)})
      case 'query':
        return queryRecords(...base,{...object(options),table:table(arg)})
      case 'queryMany': {
        if (!Array.isArray(arg) || arg.length > 12) invalid('Expected up to 12 queries')
        const batch = arg.map((item: any) => {
          const {role,...q} = object(item)
          return {query:{...q,table:table(role)}}
        })
        return (await queryMany(...base,batch)).results
      }
      case 'aggregate':
        return aggregateRecords(...base,{...object(options),table:table(arg)})
      case 'undo.list': return listUndo(...base)
      case 'undo.run': return undo(...base,uuid(arg,'undoId'))
      case 'save': {
        if (!Array.isArray(arg) || arg.length > 50) invalid('Expected up to 50 changes')
        const changes = arg.map((change: any) => {
          known(object(change),['role','kind','values','id','expectedVersion'])
          oneOf(change.kind,'kind',['create_record','update_record','archive_record','restore_record'])
          if (change.values !== undefined) object(change.values)
          return {...change,table:table(change.role)} as Change
        })
        const requestKey = options?.requestKey
        if (requestKey !== undefined && (typeof requestKey !== 'string' || !requestKey.length || requestKey.length>128)) invalid('Invalid request key')
        return {status:'saved',undoId:session.requestId,...await save(...base,changes,{requestKey})}
      }
      case 'revision':
        return runInWorkspace(...base,{},({access,catalog})=>({
          args:{},statements:[`select coalesce(sum(rev),0)::text as r from _rev
            where table_id in (select table_id from platform.app_bindings where workspace_id=${W} and app_id=${A})`],
          read:([revision])=>[access.accessVersion,catalog.schemaVersion,revision].join(':')
        }))
      case 'me':
      case 'schema':
      case 'state.get':
      case 'state.set':
        return runInWorkspace(...base,{write:method === 'state.set'},({access,catalog}) => {
          const appRole = access.apps.get(app)?.role
          if (!appRole) return forbidden()
          if (method === 'state.set') {
            if (arg === undefined || Buffer.byteLength(JSON.stringify(arg))>4096) invalid('App state exceeds 4 KiB')
            return {args:{value:arg},statements:[`with saved as (
              insert into platform.app_state(workspace_id,app_id,user_id,value)
              select ${W},${A},${U},platform.args()->'value' where octet_length((platform.args()->'value')::text)<=4096
              on conflict(app_id,user_id) do update set value=excluded.value returning 1)
              select to_json(count(*)) as r from saved`],read:([n]):unknown => n ? true : invalid('App state exceeds 4 KiB')}
          }
          if (method === 'state.get') return {args:{},statements:[`select value as r from platform.app_state where workspace_id=${W} and app_id=${A} and user_id=${U}`],read:([v])=>v ?? null}
          return {args:{},statements:[`select to_json(current_version_id=(platform.args()->>'nativeVersion')::uuid) as r from platform.apps where workspace_id=${W} and id=${A}`],
            read:([live]) => {
              const writable = !!live && !access.archived && appRole !== 'viewer'
              if (method === 'me') return {userId:c.caller.userId,name:[c.caller.firstName,c.caller.lastName].join(' ').trim(),appRole,writable,principal:session.principal}
              return {roles:[...catalog.apps.get(app)!.bindings.values()].map(b => {
                if (!access.tables.has(b.tableId) || catalog.tables.get(b.tableId)?.archived) return {role:b.role,connected:false,fields:[]}
                const view = resolveTable(catalog,access,table(b.role))
                return {role:b.role,connected:true,table:view.table.label,fields:view.fields.map(f=>({
                  field:f.key,label:f.column.label,kind:f.column.kind,mode:writable && f.writable ? 'write':'read',
                }))}
              })}
            }}
        })
      default: return fail(400,'capability_unavailable','This capability is unavailable')
    }
  }},
})
