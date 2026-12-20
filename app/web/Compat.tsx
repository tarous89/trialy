import { useEffect, useRef, useState } from 'react'
import { KIT_SOURCE,kitCss } from '../../src/shared/app-kit.js'

type Json=Record<string,any>
export type SDK=(method:string,...args:any[])=>Promise<any>

// The trusted parent translates the v2 record protocol. Only role names reach the
// record compiler. An update without a type must refer to a row this app read.
export function bridge(pkg:Json,sdk:SDK){
  const mapping=JSON.parse(pkg.configuration.tableMap)
  const types=new Map<string,string>()
  for(const role of pkg.roles)for(const f of role.fields)types.set(role.role+'.'+f.field,f.kind)
  const roles=new Map(Object.entries(mapping).map(([role,m]:[string,any])=>[m.typeId,role]))
  const rows=new Map<string,string>()
  const roleFor=(id:string)=>{
    const role=roles.get(id)
    if(!role) throw Error('This table is not connected.')
    return role
  }
  async function pages(reads:Json[]){
    if(reads.length>100) throw Error('Too many reads')
    const results:Json[]=[]
    for(let i=0;i<reads.length;i+=12){
      const batch=reads.slice(i,i+12).map(r=>({
        role:roleFor(r.typeId),limit:r.limit??25,offset:r.offset??0,count:true,search:r.q,
        sort:r.sort?[r.sort]:undefined,ids:r.ids,
        filter:Object.entries(r.filters??{}).map(([field,value])=>{
          const kind=types.get(roleFor(r.typeId)+'.'+field)
          return {field,op:'equals',value:kind==='boolean'?value==='true'||value===true:kind==='number'||kind==='money'?Number(value):value}
        }),
      }))
      const answer=await sdk('queryMany',batch)
      answer.forEach((p:Json,j:number)=>{
        for(const row of p.rows) rows.set(row.id,batch[j].role)
        results.push({...p,limit:batch[j].limit,offset:batch[j].offset})
      })
    }
    return results
  }
  async function read(name:string,input:Json){
    if(name.startsWith('exchange.'))return sdk(name,input??{})
    if(['documents.list','documents.text','documents.quote','documents.search','connectors.list'].includes(name))return sdk(name,input??{})
    switch(name){
      case 'records.readMany':return {results:await pages(input.reads)}
      case 'records.read':return (await pages([input]))[0]
      case 'records.get':return (await pages([{...input,ids:[input.recordId]}]))[0].rows[0]??null
      case 'records.summarize':{
        const {groups}=await sdk('aggregate',roleFor(input.typeId),{groupBy:input.groupBy,metrics:[{op:'count'}]})
        return {total:groups.reduce((n:number,g:Json)=>n+g.values[0],0),groups:groups.map((g:Json)=>({key:g.key,count:g.values[0]}))}
      }
      case 'roles.list':return {roles:Object.entries(mapping).map(([role,m]:[string,any])=>({role,...m}))}
      case 'integrations.list':return {integrations:Object.entries(mapping).filter(([,m]:[string,any])=>!m.writableFields.length).map(([role,m]:[string,any])=>({role,...m,connected:true}))}
      default:return {error:'capability_unavailable',unavailable:true,rows:[],documents:[],results:[]}
    }
  }
  return {
    async fill(requests:Json[]){
      const results=[]
      for(const {name,input} of requests){
        try{ results.push({name,input,result:await read(name,input)}) }
        catch(e:any){
          if(e.status!==403&&e.status!==404) throw e
          results.push({name,input,error:'This table is unavailable.'})
        }
      }
      if(new TextEncoder().encode(JSON.stringify(results)).length>4194304) throw Error('Read limit exceeded')
      return results
    },
    async save(changes:Json[]){
      if(changes.length===1&&changes[0].kind==='undo')return sdk('undo.run',changes[0].undoId)
      const batch=changes.map(c=>{
        const role=c.typeId?roleFor(c.typeId):rows.get(c.recordId)
        if(!role) throw Error('Refresh the record before editing it.')
        return {kind:c.kind,role,id:c.recordId,expectedVersion:c.expectedVersion,values:c.data}
      })
      return sdk('save',batch,{requestKey:crypto.randomUUID()})
    },
  }
}

