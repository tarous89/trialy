import {useEffect,useState} from 'react'
import type {SDK} from './Compat.js'
type Json=Record<string,any>

export function Standard({content,sdk}:{content:string;sdk:SDK}){
  const {kind,fields}=JSON.parse(content)
  const [rows,setRows]=useState<Json[]>([]),[writable,setWritable]=useState(false),[editing,edit]=useState<Json>()
  const [error,setError]=useState(''),[busy,setBusy]=useState(false),[offset,setOffset]=useState(0),[total,setTotal]=useState(0)
  const [groups,setGroups]=useState<Json[]>([])
  const category=fields.find((f:Json)=>f.kind==='select')??fields[0]
  async function load(){
    const me=await sdk('me')
    setWritable(me.writable)
    if(kind==='visualization'){
      setGroups((await sdk('aggregate','records',{metrics:[{op:'count'}],groupBy:category.key})).groups)
    }else{
      const data=await sdk('query','records',{count:true,offset,limit:25})
      setRows(data.rows);setTotal(data.total)
      if(kind==='form'&&me.writable)edit({data:{}})
    }
  }
  useEffect(()=>{load().catch(e=>setError(e.message))},[sdk,offset])
  async function save(){
    if(!editing||busy)return
    setBusy(true);setError('')
    try{
      const values=Object.fromEntries(fields.map((f:Json)=>[f.key,editing.data[f.key]??null]))
      await sdk('save',[{kind:editing.id?'update_record':'create_record',id:editing.id,expectedVersion:editing.version,role:'records',values}],{requestKey:crypto.randomUUID()})
      edit(undefined);await load()
    }catch(e:any){setError(e.message)}finally{setBusy(false)}
  }
  return <section className="standard-view">
    {error&&<p role="alert">{error}</p>}
    {kind==='visualization'?<><h2>Records by {category.label}</h2>{groups.map((g,i)=><p key={i}>{String(g.key??'Empty')} <meter min={0} max={Math.max(1,...groups.map(g=>g.values[0]))} value={g.values[0]}/> {g.values[0]}</p>)}</>
      :editing?<form onSubmit={e=>{e.preventDefault();void save()}}>{fields.map((f:Json)=>{
        const value=editing.data[f.key]??''
        const change=(x:unknown)=>edit({...editing,data:{...editing.data,[f.key]:x}})
        return <label key={f.key}>{f.label}{f.kind==='boolean'?<input type="checkbox" checked={!!value} onChange={e=>change(e.target.checked)}/>:
          f.choices?<select required={f.required} value={value} onChange={e=>change(e.target.value)}><option value=""/>{f.choices.map((x:string)=><option key={x}>{x}</option>)}</select>:
          <input required={f.required} type={f.kind==='date'?'date':['number','money'].includes(f.kind)?'number':'text'} step="any" value={value} onChange={e=>change(e.target.value)}/>}</label>
      })}<button type="button" onClick={()=>edit(undefined)}>Cancel</button><button disabled={busy}>Save record</button></form>:<>
        {writable&&<button onClick={()=>edit({data:{}})}>Add record</button>}
        <table><thead><tr>{fields.map((f:Json)=><th key={f.key}>{f.label}</th>)}{writable&&<th/>}</tr></thead>
        <tbody>{rows.map(row=><tr key={row.id}>{fields.map((f:Json)=><td key={f.key}>{String(row.data[f.key]??'')}</td>)}
          {writable&&<td><button onClick={()=>edit(row)}>Edit</button></td>}</tr>)}</tbody></table>
        <button disabled={!offset} onClick={()=>setOffset(offset-25)}>Previous</button>
        <button disabled={offset+25>=total} onClick={()=>setOffset(offset+25)}>Next</button>
      </>}
  </section>
}
