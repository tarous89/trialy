import {appSections,sectionGrant} from './app-sections.js';
import {withReadMetadata} from '../db/read-metadata.js';
import {randomUUID,createHash} from 'node:crypto';
import {z} from 'zod';
import type {Database} from '../db/database.js';
import {id,fail,isAssistant,ASSISTANT_NAMES,type Actor,type Assistant} from '../shared/schema.js';
import {access,visibleFields} from './permissions.js';
import {rulesFor,resourceGrant,toolPolicy,assistantEnabled,connectionAssistant} from './effective-access.js';
import {AccessManagement,visibleAssistants} from './access-management.js';
import {Service} from './service.js';
import {assertColumnLoosens,hiddenKeys,hiddenFieldsOf,legacyRestrictions} from './legacy-restrictions.js';
import {WorkspaceFoundation} from '../workspace/service.js';
export const gridChange=z.object({subject:z.union([id,z.literal('all'),z.literal('chatgpt'),z.literal('claude')]),kind:z.enum(['project','tool','database','table','column','workflow','connection','app_section','external_send']),resourceId:id,field:z.string().max(64).optional(),read:z.boolean(),write:z.boolean()}).strict().refine(v=>v.read||!v.write,{message:'Editing requires viewing'});
export const gridBatch=z.object({expectedVersion:z.number().int().min(0),changes:z.array(gridChange).min(1).max(200)}).strict();
export type GridChange=z.infer<typeof gridChange>;
type State=boolean|'mixed';
const combine=(values:State[]):State=>!values.length?false:values.every(v=>v===true)?true:values.every(v=>v===false)?false:'mixed';
export const rowKey=(kind:string,id:string,field?:string)=>[kind,id,field??''].join(':');
/** A2, D1: a column row can only lift an older restriction. Returns the rule to save, or null when nothing changes; refuses a new or tighter one. */
function columnLift(rules:any[],hidden:string[],c:GridChange){
 const was=rules.find(r=>r.subject===c.subject&&r.kind==='column'&&r.resourceId===c.resourceId&&r.field===c.field),keep=(v?:string)=>v==='allow'?'allow':'inherit';
 const rule={kind:'column',resourceId:c.resourceId,...(c.field?{field:c.field}:{}),read:c.read?keep(was?.read):'deny',write:c.write?keep(was?.write):'deny'};
 assertColumnLoosens(rule,was,hiddenKeys(hidden,c.resourceId,c.field).length>0);return c.read?rule:null;
}
export class AccessGrid{
 constructor(private db:Database){}
 async directory(a:Actor){const result=[];for(const w of await new Service(this.db).workspaces(a)){const p=await access(this.db,a,w.id);result.push({id:w.id,name:w.name,owned:p.role==='owner'});}return {workspaces:result};}
 async read(a:Actor,w:string,subject=a.userId){return withReadMetadata(this.db,db=>new AccessGrid(db).readGrid(a,w,subject));}
 private async readGrid(a:Actor,w:string,subject=a.userId){
  const p=await access(this.db,a,w),manage=p.role==='owner',am=new AccessManagement(this.db);
  const overview=await am.overview(a,w),f=new WorkspaceFoundation(this.db);
  const people=manage?overview.people:[{id:a.userId,name:'You',role:p.role}];
  if(!manage&&subject!=='all'&&subject!==a.userId)fail(403,'owner_required','Only your own access is visible');
  if(manage&&subject!=='all'&&!isAssistant(subject)&&!people.some(x=>x.id===subject))fail(404,'not_found','Person unavailable');
  if(isAssistant(subject)&&!visibleAssistants(a).includes(subject))fail(404,'not_found','Connection unavailable');
  const selected=isAssistant(subject)?[subject]:subject==='all'?(people.filter(x=>x.role!=='owner').length?people.filter(x=>x.role!=='owner'):people).map(x=>x.id):[subject];
  const trees=await f.nodes(a,w),components=await f.components(a,w);
  const projects=trees.nodes.filter(n=>!n.effective_archived),tools=components.filter(c=>!c.archived&&!c.project_archived);
  const sectionApps=(await this.db.query('SELECT id,source FROM workspace_components WHERE workspace_id=$1 AND archived=false',[w])).rows;
  const automations=(await this.db.query("SELECT id,config->>'name' AS name,app_id,user_id FROM app_monitors WHERE workspace_id=$1 AND deleted_at IS NULL AND archived_with_app_at IS NULL AND archived_at IS NULL UNION ALL SELECT id,config->>'name' AS name,app_id,user_id FROM app_actions WHERE workspace_id=$1 AND deleted_at IS NULL AND archived_with_app_at IS NULL AND archived_at IS NULL",[w])).rows;
  // A2: a table added for an app follows each person's role on that app.
  const appTables=new Map<string,string>((await this.db.query('SELECT t.id,c.name FROM entity_types t JOIN workspace_components c ON c.id=t.origin_app_id WHERE t.workspace_id=$1',[w])).rows.map(r=>[r.id,r.name]));
  // D1: older column restrictions are listed for owners only; the names are restricted information.
  const allTables=manage?(await this.db.query('SELECT id,name,fields,archived_fields FROM entity_types WHERE workspace_id=$1',[w])).rows:[];
  const subjects:any[]=[];
  for(const s of selected){
   const actor:Actor={userId:isAssistant(s)?a.userId:s,origin:isAssistant(s)||!manage&&a.origin==='ai'?'ai':'human',...(s==='claude'||!isAssistant(s)&&!manage&&a.origin==='ai'&&a.assistant==='claude'?{assistant:'claude' as const}:{})};
   // Human policy allows owners to inspect an explicitly disabled connection without enabling it.
   const policy=await access(this.db,{...actor,origin:'human'},w),blocked=actor.origin==='ai'&&!assistantEnabled(policy,actor);
   const explanation=await am.explain(a,w,s),rows:any[]=[];
   const legacy=manage?legacyRestrictions(p.permission_rules,s,policy.role==='owner'?[]:await hiddenFieldsOf(this.db,w,s),allTables):[],frozen=new Set(legacy.map(x=>x.key));
   const add=(kind:string,resourceId:string,name:string,read:State,write:State,extra:any={})=>rows.push({key:rowKey(kind,resourceId,extra.field),kind,resourceId,name,read:blocked?false:read,write:blocked?false:write,canChange:manage&&(isAssistant(s)||policy.role!=='owner'),canChangeWrite:policy.role!=='inspector'&&(policy.role!=='viewer'||['project','tool','app_section','connection'].includes(kind)),...extra});
   for(const c of tools){let read=false,write=false;try{const t=await toolPolicy(this.db,actor,policy,c.id);read=t.grant.read;write=t.grant.write;if(c.bindings.length){const exposed=explanation.tables.flatMap((t:any)=>t.fields.flatMap((field:any)=>field.sources.filter((x:any)=>x.id===c.id)));read=read&&exposed.length>0;write=write&&exposed.some((x:any)=>x.write);}}catch{}add('tool',c.id,c.name,read,write,{parentId:c.project_id});for(const part of appSections(sectionApps.find(x=>x.id===c.id)??{})){const g=sectionGrant(policy,actor,c.id,part.id);add('app_section',c.id,part.name,read&&g.read,write&&g.write,{field:part.id,parentId:c.id,hint:'Inherits app access. Other authorized tabs or Database may expose the same records.'});}}
   for(const project of projects){const parents:string[]=[];let n=projects.find(x=>x.id===project.parent_id);while(n&&!parents.includes(n.id)){parents.push(n.id);n=projects.find(x=>x.id===n.parent_id);}const grant=resourceGrant(policy,actor,'project',project.id,parents);const children=rows.filter(r=>r.kind==='tool'&&r.parentId===project.id);add('project',project.id,project.name,children.length?combine(children.map(r=>r.read)):grant.read,children.length?combine(children.map(r=>r.write)):grant.write,{parentId:project.parent_id});}
   // Column rows stay readable; the only change they accept is lifting an older restriction.
   for(const table of explanation.tables){for(const field of table.fields){const lift=manage&&frozen.has(rowKey('column',table.id,field.key));add('column',table.id,field.name,field.read,field.write,{field:field.key,parentId:table.id,sources:field.sources,canChange:lift,canChangeWrite:lift,hint:lift?'Older column restriction. It can only be lifted.':'Per-column permissions are no longer offered.'});}
    const app=appTables.get(table.id);add('table',table.id,table.name,combine(table.fields.map((x:any)=>x.read)),combine(table.fields.map((x:any)=>x.write)),{parentId:w,...(app?{appName:app,hint:'Follows the role on '+app}:{})});}
   const tables=rows.filter(r=>r.kind==='table');add('database',w,'Database',tables.length?combine(tables.map(r=>r.read)):policy.direct_data!==false,tables.length?combine(tables.map(r=>r.write)):policy.direct_data!==false&&!['viewer','inspector'].includes(policy.role));
   // Send to people outside the workspace (external exchange): owners always; members only when granted. People only, never connections.
   if(!isAssistant(s)){const grant=policy.role==='owner'||!!(await this.db.query('SELECT external_send FROM workspace_access WHERE workspace_id=$1 AND user_id=$2',[w,actor.userId])).rows[0]?.external_send;add('external_send',w,'Send to people outside the workspace',grant,grant,{canChangeWrite:false,hint:policy.role==='owner'?'Owners can always invite people outside the workspace.':'Lets this person create exchange links and send emails from no-reply@mail.trialagents.com to people outside the workspace. One switch: view and edit are the same.'});}
   for(const automation of automations){const parent=rows.find(r=>r.kind==='tool'&&r.resourceId===automation.app_id);if(parent)add('automation',automation.id,automation.name,parent.read,automation.user_id===actor.userId&&parent.write,{parentId:automation.app_id,canChange:false,hint:'Inherits app access. Only its owner can manage this automation.'});}
   // One row per assistant. The ChatGPT row keeps its original key; the Claude row is keyed by field "claude".
   if(manage)for(const x of visibleAssistants(a)){if(isAssistant(s)&&x!==s)continue;const viaAi:Actor={...actor,origin:'ai',...(x==='claude'?{assistant:'claude' as const}:{})},enabled=isAssistant(s)?(x==='claude'?policy.claude_enabled:policy.ai_enabled):assistantEnabled(policy,viaAi);add('connection',w,ASSISTANT_NAMES[x],enabled,enabled&&!rulesFor(policy,viaAi).some(r=>r.kind==='connection'&&r.write==='deny'),{canChange:isAssistant(s)||!['owner','inspector'].includes(policy.role),...(x==='claude'?{field:'claude'}:{})});}
   subjects.push({id:s,rows,legacy,restrictions:rulesFor(policy,actor).filter(r=>r.read==='deny'||r.write==='deny').map(r=>({key:rowKey(r.kind,r.resourceId,r.kind==='connection'?(connectionAssistant(r)==='claude'?'claude':undefined):r.field),read:r.read==='deny',write:r.read==='deny'||r.write==='deny'}))});
  }
  const keys=[...new Set(subjects.flatMap(s=>s.rows.map((r:any)=>r.key)))];
  const rows=keys.map(key=>{const group=subjects.map(s=>s.rows.find((r:any)=>r.key===key)).filter(Boolean);const row={...group[0],read:combine(group.map(r=>r.read)),write:combine(group.map(r=>r.write)),canChange:group.some(r=>r.canChange),canChangeWrite:group.every(r=>r.canChangeWrite),sources:group.flatMap(r=>r.sources??[])};return row;}).filter(row=>manage||row.read!==false);
  return {workspaceId:w,name:p.name,version:p.access_version,canManage:manage,subject:manage?subject:a.userId,people:manage?people:[],restrictions:manage?subjects.flatMap(s=>s.restrictions):[],legacy:subjects.flatMap(s=>s.legacy),connections:manage?overview.connections:[],rows,tools:manage?tools.map(c=>({id:c.id,name:c.name,bindings:c.bindings})):[],message:manage?null:'You can use shared resources according to these permissions. Only the owner can change access.'};
 }
 async expand(a:Actor,w:string,input:unknown){const batch=gridBatch.parse(input),p=await access(this.db,a,w);if(p.role!=='owner')fail(403,'owner_required','Only the account owner can change access');if(p.access_version!==batch.expectedVersion)fail(409,'access_changed','Access changed. Refresh before saving.');const people=(await new AccessManagement(this.db).overview(a,w)).people.filter(x=>x.role!=='owner');const changes=batch.changes.flatMap(c=>c.subject==='all'?people.map(person=>({...c,subject:person.id})):[c]);if(!changes.length)fail(400,'no_people','There are no other users to update');if(changes.length>1000)fail(400,'change_limit','Select fewer users or rows');
  const columns=new Map<GridChange,any>();if(changes.some(c=>c.kind==='column')){const hidden=new Map<string,string[]>((await this.db.query('SELECT user_id,hidden_fields FROM workspace_access WHERE workspace_id=$1',[w])).rows.map(r=>[r.user_id,r.hidden_fields??[]]));for(const c of changes)if(c.kind==='column')columns.set(c as GridChange,columnLift(p.permission_rules??[],hidden.get(c.subject)??[],c as GridChange));}
  return {batch,changes,people,columns};}
 async prepare(a:Actor,w:string,input:unknown){const {batch}=await this.expand(a,w,input);await this.db.query('DELETE FROM workspace_previews WHERE user_id=$1 AND expires_at<now()',[a.userId]);if(Number((await this.db.query('SELECT count(*) AS n FROM workspace_previews WHERE user_id=$1',[a.userId])).rows[0].n)>=50)fail(429,'preview_limit','Too many pending previews');const reviewId=randomUUID(),body=JSON.stringify({operation:{kind:'access_grid'},batch}),digest=createHash('sha256').update(body).digest('hex');await this.db.query('INSERT INTO workspace_previews(id,workspace_id,user_id,body,digest) VALUES($1,$2,$3,$4,$5)',[reviewId,w,a.userId,body,digest]);return {reviewId};}
 async draft(a:Actor,w:string,reviewId:string){const p=await access(this.db,a,w);if(p.role!=='owner')fail(403,'owner_required','Only the owner can review access');const r=(await this.db.query("SELECT body FROM workspace_previews WHERE id=$1 AND workspace_id=$2 AND user_id=$3 AND expires_at>now()",[reviewId,w,a.userId])).rows[0];if(!r||r.body.operation?.kind!=='access_grid')fail(404,'not_found','Access review expired or unavailable');return gridBatch.parse(r.body.batch);}
 async save(a:Actor,w:string,input:unknown){if(a.origin!=='human')fail(403,'human_required','Save changes in your signed-in owner session');return this.db.transaction(async tx=>{await tx.query('SELECT id FROM workspaces WHERE id=$1 FOR UPDATE',[w]);const db:Database={query:tx.query.bind(tx),transaction:fn=>fn(tx),close:async()=>{}},grid=new AccessGrid(db),{batch,changes,people,columns}=await grid.expand(a,w,input),am=new AccessManagement(db);let version=batch.expectedVersion;
  for(const c of changes){const person=people.find(p=>p.id===c.subject);if(c.kind==='connection'){if(c.resourceId!==w)fail(400,'invalid_resource','Connection is outside this workspace');if(c.field!==undefined&&c.field!=='claude')fail(400,'invalid_resource','Unknown connection');const assistant:Assistant=isAssistant(c.subject)?c.subject:c.field==='claude'?'claude':'chatgpt';if(isAssistant(c.subject)&&c.subject!==(c.field==='claude'?'claude':c.subject))fail(400,'invalid_resource','Connection mismatch');const r=await am.update(a,w,{expectedVersion:version,subject:c.subject,[assistant]:c.read});version=r.version;const limits=await am.update(a,w,{expectedVersion:version,subject:c.subject,rule:{kind:'connection',resourceId:w,...(assistant==='claude'&&!isAssistant(c.subject)?{field:'claude'}:{}),read:'inherit',write:c.write?'inherit':'deny'}});version=limits.version;continue;}
   if(c.kind==='external_send'){if(c.resourceId!==w||isAssistant(c.subject))fail(400,'invalid_resource','This right applies to people in this workspace');const r=await am.update(a,w,{expectedVersion:version,subject:c.subject,externalSend:c.read});version=r.version;continue;}
   if(c.kind==='column'){const rule=columns.get(c as GridChange);if(rule){const r=await am.update(a,w,{expectedVersion:version,subject:c.subject,rule});version=r.version;}continue;}
   // Connection checkmarks restore inheritance; they never create an independent grant.
   const rule={kind:c.kind,resourceId:c.resourceId,...(c.field?{field:c.field}:{}),read:c.read?(isAssistant(c.subject)||c.kind==='app_section'?'inherit':'allow'):'deny',write:c.write?(isAssistant(c.subject)||c.kind==='app_section'?'inherit':'allow'):'deny'};
   if(c.write&&person?.role==='inspector')fail(403,'read_only_role','Inspectors are read-only');
   if(c.write&&person?.role==='viewer'&&['database','table','column','workflow'].includes(c.kind))fail(403,'editor_required','Direct database and workflow editing requires the Editor role');
   const r=await am.update(a,w,{expectedVersion:version,subject:c.subject,rule,...(c.kind==='database'&&c.read&&!isAssistant(c.subject)?{databaseBrowse:true}:{})});version=r.version;
  }return {saved:true,version};
 });}
}
