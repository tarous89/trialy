// The workspace preview (prepare_workspace_change -> confirm_workspace_change | discard_workspace_preview): projects,
// apps, sharing, records edited from an app, and the confirm / discard refusals. One case per change kind of §2b.
import {randomUUID} from 'node:crypto';
import {workspaceChange,installApp,component,type Area} from './flows.js';

export const previewsWorkspace:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,w,tables,records,apps,projects}=sc,O=`/api/workspaces/${w}/organization`;
 const prepare=(name:string,who:typeof owner,operation:Record<string,any>)=>h.op(name,who,'prepare_workspace_change',{workspaceId:w,operation});
 const node=async(id:string)=>((await h.send(owner,'GET',O)).body.nodes as any[]).find(n=>n.id===id);
 const version=async(id:string)=>(await component(h,owner,w,id)).version as number;

 // Projects.
 const made=await workspaceChange(h,'create a project',owner,w,{kind:'create_node',nodeKind:'project',name:'Regulatory',description:'Synthetic submissions'});
 const regulatory=made.confirmed?.body.id as string;
 await prepare('create a project, name missing',owner,{kind:'create_node',nodeKind:'project',name:' '});
 await prepare('create a project (member)',member,{kind:'create_node',nodeKind:'project',name:'Member project'});
 await prepare('create a project, no access to the organization',outsider,{kind:'create_node',nodeKind:'project',name:'Outsider project'});
 await workspaceChange(h,'create a project with initial access',owner,w,{kind:'create_node',nodeKind:'project',name:'Restricted project',description:'',initialAccess:{expectedVersion:(await h.send(owner,'GET',`/api/workspaces/${w}/effective-access`)).body.version,rules:[{subject:member.actor.userId,read:true,write:false},{subject:'claude',read:false,write:false}]}});
 await workspaceChange(h,'rename a project',owner,w,{kind:'rename_node',nodeId:regulatory,expectedVersion:(await node(regulatory)).version,name:'Regulatory affairs',description:'Synthetic submissions and approvals'});
 await prepare('rename a project, stale version',owner,{kind:'rename_node',nodeId:regulatory,expectedVersion:0,name:'Regulatory again'});
 await prepare('rename a project, unknown project',owner,{kind:'rename_node',nodeId:w,expectedVersion:0,name:'Nothing'});
 await workspaceChange(h,'project access: only some people, no assistants',owner,w,{kind:'set_project_access',nodeId:regulatory,expectedVersion:(await node(regulatory)).version,allowedUsers:[colleague.actor.userId],ai:false});
 await workspaceChange(h,'project access: everyone again',owner,w,{kind:'set_project_access',nodeId:regulatory,expectedVersion:(await node(regulatory)).version,allowedUsers:null,ai:true});
 await prepare('project access (member, not allowed)',member,{kind:'set_project_access',nodeId:projects.oncology,expectedVersion:(await node(projects.oncology)).version,allowedUsers:null,ai:true});
 await workspaceChange(h,'archive a project',owner,w,{kind:'archive_node',nodeId:regulatory,expectedVersion:(await node(regulatory)).version,archived:true,reason:'Synthetic clean-up'});
 await prepare('archive a project, no reason',owner,{kind:'archive_node',nodeId:projects.operations,expectedVersion:(await node(projects.operations)).version,archived:true});

 // Apps: a new code app, a revision, a copy, a move, access, archive.
 // The app also uses an empty table of its own, so that dropping a field or the table archives it (archive-first).
 const notes=(await sc.save(owner,w,{kind:'create_type',name:'Board notes',fields:[{key:'title',name:'Title',kind:'text',ai:true},{key:'tag',name:'Tag',kind:'text',ai:true},{key:'extra',name:'Extra',kind:'number',ai:true}]})).objects[0].id as string;
 const scratch=(await sc.save(owner,w,{kind:'create_type',name:'Scratch list',fields:[{key:'label',name:'Label',kind:'text',ai:true}]})).objects[0].id as string;
 const content=(name:string,fields:string[],own:string[]=[],both=false)=>({name,format:'frontend-js',sourceAccess:'bindings',source:`return {html:'<h1>${name}</h1>',state:{route:input.route??null}};`,bindings:[{typeId:tables.contacts,fields},...(own.length?[{typeId:notes,fields:own}]:[]),...(both?[{typeId:scratch,fields:['label']}]:[])]});
 const unconfirmed=await prepare('save a new app, to be confirmed without the popup',owner,{kind:'save_component',projectId:null,content:content('No popup',['name'])});
 await h.op('save a new app without the installation popup',owner,'confirm_workspace_change',{workspaceId:w,previewId:unconfirmed.body.id,digest:unconfirmed.body.digest,confirmed:true});
 await h.op('discard the app that was not installed',owner,'discard_workspace_preview',{workspaceId:w,previewId:unconfirmed.body.id});
 const saved=await installApp(h,'save a new app',owner,w,{kind:'save_component',projectId:projects.operations,content:content('Contact board',['name','email','notes'],['title','tag','extra'],true)},{projectId:projects.operations});
 const board=saved.confirmed?.body.id as string;
 if(!board)throw new Error('The app was not saved: '+JSON.stringify(saved.confirmed?.body).slice(0,600));
 const revise=(name:string,fields:string[],own:string[])=>workspaceChange(h,name,owner,w,{kind:'save_component',projectId:projects.operations,componentId:board,expectedVersion:0,content:content('Contact board',fields,own)});
 const revision=async(name:string,fields:string[],own:string[],both=false)=>workspaceChange(h,name,owner,w,{kind:'save_component',projectId:projects.operations,componentId:board,expectedVersion:await version(board),content:content('Contact board',fields,own,both)});
 await revision('save a revision of the app (two empty fields are no longer used)',['name','email','notes'],['title'],true);
 await revise('save a revision, stale version',['name'],['title']);
 await prepare('save an app, field that does not exist',owner,{kind:'save_component',projectId:null,content:content('Broken board',['missing'])});
 await prepare('save an app, invalid content',owner,{kind:'save_component',projectId:null,content:{name:'',format:'pdf',source:''}});
 await prepare('save an app (member with limited access)',member,{kind:'save_component',projectId:null,content:{name:'Member notes',format:'markdown',source:'# Synthetic notes',bindings:[]}});
 await prepare('save an app, no access to the organization',outsider,{kind:'save_component',projectId:null,content:content('Outsider board',['name'])});
 await h.op('archived fields after the revision',owner,'list_archived_items',{workspaceId:w,kind:'fields',typeId:notes});
 const notesType=async()=>((await h.send(owner,'GET',`/api/workspaces/${w}/organization/archived?kind=tables`)).body.items as any[]).find(t=>t.id===notes)??((await h.send(owner,'GET',`/api/workspaces/${w}/types`)).body as any[]).find(t=>t.id===notes);
 const restored=await h.op('restore an archived field: prepare',owner,'prepare_change',{workspaceId:w,operation:{kind:'restore_archived_schema',typeId:notes,expectedVersion:(await notesType()).version,fields:['tag']}});
 await h.op('restore an archived field: commit',owner,'commit_change',{previewId:restored.body.id,digest:restored.body.digest,confirmed:true});
 await h.op('delete an archived field permanently',owner,'delete_archived_item',{workspaceId:w,kind:'field',id:notes,key:'extra',confirmed:true});
 await h.op('delete a field that is not archived',owner,'delete_archived_item',{workspaceId:w,kind:'field',id:notes,key:'title',confirmed:true});
 await revision('save a revision of the app (two tables are no longer used)',['name','email','notes'],[]);
 const archivedTables=await h.op('archived tables after the revision',owner,'list_archived_items',{workspaceId:w,kind:'tables'});
 await h.op('archived fields of a table that keeps a restored field',owner,'list_archived_items',{workspaceId:w,kind:'fields',typeId:notes});
 await h.op('delete a table that is not archived',owner,'delete_archived_item',{workspaceId:w,kind:'table',id:notes,confirmed:true});
 await h.op('delete an archived table permanently',owner,'delete_archived_item',{workspaceId:w,kind:'table',id:scratch,confirmed:true});
 void archivedTables;
 const copied=await installApp(h,'copy an app',owner,w,{kind:'copy_component',sourceComponentId:board,expectedVersion:await version(board),projectId:projects.oncology,copyAutomations:false,name:'Contact board (copy)'});
 const copy=copied.confirmed?.body.id as string;
 await prepare('copy an app, stale version',owner,{kind:'copy_component',sourceComponentId:board,expectedVersion:99,projectId:null,name:'Stale copy'});
 await prepare('copy an app (member, app they cannot open)',member,{kind:'copy_component',sourceComponentId:apps.calculator,expectedVersion:0,projectId:null,name:'Member copy'});
 await workspaceChange(h,'move an app to another project',owner,w,{kind:'move_component',componentId:copy,expectedVersion:await version(copy),projectId:projects.operations});
 await workspaceChange(h,'move an app out of every project',owner,w,{kind:'move_component',componentId:copy,expectedVersion:await version(copy),projectId:null});
 await workspaceChange(h,'app access: only some people, no assistants',owner,w,{kind:'set_component_access',componentId:copy,expectedVersion:await version(copy),allowedUsers:[member.actor.userId],ai:false});
 await workspaceChange(h,'app access: everyone again',owner,w,{kind:'set_component_access',componentId:copy,expectedVersion:await version(copy),allowedUsers:null,ai:true});
 await prepare('app access (member, not allowed)',member,{kind:'set_component_access',componentId:apps.tracker,expectedVersion:await version(apps.tracker),allowedUsers:null,ai:true});
 await workspaceChange(h,'archive an app',owner,w,{kind:'archive_component',componentId:copy,expectedVersion:await version(copy),archived:true});
 await prepare('archive an app, unknown app',owner,{kind:'archive_component',componentId:w,expectedVersion:0,archived:true});
 await prepare('unknown change kind',owner,{kind:'launch_rocket'});

 // Records edited from an app (record form of a tracker, and the app's delete).
 const tracker=await component(h,owner,w,apps.tracker);
 const fromApp=(changes:any[],more:object={})=>({kind:'apply_component_records',componentId:apps.tracker,expectedVersion:tracker.version,changes,...more});
 await workspaceChange(h,'add a record from an app',owner,w,fromApp([{kind:'create_record',typeId:tables.studies,data:{title:'SYN-300 added from the tracker',phase:'Phase 3',status:'Planned',budget:750000}}]));
 await workspaceChange(h,'add a record from an app (member with limited access)',member,w,fromApp([{kind:'create_record',typeId:tables.studies,data:{title:'SYN-301 added by the member',phase:'Phase 1'}}]));
 await workspaceChange(h,'edit and delete records from an app',owner,w,fromApp([{kind:'update_record',recordId:records.studies[1],expectedVersion:0,data:{status:'Closed',enrolment:55}},{kind:'archive_record',recordId:records.studies[8],expectedVersion:0}]));
 await workspaceChange(h,'add a record from an app, validation error',owner,w,fromApp([{kind:'create_record',typeId:tables.studies,data:{phase:'Phase 9'}}]));
 await prepare('add a record from an app, table the app does not use',owner,fromApp([{kind:'create_record',typeId:tables.salaries,data:{employee:'Employee 9'}}]));
 await prepare('add a record from an app, stale app version',owner,fromApp([{kind:'create_record',typeId:tables.studies,data:{title:'Stale'}}],{expectedVersion:tracker.version+3}));
 await workspaceChange(h,'add a record from an app (colleague, a full member)',colleague,w,fromApp([{kind:'create_record',typeId:tables.studies,data:{title:'From the colleague'}}]));

 // Confirm and discard, on their own. approve_workspace_change is the same website route with an installation choice.
 const waiting=await prepare('prepare, to be discarded',owner,{kind:'create_node',nodeKind:'project',name:'Never saved'});
 const ask=(more:object={})=>({workspaceId:w,previewId:waiting.body.id,digest:waiting.body.digest,confirmed:true,...more});
 await h.op('pending previews hold the prepared change',owner,'list_pending_app_changes',{workspaceId:w});
 await h.op('confirm, wrong digest',owner,'confirm_workspace_change',ask({digest:'f'.repeat(64)}));
 await h.op('confirm, malformed digest',owner,'confirm_workspace_change',ask({digest:'abc'}));
 await h.op('confirm, without confirmation',owner,'confirm_workspace_change',ask({confirmed:false}));
 await h.op('confirm, by someone else',member,'confirm_workspace_change',ask());
 await h.op('confirm, no access to the organization',outsider,'confirm_workspace_change',ask());
 await h.op('discard, by someone else',member,'discard_workspace_preview',{workspaceId:w,previewId:waiting.body.id});
 await h.op('discard',owner,'discard_workspace_preview',{workspaceId:w,previewId:waiting.body.id,digest:waiting.body.digest});
 await h.op('discard a second time',owner,'discard_workspace_preview',{workspaceId:w,previewId:waiting.body.id});
 await h.op('confirm a discarded preview',owner,'confirm_workspace_change',ask());
 await h.op('confirm a second time (same receipt)',owner,'confirm_workspace_change',{workspaceId:w,previewId:made.prepared.body.id,digest:made.prepared.body.digest,confirmed:true});
 await h.op('confirm, unknown preview',owner,'confirm_workspace_change',ask({previewId:randomUUID()}));
 await h.op('discard, unknown preview',owner,'discard_workspace_preview',{workspaceId:w,previewId:randomUUID()});
};
