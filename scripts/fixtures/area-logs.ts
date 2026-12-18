// Logs: the workspace log with its filters, the before/after values of one event, and one app's own log.
import type {Area} from './flows.js';

export const logs:Area=async(h,sc)=>{
 const {owner,member,outsider,w,w2,apps,projects}=sc;
 const page=(more:object={})=>({workspaceId:w,offset:0,limit:25,query:'',category:'all',outcome:'all',...more});
 const first=await h.op('log, first page (owner)',owner,'read_workspace_activity',page());
 await h.op('log, first page (member)',member,'read_workspace_activity',page());
 await h.op('log, second page',owner,'read_workspace_activity',page({offset:25,limit:10}));
 for(const category of ['access','deletion','data','configuration','automation'])await h.op(`log, category ${category}`,owner,'read_workspace_activity',page({category}));
 await h.op('log, search',owner,'read_workspace_activity',page({query:'Study tracker'}));
 await h.op('log, one person',owner,'read_workspace_activity',page({actorId:member.actor.userId}));
 await h.op('log, one project',owner,'read_workspace_activity',page({projectId:projects.oncology}));
 await h.op('log, one app',owner,'read_workspace_activity',page({appId:apps.tracker}));
 await h.op('log, one record',owner,'read_workspace_activity',page({resourceId:sc.records.companies[0]}));
 await h.op('log, failed outcomes only',owner,'read_workspace_activity',page({outcome:'failed'}));
 await h.op('log, time window',owner,'read_workspace_activity',page({since:'2020-01-01T00:00:00.000Z',until:'2099-01-01T00:00:00.000Z'}));
 await h.op('log, window in the past (empty)',owner,'read_workspace_activity',page({until:'2020-01-01T00:00:00.000Z'}));
 if(first.body.before)await h.op('log, older than the first read',owner,'read_workspace_activity',page({before:first.body.before}));
 await h.op('log, defaults',owner,'read_workspace_activity',{workspaceId:w});
 await h.op('log, page too large',owner,'read_workspace_activity',page({limit:201}));
 await h.op('log, unknown category',owner,'read_workspace_activity',page({category:'billing'}));
 await h.op('log, no access to the organization',outsider,'read_workspace_activity',page());
 await h.op('log, organization where the owner is a viewer',owner,'read_workspace_activity',page({workspaceId:w2}));

 // Before/after values: one event of each kind of change the first pages hold.
 const all=(await h.send(owner,'POST',`/api/workspaces/${w}/organization/activity`,{offset:0,limit:200})).body.rows as any[],seen=new Set<string>();
 for(const row of all){
  const kind=String(row.action??row.kind??row.category??'event');if(seen.has(kind)||seen.size>=12)continue;seen.add(kind);
  await h.op(`log event: ${kind}`,owner,'read_activity_changes',{workspaceId:w,eventId:row.id});
 }
 if(all[0]){
  await h.op('log event (member)',member,'read_activity_changes',{workspaceId:w,eventId:all[0].id});
  await h.op('log event, no access to the organization',outsider,'read_activity_changes',{workspaceId:w,eventId:all[0].id});
 }
 await h.op('log event, unknown',owner,'read_activity_changes',{workspaceId:w,eventId:w});
 await h.op('log event, malformed id',owner,'read_activity_changes',{workspaceId:w,eventId:'latest'});

 await h.op('app log (owner)',owner,'read_app_log',{workspaceId:w,appId:apps.tracker,offset:0});
 await h.op('app log, later page (empty)',owner,'read_app_log',{workspaceId:w,appId:apps.tracker,offset:500});
 await h.op('app log, app without activity of its own',owner,'read_app_log',{workspaceId:w,appId:apps.directory,offset:0});
 await h.op('app log (member, an editor of the app)',member,'read_app_log',{workspaceId:w,appId:apps.tracker,offset:0});
 await h.op('app log, unknown app',owner,'read_app_log',{workspaceId:w,appId:w,offset:0});
 await h.op('app log, no access to the organization',outsider,'read_app_log',{workspaceId:w,appId:apps.tracker,offset:0});
};
