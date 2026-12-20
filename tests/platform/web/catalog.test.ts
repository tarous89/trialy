import test,{after} from 'node:test'
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import path from 'node:path'
import {upload} from '../../../app/server/src/services/documents.js'
import {extractOne} from '../../../app/server/src/services/extraction.js'
import {randomUUID} from 'node:crypto'
import {chromium} from 'playwright'
import {host,closeHost,newAccount} from '../host.js'
import {call,caller,platformFor} from '../router-host.js'
import {createOrganization,createWorkspace} from '../../../app/server/src/workspace/provision.js'
after(closeHost)

test('the 16 catalog apps run in the real browser engine against PostgreSQL',async t=>{
  const {db}=await host(), platform=platformFor(db)
  const browser=await chromium.launch({executablePath:process.env.PLATFORM_CHROMIUM||undefined})
  t.after(()=>browser.close())
  const owner=caller(await newAccount(db))
  const page=await browser.newPage()
  const root=path.resolve('dist/platform-web')
  const errors:string[]=[],methods:string[]=[]
  let holdList:Promise<void>|undefined,releaseList:(()=>void)|undefined
  page.on('pageerror',e=>errors.push(e.message))
  await page.route('**/*',async r=>{
    const url=new URL(r.request().url()),p=url.pathname
    if(url.origin!==platform.origin)return r.abort()
    if(p==='/api/platform/upload'){
      const q=url.searchParams
      const result=await upload({db,platform,workspaceId:workspace,caller:owner,requestId:randomUUID(),
        session:{userId:owner.userId,principal:'person',appId:q.get('appId'),nativeVersion:q.get('versionId')!}},
        {action:'part',uploadId:q.get('uploadId'),offset:Number(q.get('offset'))},r.request().postDataBuffer()!)
      return r.fulfill({json:result})
    }
    if(p==='/api/platform'){
      const {op,input,workspace}=r.request().postDataJSON()
      if(op==='native_call')methods.push(input.method)
      const pending=input?.method==='documents.list'?holdList:undefined
      if(op==='run_component_frontend')errors.push('Unexpected server render')
      const result=await call(platform,owner,op,input,{workspace,csrf:r.request().headers()['x-csrf-token']})
      if(pending)await pending
      if(result.status>=400)errors.push(JSON.stringify({op,input,result}).slice(0,600))
      return r.fulfill({status:result.status,json:result.body})
    }
    if(p==='/api/platform/file/frame'){
      const body=await readFile(path.join(root,'compat.html'),'utf8')
      return r.fulfill({contentType:'text/html',body,headers:{'Content-Security-Policy':/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(body)![1]+"; frame-ancestors 'self'; sandbox allow-scripts"}})
    }
    const asset=path.resolve(root,p.startsWith('/apps/')||p==='/'?'platform.html':p.replace(/^\/platform-assets\//,''))
    if(!asset.startsWith(root+path.sep))return r.abort()
    return r.fulfill({path:asset})
  })
  let workspace=''
  const invoke=async(op:string,input:any)=>{
    const result=await call(platform,owner,op,input,{workspace})
    assert.equal(result.status,200,JSON.stringify(result.body).slice(0,250))
    return result.body as any
  }
  async function fresh(){
    const orgId=await createOrganization(db,{name:'Test',ownerUserId:owner.userId})
    workspace=await createWorkspace(db,{orgId,name:'Catalog'},owner)
  }
  await fresh()
  const {templates}=await invoke('list_app_templates',{})
  assert.equal(templates.length,16)
  // A save starts background reads in the app. Finish all schema changes
  // before opening any tabs so those reads never race the next install.
  const installed=[]
  for(const [index,entry] of templates.entries()){
    if(index&&index%5===0)await fresh()
    const preview=await invoke('prepare_workspace_change',{operation:{kind:'install_app',templateId:entry.id}})
    const {url}=await invoke('confirm_workspace_change',{previewId:preview.id,digest:preview.digest,confirmed:true})
    installed.push({entry,url,workspaceId:workspace})
  }
  for(const {entry,url,workspaceId} of installed){
    workspace=workspaceId
    methods.length=0
    await page.goto(url)
    const frame=page.frameLocator('iframe[title="'+entry.name+'"]')
    try{
      await page.locator('iframe[aria-busy="false"],main [role=alert]').first().waitFor({timeout:8000})
      const content=await frame.locator('#surface').innerText({timeout:1000})
      if(['Contracts','CRO Selection','Data Room','Partnerships','Investor Updates'].includes(entry.name)){
        const docs=page.getByRole('button',{name:'Documents',exact:true})
        await docs.click({timeout:3000})
        await page.getByLabel('Choose document').setInputFiles({name:'Evidence.txt',mimeType:'text/plain',buffer:Buffer.from('bluebird evidence')})
        await page.getByRole('button',{name:'Upload',exact:true}).click()
        await page.getByRole('dialog',{name:'App documents'}).waitFor({state:'hidden',timeout:6000})
        while(await extractOne(db)){}
        // Force the opening list to arrive after the search, as it can on a cold connection.
        if(entry.name==='CRO Selection')holdList=new Promise(resolve=>{releaseList=resolve})
        await docs.click()
        await page.getByLabel('Search document text').fill('bluebird')
        await page.getByRole('button',{name:'Search',exact:true}).click()
        await page.getByRole('dialog').getByText('bluebird evidence').waitFor({timeout:4000})
        if(holdList){
          const late=page.waitForResponse(r=>r.request().method()==='POST'&&r.request().postDataJSON()?.input?.method==='documents.list',{timeout:5000})
          releaseList!()
          await (await late).finished()
          await page.evaluate(()=>new Promise<void>(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))))
          assert.ok(await page.getByRole('dialog').getByText('bluebird evidence').isVisible())
          holdList=undefined
        }
        await page.getByRole('button',{name:'Close',exact:true}).click()
        console.log('Uploaded and found evidence in',entry.name)
      }
      const settings=frame.locator('[data-action="nav:settings"]').first()
      await settings.click({timeout:3000})
      if(entry.name==='Runway')await frame.locator('[data-action="setup"]').first().click({timeout:3000})
      const form=frame.locator('form[data-action*="settings"],form[data-action="panel:save"]').first()
      await form.waitFor({timeout:5000})
      const saved=page.waitForResponse(r=>r.request().method()==='POST'&&r.request().postDataJSON()?.input?.method==='save',{timeout:6000}).catch(()=>null)
      await form.locator('button[type=submit]').first().click({timeout:4000})
      const response=await saved
      assert.ok(response && response.ok(),'No successful save')
      const result=await response.json()
      assert.ok(result.rows.length>0)
      const req=response.request().postDataJSON().input
      const {appId,versionId}=req
      // A settings form can initialize multiple tables. SQL need not return rows in input order.
      const ids=new Set<string>()
      for(const role of new Set(req.args[0].map((c:any)=>c.role))){
        const savedRows=await invoke('native_call',{appId,versionId,method:'query',args:[role,{limit:100}]})
        for(const row of savedRows.rows)ids.add(row.id)
      }
      assert.equal(result.rows.length,req.args[0].length)
      for(const row of result.rows)assert.ok(ids.has(row.id),entry.name+' missing saved row '+row.id)
      console.log('Saved and reloaded',entry.name)
      if(!content.trim()||!methods.includes('queryMany')||/could not be shown|could not be read|not connected to its/i.test(content))errors.push(entry.name+': '+content.slice(0,250))
    }catch(e:any){releaseList?.();holdList=undefined;errors.push(entry.name+' '+(await page.locator('body').innerText()).slice(0,220)+' '+e.message.slice(0,100))}
  }
  assert.deepEqual(errors,[])
  // The installed apps keep their original code, version and role names.
  await fresh()
  const schema=async(step:Record<string,unknown>)=>{
    const p=await invoke('plan_schema_change',{steps:[step]})
    return invoke('commit_change',{previewId:p.id,digest:p.digest,confirmed:true})
  }
  const trackers:string[]=[]
  for(const key of ['north','south']){
    const {objects:[{id:tableId}]}=await schema({kind:'create_table',label:key,key,columns:[{key:'name',label:'Name',kind:'text'}]})
    await invoke('save_records',{requestKey:randomUUID(),changes:[{kind:'create_record',table:tableId,values:{name:key+' record'}}]})
    for(let i=0;i<(key==='north'?2:1);i++){
      const p=await invoke('prepare_workspace_change',{operation:{kind:'install_app',templateId:'standard',tool:'tracker',tableId,name:key+' tracker '+i}})
      const {url}=await invoke('confirm_workspace_change',{previewId:p.id,digest:p.digest,confirmed:true})
      trackers.push(url)
    }
  }
  const merge=await schema({kind:'merge_tables',from:'south',into:'north',column_map:{name:'name'}})
  for(const url of trackers){
    await page.goto(url)
    for(const text of ['north record','south record'])await page.getByRole('cell',{name:text}).waitFor({timeout:15000})
  }
  await schema({kind:'restore_merge',requestId:merge.requestId})
  await page.goto(trackers[2])
  await page.getByRole('cell',{name:'south record'}).waitFor({timeout:15000})
  assert.equal(await page.getByRole('cell',{name:'north record'}).count(),0)
  assert.deepEqual(errors,[])
})
