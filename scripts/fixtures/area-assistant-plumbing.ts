// Assistant/widget plumbing that has a website route: reviews an assistant prepared and that wait for the person
// (footer and review page). Only the `workspace` source survives the rebuild; the other sources are asked once each.
import {allowAssistants,assistant,type Area} from './flows.js';

export const assistantPlumbing:Area=async(h,sc)=>{
 const {owner,member,outsider,w,projects}=sc;
 await h.op('waiting reviews, none (owner)',owner,'list_waiting_reviews',{workspaceId:w});
 // What an assistant does through the MCP tool prepare_workspace_change: prepare, save nothing.
 await allowAssistants(h,owner,w);
 const claude=assistant(owner,'claude');
 const prepare=(who:typeof claude,operation:any)=>h.as(who,a=>h.foundation.preview(a,w,operation)) as Promise<any>;
 const oncology=(await h.send(owner,'GET',`/api/workspaces/${w}/organization`)).body.nodes.find((n:any)=>n.id===projects.oncology);
 const created=await prepare(claude,{kind:'create_node',nodeKind:'project',name:'Assistant project',description:'Prepared by an assistant'});
 const renamed=await prepare(claude,{kind:'rename_node',nodeId:projects.oncology,expectedVersion:oncology.version,name:'Oncology programme 2027'});
 const other=await prepare(claude,{kind:'create_node',nodeKind:'project',name:'Another assistant project',description:''});

 const list=await h.op('waiting reviews (owner)',owner,'list_waiting_reviews',{workspaceId:w});
 await h.op('waiting reviews (member, none of theirs)',member,'list_waiting_reviews',{workspaceId:w});
 await h.op('waiting reviews, no access to the organization',outsider,'list_waiting_reviews',{workspaceId:w});
 await h.op('waiting reviews, signed out',null,'list_waiting_reviews',{workspaceId:w});
 const one=(reviewId:string,more:object={})=>({workspaceId:w,source:'workspace',reviewId,...more});
 await h.op('one waiting review: create a project',owner,'read_waiting_review',one(created.id));
 await h.op('one waiting review: rename a project',owner,'read_waiting_review',one(renamed.id));
 await h.op('one waiting review, read by someone else',member,'read_waiting_review',one(created.id));
 await h.op('one waiting review, unknown',owner,'read_waiting_review',one(w));
 await h.op('one waiting review, unknown source',owner,'read_waiting_review',one(created.id,{source:'email'}));
 for(const source of ['automation','code','run'])await h.op(`one waiting review, source ${source} (removed with automations)`,owner,'read_waiting_review',one(created.id,{source}));

 await h.op('approve, wrong digest',owner,'approve_waiting_review',one(created.id,{digest:'0'.repeat(64),confirmed:true}));
 await h.op('approve, by someone else',member,'approve_waiting_review',one(created.id,{digest:created.digest,confirmed:true}));
 await h.op('approve: create a project',owner,'approve_waiting_review',one(created.id,{digest:created.digest,confirmed:true}));
 await h.op('approve a second time',owner,'approve_waiting_review',one(created.id,{digest:created.digest,confirmed:true}));
 await h.op('approve a review that the first approval made stale',owner,'approve_waiting_review',one(renamed.id,{digest:renamed.digest,confirmed:true}));
 const again=await prepare(claude,{kind:'rename_node',nodeId:projects.oncology,expectedVersion:oncology.version,name:'Oncology programme 2027'});
 await h.op('approve: rename a project',owner,'approve_waiting_review',one(again.id,{digest:again.digest,confirmed:true}));
 // A review that an earlier save made stale stays listed until it is declined.
 await h.op('decline a stale review',owner,'decline_waiting_review',one(other.id));
 const declined=await prepare(claude,{kind:'create_node',nodeKind:'project',name:'Project to decline',description:''});
 await h.op('waiting reviews, one left',owner,'list_waiting_reviews',{workspaceId:w});
 await h.op('decline, by someone else',member,'decline_waiting_review',one(declined.id));
 await h.op('decline',owner,'decline_waiting_review',one(declined.id));
 await h.op('decline a second time',owner,'decline_waiting_review',one(declined.id));
 await h.op('decline, unknown',owner,'decline_waiting_review',one(w));
 await h.op('waiting reviews, after the answers',owner,'list_waiting_reviews',{workspaceId:w});
 if(!Array.isArray(list.body)||list.body.length<3)throw new Error('The assistant-prepared reviews were not listed: '+JSON.stringify(list.body));
};
