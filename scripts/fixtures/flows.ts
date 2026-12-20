// The two prepare-then-confirm flows of the interface, recorded step by step.
import {foundationClient} from '../../src/web/foundation-client.js';
import type {Harness,Person,Reply} from './harness.js';
import type {Scenario} from './scenario.js';

export type Area=(h:Harness,sc:Scenario)=>Promise<void>;
const confirmable=(r:Reply)=>r.status<300&&typeof r.body?.digest==='string';

/** prepare_workspace_change, then confirm_workspace_change when the preview was prepared. */
export async function workspaceChange(h:Harness,name:string,who:Person,workspaceId:string,operation:Record<string,any>){
 const prepared=await h.op(`${name}: prepare`,who,'prepare_workspace_change',{workspaceId,operation});
 const confirmed=confirmable(prepared)?await h.op(`${name}: confirm`,who,'confirm_workspace_change',{workspaceId,previewId:prepared.body.id,digest:prepared.body.digest,confirmed:true}):null;
 return {prepared,confirmed};
}
/** A new app is saved through the installation popup: prepare, read the installation step, then the person's approval
 * (approve_workspace_change) carries the choices made in the popup. */
export async function installApp(h:Harness,name:string,who:Person,workspaceId:string,operation:Record<string,any>,choices:Record<string,any>={}){
 const prepared=await h.op(`${name}: prepare`,who,'prepare_workspace_change',{workspaceId,operation});
 if(!confirmable(prepared))return {prepared,step:null,confirmed:null};
 const step=await h.op(`${name}: installation popup`,who,'read_app_installation',{workspaceId,previewId:prepared.body.id});
 const confirmed=await h.op(`${name}: approve`,who,'approve_workspace_change',{workspaceId,previewId:prepared.body.id,digest:prepared.body.digest,confirmed:true,installation:{stepDigest:step.body.digest,teamDefault:'editor',...choices}});
 return {prepared,step,confirmed};
}
/** prepare_change, then commit_change when the preview was prepared. */
export async function dataChange(h:Harness,name:string,who:Person,workspaceId:string,operation:Record<string,any>){
 const prepared=await h.op(`${name}: prepare`,who,'prepare_change',{workspaceId,operation});
 const committed=confirmable(prepared)?await h.op(`${name}: commit`,who,'commit_change',{previewId:prepared.body.id,digest:prepared.body.digest,confirmed:true}):null;
 return {prepared,committed};
}
/** The saved app as the interface reads it (not recorded): its current version is needed by most writes. */
export async function component(h:Harness,who:Person,workspaceId:string,componentId:string){
 return (await h.send(who,'GET',`/api/workspaces/${workspaceId}/organization/components/${componentId}`)).body.component;
}
/** The same person acting through an assistant connection (what an MCP tool call carries). Used only to seed what an
 * assistant prepared, so that the website operations that read or approve it have something to answer with. */
export const assistant=(who:Person,name:'chatgpt'|'claude'):Person=>({...who,label:`${who.label} via ${name}`,actor:{...who.actor,origin:'ai',assistant:name,connectionFamily:'fixture-connection',clientId:'fixture-client'}});
/** Not recorded: lets both assistants edit data and apps again, for areas that seed what an assistant prepared after
 * the Access area lowered the organization maximum. */
export async function allowAssistants(h:Harness,who:Person,workspaceId:string){
 const call=foundationClient(async(path,method='GET',body)=>(await h.send(who,method,path,body)).body);
 for(const name of ['chatgpt','claude']){
  await call('set_assistant_maximum',{workspaceId,assistant:name,data:'edit',apps:'edit'});
  const grid=await call('read_access_grid',{workspaceId,subject:name});
  const changes=grid.rows.filter((r:any)=>r.kind==='table'&&!r.field&&(!r.read||!r.write)).map((r:any)=>({subject:name,kind:'table',resourceId:r.resourceId,read:true,write:true}));
  if(changes.length)await call('save_access_grid',{workspaceId,batch:{expectedVersion:grid.version,changes}});
 }
}
