import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {host,closeHost,newWorkspace} from './host.js'
import {call,caller,platformFor} from './router-host.js'
after(closeHost)

test('all 16 approved v2 packages install, bind, read and save through the app router',async()=>{
  const {db}=await host(), platform=platformFor(db)
  const setup=async()=>{
    const {workspaceId:workspace,owner}=await newWorkspace(db)
    const who=caller({userId:owner,email:'owner@example.invalid',firstName:'Test',lastName:'Owner'})
    return async(op:string,input:Record<string,unknown>,status=200)=>{
      const r=await call(platform,who,op,input,{workspace})
      assert.equal(r.status,status,op+' '+JSON.stringify(r.body).slice(0,350))
      return r.body as any
    }
  }
  let invoke=await setup()
  const {templates}=await invoke('list_app_templates',{})
  assert.equal(templates.length,16)
  assert.equal(templates.filter((t:any)=>t.id.endsWith('-radar')).length,8)
  for(const [index,t] of templates.entries()){
    if(index && index%5===0) invoke=await setup()
    const install=async(status=200)=>{
      const p=await invoke('prepare_workspace_change',{operation:{kind:'install_app',templateId:t.id}})
      const confirm={previewId:p.id,digest:p.digest,confirmed:true}
      const saved=await invoke('confirm_workspace_change',confirm,status)
      if(status===200) assert.deepEqual(await invoke('confirm_workspace_change',confirm),saved)
      return saved
    }
    const {appId,versionId}=await install()
    const app=await invoke('open_native_app',{appId})
    assert.equal(app.manifest.runtime,'compat-v2')
    const {source}=JSON.parse(app.content)
    assert.match(source,/^'use trialagents v2'/)
    assert.doesNotMatch(source,/automations?|tools\.call\(['"](?:functions|actions)\./i)
    const sdk=(method:string,...args:any[])=>invoke('native_call',{appId,versionId,method,args})
    const schema=await sdk('schema')
    const role=schema.roles.find((r:any)=>r.role.endsWith('.settings'))??schema.roles[0]
    const {definition}= (await db.run('select definition from platform.templates where id=$1',[t.id]))[0] as any
    const fields=definition.roles.find((r:any)=>r.role===role.role).fields
    const values=Object.fromEntries(fields.map((f:any)=>[f.key,f.choices?.[0]??({boolean:false,number:1,money:1,date:'2026-01-01'} as any)[f.kind]??'Example']))
    assert.equal((await sdk('query',role.role,{})).rows.length,0)
    await sdk('save',[{kind:'create_record',role:role.role,values}])
    const [row]=(await sdk('query',role.role,{})).rows
    assert.ok(row?.id,t.id)
    await sdk('save',[{kind:'update_record',role:role.role,id:row.id,expectedVersion:row.version,values}])
    assert.equal((await sdk('query',role.role,{})).rows[0].version,2)
    if(index===4) assert.equal((await install(402)).error,'plan_limit')
    console.log('Verified',t.name)
  }
})
