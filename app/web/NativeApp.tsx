import { Documents } from './Documents.js'
import { Standard } from './Standard.js'
import { Compat } from './Compat.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import './native.css'

type Call = (name: string, input: Record<string, unknown>) => Promise<any>
type App = {
  manifest: {runtime:string;exchange?:boolean;documents?:string;email?:boolean;connectors?:{connectionId:string;operation:string}[]}; name: string; versionId: string; content: string; draft: boolean; initial: boolean
  author: string; digest: string; appRole: 'owner'|'editor'|'viewer'
  connections: { role: string; table: string; fields: { field: string; mode: string }[] }[]
}
type Props = { shared?:boolean; csrf:string; call: Call; workspaceId: string; appId: string; draft?: string }

function Frame({ app, call, workspaceId, appId,host }: Props & { app: App;host:(method:string,args:any[],active:boolean)=>Promise<any> }) {
  const ref = useRef<HTMLIFrameElement>(null)
  const [problem, setProblem] = useState('')
  const [attempt, setAttempt] = useState(0)
  const [notice,setNotice] = useState('')
  const [record,setRecord] = useState<Record<string,unknown>>()
  useEffect(() => {
    const frame = ref.current
    if (!frame) return
    const marker = ['native', workspaceId, appId, app.versionId].join(':')
    if (!attempt && sessionStorage.getItem(marker)) {
      setProblem('This app was interrupted last time.')
      return
    }
    let stopped = false, started = false, ping = 0, answered = 0, pending = 0
    const send = (message: object) => { if (!stopped) frame.contentWindow?.postMessage(message, '*') }
    const clear = () => sessionStorage.removeItem(marker)
    const stop = (reason: string) => {
      stopped = true
      clear()
      setProblem(reason)
      window.clearInterval(timer)
    }
    const sdk = (method:string,...args:unknown[])=>call('native_call',{workspaceId,appId,versionId:app.versionId,method,args})
    let revision:string|undefined
    const refresh = async () => {
      if(stopped||!started||document.hidden)return
      try {
        const next=await sdk('revision')
        if(revision!==undefined&&next!==revision)send({type:'data'})
        revision=next
      }catch(e:any){if(!stopped)stop(e.message)}
    }
    const receive = async (e: MessageEvent) => {
      if (stopped || e.source !== frame.contentWindow || !e.data) return
      if (e.data.type === 'shell-ready' && !started) {
        started = true
        send({ type: 'load', document: app.content })
        void refresh()
        return
      }
      if (!started) return
      if (e.data.type === 'limit') return stop('The app exceeded its message limit.')
      if (e.data.type !== 'app') return
      const m = e.data.message
      if (m?.type === 'pong' && m.id === ping) { answered = ping; return }
      if (m?.type !== 'call' || !Number.isSafeInteger(m.id) || typeof m.method !== 'string' || !Array.isArray(m.args)) return
      const reply = { type: 'result', id: m.id }
      if (pending >= 8) return send({ ...reply, error: { code: 'busy', message: 'Too many requests.' } })
      pending++
      try {
        const [first,second]=m.args
        if(m.method==='notice'&&typeof second==='string'){
          setNotice(second.slice(0,500))
          return send({...reply,value:true})
        }
        if(m.method==='navigate'&&typeof first==='string'&&['home','database','templates','logs'].includes(first)){
          location.assign('/?workspaceId='+encodeURIComponent(workspaceId)+'&tab='+first)
          return
        }
        if(m.method==='openRecord'){
          const page=await sdk('query',first,{ids:[second],limit:1})
          if(!page.rows.length)throw Error('Record unavailable')
          if(!stopped)setRecord(page.rows[0].data)
          return send({...reply,value:true})
        }
        if(['documents.begin','documents.finish','documents.abort'].includes(m.method))throw Error('Use documents.upload')
        const value=await host(m.method,m.args,e.data.activated===true)
        send({ ...reply, value })
        if(m.method==='save'||m.method==='undo.run')void refresh()
      } catch (error: any) {
        send({ ...reply, error: { code: error.code, message: error.message } })
      } finally { pending-- }
    }
    const timer = window.setInterval(() => {
      if (document.hidden) { answered = ping; return }
      if (ping - answered >= 3) return stop('The app stopped responding.')
      send({ type: 'ping', id: ++ping })
    }, 2000)
    const revisionTimer=window.setInterval(refresh,30000)
    sessionStorage.setItem(marker, '1')
    window.addEventListener('message', receive)
    window.addEventListener('pagehide', clear)
    frame.src = '/api/platform/file/frame'
    return () => {
      stopped = true
      window.clearInterval(timer)
      window.clearInterval(revisionTimer)
      window.removeEventListener('message', receive)
      window.removeEventListener('pagehide', clear)
      clear()
    }
  }, [app, attempt, call, workspaceId, appId,host])
  return problem ? <section role="alert">{problem} <button onClick={() => { setProblem(''); setAttempt(n => n + 1) }}>Reload app</button></section>
    : <>
      {notice&&<section role="status">{app.name} · {notice} <button onClick={()=>setNotice('')}>Dismiss</button></section>}
      {record&&<section aria-label="Record details"><dl>{Object.entries(record).map(([field,value])=>
        <div key={field}><dt>{field}</dt><dd>{String(value??'')}</dd></div>)}</dl>
        <button onClick={()=>setRecord(undefined)}>Close record</button></section>}
      <iframe key={attempt} ref={ref} title={app.name} sandbox="allow-scripts" referrerPolicy="no-referrer" />
    </>
}

