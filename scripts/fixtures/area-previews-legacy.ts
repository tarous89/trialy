// Workspace change kinds of the older Projects panel (capture scopes, project records, record facts, table mappings,
// cross-table links) and the older `trialy-ui-v1` runtime. Reachable only in legacy mode; recorded because appendix A
// keeps the operations. The kinds that only an assistant sends are recorded too: they create what the panel then reads.
import {randomUUID} from 'node:crypto';
import {workspaceChange,component,type Area} from './flows.js';

export const previewsLegacy:Area=async(h,sc)=>{
 const {owner,member,w,tables,records,projects}=sc,O=`/api/workspaces/${w}/organization`;
 const prepare=(name:string,who:typeof owner,operation:Record<string,any>)=>h.op(name,who,'prepare_workspace_change',{workspaceId:w,operation});
 const node=async(id:string)=>((await h.send(owner,'GET',O)).body.nodes as any[]).find(n=>n.id===id);
 const row=async(typeId:string,id:string)=>((await h.send(owner,'GET',`/api/workspaces/${w}/types/${typeId}/records?state=all&limit=100`)).body.rows as any[]).find(r=>r.id===id);

 // Capture ("maintenance") scopes.
 const scope={projectId:projects.oncology,purpose:'Keep sponsor details current',inclusionCriteria:'Sponsors of synthetic studies',sourcePolicy:'Primary sources only',basis:'tracking',bindings:[{typeId:tables.companies,fields:['name','stage','funding']}],allowCreate:true,allowUpdate:true,maxChanges:10};
 // A scope lets assistants write, so the organization maximum decides: refused while ChatGPT may only view data.
 const levels=`/api/workspaces/${w}/assistant-levels/organization`;
 await h.send(owner,'POST',levels,{assistant:'chatgpt',data:'view',apps:'view'});
 await prepare('save a capture scope while assistants may only view data',owner,{kind:'save_scope',scope});
 for(const assistant of ['chatgpt','claude'])await h.send(owner,'POST',levels,{assistant,data:'edit',apps:'edit'});
 const savedScope=await workspaceChange(h,'save a capture scope',owner,w,{kind:'save_scope',scope});
 await prepare('save a capture scope, table listed twice',owner,{kind:'save_scope',scope:{...scope,bindings:[...scope.bindings,...scope.bindings]}});
 await prepare('save a capture scope (member with limited access)',member,{kind:'save_scope',scope});
 const scopes=await h.op('capture scopes',owner,'list_maintenance_scopes',{workspaceId:w});
 const scopeId=savedScope.confirmed?.body.id??scopes.body[0]?.id;
 await h.op('stop a capture scope (member with limited access)',member,'revoke_maintenance_scope',{workspaceId:w,scopeId});
 await h.op('stop a capture scope',owner,'revoke_maintenance_scope',{workspaceId:w,scopeId});
 await h.op('stop a capture scope a second time',owner,'revoke_maintenance_scope',{workspaceId:w,scopeId});
 await h.op('capture scopes, after stopping',owner,'list_maintenance_scopes',{workspaceId:w});

 // Records linked to a project.
 const company=await row(tables.companies,records.companies[2]!),other=await row(tables.companies,records.companies[3]!);
 await workspaceChange(h,'assistant-only kind: link records to a project',owner,w,{kind:'link_project_records',projectId:projects.oncology,expectedProjectVersion:(await node(projects.oncology)).version,records:[{recordId:company.id,expectedVersion:company.version},{recordId:other.id,expectedVersion:other.version}],reason:'Synthetic sponsors of this programme'});
 const linked=await h.op('project records, two linked',owner,'list_project_records',{workspaceId:w,projectId:projects.oncology,offset:0});
 await h.op('project records (member with limited access)',member,'list_project_records',{workspaceId:w,projectId:projects.oncology,offset:0});
 await h.op('project relationships, with linked records',owner,'list_project_relationships',{workspaceId:w,projectId:projects.oncology,offset:0});
 const link=linked.body.records?.[0]?.link;
 if(link){
  await workspaceChange(h,'unlink a record from a project',owner,w,{kind:'unlink_project_record',linkId:link.id,expectedVersion:link.version,reason:'Synthetic clean-up'});
  await prepare('unlink a record from a project, already unlinked',owner,{kind:'unlink_project_record',linkId:link.id,expectedVersion:link.version,reason:'Synthetic clean-up'});
 }
 await prepare('unlink a record from a project, unknown link',owner,{kind:'unlink_project_record',linkId:w,expectedVersion:0,reason:'Synthetic clean-up'});

 // Candidate values ("facts") of a record.
 const fact=(value:string)=>({kind:'record_fact',recordId:company.id,expectedVersion:company.version,field:'stage',value,sourceLabel:'Synthetic press release',rationale:'Possible newer funding stage'});
 await workspaceChange(h,'assistant-only kind: record a candidate value',owner,w,fact('Series B'));
 await workspaceChange(h,'assistant-only kind: record a second candidate value',owner,w,fact('Public'));
 const facts=await h.op('record facts, two candidates',owner,'list_record_facts',{workspaceId:w,recordId:company.id,offset:0});
 await h.op('record facts (member)',member,'list_record_facts',{workspaceId:w,recordId:company.id,offset:0});
 const [first,second]=(facts.body.facts??[]) as any[];
 if(first&&second){
  await workspaceChange(h,'use a candidate value',owner,w,{kind:'prefer_record_fact',factId:first.id,expectedVersion:(await row(tables.companies,company.id)).version,reason:'Confirmed by the sponsor'});
  await prepare('use a candidate value, stale record version',owner,{kind:'prefer_record_fact',factId:second.id,expectedVersion:company.version+40,reason:'Confirmed by the sponsor'});
  await workspaceChange(h,'retract a candidate value',owner,w,{kind:'retract_record_fact',factId:second.id,reason:'Source withdrawn'});
  await prepare('retract a candidate value, already retracted',owner,{kind:'retract_record_fact',factId:second.id,reason:'Source withdrawn'});
  await h.op('record facts, after the decisions',owner,'list_record_facts',{workspaceId:w,recordId:company.id,offset:0});
 }
 await prepare('retract a candidate value, unknown',owner,{kind:'retract_record_fact',factId:w,reason:'Source withdrawn'});

 // Table mappings and cross-table links: a second table that describes the same companies.
 const mirror=(await sc.save(owner,w,{kind:'create_type',name:'Conference companies',fields:[{key:'label',name:'Label',kind:'text',ai:true},{key:'booth',name:'Booth',kind:'number',ai:true}]})).objects[0].id as string;
 const mirrored=(await sc.save(owner,w,{kind:'create_record',typeId:mirror,data:{label:'Synthetic Co. 05',booth:12}})).objects[0].id as string;
 const pairs=[{sourceField:'label',preferredField:'name'}];
 await workspaceChange(h,'assistant-only kind: save a table mapping',owner,w,{kind:'save_table_mapping',sourceTypeId:mirror,preferredTypeId:tables.companies,name:'Company names',fieldPairs:pairs,rationale:'Both columns hold the organization name'});
 const mappings=await h.op('table mappings, one saved',owner,'list_table_mappings',{workspaceId:w,offset:0});
 const preferred=await row(tables.companies,records.companies[4]!);
 await workspaceChange(h,'assistant-only kind: link records across tables',owner,w,{kind:'link_cross_table_identity',sourceRecordId:mirrored,preferredRecordId:preferred.id,sourceVersion:0,preferredVersion:preferred.version,fieldPairs:pairs,rationale:'Same synthetic company under a shorter name'});
 const links=await h.op('cross-table links, one link',owner,'list_cross_table_links',{workspaceId:w,recordId:preferred.id,offset:0});
 await h.op('cross-table links (member)',member,'list_cross_table_links',{workspaceId:w,recordId:preferred.id,offset:0});
 const cross=links.body.links?.[0];
 if(cross){
  await workspaceChange(h,'copy linked values to the other record',owner,w,{kind:'propagate_linked_values',sourceRecordId:preferred.id,sourceVersion:preferred.version,fields:['name'],targets:[{recordId:mirrored,expectedVersion:0,linkId:cross.id,linkKind:'cross_table'}],reason:'Use the full company name'});
  await prepare('copy linked values, stale target version',owner,{kind:'propagate_linked_values',sourceRecordId:preferred.id,sourceVersion:preferred.version,fields:['name'],targets:[{recordId:mirrored,expectedVersion:0,linkId:cross.id,linkKind:'cross_table'}],reason:'Use the full company name'});
  await workspaceChange(h,'unlink records across tables',owner,w,{kind:'unlink_cross_table_identity',linkId:cross.id,expectedVersion:cross.version??0,reason:'Not the same company after all'});
 }
 await prepare('unlink records across tables, unknown link',owner,{kind:'unlink_cross_table_identity',linkId:w,expectedVersion:0,reason:'Not the same company after all'});
 const mapping=mappings.body.mappings?.[0];
 if(mapping)await workspaceChange(h,'remove a table mapping',owner,w,{kind:'revoke_table_mapping',mappingId:mapping.id,reason:'No longer needed'});
 await prepare('remove a table mapping, unknown',owner,{kind:'revoke_table_mapping',mappingId:w,reason:'No longer needed'});
 await h.op('table mappings, after removal',owner,'list_table_mappings',{workspaceId:w,offset:0});

 // Older `trialy-ui-v1` component: one live table block, and an edit of one cell.
 const source=JSON.stringify({runtime:'trialy-ui-v1',blocks:[{kind:'text',text:'Synthetic contact list'},{kind:'table',title:'Contacts',typeId:tables.contacts,fields:['name','email']}]});
 await prepare('save a new component in the older format (refused)',owner,{kind:'save_component',projectId:projects.operations,content:{name:'Legacy contact list',format:'trialy-ui',source,bindings:[{typeId:tables.contacts,fields:['name','email']}]}});
 // The format is kept only for existing items, so one is written as the older server would have stored it.
 const id=randomUUID();
 await h.setup.query("INSERT INTO workspace_components(id,workspace_id,project_id,name,format,source,bindings,source_access,created_by) VALUES($1,$2,$3,'Legacy contact list','trialy-ui',$4,$5,'bindings',$6)",[id,w,projects.operations,source,JSON.stringify([{typeId:tables.contacts,fields:['name','email']}]),owner.actor.userId]);
 {
  const rendered=await h.op('render a table block',owner,'render_project_component',{workspaceId:w,componentId:id,block:1,offset:0});
  await h.op('render a table block, second page',owner,'render_project_component',{workspaceId:w,componentId:id,block:1,offset:25});
  await h.op('render a block that is not a table',owner,'render_project_component',{workspaceId:w,componentId:id,block:0,offset:0});
  await h.op('render a block out of range',owner,'render_project_component',{workspaceId:w,componentId:id,block:30,offset:0});
  await h.op('render a table block (member with limited access)',member,'render_project_component',{workspaceId:w,componentId:id,block:1,offset:0});
  const cell=rendered.body.rows?.[0],version=(await component(h,owner,w,id)).version;
  if(cell){
   await workspaceChange(h,'edit one cell of an older component',owner,w,{kind:'edit_component_record',componentId:id,expectedVersion:rendered.body.componentVersion??version,recordId:cell.id,recordVersion:cell.version,field:'email',value:'edited.contact@example.invalid'});
   await prepare('edit one cell, stale record version',owner,{kind:'edit_component_record',componentId:id,expectedVersion:rendered.body.componentVersion??version,recordId:cell.id,recordVersion:cell.version,field:'email',value:'again@example.invalid'});
   await prepare('edit one cell, field the component does not show',owner,{kind:'edit_component_record',componentId:id,expectedVersion:rendered.body.componentVersion??version,recordId:cell.id,recordVersion:cell.version+1,field:'notes',value:'x'});
  }
 }
 await h.op('render a block, unknown component',owner,'render_project_component',{workspaceId:w,componentId:w,block:0,offset:0});
};
