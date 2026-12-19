// Access: the access directory and grid, assistant levels, app roles and access requests, and sharing an app
// (e-mail invitation or public link) through the app-services review.
import {AccessGrid} from '../../src/domain/access-grid.js';
import {assistant,component,type Area} from './flows.js';

export const access:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,w,w2,apps,tables}=sc,W=`/api/workspaces/${w}`;
 await h.op('access directory (owner of one organization, viewer in another)',owner,'read_access_directory',{});
 await h.op('access directory (member)',member,'read_access_directory',{});
 await h.op('access directory, signed out',null,'read_access_directory',{});

 // The grid: one subject at a time (a person, everyone, or an assistant).
 const grid=await h.op('grid, own access (owner)',owner,'read_access_grid',{workspaceId:w});
 await h.op('grid, the member',owner,'read_access_grid',{workspaceId:w,subject:member.actor.userId});
 await h.op('grid, everyone',owner,'read_access_grid',{workspaceId:w,subject:'all'});
 await h.op('grid, ChatGPT',owner,'read_access_grid',{workspaceId:w,subject:'chatgpt'});
 await h.op('grid, Claude',owner,'read_access_grid',{workspaceId:w,subject:'claude'});
 await h.op('grid, read by the member',member,'read_access_grid',{workspaceId:w});
 await h.op('grid, member asks about another person',member,'read_access_grid',{workspaceId:w,subject:owner.actor.userId});
 await h.op('grid, unknown subject',owner,'read_access_grid',{workspaceId:w,subject:w});
 await h.op('grid, no access to the organization',outsider,'read_access_grid',{workspaceId:w});
 await h.op('grid, organization where the owner is a viewer',owner,'read_access_grid',{workspaceId:w2});
 const row=(kind:string,resourceId:string)=>grid.body.rows.find((r:any)=>r.kind===kind&&r.resourceId===resourceId&&!r.field);
 const change=(subject:string,kind:string,resourceId:string,read:boolean,write:boolean)=>({subject,kind,resourceId,read,write});
 const version=async()=>(await h.send(owner,'GET',`${W}/access-grid`)).body.version;
 if(!row('table',tables.contacts)||!row('tool',apps.tracker))throw new Error('The access grid no longer lists the seeded table and app');
 await h.op('save grid: member may view but not edit a table',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:grid.body.version,changes:[change(member.actor.userId,'table',tables.contacts,true,false)]}});
 await h.op('save grid, stale version',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:grid.body.version,changes:[change(member.actor.userId,'table',tables.contacts,true,true)]}});
 await h.op('save grid: several changes (an assistant and a person)',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:await version(),changes:[change('claude','table',tables.salaries,false,false),change(member.actor.userId,'table',tables.companies,true,false)]}});
 await h.op('save grid: an app whose source was not reviewed for scoped sharing',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:await version(),changes:[change('all','tool',apps.calculator,true,false)]}});
 await h.op('save grid, editing without viewing',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:await version(),changes:[change(member.actor.userId,'table',tables.contacts,false,true)]}});
 await h.op('save grid, no changes',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:await version(),changes:[]}});
 await h.op('save grid, unknown resource',owner,'save_access_grid',{workspaceId:w,batch:{expectedVersion:await version(),changes:[change(member.actor.userId,'table',w,true,true)]}});
 await h.op('save grid (member, not allowed)',member,'save_access_grid',{workspaceId:w,batch:{expectedVersion:await version(),changes:[change(member.actor.userId,'table',tables.contacts,true,true)]}});
 await h.op('grid, the member after the change',owner,'read_access_grid',{workspaceId:w,subject:member.actor.userId});
 // A change prepared by an assistant (the MCP tool save_access_grid) waits as a draft that the website reads.
 const draft=await h.as(assistant(owner,'claude'),async a=>new AccessGrid(h.db).prepare(a,w,{expectedVersion:await version(),changes:[change(member.actor.userId,'table',tables.contacts,true,true)]})) as any;
 await h.op('grid draft prepared by an assistant',owner,'read_access_grid_draft',{workspaceId:w,reviewId:draft.reviewId});
 await h.op('grid draft, read by the member',member,'read_access_grid_draft',{workspaceId:w,reviewId:draft.reviewId});
 await h.op('grid draft, unknown review',owner,'read_access_grid_draft',{workspaceId:w,reviewId:w});
 await h.op('effective access (owner)',owner,'read_effective_access',{workspaceId:w});
 await h.op('effective access (member)',member,'read_effective_access',{workspaceId:w});
 await h.op('sharing members (owner)',owner,'list_project_sharing_members',{workspaceId:w});
 await h.op('sharing members (member)',member,'list_project_sharing_members',{workspaceId:w});
 await h.op('sharing members, no access to the organization',outsider,'list_project_sharing_members',{workspaceId:w});

 // Assistant levels: the organization maximum and a person's own limit.
 await h.op('assistant levels (owner)',owner,'read_assistant_levels',{workspaceId:w});
 await h.op('assistant levels (member)',member,'read_assistant_levels',{workspaceId:w});
 await h.op('assistant levels, no access to the organization',outsider,'read_assistant_levels',{workspaceId:w});
 await h.op('organization maximum for Claude',owner,'set_assistant_maximum',{workspaceId:w,assistant:'claude',data:'view',apps:'edit'});
 await h.op('organization maximum, blocked',owner,'set_assistant_maximum',{workspaceId:w,assistant:'chatgpt',data:'blocked',apps:'blocked'});
 await h.op('organization maximum (member, not allowed)',member,'set_assistant_maximum',{workspaceId:w,assistant:'claude',data:'edit',apps:'edit'});
 await h.op('organization maximum, unknown level',owner,'set_assistant_maximum',{workspaceId:w,assistant:'claude',data:'admin',apps:'edit'});
 await h.op('own limit for Claude (member)',member,'set_my_assistant_limit',{workspaceId:w,assistant:'claude',data:'blocked',apps:'view'});
 await h.op('own limit above the organization maximum',member,'set_my_assistant_limit',{workspaceId:w,assistant:'claude',data:'edit',apps:'edit'});
 await h.op('own limit, unknown assistant',owner,'set_my_assistant_limit',{workspaceId:w,assistant:'gemini',data:'view',apps:'view'});
 await h.op('assistant levels (member, after the changes)',member,'read_assistant_levels',{workspaceId:w});

 // App roles and the team default.
 await h.op('app people (owner)',owner,'read_app_members',{workspaceId:w,appId:apps.tracker});
 await h.op('app people (member with an editor role)',member,'read_app_members',{workspaceId:w,appId:apps.tracker});
 await h.op('app people, app the member cannot open',member,'read_app_members',{workspaceId:w,appId:apps.calculator});
 await h.op('app people, unknown app',owner,'read_app_members',{workspaceId:w,appId:w});
 await h.op('set role: colleague becomes viewer',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'viewer'});
 await h.op('set role: raise to owner',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'owner'});
 await h.op('set role: lower to editor',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'editor'});
 await h.op('set role: remove',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'none'});
 await h.op('set role (editor grants beyond their own role)',member,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'owner'});
 await h.op('set role, person outside the organization',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:outsider.actor.userId,role:'viewer'});
 await h.op('set role, unknown role',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'admin'});
 await h.op('set role: give a removed person a role again',owner,'set_app_role',{workspaceId:w,appId:apps.tracker,userId:colleague.actor.userId,role:'editor'});
 await h.op('team default: viewer',owner,'set_app_team_default',{workspaceId:w,appId:apps.directory,role:'viewer'});
 await h.op('team default: none',owner,'set_app_team_default',{workspaceId:w,appId:apps.directory,role:'none'});
 await h.op('team default (member, not allowed)',member,'set_app_team_default',{workspaceId:w,appId:apps.tracker,role:'editor'});
 await h.op('team default, owner is not a team role',owner,'set_app_team_default',{workspaceId:w,appId:apps.tracker,role:'owner'});

 // Access requests: the member asks, people who may grant the role answer; the first answer counts.
 const R=`${W}/apps/${apps.calculator}/access-requests`,ASK='POST /api/workspaces/:w/apps/:appId/access-requests',ONE='GET /api/workspaces/:w/apps/:appId/access-requests/:requestId',DECIDE='POST /api/workspaces/:w/apps/:appId/access-requests/:requestId';
 await h.op('access requests, none yet (owner)',owner,'read_app_access_requests',{workspaceId:w,appId:apps.calculator});
 await h.rest('ask for access, role not requestable',member,ASK,R,{role:'owner'});
 const asked=await h.rest('ask for access',member,ASK,R,{role:'viewer',note:'Synthetic request: please let me see the calculator'});
 await h.rest('ask for access again while one is pending',member,ASK,R,{role:'editor'});
 await h.rest('ask for access (already an owner)',owner,ASK,R,{role:'viewer'});
 await h.rest('ask for access, person outside the organization',outsider,ASK,R,{role:'viewer'});
 await h.rest('access requests, as the person who asked',member,'GET /api/workspaces/:w/apps/:appId/access-requests',R);
 await h.op('access requests, one open (owner)',owner,'read_app_access_requests',{workspaceId:w,appId:apps.calculator});
 await h.rest('one access request (owner)',owner,ONE,`${R}/${asked.body.id}`);
 await h.rest('one access request (the person who asked)',member,ONE,`${R}/${asked.body.id}`);
 await h.rest('one access request (someone who may not answer it)',colleague,ONE,`${R}/${asked.body.id}`);
 await h.rest('one access request, unknown',owner,ONE,`${R}/${w}`);
 await h.rest('answer a request (the person who asked)',member,DECIDE,`${R}/${asked.body.id}`,{approve:true});
 await h.op('approve a request',owner,'decide_app_access_request',{workspaceId:w,appId:apps.calculator,requestId:asked.body.id,approve:true});
 await h.op('answer a request that was already answered',owner,'decide_app_access_request',{workspaceId:w,appId:apps.calculator,requestId:asked.body.id,approve:false});
 const second=await h.send(member,'POST',`${W}/apps/${apps.directory}/access-requests`,{role:'editor'});
 if(!asked.body.id||!second.body.id)throw new Error('The access requests were not created');
 await h.op('decline a request',owner,'decide_app_access_request',{workspaceId:w,appId:apps.directory,requestId:second.body.id,approve:false});
 await h.op('answer a request, invalid body',owner,'decide_app_access_request',{workspaceId:w,appId:apps.directory,requestId:second.body.id});
 await h.op('access requests, after the answers',owner,'read_app_access_requests',{workspaceId:w,appId:apps.calculator});

 // Sharing an app outside the organization: prepare a review, read it, confirm it, list and revoke.
 // (An app must have reviewed source access, `bindings`, to be shared: the directory app has.)
 const app=await component(h,owner,w,apps.directory),share=(more:object)=>({workspaceId:w,appId:apps.directory,appVersion:app.version,mode:'view',days:30,reviewedSource:true,...more});
 await h.op('app shares, none yet',owner,'list_app_shares',{workspaceId:w,appId:apps.directory});
 const link=await h.op('prepare a public link',owner,'prepare_app_sharing',share({kind:'public'}));
 if(link.status!==200)throw new Error('The sharing review was not prepared: '+JSON.stringify(link.body));
 await h.op('read the sharing review',owner,'read_app_service_review',{workspaceId:w,reviewId:link.body.id});
 await h.op('read the sharing review (member)',member,'read_app_service_review',{workspaceId:w,reviewId:link.body.id});
 await h.op('confirm the sharing review, wrong digest',owner,'confirm_app_service_review',{workspaceId:w,reviewId:link.body.id,digest:'0'.repeat(64),confirmed:true});
 await h.op('confirm the public link',owner,'confirm_app_service_review',{workspaceId:w,reviewId:link.body.id,digest:link.body.digest,confirmed:true});
 await h.op('confirm the public link a second time',owner,'confirm_app_service_review',{workspaceId:w,reviewId:link.body.id,digest:link.body.digest,confirmed:true});
 await h.op('read the sharing review after confirmation',owner,'read_app_service_review',{workspaceId:w,reviewId:link.body.id});
 const invite=await h.op('prepare an e-mail invitation with edit rights',owner,'prepare_app_sharing',share({kind:'email',email:'external.reviewer@example.invalid',mode:'edit',days:7}));
 if(invite.status<300)await h.op('confirm the e-mail invitation',owner,'confirm_app_service_review',{workspaceId:w,reviewId:invite.body.id,digest:invite.body.digest,confirmed:true});
 await h.op('prepare sharing, app without reviewed source access',owner,'prepare_app_sharing',share({kind:'public',appId:apps.tracker,appVersion:(await component(h,owner,w,apps.tracker)).version}));
 await h.op('prepare sharing, e-mail missing',owner,'prepare_app_sharing',share({kind:'email'}));
 await h.op('prepare sharing, stale app version',owner,'prepare_app_sharing',share({kind:'public',appVersion:app.version+7}));
 await h.op('prepare sharing (member, not allowed)',member,'prepare_app_sharing',share({kind:'public'}));
 await h.op('prepare sharing, unknown app',owner,'prepare_app_sharing',share({kind:'public',appId:w}));
 const shares=await h.op('app shares (owner)',owner,'list_app_shares',{workspaceId:w,appId:apps.directory});
 await h.op('app shares (member)',member,'list_app_shares',{workspaceId:w,appId:apps.directory});
 await h.op('read a review, unknown',owner,'read_app_service_review',{workspaceId:w,reviewId:w});
 if(Array.isArray(shares.body)&&shares.body[0]){
  await h.op('revoke a share (member, not allowed)',member,'revoke_app_share',{workspaceId:w,shareId:shares.body[0].id});
  await h.op('revoke a share',owner,'revoke_app_share',{workspaceId:w,shareId:shares.body[0].id});
  await h.op('revoke a share a second time',owner,'revoke_app_share',{workspaceId:w,shareId:shares.body[0].id});
 }
 await h.op('revoke a share, unknown',owner,'revoke_app_share',{workspaceId:w,shareId:w});
 await h.op('app shares, after revoking',owner,'list_app_shares',{workspaceId:w,appId:apps.directory});
};
