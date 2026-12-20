// App frame/runtime: opening an app, rendering its screens, the reads and direct saves of the frame, undo, the record
// form's helpers, layout changes, history, and the access check the frame repeats every 30 seconds.
import {createHash,randomUUID} from 'node:crypto';
import {component,type Area} from './flows.js';

export const appRuntime:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,w,tables,records,apps}=sc,W=`/api/workspaces/${w}`;
 // Open an app from its address: the location travels in a header (X-App-Location), with what the frame can take.
 const RESOLVE='GET /api/apps/resolve',at=(appId:string,more:object={})=>({'X-App-Location':JSON.stringify({appId,workspaceId:w,...more})});
 const opened=await h.rest('open the tracker from its address',owner,RESOLVE,'/api/apps/resolve',undefined,at(apps.tracker));
 await h.rest('open a code app at a route, frame that runs code itself',owner,RESOLVE,'/api/apps/resolve',undefined,{...at(apps.directory,{route:{path:'/companies',page:2}}),'X-App-Browser':JSON.stringify({source:true,have:[]})});
 await h.rest('open the tracker (member with an editor role)',member,RESOLVE,'/api/apps/resolve',undefined,at(apps.tracker));
 await h.rest('open the tracker (colleague, a full member)',colleague,RESOLVE,'/api/apps/resolve',undefined,at(apps.tracker));
 await h.rest('open an app the person cannot open',colleague,RESOLVE,'/api/apps/resolve',undefined,at(apps.calculator));
 await h.rest('open an app, no access to the organization',outsider,RESOLVE,'/api/apps/resolve',undefined,at(apps.tracker));
 await h.rest('open an app, unknown app',owner,RESOLVE,'/api/apps/resolve',undefined,at(w));
 await h.rest('open an app, no location header',owner,RESOLVE,'/api/apps/resolve');
 await h.rest('open an app, malformed location',owner,RESOLVE,'/api/apps/resolve',undefined,{'X-App-Location':'{not json'});
 await h.rest('open an app, malformed browser header',owner,RESOLVE,'/api/apps/resolve',undefined,{...at(apps.tracker),'X-App-Browser':'{not json'});

 // The saved app, with and without its first screen.
 const read=(more:object)=>({workspaceId:w,...more});
 const tracker=(await h.op('read the tracker',owner,'read_project_component',read({componentId:apps.tracker}))).body.component;
 await h.op('read the tracker with its first screen',owner,'read_project_component',read({componentId:apps.tracker,includeOutput:true}));
 await h.op('read a code app with its first screen, website frame',owner,'read_project_component',read({componentId:apps.directory,includeOutput:true,browser:{source:true,have:[]}}));
 await h.op('read the tracker (member with an editor role)',member,'read_project_component',read({componentId:apps.tracker}));
 await h.op('read the tracker (colleague, a full member)',colleague,'read_project_component',read({componentId:apps.tracker}));
 await h.op('read an app the person cannot open',colleague,'read_project_component',read({componentId:apps.calculator}));
 await h.op('read an app, unknown',owner,'read_project_component',read({componentId:w}));
 await h.op('read an app, no access to the organization',outsider,'read_project_component',read({componentId:apps.tracker}));
 await h.op('history of an app',owner,'read_component_history',read({componentId:apps.tracker}));
 await h.op('history of an app (member with an editor role)',member,'read_component_history',read({componentId:apps.tracker}));
 await h.op('history of an app, unknown',owner,'read_component_history',read({componentId:w}));

 // Render: open, navigate, events; a standard tracker and custom code.
 const run=(name:string,who:typeof owner,request:Record<string,any>)=>h.op(name,who,'run_component_frontend',{workspaceId:w,request});
 const first=await run('render the tracker',owner,{componentId:apps.tracker,expectedVersion:tracker.version});
 const viewId=first.body.viewId as string|undefined;
 await run('render the tracker at a route, on a phone',owner,{componentId:apps.tracker,expectedVersion:tracker.version,route:{path:'/studies'},viewport:{width:'phone',coarse:true}});
 await run('render the tracker (member with an editor role)',member,{componentId:apps.tracker,expectedVersion:tracker.version});
 await run('render the tracker (colleague, a full member)',colleague,{componentId:apps.tracker,expectedVersion:tracker.version});
 await run('render the tracker, stale app version',owner,{componentId:apps.tracker,expectedVersion:tracker.version+5});
 const calculator=await component(h,owner,w,apps.calculator),directory=await component(h,owner,w,apps.directory);
 const code=await run('render a code app',owner,{componentId:apps.calculator,expectedVersion:calculator.version,route:{path:'/dose'},browser:{source:true,have:[]}});
 await run('render a code app after an event',owner,{componentId:apps.calculator,expectedVersion:calculator.version,viewId:code.body.viewId,state:{kg:82},event:{kind:'change',action:'kg',value:'82',form:{kg:'82'}}});
 await run('render a code app that reads records',owner,{componentId:apps.directory,expectedVersion:directory.version,browser:{source:true,have:[]}});
 await run('render an app the person cannot open',colleague,{componentId:apps.calculator,expectedVersion:calculator.version});
 await run('render, neither an app nor a preview',owner,{route:{path:'/'}});
 await run('render, unknown app',owner,{componentId:w,expectedVersion:0});
 await run('render, unknown event kind',owner,{componentId:apps.calculator,expectedVersion:calculator.version,event:{kind:'hover'}});

 // App code by fingerprint (the website's frame fetches it once and keeps it).
 // These apps run on the server (browser mode `server`), so their code is not served: see templates-install for one that is.
 const digest=createHash('sha256').update(String(calculator.source),'utf8').digest('hex').slice(0,32);
 const CODE='GET /api/workspaces/:w/apps/:appId/code/:digest';
 await h.rest('app code of an app that runs on the server',owner,CODE,`${W}/apps/${apps.calculator}/code/${digest}`);
 await h.rest('app code, fingerprint of other code',owner,CODE,`${W}/apps/${apps.calculator}/code/${'0'.repeat(32)}`);
 await h.rest('app code, malformed fingerprint',owner,CODE,`${W}/apps/${apps.calculator}/code/latest`);
 await h.rest('app code, app the person cannot open',colleague,CODE,`${W}/apps/${apps.calculator}/code/${digest}`);

 // Access check (every 30 s and on return to the tab), pending changes, working context.
 await h.op('access check',owner,'check_component_access',read({componentId:apps.tracker}));
 if(viewId)await h.op('access check with the open view',owner,'check_component_access',read({componentId:apps.tracker,viewId}));
 await h.op('access check (member with an editor role)',member,'check_component_access',read({componentId:apps.tracker}));
 await h.op('access check (colleague, a full member)',colleague,'check_component_access',read({componentId:apps.tracker}));
 await h.op('access check, app the person cannot open',colleague,'check_component_access',read({componentId:apps.calculator}));
 await h.op('access check, unknown app',owner,'check_component_access',read({componentId:w}));
 await h.op('pending app changes, none',owner,'list_pending_app_changes',read({}));
 await h.op('pending app changes of one app',owner,'list_pending_app_changes',read({appId:apps.tracker}));
 await h.op('pending app changes (member)',member,'list_pending_app_changes',read({}));
 await h.op('remember the working context',owner,'set_app_context',read({request:{componentId:apps.tracker,context:{tab:'Studies',filter:{status:'Recruiting'}}}}));
 await h.op('remember the working context, too large',owner,'set_app_context',read({request:{componentId:apps.tracker,context:{note:'x'.repeat(5000)}}}));
 await h.op('remember the working context, app the person cannot open',colleague,'set_app_context',read({request:{componentId:apps.calculator,context:{}}}));

 // Reads of the frame: up to 12 named reads in one request.
 const data=(reads:any[],more:object={})=>read({request:{componentId:apps.tracker,expectedVersion:tracker.version,...(viewId?{viewId}:{}),reads,...more}});
 await h.op('frame reads: a page of records and a summary',owner,'read_app_data',data([{name:'records.read',input:{typeId:tables.studies,limit:5,offset:0}},{name:'records.read',input:{typeId:tables.companies,limit:3,q:'Company 0',sort:{field:'name',direction:'desc'}}},{name:'records.get',input:{recordId:records.studies[0]}},{name:'records.summarize',input:{typeId:tables.studies,groupBy:'status'}}]));
 await h.op('frame reads: one fails, the others answer',owner,'read_app_data',data([{name:'records.read',input:{typeId:tables.studies,limit:2}},{name:'records.read',input:{typeId:tables.salaries,limit:2}},{name:'records.get',input:{recordId:w}}]));
 await h.op('frame reads: a write capability is refused',owner,'read_app_data',data([{name:'records.save',input:{}}]));
 await h.op('frame reads (member with an editor role)',member,'read_app_data',data([{name:'records.read',input:{typeId:tables.studies,limit:2}}]));
 await h.op('frame reads, stale app version',owner,'read_app_data',data([{name:'records.read',input:{typeId:tables.studies}}],{expectedVersion:tracker.version+5}));
 await h.op('frame reads, none asked',owner,'read_app_data',data([]));
 await h.op('frame reads, more than twelve',owner,'read_app_data',data(Array.from({length:13},()=>({name:'records.read',input:{typeId:tables.studies,limit:1}}))));

 // Direct saves from the grid (idempotent by requestKey) and undo.
 const save=(changes:any[],more:object={})=>read({request:{componentId:apps.tracker,expectedVersion:tracker.version,...(viewId?{viewId}:{}),requestKey:randomUUID(),changes,...more}});
 const adding=save([{kind:'create_record',typeId:tables.studies,data:{title:'SYN-400 added in the grid',phase:'Phase 2',status:'Planned'}}]);
 const addedRow=await h.op('direct save: add a row',owner,'save_app_records',adding);
 await h.op('direct save: the same request again (retried)',owner,'save_app_records',adding);
 const studies=(await h.send(owner,'GET',`${W}/types/${tables.studies}/records?limit=100`)).body.rows as any[],target=studies.find(r=>r.id===records.studies[2]),doomed=studies.find(r=>r.id===records.studies[3]);
 await h.op('direct save: edit a cell',owner,'save_app_records',save([{kind:'update_record',recordId:target.id,expectedVersion:target.version,data:{enrolment:77}}]));
 await h.op('direct save: edit a cell, stale row version',owner,'save_app_records',save([{kind:'update_record',recordId:target.id,expectedVersion:target.version,data:{enrolment:78}}]));
 const deleted=await h.op('direct save: delete a row',owner,'save_app_records',save([{kind:'archive_record',recordId:doomed.id,expectedVersion:doomed.version}]));
 await h.op('direct save: validation error',owner,'save_app_records',save([{kind:'create_record',typeId:tables.studies,data:{phase:'Phase 9'}}]));
 await h.op('direct save: table the app does not use',owner,'save_app_records',save([{kind:'create_record',typeId:tables.salaries,data:{employee:'Employee 9'}}]));
 await h.op('direct save (member with an editor role)',member,'save_app_records',save([{kind:'create_record',typeId:tables.studies,data:{title:'SYN-401 added by the member'}}]));
 await h.op('direct save (colleague, a full member)',colleague,'save_app_records',save([{kind:'create_record',typeId:tables.studies,data:{title:'SYN-402 added by the colleague'}}],{viewId:undefined}));
 await h.op('direct save, stale app version',owner,'save_app_records',save([{kind:'create_record',typeId:tables.studies,data:{title:'Stale'}}],{expectedVersion:tracker.version+5}));
 await h.op('direct save, without a request key',owner,'save_app_records',save([{kind:'create_record',typeId:tables.studies,data:{title:'No key'}}],{requestKey:undefined}));
 await h.op('direct save, no changes',owner,'save_app_records',save([]));
 const undo=(undoId:unknown)=>read({request:{componentId:apps.tracker,viewId:viewId??w,undoId}});
 if(deleted.body.undoId){
  await h.op('undo a delete',owner,'undo_app_change',undo(deleted.body.undoId));
  await h.op('undo the same action again',owner,'undo_app_change',undo(deleted.body.undoId));
 }
 if(addedRow.body.undoId)await h.op('undo an add (someone else)',member,'undo_app_change',undo(addedRow.body.undoId));
 await h.op('undo, unknown action',owner,'undo_app_change',undo(randomUUID()));
 await h.op('undo, malformed request',owner,'undo_app_change',undo('last'));

 // Record form helpers.
 await h.op('tables an app can add records to',owner,'list_tool_tables',read({componentId:apps.tracker}));
 await h.op('tables an app can add records to (member with an editor role)',member,'list_tool_tables',read({componentId:apps.tracker}));
 await h.op('tables an app can add records to (colleague, a full member)',colleague,'list_tool_tables',read({componentId:apps.tracker}));
 await h.op('tables of a code app without tables',owner,'list_tool_tables',read({componentId:apps.calculator}));
 await h.op('tables of an app, unknown',owner,'list_tool_tables',read({componentId:w}));
 const choices=(field:string,more:object={})=>read({componentId:apps.tracker,typeId:tables.studies,field,query:'',offset:0,...more});
 await h.op('reference choices within an app',owner,'tool_reference_options',choices('sponsor'));
 await h.op('reference choices within an app, search',owner,'tool_reference_options',choices('sites',{query:'Company 1'}));
 await h.op('reference choices within an app, person field',owner,'tool_reference_options',choices('lead'));
 await h.op('reference choices within an app (member with an editor role)',member,'tool_reference_options',choices('sponsor'));
 await h.op('reference choices, field the app does not use',owner,'tool_reference_options',choices('protocol'));
 await h.op('reference choices, table the app does not use',owner,'tool_reference_options',choices('company',{typeId:tables.contacts}));

 // Layout and settings of a tracker (tabs, columns), reviewed like any app change.
 const layout=(more:object={})=>read({componentId:apps.tracker,expectedVersion:tracker.version,name:'Study tracker',description:'Synthetic studies by phase and status',newTables:[],extendTables:[],tabs:[{originalIndex:0,typeId:tables.studies,name:'All studies',visible:true,columns:['title','phase','status','budget'].map((field,i)=>({fieldId:`f_0_${i}`,field,label:field==='title'?'Study':field[0]!.toUpperCase()+field.slice(1),visible:true}))},{originalIndex:1,typeId:tables.companies,name:'Companies',visible:false,columns:[{fieldId:'f_1_0',field:'name',label:'Name',visible:true}]}],...more});
 const prepared=await h.op('prepare a layout change',owner,'prepare_tool_layout',layout());
 await h.op('prepare a layout change, unknown column',owner,'prepare_tool_layout',layout({tabs:[{originalIndex:0,typeId:tables.studies,name:'Studies',visible:true,columns:[{fieldId:'f_0_0',field:'missing',label:'Missing',visible:true}]}]}));
 await h.op('prepare a layout change, stale version',owner,'prepare_tool_layout',layout({expectedVersion:tracker.version+5}));
 await h.op('prepare a layout change (member with an editor role)',member,'prepare_tool_layout',layout());
 await h.op('prepare a layout change, invalid',owner,'prepare_tool_layout',layout({name:'',tabs:[]}));
 if(prepared.status===200){
  await h.op('pending app changes: a revision waits',owner,'list_pending_app_changes',read({appId:apps.tracker}));
  await h.op('resolve a preview that still waits',owner,'resolve_tracker_preview',read({previewId:prepared.body.id}));
  await h.op('render a preview',owner,'run_component_frontend',read({request:{previewId:prepared.body.id}}));
  await h.op('installation popup of a revision',owner,'read_app_installation',read({previewId:prepared.body.id}));
  await h.op('confirm the layout change',owner,'confirm_workspace_change',read({previewId:prepared.body.id,digest:prepared.body.digest,confirmed:true}));
  await h.op('resolve a preview that was saved',owner,'resolve_tracker_preview',read({previewId:prepared.body.id}));
  await h.op('resolve a preview (someone else)',member,'resolve_tracker_preview',read({previewId:prepared.body.id}));
 }
 await h.op('resolve a preview, unknown',owner,'resolve_tracker_preview',read({previewId:randomUUID()}));
 await h.op('history of an app after a revision',owner,'read_component_history',read({componentId:apps.tracker}));
};
