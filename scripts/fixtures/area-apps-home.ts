// Apps home: the account-wide list of projects and apps, card miniatures, archive, projects and the older Projects panel.
import {workspaceChange,component,type Area} from './flows.js';

export const appsHome:Area=async(h,sc)=>{
 const {owner,member,outsider,w,w2,apps,projects}=sc;
 // First paint and paging, as public/start.js and web/main.tsx request them.
 await h.rest('home, first paint (owner)',owner,'GET /api/account/home','/api/account/home');
 await h.rest('home, first paint (member)',member,'GET /api/account/home','/api/account/home');
 await h.rest('home, first paint (person outside the organization)',outsider,'GET /api/account/home','/api/account/home');
 await h.rest('home, GET with paging arguments',owner,'GET /api/account/home','/api/account/home?offset=0&limit=2&sort=name');
 await h.rest('home, GET with an unknown argument',owner,'GET /api/account/home','/api/account/home?page=2');
 await h.rest('home, signed out',null,'GET /api/account/home','/api/account/home');
 await h.rest('home, POST with filter arguments',owner,'POST /api/account/home','/api/account/home',{offset:0,limit:20,query:'',projectId:'',kind:'all',sort:'updated'});
 await h.op('home (owner)',owner,'read_account_home',{offset:0,limit:20,query:'',projectId:'',kind:'all',sort:'updated'});
 await h.op('home (member)',member,'read_account_home',{offset:0,limit:20,query:'',projectId:'',kind:'all',sort:'updated'});
 await h.op('home, search by name',owner,'read_account_home',{offset:0,limit:20,query:'calculator',projectId:'',kind:'all',sort:'name'});
 await h.op('home, one project',owner,'read_account_home',{offset:0,limit:20,query:'',projectId:projects.oncology,kind:'tracker',sort:'updated'});
 await h.op('home, second page of one',owner,'read_account_home',{offset:1,limit:1,query:'',projectId:'',kind:'all',sort:'name'});
 await h.op('home, nothing found',owner,'read_account_home',{offset:0,limit:20,query:'no such app',projectId:'',kind:'all',sort:'updated'});
 await h.op('home, invalid kind',owner,'read_account_home',{kind:'report'});
 await h.op('home revision (owner)',owner,'check_account_home',{});
 await h.op('home revision (member)',member,'check_account_home',{});
 await h.op('home revision, signed out',null,'check_account_home',{});
 const cards=[apps.tracker,apps.calculator,apps.directory].map(id=>({workspaceId:w,id}));
 await h.op('card miniatures (owner)',owner,'read_home_snapshots',{items:cards});
 await h.op('card miniatures (member)',member,'read_home_snapshots',{items:cards});
 await h.op('card miniatures, none asked',owner,'read_home_snapshots',{items:[]});
 await h.op('card miniatures, another organization',outsider,'read_home_snapshots',{items:cards});
 await h.op('card miniatures, too many',owner,'read_home_snapshots',{items:Array.from({length:41},()=>cards[0])});

 await h.op('projects (owner)',owner,'list_workspace_projects',{workspaceId:w});
 await h.op('projects (member)',member,'list_workspace_projects',{workspaceId:w});
 await h.op('projects, no access to the organization',outsider,'list_workspace_projects',{workspaceId:w});
 await h.op('projects, organization without projects',outsider,'list_workspace_projects',{workspaceId:w2});
 await h.op('projects, malformed workspace id',owner,'list_workspace_projects',{workspaceId:'not-an-id'});
 await h.op('apps (owner)',owner,'list_project_components',{workspaceId:w});
 await h.op('apps (member)',member,'list_project_components',{workspaceId:w});
 await h.op('apps of one project',owner,'list_project_components',{workspaceId:w,projectId:projects.oncology});
 await h.op('apps, no access to the organization',outsider,'list_project_components',{workspaceId:w});

 // Move an app between projects (one step, no preview). expectedVersion is the placement version that Home returns,
 // not the app's version; the old server refuses a move out of every project.
 const version=async(id:string)=>(await component(h,owner,w,id)).home_placement_version,move=(toolId:string,projectId:string|null,expectedVersion:number,more:object={confirmed:true})=>({workspaceId:w,toolId,source:'component',projectId,expectedVersion,...more});
 const before=await version(apps.calculator);
 await h.op('move app to another project',owner,'move_tool',move(apps.calculator,projects.oncology,before));
 await h.op('move app, stale version',owner,'move_tool',move(apps.calculator,projects.operations,before+50));
 await h.op('move app (member with an editor role on it)',member,'move_tool',move(apps.tracker,projects.operations,await version(apps.tracker)));
 await h.op('move app (member, app not visible to them)',member,'move_tool',move(apps.calculator,projects.operations,await version(apps.calculator)));
 await h.op('move app back',owner,'move_tool',move(apps.calculator,projects.operations,await version(apps.calculator)));
 await h.op('move app out of every project',owner,'move_tool',move(apps.calculator,null,await version(apps.calculator)));
 await h.op('move app, without confirmation',owner,'move_tool',move(apps.calculator,projects.oncology,0,{}));
 await h.op('move app, unknown app',owner,'move_tool',move(w,projects.oncology,0));

 // Archive: lists per kind, restore and permanent deletion.
 for(const kind of ['apps','tables','fields','automations'])await h.op(`archived ${kind} (owner)`,owner,'list_archived_items',{workspaceId:w,kind});
 await h.op('archived apps, count only',owner,'list_archived_items',{workspaceId:w,kind:'apps',summaryOnly:true});
 await h.op('archived apps, brief',owner,'list_archived_items',{workspaceId:w,kind:'apps',brief:true});
 await h.op('archived apps (member)',member,'list_archived_items',{workspaceId:w,kind:'apps'});
 await h.op('archived fields of one table',owner,'list_archived_items',{workspaceId:w,kind:'fields',typeId:sc.tables.companies});
 await h.op('archived, unknown kind',owner,'list_archived_items',{workspaceId:w,kind:'records'});
 const retired=await component(h,owner,w,apps.retired);
 await workspaceChange(h,'restore an archived app',owner,w,{kind:'archive_component',componentId:apps.retired,expectedVersion:retired?.version??1,archived:false});
 await workspaceChange(h,'archive an app',owner,w,{kind:'archive_component',componentId:apps.retired,expectedVersion:(await component(h,owner,w,apps.retired))?.version??2,archived:true});
 await h.op('delete archived app (member, not allowed)',member,'delete_archived_item',{workspaceId:w,kind:'app',id:apps.retired,confirmed:true});
 await h.op('delete archived app, without confirmation',owner,'delete_archived_item',{workspaceId:w,kind:'app',id:apps.retired});
 await h.op('delete an app that is not archived',owner,'delete_archived_item',{workspaceId:w,kind:'app',id:apps.calculator,confirmed:true});
 await h.op('delete archived app',owner,'delete_archived_item',{workspaceId:w,kind:'app',id:apps.retired,confirmed:true});
 await h.op('delete archived app, already deleted',owner,'delete_archived_item',{workspaceId:w,kind:'app',id:apps.retired,confirmed:true});

 // Older Projects panel (reachable only in legacy mode; recorded because the routes are kept).
 await h.op('project records',owner,'list_project_records',{workspaceId:w,projectId:projects.oncology,offset:0});
 await h.op('project records, unknown project',owner,'list_project_records',{workspaceId:w,projectId:w,offset:0});
 await h.op('project relationships',owner,'list_project_relationships',{workspaceId:w,projectId:projects.oncology,offset:0});
 await h.op('capture scopes (none)',owner,'list_maintenance_scopes',{workspaceId:w});
 await h.op('capture scopes (member)',member,'list_maintenance_scopes',{workspaceId:w});
 await h.op('stop a capture scope, unknown scope',owner,'revoke_maintenance_scope',{workspaceId:w,scopeId:w});
 await h.op('operational status (owner)',owner,'read_operational_status',{workspaceId:w});
 await h.op('operational status (member)',member,'read_operational_status',{workspaceId:w});
};
