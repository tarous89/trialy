// The older prepare / commit / discard preview (prepare_change -> commit_change | discard_preview): one case per change
// kind the interface sends (appendix A §2b), with the refusals of each.
import {dataChange,type Area} from './flows.js';

export const previewsData:Area=async(h,sc)=>{
 const {owner,member,outsider,w,tables,records}=sc,W=`/api/workspaces/${w}`;
 const types=async()=>(await h.send(owner,'GET',`${W}/types`)).body as any[],type=async(id:string)=>(await types()).find(t=>t.id===id);
 const row=async(typeId:string,recordId:string)=>((await h.send(owner,'GET',`${W}/types/${typeId}/records?state=all&limit=100`)).body.rows as any[]).find(r=>r.id===recordId);
 const prepare=(name:string,who:typeof owner,operation:Record<string,any>)=>h.op(name,who,'prepare_change',{workspaceId:w,operation});

 // Records.
 const created=await dataChange(h,'create a record',owner,w,{kind:'create_record',typeId:tables.companies,data:{name:'Preview Company',stage:'Seed',funding:125000,headcount:3,founded:'2026-02-01',active:true}});
 const newId=created.committed?.body.objects?.[0]?.id as string;
 await dataChange(h,'create a record with relationships, a person and a document',owner,w,{kind:'create_record',typeId:tables.studies,data:{title:'SYN-200 preview study',phase:'Phase 1',status:'Planned',sponsor:records.companies[0],sites:[records.companies[4],records.companies[5]],lead:member.actor.userId,start_date:'2027-05-01',budget:900000,enrolment:40,blinded:true,protocol:sc.document.id}});
 await dataChange(h,'create a record (member)',member,w,{kind:'create_record',typeId:tables.studies,data:{title:'SYN-201 study added by the member',phase:'Phase 2',status:'Planned',sponsor:records.companies[1]}});
 await prepare('create a record, validation errors',owner,{kind:'create_record',typeId:tables.companies,data:{stage:'Series Z',funding:'much',headcount:-4,founded:'yesterday',website:'not a url'}});
 await prepare('create a record, duplicate of a unique value',owner,{kind:'create_record',typeId:tables.companies,data:{name:'Synthetic Company 01'}});
 await prepare('create a record, unknown field',owner,{kind:'create_record',typeId:tables.companies,data:{name:'Unknown Field Co',colour:'blue'}});
 await prepare('create a record, table hidden from the member',member,{kind:'create_record',typeId:tables.salaries,data:{employee:'Employee 9'}});
 await prepare('create a record, unknown table',owner,{kind:'create_record',typeId:w,data:{name:'x'}});
 await prepare('create a record, no access to the organization',outsider,{kind:'create_record',typeId:tables.companies,data:{name:'x'}});
 await prepare('unknown change kind',owner,{kind:'rename_everything'});
 await dataChange(h,'update a record',owner,w,{kind:'update_record',recordId:newId,expectedVersion:0,data:{headcount:5,stage:'Series A'},reason:'Synthetic correction'});
 await prepare('update a record, stale version',owner,{kind:'update_record',recordId:newId,expectedVersion:0,data:{headcount:6}});
 await prepare('update a record, unknown record',owner,{kind:'update_record',recordId:w,expectedVersion:0,data:{headcount:6}});
 await dataChange(h,'bulk import of records',owner,w,{kind:'bulk_records',changes:[{kind:'create_record',typeId:tables.companies,data:{name:'Imported Company A',stage:'Seed'}},{kind:'create_record',typeId:tables.companies,data:{name:'Imported Company B',stage:'Public',funding:2500000}},{kind:'update_record',recordId:newId,expectedVersion:1,data:{active:false}}]});
 await prepare('bulk import, one invalid row',owner,{kind:'bulk_records',changes:[{kind:'create_record',typeId:tables.companies,data:{name:'Imported Company C'}},{kind:'create_record',typeId:tables.companies,data:{stage:'Seed'}}]});
 await prepare('bulk import, empty',owner,{kind:'bulk_records',changes:[]});
 // Database page: edits and deletions of one table in one preview.
 const second=await row(tables.companies,records.companies[1]!),spare=await row(tables.companies,records.companies[12]!);
 await dataChange(h,'database changes: edit one row and delete another',owner,w,{kind:'database_changes',typeId:tables.companies,updates:[{kind:'update_record',recordId:second.id,expectedVersion:second.version,data:{headcount:99}}],deletions:[{recordId:spare.id,expectedVersion:spare.version}]});
 await prepare('database changes: delete a record that other records link to',owner,{kind:'database_changes',typeId:tables.companies,updates:[],deletions:[{recordId:records.companies[4],expectedVersion:0}]});
 await prepare('database changes (member, table they may not edit)',member,{kind:'database_changes',typeId:tables.contacts,updates:[{kind:'update_record',recordId:records.contacts[0],expectedVersion:0,data:{notes:'x'}}],deletions:[]});
 await prepare('database changes, stale row version',owner,{kind:'database_changes',typeId:tables.companies,updates:[{kind:'update_record',recordId:second.id,expectedVersion:second.version,data:{headcount:1}}],deletions:[]});

 // Tables: create, add and remove fields, restore an archived field, migrate.
 const field=(key:string,name:string,kind='text',more:object={})=>({key,name,kind,ai:true,...more});
 const table=await dataChange(h,'create a table',owner,w,{kind:'create_type',name:'Milestones',fields:[field('name','Name','text',{required:true}),field('due','Due','date'),field('study','Study','relationship',{targetTypeId:tables.studies,multiple:false}),field('cost','Cost','money'),field('done','Done','boolean')]});
 const milestones=table.committed?.body.objects?.[0]?.id as string;
 await dataChange(h,'create a table, name already used',owner,w,{kind:'create_type',name:'Milestones',fields:[field('name','Name')]});
 await prepare('create a table, invalid fields',owner,{kind:'create_type',name:'Broken',fields:[field('Name','Name'),field('pick','Pick','select'),field('link','Link','relationship')]});
 await dataChange(h,'create a table (member)',member,w,{kind:'create_type',name:'Member table',fields:[field('name','Name')]});
 let current=await type(milestones);
 await dataChange(h,'update a table: add a field',owner,w,{kind:'update_type',typeId:milestones,expectedVersion:current.version,name:'Milestones',fields:[...current.fields,field('owner','Owner','person',{multiple:false}),field('risk','Risk','select',{options:['Low','Medium','High']})]});
 await prepare('update a table, stale version',owner,{kind:'update_type',typeId:milestones,expectedVersion:current.version,name:'Milestones',fields:current.fields});
 current=await type(milestones);
 await dataChange(h,'update a table: remove a field and rename the table',owner,w,{kind:'update_type',typeId:milestones,expectedVersion:current.version,name:'Study milestones',fields:current.fields.filter((f:any)=>f.key!=='cost')});
 await dataChange(h,'seed a row for the migration',owner,w,{kind:'create_record',typeId:milestones,data:{name:'First patient in',due:'2027-03-01',done:false}});
 current=await type(milestones);
 await dataChange(h,'migrate a table: change a field kind with a conversion',owner,w,{kind:'migrate_type',typeId:milestones,expectedVersion:current.version,name:'Study milestones',fields:current.fields.map((f:any)=>f.key==='done'?{key:'done_text',name:'Done (text)',kind:'text',ai:true}:f),mappings:{done_text:{from:'done',conversion:'text'}},reason:'Synthetic migration'});
 await prepare('migrate a table, unknown source field',owner,{kind:'migrate_type',typeId:milestones,expectedVersion:(await type(milestones)).version,name:'Study milestones',fields:(await type(milestones)).fields,mappings:{name:{from:'missing',conversion:'copy'}},reason:'Synthetic migration'});
 await prepare('migrate a table, no reason',owner,{kind:'migrate_type',typeId:milestones,expectedVersion:(await type(milestones)).version,name:'Study milestones',fields:(await type(milestones)).fields,mappings:{}});
 // (restore_archived_schema needs a field that an app stopped using: see previews-workspace.)
 await prepare('restore an archived field, nothing archived',owner,{kind:'restore_archived_schema',typeId:milestones,expectedVersion:(await type(milestones)).version,fields:['cost']});

 // Views and document controls.
 const config={columns:['title','phase','budget'],sort:{field:'budget',direction:'desc'},filters:[{field:'phase',operator:'equals',value:'Phase 2'}]};
 const view=await dataChange(h,'create a view',owner,w,{kind:'create_view',name:'Phase 2 by budget',typeId:tables.studies,viewKind:'table',config});
 await dataChange(h,'update a view',owner,w,{kind:'update_view',viewId:view.committed?.body.objects?.[0]?.id,expectedVersion:0,name:'Phase 2 calendar',typeId:tables.studies,viewKind:'calendar',config:{...config,dateField:'start_date'}});
 await prepare('create a view, unknown column',owner,{kind:'create_view',name:'Broken view',typeId:tables.studies,viewKind:'table',config:{columns:['missing'],filters:[]}});
 await dataChange(h,'document controls: folder, reviewer, expiry and linked record',owner,w,{kind:'document_controls',documentId:sc.document.document_id,expectedVersion:-1,linkedRecordId:records.studies[0],reviewerId:owner.actor.userId,expiresOn:'2028-01-01',folder:'Protocols'});
 await prepare('document controls, unknown document',owner,{kind:'document_controls',documentId:w,expectedVersion:-1,linkedRecordId:null,reviewerId:null,expiresOn:null,folder:''});

 // Commit and discard, on their own.
 const pending=await prepare('prepare, to be discarded',owner,{kind:'create_record',typeId:tables.contacts,data:{name:'Never Saved'}});
 await h.op('commit, wrong digest',owner,'commit_change',{previewId:pending.body.id,digest:'f'.repeat(64),confirmed:true});
 await h.op('commit, malformed digest',owner,'commit_change',{previewId:pending.body.id,digest:'abc',confirmed:true});
 await h.op('commit, without confirmation',owner,'commit_change',{previewId:pending.body.id,digest:pending.body.digest,confirmed:false});
 await h.op('commit, by someone else',member,'commit_change',{previewId:pending.body.id,digest:pending.body.digest,confirmed:true});
 await h.op('discard, by someone else',member,'discard_preview',{previewId:pending.body.id});
 await h.op('discard',owner,'discard_preview',{previewId:pending.body.id});
 await h.op('discard a second time',owner,'discard_preview',{previewId:pending.body.id});
 await h.op('commit a discarded preview',owner,'commit_change',{previewId:pending.body.id,digest:pending.body.digest,confirmed:true});
 await h.op('commit a second time',owner,'commit_change',{previewId:created.prepared.body.id,digest:created.prepared.body.digest,confirmed:true});
 await h.op('commit, unknown preview',owner,'commit_change',{previewId:w,digest:'0'.repeat(64),confirmed:true});
 await h.op('discard, unknown preview',owner,'discard_preview',{previewId:w});
 // Dead or legacy kinds that the old server still accepts (sent only by files nothing imports, or by legacy mode).
 const policy=(await h.send(owner,'GET',`${W}/policy`)).body;
 await prepare('legacy kind: set_workspace_policy',owner,{kind:'set_workspace_policy',expectedVersion:policy.version??0,archived:false,legalHold:true,retentionUntil:'2030-01-01',reason:'Synthetic retention rule'}).then(r=>r.status<300?h.op('legacy kind: set_workspace_policy, discarded',owner,'discard_preview',{previewId:r.body.id}):r);
 await prepare('legacy kind: request_review',owner,{kind:'request_review',recordId:records.contacts[1],expectedVersion:0,reviewerId:owner.actor.userId,note:'Synthetic review request',dueOn:'2027-01-31'}).then(r=>r.status<300?h.op('legacy kind: request_review, discarded',owner,'discard_preview',{previewId:r.body.id}):r);
 await prepare('legacy kind: install_template',owner,{kind:'install_template',template:'unknown-template'});
 await prepare('legacy kind: adopt_template',owner,{kind:'adopt_template',template:'unknown-template',mapping:{}});
 await prepare('legacy kind: upgrade_template',owner,{kind:'upgrade_template',template:'unknown-template',expectedVersion:0});
};
