// Connectors: the editor's directory, the list, preparing and confirming a configuration, the credential, test calls
// from the Data tab, activity, saving a result into a table, disabling and removing.
// The recorder is offline and the old server's HTTP transport cannot be replaced without changing it: every real
// outbound request fails here (the host is a reserved .invalid name). One finished request is therefore seeded
// directly in the database, as tests/connectors.test.ts does, so that "save the result into a table" can answer.
import {randomBytes,randomUUID} from 'node:crypto';
import {component,type Area} from './flows.js';

export const connectors:Area=async(h,sc)=>{
 const {owner,member,colleague,outsider,w,tables,records,apps}=sc,C=`/api/workspaces/${w}/connectors`;
 const app=await component(h,owner,w,apps.directory);
 const operation=(more:object={})=>({id:'lookup',name:'Look up a company',method:'GET',path:'/companies',effect:'read',parameters:[{name:'company',kind:'text',required:true}],mappings:[{parameter:'company',typeId:tables.companies,field:'name'}],response:{format:'json',fields:['stage','funding']},users:[owner.actor.userId,colleague.actor.userId],apps:[app.id],aiEnabled:false,destinations:[{typeId:tables.companies,fields:['stage','funding']}],...more});
 const config=(more:object={})=>({name:'Synthetic registry',description:'A synthetic provider used only by the recorder',baseUrl:'https://registry.example.invalid',auth:{kind:'bearer'},managers:[colleague.actor.userId],operations:[operation(),operation({id:'notify',name:'Send a note',method:'POST',path:'/notes',effect:'write',parameters:[{name:'note',kind:'text',required:true}],mappings:[],response:{format:'text',fields:[]},destinations:[]})],...more});

 await h.op('directory for the connector editor',owner,'connector_directory',{workspaceId:w});
 await h.op('directory (member with limited access)',member,'connector_directory',{workspaceId:w});
 await h.op('directory (colleague, a full member)',colleague,'connector_directory',{workspaceId:w});
 await h.op('directory, no access to the organization',outsider,'connector_directory',{workspaceId:w});
 await h.op('connectors, none yet',owner,'list_connectors',{workspaceId:w,offset:0,query:''});

 // Create: prepare a review, read it, confirm it.
 await h.op('prepare a connector, address that is not an HTTPS origin',owner,'prepare_connector',{workspaceId:w,config:config({baseUrl:'http://registry.example.invalid/path'})});
 await h.op('prepare a connector, input without a declared parameter',owner,'prepare_connector',{workspaceId:w,config:config({operations:[operation({parameters:[]})]})});
 await h.op('prepare a connector (colleague: only an owner creates)',colleague,'prepare_connector',{workspaceId:w,config:config()});
 await h.op('prepare a connector (member with limited access)',member,'prepare_connector',{workspaceId:w,config:config()});
 const prepared=await h.op('prepare a connector',owner,'prepare_connector',{workspaceId:w,config:config()});
 const reviewId=prepared.body.reviewId,digest=prepared.body.digest;
 await h.op('read a connector review',owner,'read_connector_review',{workspaceId:w,reviewId});
 await h.op('read a connector review (someone else)',colleague,'read_connector_review',{workspaceId:w,reviewId});
 await h.op('read a connector review, unknown',owner,'read_connector_review',{workspaceId:w,reviewId:w});
 await h.op('confirm a connector review, wrong digest',owner,'confirm_connector_review',{workspaceId:w,reviewId,digest:'0'.repeat(64)});
 const saved=await h.op('confirm a connector review',owner,'confirm_connector_review',{workspaceId:w,reviewId,digest});
 await h.op('confirm a connector review twice',owner,'confirm_connector_review',{workspaceId:w,reviewId,digest});
 const connectionId=saved.body.id as string;if(!connectionId)throw new Error('The connector was not saved: '+JSON.stringify(saved.body));
 await h.op('connectors',owner,'list_connectors',{workspaceId:w,offset:0,query:''});
 await h.op('connectors, search',owner,'list_connectors',{workspaceId:w,offset:0,query:'registry'});
 await h.op('connectors, nothing found',owner,'list_connectors',{workspaceId:w,offset:0,query:'zzzz'});
 await h.op('connectors (colleague, a manager)',colleague,'list_connectors',{workspaceId:w,offset:0,query:''});
 await h.op('connectors (member with limited access)',member,'list_connectors',{workspaceId:w,offset:0,query:''});
 await h.op('one connector, no credential yet',owner,'read_connector',{workspaceId:w,connectionId});
 await h.op('one connector (colleague, a manager)',colleague,'read_connector',{workspaceId:w,connectionId});
 await h.op('one connector (member with limited access)',member,'read_connector',{workspaceId:w,connectionId});
 await h.op('one connector, unknown',owner,'read_connector',{workspaceId:w,connectionId:w});
 await h.op('directory once a connector exists (colleague, a manager)',colleague,'connector_directory',{workspaceId:w});

 // Credential. The storage key is generated for this run only; the "secret" is an obviously synthetic word.
 const version=async()=>(await h.send(owner,'GET',`${C}/${connectionId}`)).body.version as number;
 delete process.env.CONNECTOR_ENCRYPTION_KEY;
 await h.op('set the credential, credential storage not configured',owner,'replace_connector_credential',{workspaceId:w,connectionId,expectedVersion:await version(),secret:'synthetic-not-a-secret'});
 process.env.CONNECTOR_ENCRYPTION_KEY=randomBytes(32).toString('base64');
 await h.op('set the credential, stale version',owner,'replace_connector_credential',{workspaceId:w,connectionId,expectedVersion:await version()+3,secret:'synthetic-not-a-secret'});
 await h.op('set the credential, empty',owner,'replace_connector_credential',{workspaceId:w,connectionId,expectedVersion:await version(),secret:''});
 await h.op('set the credential (member with limited access)',member,'replace_connector_credential',{workspaceId:w,connectionId,expectedVersion:await version(),secret:'synthetic-not-a-secret'});
 await h.op('set the credential',owner,'replace_connector_credential',{workspaceId:w,connectionId,expectedVersion:await version(),secret:'synthetic-not-a-secret'});
 await h.op('rotate the credential (colleague, a manager)',colleague,'replace_connector_credential',{workspaceId:w,connectionId,expectedVersion:await version(),secret:'synthetic-not-a-secret-2'});
 await h.op('one connector with a credential',owner,'read_connector',{workspaceId:w,connectionId});

 // Revise the configuration.
 const revised=await h.op('prepare a revision',owner,'prepare_connector',{workspaceId:w,connectionId,expectedVersion:await version(),config:config({description:'Revised synthetic provider',requestsPerMinute:20})});
 await h.op('prepare a revision, stale version',owner,'prepare_connector',{workspaceId:w,connectionId,expectedVersion:await version()+3,config:config()});
 await h.op('prepare a revision, without the current version',owner,'prepare_connector',{workspaceId:w,connectionId,config:config()});
 await h.op('confirm a revision',owner,'confirm_connector_review',{workspaceId:w,reviewId:revised.body.reviewId,digest:revised.body.digest});

 // Test calls from the Data tab.
 const call=(more:object={})=>({workspaceId:w,connectionId,operation:'lookup',appId:app.id,appVersion:app.version,requestKey:randomUUID(),records:{company:records.companies[0]},...more});
 const read=await h.op('test call that reads (the provider cannot be reached)',owner,'call_connector',call());
 await h.op('test call, missing input',owner,'call_connector',call({records:{}}));
 await h.op('test call, unknown operation',owner,'call_connector',call({operation:'unknown'}));
 await h.op('test call, stale app version',owner,'call_connector',call({appVersion:app.version+4}));
 await h.op('test call, app that the operation does not allow',owner,'call_connector',call({appId:apps.calculator,appVersion:(await component(h,owner,w,apps.calculator)).version}));
 await h.op('test call (member with limited access)',member,'call_connector',call());
 const write=await h.op('test call with an effect: a review is prepared',owner,'call_connector',call({operation:'notify',records:{},parameters:{note:'Synthetic note'}}));
 if(write.body.reviewId){
  await h.op('read the review of an external request',owner,'read_connector_review',{workspaceId:w,reviewId:write.body.reviewId});
  await h.op('confirm an external request (the provider cannot be reached)',owner,'confirm_connector_review',{workspaceId:w,reviewId:write.body.reviewId,digest:write.body.digest});
 }
 await h.op('connector activity',owner,'read_connector_activity',{workspaceId:w,connectionId,offset:0});
 await h.op('connector activity (member with limited access)',member,'read_connector_activity',{workspaceId:w,connectionId,offset:0});
 await h.op('connector activity, unknown connector',owner,'read_connector_activity',{workspaceId:w,connectionId:w,offset:0});

 // Save a result into a table. A finished request is seeded, because no provider can answer the recorder.
 const invocationId=randomUUID();
 await h.setup.query("INSERT INTO connector_invocations(id,workspace_id,connection_id,user_id,app_id,operation,request_key,digest,status,effect,result,http_status,request_bytes,response_bytes,duration_ms,completed_at) VALUES($1,$2,$3,$4,$5,'lookup',$6,$7,'succeeded','read',$8,200,120,48,35,now())",[invocationId,w,connectionId,owner.actor.userId,app.id,randomUUID(),'0'.repeat(64),JSON.stringify({stage:'Series B',funding:42000000})]);
 const propose=(more:object={})=>({workspaceId:w,invocationId,typeId:tables.companies,mapping:{stage:'stage',funding:'funding'},...more});
 const target=(await h.send(owner,'GET',`/api/workspaces/${w}/types/${tables.companies}/records?limit=1`)).body.rows?.[0];
 const proposal=await h.op('save a result into an existing record: preview',owner,'propose_connector_response',propose(target?{recordId:target.id,expectedVersion:target.version}:{}));
 if(proposal.body.digest)await h.op('save a result into an existing record: confirm',owner,'confirm_workspace_change',{workspaceId:w,previewId:proposal.body.id,digest:proposal.body.digest,confirmed:true});
 const fresh=await h.op('save a result as a new record: preview',owner,'propose_connector_response',propose({mapping:{stage:'stage'}}));
 if(fresh.body.id)await h.op('save a result: discard the preview',owner,'discard_workspace_preview',{workspaceId:w,previewId:fresh.body.id});
 await h.op('save a result, field outside the permitted destination',owner,'propose_connector_response',propose({mapping:{name:'stage'}}));
 await h.op('save a result, table that is not a destination',owner,'propose_connector_response',propose({typeId:tables.contacts}));
 await h.op('save a result, existing record without its version',owner,'propose_connector_response',propose({recordId:records.companies[1]}));
 await h.op('save a result (someone else\'s request)',colleague,'propose_connector_response',propose());
 await h.op('save a result, request that did not finish',owner,'propose_connector_response',propose({invocationId:read.body.id??w}));
 await h.op('connector activity with a finished request',owner,'read_connector_activity',{workspaceId:w,connectionId,offset:0});

 // Disable, then remove.
 await h.op('disable, stale version',owner,'disable_connector',{workspaceId:w,connectionId,expectedVersion:await version()+3,remove:false});
 await h.op('disable (member with limited access)',member,'disable_connector',{workspaceId:w,connectionId,expectedVersion:await version(),remove:false});
 await h.op('disable',owner,'disable_connector',{workspaceId:w,connectionId,expectedVersion:await version(),remove:false});
 await h.op('one connector, disabled',owner,'read_connector',{workspaceId:w,connectionId});
 await h.op('test call on a disabled connector',owner,'call_connector',call());
 await h.op('remove',owner,'disable_connector',{workspaceId:w,connectionId,expectedVersion:await version(),remove:true});
 await h.op('one connector, removed',owner,'read_connector',{workspaceId:w,connectionId});
 await h.op('connectors after removal',owner,'list_connectors',{workspaceId:w,offset:0,query:''});
 delete process.env.CONNECTOR_ENCRYPTION_KEY;
};
