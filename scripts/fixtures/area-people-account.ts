// Session and account endpoints (appendix A §3a) and people of a workspace (§3b): the signed-in user, configuration,
// profile, subscription, support, workspaces, members, organization owners, removal and invitations.
import type {Area} from './flows.js';

export const peopleAccount:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,invitee,w,w2,tables,apps}=sc,W=`/api/workspaces/${w}`;
 // Session.
 await h.rest('me (owner of one organization, viewer in another)',owner,'GET /api/me','/api/me');
 await h.rest('me (member)',member,'GET /api/me','/api/me');
 await h.rest('me (person without an organization)',invitee,'GET /api/me','/api/me');
 await h.rest('me, signed out',null,'GET /api/me','/api/me');
 await h.rest('a write without the CSRF token',owner,'POST /api/account/profile','/api/account/profile',{firstName:'Olivia',lastName:'Owner'},{'X-CSRF-Token':''});
 await h.rest('a write with a wrong CSRF token',owner,'POST /api/account/profile','/api/account/profile',{firstName:'Olivia',lastName:'Owner'},{'X-CSRF-Token':'stale-token'});
 await h.rest('configuration (no session needed)',null,'GET /api/config','/api/config');
 await h.rest('configuration (signed in)',owner,'GET /api/config','/api/config');
 await h.rest('first-use bootstrap, person without an organization',invitee,'POST /api/account/initialize','/api/account/initialize',{});
 await h.rest('first-use bootstrap, person who has organizations',owner,'POST /api/account/initialize','/api/account/initialize',{});
 await h.rest('first-use bootstrap, signed out',null,'POST /api/account/initialize','/api/account/initialize',{});
 await h.rest('timing samples',owner,'POST /api/telemetry/ux','/api/telemetry/ux',{samples:[{metric:'open',ms:840,host:'web',width:'desktop'},{metric:'home',ms:120,host:'web',width:'phone',mode:'browser'}]});
 await h.rest('timing samples, invalid',owner,'POST /api/telemetry/ux','/api/telemetry/ux',{samples:[{metric:'scroll',ms:-1,host:'web',width:'desktop',page:'/apps'}]});
 await h.rest('old template list',owner,'GET /api/templates','/api/templates');

 // Account.
 await h.rest('save the profile name',member,'POST /api/account/profile','/api/account/profile',{firstName:'Marco',lastName:'Member-Rossi'});
 await h.rest('save the profile name, empty',member,'POST /api/account/profile','/api/account/profile',{firstName:' ',lastName:''});
 await h.rest('save the profile name, unknown key',member,'POST /api/account/profile','/api/account/profile',{firstName:'Marco',lastName:'Member',email:'other@example.invalid'});
 await h.rest('subscription (organization owner, no payment provider configured)',owner,'GET /api/account/subscription','/api/account/subscription');
 await h.rest('subscription (member, not an owner anywhere)',member,'GET /api/account/subscription','/api/account/subscription');
 await h.rest('subscription, signed out',null,'GET /api/account/subscription','/api/account/subscription');
 await h.rest('subscription checkout (no payment provider configured)',owner,'POST /api/account/subscription/:action','/api/account/subscription/checkout',{});
 await h.rest('subscription portal (no subscription)',owner,'POST /api/account/subscription/:action','/api/account/subscription/portal',{});
 await h.rest('subscription, unknown action',owner,'POST /api/account/subscription/:action','/api/account/subscription/cancel',{});
 await h.rest('subscription checkout (member)',member,'POST /api/account/subscription/:action','/api/account/subscription/checkout',{});
 await h.rest('support message',member,'POST /api/support','/api/support',{subject:'Synthetic question',message:'This is a synthetic support message.'});
 await h.rest('support message, empty',member,'POST /api/support','/api/support',{subject:'',message:''});
 await h.rest('create a workspace',colleague,'POST /api/workspaces','/api/workspaces',{name:'Carla Consulting'});
 await h.rest('create a workspace, name missing',colleague,'POST /api/workspaces','/api/workspaces',{name:''});
 await h.rest('create a workspace, no body',colleague,'POST /api/workspaces','/api/workspaces');
 await h.rest('me, after creating a workspace',colleague,'GET /api/me','/api/me');

 // Members.
 const M='GET /api/workspaces/:w/members',SET='POST /api/workspaces/:w/members';
 await h.rest('members (owner)',owner,M,`${W}/members`);
 await h.rest('members (member)',member,M,`${W}/members`);
 await h.rest('members, no access to the organization',outsider,M,`${W}/members`);
 await h.rest('members of an organization where the owner is a viewer',owner,M,`/api/workspaces/${w2}/members`);
 const access=(userId:string,more:object={})=>({userId,role:'editor',allowedTypes:null,ai:true,...more});
 await h.rest('set a member: viewer of two tables, no assistant',owner,SET,`${W}/members`,access(colleague.actor.userId,{role:'viewer',allowedTypes:[tables.companies,tables.studies],ai:false}));
 await h.rest('set a member: editor of everything',owner,SET,`${W}/members`,access(colleague.actor.userId));
 await h.rest('set a member: hidden fields (retired)',owner,SET,`${W}/members`,access(colleague.actor.userId,{hiddenFields:[`${tables.contacts}.notes`]}));
 await h.rest('add a person who has an account',owner,SET,`${W}/members`,access(invitee.actor.userId,{role:'viewer'}));
 await h.rest('set a member, unknown person',owner,SET,`${W}/members`,access(w));
 await h.rest('set a member, unknown role',owner,SET,`${W}/members`,access(colleague.actor.userId,{role:'owner'}));
 await h.rest('set a member, table of another organization',owner,SET,`${W}/members`,access(colleague.actor.userId,{allowedTypes:[tables.outsiderTable]}));
 await h.rest('set a member (member, not allowed)',member,SET,`${W}/members`,access(colleague.actor.userId));
 await h.rest('set the owner as a member',owner,SET,`${W}/members`,access(owner.actor.userId,{role:'viewer'}));

 // Organization owners.
 const ROLE='POST /api/workspaces/:w/members/:userId/organization-role',role=(id:string)=>`${W}/members/${id}/organization-role`;
 await h.rest('make a member an owner',owner,ROLE,role(colleague.actor.userId),{role:'owner'});
 await h.rest('members, with two owners',owner,M,`${W}/members`);
 await h.rest('make an owner a member again',owner,ROLE,role(colleague.actor.userId),{role:'member'});
 await h.rest('the last owner cannot step down',owner,ROLE,role(owner.actor.userId),{role:'member'});
 await h.rest('organization role (member, not allowed)',member,ROLE,role(member.actor.userId),{role:'owner'});
 await h.rest('organization role, person outside the organization',owner,ROLE,role(outsider.actor.userId),{role:'owner'});
 await h.rest('organization role, unknown role',owner,ROLE,role(colleague.actor.userId),{role:'admin'});

 // Invitations (the website joins through /api/invitation with the token of the link, §3d).
 const INV='/api/workspaces/:w/invitations',invitation=(more:object={})=>({label:'Synthetic reviewer',role:'viewer',accessRules:[],days:7,confirmed:true,...more});
 await h.rest('invitations, none',owner,`GET ${INV}`,`${W}/invitations`);
 await h.rest('what an invitation can grant',owner,`GET ${INV}/resources`,`${W}/invitations/resources`);
 await h.rest('what an invitation can grant (member, not allowed)',member,`GET ${INV}/resources`,`${W}/invitations/resources`);
 const made=await h.rest('create an invitation',owner,`POST ${INV}`,`${W}/invitations`,invitation());
 await h.rest('create an invitation with access rules',owner,`POST ${INV}`,`${W}/invitations`,invitation({label:'Synthetic editor',role:'editor',accessRules:[{kind:'table',resourceId:tables.salaries,read:'deny',write:'deny'},{kind:'tool',resourceId:apps.tracker,read:'inherit',write:'deny'}]}));
 const second=await h.rest('create an invitation limited to some tables',owner,`POST ${INV}`,`${W}/invitations`,invitation({label:'To be revoked',allowedTypes:[tables.companies],days:30}));
 await h.rest('create an invitation, without confirmation',owner,`POST ${INV}`,`${W}/invitations`,invitation({confirmed:false}));
 await h.rest('create an invitation, too long',owner,`POST ${INV}`,`${W}/invitations`,invitation({days:90}));
 await h.rest('create an invitation, column rule (retired)',owner,`POST ${INV}`,`${W}/invitations`,invitation({accessRules:[{kind:'column',resourceId:tables.contacts,field:'notes',read:'deny',write:'deny'}]}));
 await h.rest('create an invitation, resource of another organization',owner,`POST ${INV}`,`${W}/invitations`,invitation({accessRules:[{kind:'table',resourceId:tables.outsiderTable,read:'deny',write:'deny'}]}));
 await h.rest('create an invitation (member, not allowed)',member,`POST ${INV}`,`${W}/invitations`,invitation());
 await h.rest('invitations, three pending',owner,`GET ${INV}`,`${W}/invitations`);
 await h.rest('invitations (member, not allowed)',member,`GET ${INV}`,`${W}/invitations`);
 await h.rest('revoke an invitation',owner,`POST ${INV}/:id/revoke`,`${W}/invitations/${second.body.id}/revoke`,{});
 await h.rest('revoke an invitation a second time',owner,`POST ${INV}/:id/revoke`,`${W}/invitations/${second.body.id}/revoke`,{});
 await h.rest('revoke an invitation, unknown',owner,`POST ${INV}/:id/revoke`,`${W}/invitations/${w}/revoke`,{});
 const token={'X-Trialy-Invitation':String(made.body.path??'').split('#')[1]??''};
 await h.rest('read an invitation from its link',outsider,'GET /api/invitation','/api/invitation',undefined,token);
 await h.rest('read an invitation, unknown token',outsider,'GET /api/invitation','/api/invitation',undefined,{'X-Trialy-Invitation':'A'.repeat(43)});
 await h.rest('read an invitation, malformed token',outsider,'GET /api/invitation','/api/invitation',undefined,{'X-Trialy-Invitation':'short'});
 await h.rest('accept an invitation, without confirmation',outsider,'POST /api/invitation','/api/invitation',{},token);
 await h.rest('accept an invitation (someone who already has access)',member,'POST /api/invitation','/api/invitation',{confirmed:true},token);
 await h.rest('accept an invitation',outsider,'POST /api/invitation','/api/invitation',{confirmed:true},token);
 await h.rest('accept an invitation a second time',outsider,'POST /api/invitation','/api/invitation',{confirmed:true},token);
 await h.rest('accept an invitation that someone else accepted',colleague,'POST /api/invitation','/api/invitation',{confirmed:true},token);
 await h.rest('revoke an accepted invitation',owner,`POST ${INV}/:id/revoke`,`${W}/invitations/${made.body.id}/revoke`,{});
 await h.rest('invitations, after the answers',owner,`GET ${INV}`,`${W}/invitations`);
 await h.rest('members, after an invitation was accepted',owner,M,`${W}/members`);

 // Removing a person: the preview says what will happen, then the removal.
 const P='GET /api/workspaces/:w/members/:userId/removal',D='DELETE /api/workspaces/:w/members/:userId';
 await h.rest('removal preview: a guest who joined by invitation',owner,P,`${W}/members/${outsider.actor.userId}/removal`);
 await h.rest('removal preview: a member',owner,P,`${W}/members/${invitee.actor.userId}/removal`);
 await h.rest('removal preview (member, not allowed)',member,P,`${W}/members/${invitee.actor.userId}/removal`);
 await h.rest('removal preview, person outside the organization',owner,P,`${W}/members/${w}/removal`);
 await h.rest('removal preview, oneself',owner,P,`${W}/members/${owner.actor.userId}/removal`);
 await h.rest('remove a person (member, not allowed)',member,D,`${W}/members/${invitee.actor.userId}`);
 await h.rest('remove a person',owner,D,`${W}/members/${invitee.actor.userId}`);
 await h.rest('remove a person a second time',owner,D,`${W}/members/${invitee.actor.userId}`);
 await h.rest('remove the guest',owner,D,`${W}/members/${outsider.actor.userId}`);
 await h.rest('remove oneself',owner,D,`${W}/members/${owner.actor.userId}`);
 await h.rest('members, after the removals',owner,M,`${W}/members`);
};
