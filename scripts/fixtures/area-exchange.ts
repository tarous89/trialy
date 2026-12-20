// External exchange (lowest priority): only what the organization's own pages read when nothing has been shared,
// No exchange, room or collection link is seeded, and the public recipient pages are not driven.
import type {Area} from './flows.js';

export const exchange:Area=async(h,sc)=>{
 const {owner,member,outsider,w}=sc;
 for(const [label,who] of [['',owner],[' (member with limited access)',member],[', no access to the organization',outsider]] as const){
  await h.op('shared links and responses, none'+label,who,'list_collection_responses',{workspaceId:w,offset:0});
  await h.op('exchanges, none'+label,who,'list_exchanges',{workspaceId:w,offset:0});
 }
 await h.op('exchanges of one app, none',owner,'list_exchanges',{workspaceId:w,offset:0,appId:sc.apps.tracker});
 await h.op('exchange submissions, none',owner,'list_exchange_submissions',{workspaceId:w,offset:0});
 await h.op('exchange messages, none',owner,'list_exchange_messages',{workspaceId:w,offset:0});
 await h.op('exchange emails, none',owner,'list_exchange_emails',{workspaceId:w,offset:0});
 await h.op('exchange notifications, none',owner,'list_exchange_notifications',{workspaceId:w});
 for(const emailType of ['invitation','reminder'])await h.op(`default ${emailType} email`,owner,'read_exchange_email_default',{workspaceId:w,emailType});
 await h.op('default email, unknown type',owner,'read_exchange_email_default',{workspaceId:w,emailType:'unknown'});
 await h.op('prepare an email, unknown exchange group',owner,'prepare_exchange_email',{workspaceId:w,groupId:w,emailType:'reminder',subject:'Synthetic reminder',body:'Synthetic body'});
 await h.op('send a submission back, unknown submission',owner,'reject_external',{workspaceId:w,kind:'exchange_submission',objectId:w,reason:'Synthetic reason'});
};
