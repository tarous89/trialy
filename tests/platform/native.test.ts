import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { host, closeHost } from './host.js'
import { homeScenario } from './ops-home-scenario.js'
import { call } from './router-host.js'

after(closeHost)
test('native drafts, approved versions, table and workspace permissions', async () => {
  const {db} = await host()
  const {platform,owner,member,outsider,tables,at,w2} = await homeScenario(db)
  const invoke = async (op:string,input:object,who=owner,status=200) => {
    const response = await call(platform,who,op,{...input},at)
    assert.equal(response.status,status,op+' '+JSON.stringify(response.body))
    return response.body as any
  }
  const manifest = {manifest:2,runtime:'native',entry:'index.html',scope:'workspace',roles:[
    {role:'sponsors',fields:[{field:'name',kind:'text',mode:'write'},{field:'stage',kind:'select',mode:'read'}]}]}
  const files = {'index.html':'<h1>Clinical sponsors</h1>'}
  const create = {name:'Sponsors',files,manifest,connections:{sponsors:tables.companies.id}}
  await invoke('write_app',{...create,files:{'index.html':'x'.repeat(2097153)}},owner,400)
  await invoke('write_app',{...create,connections:{sponsors:w2}},owner,404)
  const assistant = {...owner,principal:'chatgpt' as const,channel:'conversation-chatgpt' as const}
  const {guide}=await invoke('read_guide',{},assistant)
  assert.ok(Buffer.byteLength(guide)<8192)
  assert.match(guide,/recharts 3\.5\.1/)
  const badImport=await invoke('write_app',{...create,manifest:{...manifest,entry:'main.ts'},files:{'main.ts':"import x from 'node:fs'; console.log(x)"}},owner,400)
  assert.match(badImport.message,/Allowed imports/)
  await invoke('write_app',{...create,files:{...files,'../file.js':'alert(1)'}},owner,400)
  const draft = await invoke('write_app',create,assistant)
  const {appId,versionId} = draft
  assert.deepEqual((await invoke('read_app',{appId})).files,files)
  await invoke('open_native_app',{appId},member,404)
  await invoke('open_native_app',{appId},outsider,404)
  const sdk = (method:string,args:any[],who=owner,status=200,v=versionId) => invoke('native_call',{appId,versionId:v,method,args},who,status)
  assert.equal((await sdk('me',[])).writable,false)
  const read = await sdk('query',['sponsors',{count:true,table:tables.studies.id}])
  assert.equal(read.total,3)
  assert.deepEqual(Object.keys(read.rows[0].data).sort(),['name','stage'])
  await sdk('query',['companies',{}],owner,404)
  const changes = [{role:'sponsors',kind:'create_record',values:{name:'Example sponsor'}}]
  assert.equal((await sdk('save',[changes],owner,403)).error,'draft_preview')
  assert.equal((await sdk('state.set',[{}],owner,403)).error,'draft_preview')
  const review = async (id:string) => invoke('prepare_workspace_change',{operation:{kind:'publish_app',appId,versionId:id,teamRole:'viewer'}})
  const approval = (p:any) => ({previewId:p.id,digest:p.digest,confirmed:true})
  const first = approval(await review(versionId))
  await invoke('confirm_workspace_change',first,assistant,403)
  const saved = await invoke('confirm_workspace_change',first)
  assert.deepEqual(await invoke('confirm_workspace_change',first),saved)
  assert.equal((await invoke('open_native_app',{appId},member)).appRole,'viewer')
  await sdk('save',[changes],member,403)
  await sdk('save',[[{...changes[0],values:{name:'a',stage:'Seed'}}]],owner,400)
  const firstSave=await sdk('save',[changes,{requestKey:'one'}])
  assert.equal((await sdk('save',[changes,{requestKey:'one'}])).undoId,firstSave.undoId)
  assert.equal(typeof await sdk('revision',[]),'string')
  assert.equal((await sdk('queryMany',[[{role:'sponsors',count:true}]]))[0].total,4)
  assert.equal((await sdk('aggregate',['sponsors',{metrics:[{op:'count'}]}])).groups[0].values[0],4)
  const history=await sdk('undo.list',[])
  assert.equal(history.actions.length,1)
  await sdk('undo.run',[history.actions[0].undoId],member,404)
  await sdk('undo.run',[history.actions[0].undoId])
  assert.equal((await sdk('query',['sponsors',{count:true}])).total,3)
  await sdk('undo.run',[history.actions[0].undoId],owner,409)
  await sdk('state.set',[{page:4}])
  assert.deepEqual(await sdk('state.get',[]),{page:4})
  assert.equal(await sdk('state.get',[],member),null)
  await sdk('set_app_role',[],owner,400)
  const revision = {appId,expectedVersion:saved.version,manifest,files:{'index.html':'<h1>New version</h1>'}}
  await invoke('write_app',revision,member,403)
  const second = await invoke('write_app',revision)
  const stale = approval(await review(second.versionId))
  await invoke('write_app',revision,owner,409)
  const latest = await invoke('write_app',{...revision,expectedVersion:second.version})
  await invoke('confirm_workspace_change',stale,owner,409)
  assert.equal((await invoke('open_native_app',{appId},member)).versionId,versionId)
  await invoke('open_native_app',{appId,draft:latest.versionId},member,403)
  await invoke('confirm_workspace_change',approval(await review(latest.versionId)))
  await sdk('save',[changes],owner,409)
  assert.equal((await invoke('open_native_app',{appId},member)).appRole,'viewer')
  await invoke('set_native_apps',{enabled:false},member,403)
  await invoke('set_native_apps',{enabled:false})
  await invoke('open_native_app',{appId},owner,403)
  await sdk('query',['sponsors',{}],owner,403,latest.versionId)
  await invoke('set_native_apps',{enabled:true})
  await invoke('set_app_role',{appId,userId:member.userId,role:'none'})
  await sdk('query',['sponsors',{}],member,404,latest.versionId)
})
