// Templates & install: the catalog, the installation popup of a catalog app (project, team access, table connections),
// updates of an installed app, integrations between installed apps, and the built-in simple tracker template.
import {createHash,randomUUID} from 'node:crypto';
import {syncTemplateCatalog} from '../../src/workspace/template-catalog.js';
import {component,type Area} from './flows.js';

const OLD=['life.deal-radar','1.0.0'] as const;
export const templatesInstall:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,w,tables,projects}=sc,W=`/api/workspaces/${w}`;
 await h.op('catalog before any template is published',owner,'list_app_templates',{query:'',offset:0,limit:20});
 // The catalog is read from templates/apps, as at deployment. As in production, an earlier version of one app is
 // approved too (tests/app-update.test.ts), so that an installed app has an update to offer.
 await syncTemplateCatalog(h.setup);
 await h.setup.query("UPDATE app_template_catalog SET status='approved' WHERE template_id=$1 AND version=$2",[...OLD]);

 const list=await h.op('catalog, first page',owner,'list_app_templates',{query:'',offset:0,limit:20});
 await h.op('catalog, unchanged since the last read',owner,'list_app_templates',{query:'',offset:0,limit:20,catalog:list.body.catalog});
 await h.op('catalog, search',owner,'list_app_templates',{query:'runway',offset:0,limit:20});
 await h.op('catalog, second page of five',owner,'list_app_templates',{query:'',offset:5,limit:5});
 await h.op('catalog, nothing found',owner,'list_app_templates',{query:'zzzz',offset:0,limit:20});
 await h.op('catalog (member)',member,'list_app_templates',{query:'',offset:0,limit:3});
 await h.op('catalog, page too large',owner,'list_app_templates',{query:'',offset:0,limit:51});
 await h.op('catalog, signed out',null,'list_app_templates',{query:'',offset:0,limit:20});
 const find=(id:string)=>(list.body.templates as any[]).find(t=>t.id===id),runway=find('life.cash-runway'),programs=find('life.project-oversight');
 await h.op('one template',owner,'read_app_template',{templateId:runway.id});
 await h.op('one template, exact version with function source',owner,'read_app_template',{templateId:programs.id,version:programs.version,includeFunctionSource:true});
 await h.op('one template, unknown',owner,'read_app_template',{templateId:'life.unknown'});
 await h.op('one template, version that is not published',owner,'read_app_template',{templateId:runway.id,version:'0.0.1'});
 for(const kind of ['screenshot','card','preview'])await h.rest(`template ${kind}`,owner,`GET /api/app-templates/:templateId/:version/${kind}`,`/api/app-templates/${runway.id}/${runway.version}/${kind}`);
 await h.rest('template screenshot, unknown template',owner,'GET /api/app-templates/:templateId/:version/screenshot','/api/app-templates/life.unknown/1.0.0/screenshot');

 // Installation popup: read the step, then confirm with the choices.
 const target=(t:any,name:string,more:object={})=>({templateId:t.id,version:t.version,digest:t.digest,name,requestKey:randomUUID(),...more});
 const install=async(label:string,t:any,name:string,choices:object={})=>{
  const chosen=target(t,name),step=await h.op(`${label}: installation popup`,owner,'read_data_access',{workspaceId:w,install:chosen});
  const sent={workspaceId:w,install:chosen,connections:{},access:[],stepDigest:step.body.digest,confirmed:true,...choices};
  const done=await h.op(`${label}: install`,owner,'confirm_data_access',sent);
  return {chosen,step,done,sent,appId:done.body.appId??done.body.id??done.body.component?.id as string};
 };
 const first=await install('add Runway',runway,'Runway',{projectId:projects.oncology,teamDefault:'viewer'});
 await h.op('install the same request again (same request key)',owner,'confirm_data_access',first.sent);
 await h.op('install with a used request key and different choices',owner,'confirm_data_access',{...first.sent,access:[]});
 // Programs provides plan items that Runway can read: after this, Runway's integration dialog offers them.
 const second=await install('add Programs next to Runway',programs,'Programs');
 const again=target(runway,'Runway two');
 const step=await h.op('installation popup when the app is already installed',owner,'read_data_access',{workspaceId:w,install:again});
 await h.op('install, stale step digest',owner,'confirm_data_access',{workspaceId:w,install:again,connections:{},access:[],stepDigest:'0'.repeat(64),confirmed:true});
 await h.op('install, without digest, name and request key',owner,'confirm_data_access',{workspaceId:w,install:{templateId:runway.id,version:runway.version},connections:{},access:[],stepDigest:step.body.digest,confirmed:true});
 await h.op('install, unknown project',owner,'confirm_data_access',{workspaceId:w,install:again,connections:{},access:[],stepDigest:step.body.digest,projectId:w,confirmed:true});
 await h.op('installation popup, unknown template',owner,'read_data_access',{workspaceId:w,install:target({id:'life.unknown',version:'1.0.0',digest:'0'.repeat(64)},'Unknown')});
 await h.op('installation popup (member with limited access)',member,'read_data_access',{workspaceId:w,install:target(runway,'Member runway')});
 await h.op('installation popup, no access to the organization',outsider,'read_data_access',{workspaceId:w,install:target(runway,'Outsider runway')});
 await h.op('install (member with limited access)',member,'confirm_data_access',{workspaceId:w,install:again,connections:{},access:[],stepDigest:step.body.digest,confirmed:true});
 if(!first.appId||!second.appId)throw new Error('The catalog apps were not installed: '+JSON.stringify([first.done.body,second.done.body]).slice(0,800));

 // An installed catalog app runs in the browser's frame: its code is served by fingerprint.
 const app=await component(h,owner,w,first.appId);
 const opened=await h.op('read an installed app with its first screen, website frame',owner,'read_project_component',{workspaceId:w,componentId:first.appId,includeOutput:true,browser:{source:true,have:[]}});
 const rendered=await h.op('render an installed app, frame that runs code itself',owner,'run_component_frontend',{workspaceId:w,request:{componentId:first.appId,expectedVersion:app.version,browser:{source:false,have:[]}}});
 const digest=rendered.body.browser?.sourceDigest??opened.body.initialOutput?.browser?.sourceDigest??createHash('sha256').update(String(app.source),'utf8').digest('hex').slice(0,32);
 await h.rest('app code by fingerprint',owner,'GET /api/workspaces/:w/apps/:appId/code/:digest',`${W}/apps/${first.appId}/code/${digest}`);
 await h.op('render an installed app, frame that already holds its code',owner,'run_component_frontend',{workspaceId:w,request:{componentId:first.appId,expectedVersion:app.version,browser:{source:true,have:[digest]}}});

 // Integrations: an app reads a role from its own tables or from another installed app.
 const role='programs.plan_items';
 const dialog=await h.op('integration dialog',owner,'read_app_integration',{workspaceId:w,appId:first.appId,role});
 await h.op('integration dialog, unknown role',owner,'read_app_integration',{workspaceId:w,appId:first.appId,role:'unknown.role'});
 await h.op('integration dialog (member with limited access)',member,'read_app_integration',{workspaceId:w,appId:first.appId,role});
 await h.op('integration dialog, app without roles',owner,'read_app_integration',{workspaceId:w,appId:sc.apps.calculator,role});
 const provider=dialog.body.providers?.[0],choice=async(label:string,appId:string,source:string,stale=0)=>h.op(label,owner,'choose_integration_source',{workspaceId:w,appId,expectedVersion:(await component(h,owner,w,appId)).version+stale,role,source,confirmed:true});
 await h.op('edit in app, before the value is read from another app',owner,'resolve_app_open',{workspaceId:w,appId:first.appId,role});
 await choice('integration: a table that does not provide the role',first.appId,tables.salaries);
 await choice('integration: stale app version',first.appId,provider?.typeId,3);
 await choice('integration: read from another app',first.appId,provider?.typeId);
 await h.op('integration dialog after choosing another app',owner,'read_app_integration',{workspaceId:w,appId:first.appId,role});
 await choice('integration: choose again after deciding',first.appId,'own');
 const third=await install('add a second Runway',runway,'Runway two');
 await choice('integration: an app that was connected to the other app when it was installed',third.appId,'own');
 await h.op('edit in app: where a connected value can be changed',owner,'resolve_app_open',{workspaceId:w,appId:first.appId,role});
 await h.op('edit in app, unknown role',owner,'resolve_app_open',{workspaceId:w,appId:first.appId,role:'unknown.role'});
 await h.op('edit in app, unknown record',owner,'resolve_app_open',{workspaceId:w,appId:first.appId,role,recordId:w});

 // Updates of an installed app to a newer published version.
 const older=(await h.send(owner,'POST','/api/app-templates/read',{templateId:OLD[0],version:OLD[1]})).body;
 const radar=await install('add an earlier version of an app',older,'Deal radar');
 const offer=await h.op('update available',owner,'read_app_update',{workspaceId:w,componentId:radar.appId});
 await h.op('no update: the app is current',owner,'read_app_update',{workspaceId:w,componentId:first.appId});
 await h.op('no update: not a catalog app',owner,'read_app_update',{workspaceId:w,componentId:sc.apps.calculator});
 await h.op('update check (colleague, a full member)',colleague,'read_app_update',{workspaceId:w,componentId:radar.appId});
 await h.op('update check, unknown app',owner,'read_app_update',{workspaceId:w,componentId:w});
 const update=(more:object={})=>({workspaceId:w,componentId:radar.appId,expectedVersion:offer.body.expectedVersion,toVersion:offer.body.toVersion,toDigest:offer.body.toDigest,...more});
 await h.op('prepare an update, wrong digest',owner,'prepare_app_update',update({toDigest:'0'.repeat(64)}));
 await h.op('prepare an update, stale app version',owner,'prepare_app_update',update({expectedVersion:(offer.body.expectedVersion??0)+5}));
 await h.op('prepare an update (member with limited access)',member,'prepare_app_update',update());
 const prepared=await h.op('prepare an update',owner,'prepare_app_update',update());
 if(prepared.body.preview){
  await h.op('installation popup of an update',owner,'read_app_installation',{workspaceId:w,previewId:prepared.body.preview.id});
  await h.op('confirm an update',owner,'confirm_workspace_change',{workspaceId:w,previewId:prepared.body.preview.id,digest:prepared.body.preview.digest,confirmed:true});
  await h.op('no update after updating',owner,'read_app_update',{workspaceId:w,componentId:radar.appId});
 }

 // Access chosen in the popup for one person and one assistant. Refused (review_tool_source) while the organization
 // holds an app whose saved code reads data outside reviewed bindings, which the seeded scenario does.
 await install('add an app with access for a person and an assistant',find('life.deal-radar'),'Deal radar for two',{access:[{subject:colleague.actor.userId,level:'edit'},{subject:'claude',level:'read'}]});

 // CreationCenter: a standard tracker, form or dashboard from the built-in simple template.
 const fresh=randomUUID(),setup=(more:object={})=>({workspaceId:w,name:'Site visits',description:'Synthetic monitoring visits',projectId:projects.operations,scope:'workspace',resourceKind:'tracker',pageSize:25,newTables:[{id:fresh,name:'Site visits',fields:[{key:'site',name:'Site',kind:'text',ai:true,required:true},{key:'visit_date',name:'Visit date',kind:'date',ai:true},{key:'status',name:'Status',kind:'select',options:['Planned','Done'],ai:true}]}],extendTables:[],tabs:[{name:'Visits',typeId:fresh,columns:[{field:'site'},{field:'visit_date'},{field:'status'}]}],showExample:true,omitSource:false,...more});
 const tracker=await h.op('prepare a standard tracker with a new table',owner,'prepare_tool_template',setup());
 if(tracker.status===200){
  const popup=await h.op('standard tracker: installation popup',owner,'read_app_installation',{workspaceId:w,previewId:tracker.body.id});
  await h.op('standard tracker: approve',owner,'approve_workspace_change',{workspaceId:w,previewId:tracker.body.id,digest:tracker.body.digest,confirmed:true,installation:{stepDigest:popup.body.digest,projectId:projects.operations,teamDefault:'editor'}});
 }
 await h.op('prepare a form on an existing table',owner,'prepare_tool_template',setup({name:'New contact form',resourceKind:'form',newTables:[],tabs:[{name:'Contact',typeId:tables.contacts,columns:[{field:'name'},{field:'email'}]}]}));
 await h.op('prepare a dashboard on an existing table',owner,'prepare_tool_template',setup({name:'Study dashboard',resourceKind:'visualization',newTables:[],tabs:[{name:'Studies',typeId:tables.studies,columns:[{field:'phase'},{field:'budget'}]}]}));
 await h.op('prepare a tracker, new table that no tab uses',owner,'prepare_tool_template',setup({newTables:[{id:randomUUID(),name:'Unused',fields:[{key:'name',name:'Name',kind:'text',ai:true}]}],tabs:[{name:'Contacts',typeId:tables.contacts,columns:[{field:'name'}]}]}));
 await h.op('prepare a tracker, project scope without a project',owner,'prepare_tool_template',setup({newTables:[],projectId:null,scope:'project',tabs:[{name:'Contacts',typeId:tables.contacts,columns:[{field:'name'}]}]}));
 await h.op('prepare a tracker, no tabs',owner,'prepare_tool_template',setup({newTables:[],tabs:[]}));
 await h.op('prepare a tracker (member with limited access)',member,'prepare_tool_template',setup({newTables:[],tabs:[{name:'Contacts',typeId:tables.contacts,columns:[{field:'name'}]}]}));
};