export function Compat({app,sdk,host,shared,frameDocument}:{frameDocument?:string;app:Json;sdk:SDK;shared?:boolean;host:(method:string,args:any[],active:boolean)=>Promise<any>}){
  const ref=useRef<HTMLIFrameElement>(null)
  const [message,setMessage]=useState('')
  const [ready,setReady]=useState(false)
  const [error,setError]=useState('')
  useEffect(()=>{
    const frame=ref.current!
    const channel=crypto.randomUUID(), pkg=JSON.parse(app.content)
    const data=bridge({...pkg,roles:app.manifest.roles},sdk)
    let active=true,started=false
    const post=(kind:string,payload:Json={})=>{if(active) frame.contentWindow?.postMessage({kind,channel,...payload},'*')}
    let revision:string|undefined
    const history=async()=>({undoActions:shared?[]:(await sdk('undo.list')).actions})
    const update=async()=>{
      if(!started||document.hidden||!active)return
      const next=await sdk('revision')
      if(revision!==undefined&&next!==revision)post('trialy.refresh',await history())
      revision=next
    }
    const timer=setInterval(()=>update().catch(e=>{if(active)setError(e.message)}),30000)
    const receive=async(e:MessageEvent)=>{
      if(!active||e.source!==frame.contentWindow||!e.data)return
      const m=e.data
      try{
        if(m.kind==='trialy.ready'&&!started){
          started=true
          const [me,undo]=await Promise.all([sdk('me'),history(),update()])
          const source=KIT_SOURCE+'\nconst templateConfiguration='+JSON.stringify(pkg.configuration)+';\nconst templateBindings='+JSON.stringify(pkg.bindings)+';\n'+pkg.source
          post('trialy.render',{html:'',css:'',state:{},browser:{mode:'platform',version:'v2',digest:app.digest,source,
            styles:{base:kitCss()},input:{...me,...undo,platformRuntime:true,saved:true,user:me,today:new Date().toISOString().slice(0,10)}}})
          return
        }
        if(m.kind==='trialy.engine'&&m.status==='unavailable') throw Error('This app needs WebAssembly. '+m.reason)
        if(m.channel!==channel)return
        if(m.kind==='trialy.document'&&m.action==='upload'){
          const doc=await host('documents.upload',[],true)
          if(doc)post('trialy.uploaded',{context:m.context,versionId:doc.versionId})
        }else if(m.kind==='trialy.reads'){
          setReady(false)
          post('trialy.reads-result',{id:m.id,results:await data.fill(m.reads)})
        }else if(m.kind==='trialy.event'&&m.optimistic){
          setReady(false)
          try{
            const service=m.changes.find((item:Json)=>item.kind==='service')
            if(service){
              if(m.changes.length!==1||!['click','submit'].includes(m.event?.kind))throw Error('Use a separate action for this request')
              const i=service.input
              if(service.name==='email.send')await host(service.name,[{...i,requestKey:i.requestKey??crypto.randomUUID()}],true)
              else if(service.name==='connectors.call')await host(service.name,[i.connectionId,i.operation,i.parameters,i],true)
              else if(service.name.startsWith('exchange.'))await host(service.name,[i],true)
              else throw Error('Unsupported request')
            }else await data.save(m.changes)
          }
          catch(e:any){post('trialy.server-idle',{failed:true});setMessage(e.message);setReady(true);return}
          post('trialy.server-idle',await history().catch(()=>({undoActions:[]})))
          setMessage('Saved')
        }else if(m.kind==='trialy.local'&&m.notice)setMessage(m.notice.message??m.notice.text??'')
        else if(m.kind==='trialy.settled')setReady(true)
        else if(m.kind==='trialy.unavailable'||m.kind==='trialy.event')throw Error('This screen could not run in the browser.')
      }catch(e:any){if(active)setError(e.message)}
    }
    window.addEventListener('message',receive)
    if(frameDocument)frame.srcdoc=frameDocument
    else frame.src='/api/platform/file/frame?runtime=compat'
    return ()=>{active=false;clearInterval(timer);window.removeEventListener('message',receive)}
  },[app,sdk,host,frameDocument])
  return error?<section role="alert">{error}</section>:<>
    {message&&<div role="status">{message}</div>}
    <iframe ref={ref} title={app.name} sandbox="allow-scripts" aria-busy={!ready} referrerPolicy="no-referrer"/>
  </>
}
