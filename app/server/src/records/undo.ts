import type {Database} from '../db/database.js'
import type {Session} from '../access/snapshot.js'
import {fail,notFound} from '../db/errors.js'
import {resolveTable} from '../access/rights.js'
import {runInWorkspace} from './context.js'
import {save,type Change} from './save.js'

const mine = `app_id=(platform.args()->>'app')::uuid and user_id=platform.args()->>'user'
  and principal=platform.args()->>'principal' and request_id is not null
  and at>=now()-interval '60 minutes' and action like 'row.%'`

export function listUndo(db:Database,session:Session,w:string){
  return runInWorkspace(db,session,w,{},()=>({
    args:{},statements:[`select coalesce(json_agg(s),'[]'::json) as r from (
      select request_id as "undoId",max(at) as at,count(*) as count from _audit where ${mine}
      group by request_id order by max(seq) desc limit 20) s`],read:([actions])=>({actions})
  }))
}

type Entry={action:string;row_id:string;table_id:string;changes:Record<string,[unknown,unknown]>;detail:{v:number}}
export async function undo(db:Database,session:Session,w:string,id:string){
  const changes=await runInWorkspace(db,session,w,{},({access,catalog})=>({
    args:{undoId:id},
    statements:[`select json_agg(q) as r from (select action,table_id,row_id,changes,detail from _audit
      where ${mine} and request_id=(platform.args()->>'undoId')::uuid order by seq desc limit 51) q`],
    read:([result])=>{
      if(!result)return notFound('Save unavailable')
      return (result as Entry[]).map((r):Change=>{
        const app=session.appId!
        const bindings=[...catalog.apps.get(app)!.bindings.values()].filter(b=>b.tableId===r.table_id)
        const binding=bindings.find(b=>[...b.fields.values()].some(f=>f.mode==='write'))
        if(!binding)return notFound()
        const table={app,role:binding.role},view=resolveTable(catalog,access,table)
        const base={table,id:r.row_id,expectedVersion:r.detail.v}
        if(r.action==='row.insert'||r.action==='row.restore')return {...base,kind:'archive_record'}
        if(r.action==='row.archive')return {...base,kind:'restore_record'}
        if(r.action!=='row.update'||!r.changes)return fail(409,'undo_unavailable','This save cannot be undone.')
        const values:Record<string,unknown>={}
        for(const [physical,[old]] of Object.entries(r.changes)){
          const f=view.fields.find(f=>f.writable&&f.column.physical===physical)
          if(!f||typeof old==='object'&&old!==null&&!Array.isArray(old))return fail(409,'undo_unavailable','A previous value cannot be restored.')
          values[f.key]=old
        }
        return {...base,kind:'update_record',values}
      })
    }
  }))
  return save(db,session,w,changes,{strictVersion:true})
}