export function NativeApp(props: Props) {
  const { call, workspaceId, appId, draft } = props
  const [app, setApp] = useState<App>()
  const [error, setError] = useState('')
  const [review, setReview] = useState<{ id: string; digest: string }>()
  const [busy, setBusy] = useState(false)
  const [teamRole, setTeamRole] = useState('none')
  useEffect(() => {
    let active = true
    call('open_native_app', { workspaceId, appId, draft }).then(value => {
      if (active) setApp(value)
    }).catch(e => { if (active) setError(e.message) })
    return () => { active = false }
  }, [call, workspaceId, appId, draft])
  const sdk = useCallback((method:string,...args:any[])=>call('native_call',{workspaceId,appId,versionId:app?.versionId,method,args}),[call,workspaceId,appId,app])
  const [upload,setUpload]=useState<{resolve:(doc?:any)=>void}>()
  const pendingUpload=useRef(false)
  const [outgoing,setOutgoing]=useState<{id:string;description:string;cancel:boolean}[]>([])
  const [exchange,setExchange]=useState<{preview:any;resolve:(v:any)=>void;reject:(e:Error)=>void}>()
  const reviewing=useRef(false)
  const [serviceNotice,setServiceNotice]=useState('')
  const host=useCallback(async(method:string,args:any[],activated:boolean)=>{
    if(method==='documents.upload'){
      if(!app||app.draft||app.appRole==='viewer'||app.manifest.documents!=='write'||pendingUpload.current)throw Error('Upload unavailable')
      pendingUpload.current=true
      return new Promise(resolve=>setUpload({resolve}))
    }
    const value=await call('native_call',{workspaceId,appId,versionId:app?.versionId,method,args,activated})
    if(method.startsWith('exchange.')&&value?.exchangePreview){
      if(reviewing.current)throw Error('Finish the open review first')
      reviewing.current=true
      return new Promise((resolve,reject)=>setExchange({preview:value.exchangePreview,resolve,reject}))
    }
    if(method==='email.send'&&!value.replayed){
      const {id,to,subject}=value
      setOutgoing(old=>[...old,{id,description:to.join(', ')+' · '+subject,cancel:true}])
      setTimeout(()=>setOutgoing(old=>old.filter(x=>x.id!==id)),10000)
    }
    if(method==='connectors.call'&&value.notice)setServiceNotice(value.notice+' · '+value.status)
    return value
  },[app,appId,call,workspaceId])
  async function cancel(id:string){
    try{
      await call('cancel_email',{workspaceId,id})
      setOutgoing(old=>old.filter(x=>x.id!==id));setServiceNotice('Email cancelled')
    }catch(e:any){setServiceNotice(e.message)}
  }
  async function publish() {
    if (!app || busy) return
    setBusy(true)
    setError('')
    try {
      if (!review) {
        const operation = { kind: 'publish_app', appId, versionId: app.versionId, ...(app.initial && { teamRole }) }
        setReview(await call('prepare_workspace_change', { workspaceId, operation }))
      } else {
        await call('confirm_workspace_change', { workspaceId, confirmed: true, previewId: review.id, digest: review.digest })
        location.replace('/apps/' + appId + '?workspaceId=' + encodeURIComponent(workspaceId))
      }
    } catch (e: any) { setError(e.message); setReview(undefined) }
    finally { setBusy(false) }
  }
  return <main className="native-page">
    <header>{props.shared?<a href="/shared">Shared with me</a>:<a href={'/?workspaceId=' + encodeURIComponent(workspaceId)}>Home</a>}
      <strong>{app?.name ?? 'App'}</strong>
      {app&&['read','write'].includes(app.manifest.documents??'')&&<button disabled={!!upload} onClick={()=>{pendingUpload.current=true;setUpload({resolve:()=>{}})}}>Documents</button>}
      {app?.draft && <><span>Read-only draft</span>
        {!review && <button disabled={busy} onClick={publish}>Review publication</button>}</>}
    </header>
    {exchange&&<section className="native-review" role="dialog" aria-label="Review exchange">
      <h2>Review exchange</h2><p>{exchange.preview.effect}</p>
      <pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'50vh',overflow:'auto'}}>{JSON.stringify(exchange.preview.review,null,2)}</pre>
      <button disabled={busy} onClick={()=>{exchange.reject(Error('Cancelled'));reviewing.current=false;setExchange(undefined)}}>Cancel</button>
      <button disabled={busy} onClick={async()=>{setBusy(true);try{
        exchange.resolve(await call('confirm_workspace_change',{workspaceId,confirmed:true,previewId:exchange.preview.id,digest:exchange.preview.digest}))
      }catch(e:any){exchange.reject(e)}finally{setBusy(false);reviewing.current=false;setExchange(undefined)}}}>Confirm</button></section>}
    {serviceNotice&&<section role="status">{serviceNotice}</section>}
    {outgoing.map(item=><section key={item.id} role="status">Sending email to {item.description} <button onClick={()=>cancel(item.id)}>Cancel</button></section>)}
    {app&&upload&&<Documents workspaceId={workspaceId} appId={appId} versionId={app.versionId} sdk={sdk} csrf={props.csrf}
      writable={!app.draft&&app.appRole!=='viewer'&&app.manifest.documents==='write'} close={doc=>{pendingUpload.current=false;upload.resolve(doc??null);setUpload(undefined)}}/>}
    {error && <section role="alert">{error}</section>}
    {!app && !error && <section role="status">Opening app…</section>}
    {app?.draft && app.initial && !review && <section>
      <label>Team access after publication <select value={teamRole} disabled={busy} onChange={e => setTeamRole(e.target.value)}>
        <option value="none">No access</option><option value="viewer">Can view</option><option value="editor">Can edit</option>
      </select></label>
    </section>}
    {app && (review ? <section className="native-review">
      <h1>Publish {app.name}?</h1>
      <p>Created by {app.author}. This app runs custom code. Only publish code you trust. Browser isolation has known limits.</p>
      <p>{app.initial ? 'Team access: ' + teamRole : 'This replaces the live version and keeps existing access.'}</p>
      <h2>Connected data</h2>
      <p>Documents · {app.manifest.documents??'none'} · Exchange · {app.manifest.exchange?'enabled':'off'} · Email · {app.manifest.email?'enabled':'off'}</p>
      {app.manifest.connectors?.map(v=><p key={v.connectionId+v.operation}>{v.connectionId} · {v.operation}</p>)}
      {!app.connections.length && <p>No connected tables.</p>}
      {app.connections.map(b => <p key={b.role}><strong>{b.table} ({b.role})</strong><br/>{b.fields.map(f => f.field + ' (' + f.mode + ')').join(', ')}</p>)}
      <details><summary>Version details</summary>{app.versionId}<br/>{app.digest}</details>
      <button disabled={busy} onClick={() => setReview(undefined)}>Back to draft</button>
      <button disabled={busy} onClick={publish}>Publish app</button>
    </section> : app.manifest.runtime==='standard' ? <Standard content={app.content} sdk={sdk}/> : app.manifest.runtime==='compat-v2' ? <Compat app={app} sdk={sdk} host={host} shared={props.shared}/> : <Frame {...props} app={app} host={host} />)}
  </main>
}
