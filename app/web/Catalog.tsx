import { useState,useEffect } from 'react'
import './catalog.css'
type Json=Record<string,any>
type Props={workspaceId:string;call:(name:string,args:Json)=>Promise<any>}

export function Catalog({workspaceId,call}:Props){
  const [data,setData]=useState<Json>(),[choice,choose]=useState<Json>(),[review,setReview]=useState<Json>()
  const [links,setLinks]=useState<Json>({}),[error,setError]=useState(''),[busy,setBusy]=useState(false)
  const [team,setTeam]=useState('none'),[search,setSearch]=useState('')
  const [table,setTable]=useState(''),[name,setName]=useState(''),[tool,setTool]=useState('tracker')
  useEffect(()=>{
    let live=true
    call('list_app_templates',{workspaceId}).then(r=>{if(live)setData(r)}).catch(e=>{if(live)setError(e.message)})
    return ()=>{live=false}
  },[call,workspaceId])
  async function submit(){
    if(!choice||busy)return
    setBusy(true);setError('')
    try{
      if(!review){
        const operation={kind:'install_app',templateId:choice.id,teamRole:team,...(choice.id==='standard'?{tool,tableId:table,name}:{connections:links})}
        setReview(await call('prepare_workspace_change',{workspaceId,operation}))
      }else{
        const result=await call('confirm_workspace_change',{workspaceId,previewId:review.id,digest:review.digest,confirmed:true})
        location.assign('/apps/'+result.appId+'?workspaceId='+workspaceId)
      }
    }catch(e:any){setError(e.message);setReview(undefined)}finally{setBusy(false)}
  }
  return <section className="catalog-page">
    <h1>{review?'Review installation':choice?.name??'App templates'}</h1>
    {error&&<p role="alert">{error}</p>}
    {!data&&!error&&<p role="status">Loading templates…</p>}
    {data&&!choice&&<>
      <div className="catalog-toolbar"><input type="search" aria-label="Find a template" placeholder="Find a template" value={search} onChange={e=>setSearch(e.target.value)}/>
      <button disabled={!data.canInstall||!data.tables.length} onClick={()=>choose({id:'standard',name:'Build from a table'})}>Build from a table</button></div>
      {!data.canInstall&&<p>Ask an organization owner to install an app.</p>}
      <div className="catalog-grid">{data.templates.filter((t:Json)=>t.name.toLowerCase().includes(search.trim().toLowerCase())).map((t:Json)=>
        <article key={t.id}><img loading="lazy" alt="" src={'/platform-assets/catalog/'+t.id+'.jpg'}/><h2>{t.name}</h2><p>{t.description}</p>
        <button disabled={!data.canInstall} onClick={()=>{choose(t);setLinks(Object.fromEntries(t.roles.filter((r:Json)=>r.choices[0]?.suggested).map((r:Json)=>[r.role,r.choices[0].id])));setError('')}}>Set up {t.name}</button></article>)}</div>
    </>}
    {choice&&data&&<div className="catalog-setup">
      {review?<><h2>{review.name}</h2><p>Team access · {review.teamRole}</p>
        {review.links.map((l:Json)=><p key={l.role}>{l.label} · {l.mode}</p>)}</>:<>
        {choice.id==='standard'?<>
          <label>App name<input value={name} onChange={e=>setName(e.target.value)}/></label>
          <label>Table<select value={table} onChange={e=>setTable(e.target.value)}><option value="">Choose a table</option>
            {data.tables.map((t:Json)=><option key={t.id} value={t.id}>{t.label}</option>)}</select></label>
          <label>View<select value={tool} onChange={e=>setTool(e.target.value)}><option value="tracker">Tracker</option><option value="form">Form</option><option value="visualization">Chart</option></select></label>
        </>:<><p>Choose the tables this app can use. Existing tables keep their access rules.</p>
          {choice.roles.map((r:Json)=><label key={r.role}>{r.label}{r.readOnly?' (read only)':''}
            <select value={links[r.role]??''} onChange={e=>setLinks({...links,[r.role]:e.target.value})}>
              <option value="">{r.optional?'Leave disconnected':'Create a new table'}</option>
              {r.choices.map((t:Json)=><option key={t.id} value={t.id}>{t.label} · {t.id.slice(0,6)}</option>)}
            </select></label>)}</>}
        <label>Team access<select value={team} onChange={e=>setTeam(e.target.value)}><option value="none">No access</option><option value="viewer">Can view</option><option value="editor">Can edit</option></select></label>
      </>}
      <button disabled={busy} onClick={()=>{setError('');if(review)setReview(undefined);else choose(undefined)}}>Back</button>
      <button disabled={busy} onClick={submit}>{review?'Install app':'Review installation'}</button>
    </div>}
  </section>
}
