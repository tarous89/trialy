// The seeded scenario every area driver reads: two organizations, four people, projects, tables with every field kind,
// a few dozen records (some archived), three saved apps, access rules and some log activity. Synthetic values only.
import {randomUUID} from 'node:crypto';
import {trackerOperation} from '../../src/workspace/tracker-template.js';
import {prepareSimpleApp} from '../../src/workspace/apps.js';
import {AppRoles} from '../../src/domain/app-sharing.js';
import {AssistantLevelSettings} from '../../src/domain/assistant-levels.js';
import type {Harness,Person} from './harness.js';

export type Scenario=Awaited<ReturnType<typeof seedScenario>>;
const person=(label:string,name:string):Person=>({label,name,email:`${label}@example.invalid`,actor:{userId:randomUUID(),origin:'human'}});
const text=(key:string,name:string,more:object={})=>({key,name,kind:'text',ai:true,...more});

export async function seedScenario(h:Harness){
 // owner: owns organization 1. member: limited access in organization 1. colleague: a second member (removal, requests).
 // outsider: owns organization 2 and has no access to organization 1. invitee: a signed-in person without any organization.
 const owner=person('owner','Olivia Owner'),member=person('member','Marco Member'),colleague=person('colleague','Carla Colleague'),outsider=person('outsider','Nadia Nonmember'),invitee=person('invitee','Ivan Invitee');
 for(const p of [owner,member,colleague,outsider,invitee]){const [first,last]=p.name.split(' ');await h.setup.query('INSERT INTO users(id,subject,email,name,first_name,last_name) VALUES($1,$2,$3,$4,$5,$6)',[p.actor.userId,p.actor.userId,p.email,p.name,first,last]);}
 const s=h.service,f=h.foundation;
 const w=(await h.as(owner,a=>s.createWorkspace(a,'Helix Therapeutics'))).id as string;
 const w2=(await h.as(outsider,a=>s.createWorkspace(a,'Outsider Labs'))).id as string;
 const save=(who:Person,workspace:string,op:any)=>h.as(who,async a=>{const p=await s.preview(a,workspace,op);return s.commit(a,p.id,p.digest);});
 const change=(who:Person,workspace:string,op:any)=>h.as(who,async a=>{const p=await f.preview(a,workspace,op);return f.confirm(a,workspace,p.id,p.digest);});
 const table=async(who:Person,workspace:string,name:string,fields:any[],concept?:string)=>(await save(who,workspace,{kind:'create_type',name,fields,...(concept?{concept}:{})})).objects[0].id as string;
 const record=async(typeId:string,data:any)=>(await save(owner,w,{kind:'create_record',typeId,data})).objects[0].id as string;

 // Tables: between them, one field of every kind.
 const companies=await table(owner,w,'Companies',[text('name','Name',{required:true,unique:true}),{key:'stage',name:'Stage',kind:'select',options:['Seed','Series A','Series B','Public'],ai:true},{key:'funding',name:'Funding',kind:'money',ai:true},{key:'headcount',name:'Headcount',kind:'number',ai:true,range:{min:0}},{key:'founded',name:'Founded',kind:'date',ai:true},{key:'active',name:'Active',kind:'boolean',ai:true},text('website','Website',{format:'url'})],'organization');
 const contacts=await table(owner,w,'Contacts',[text('name','Name',{required:true}),text('email','Email',{format:'email'}),{key:'company',name:'Company',kind:'relationship',targetTypeId:companies,multiple:false,ai:true},{key:'account_owner',name:'Account owner',kind:'person',multiple:false,ai:true},text('notes','Notes',{ai:false})],'person');
 const studies=await table(owner,w,'Studies',[text('title','Title',{required:true}),{key:'phase',name:'Phase',kind:'select',options:['Phase 1','Phase 2','Phase 3'],ai:true},{key:'status',name:'Status',kind:'select',options:['Planned','Recruiting','Closed'],ai:true},{key:'sponsor',name:'Sponsor',kind:'relationship',targetTypeId:companies,multiple:false,ai:true},{key:'sites',name:'Sites',kind:'relationship',targetTypeId:companies,multiple:true,ai:true},{key:'lead',name:'Study lead',kind:'person',multiple:false,ai:true},{key:'start_date',name:'Start date',kind:'date',ai:true},{key:'budget',name:'Budget',kind:'money',ai:true},{key:'enrolment',name:'Enrolment',kind:'number',ai:true},{key:'blinded',name:'Blinded',kind:'boolean',ai:true},{key:'protocol',name:'Protocol',kind:'document',multiple:false,ai:true}],'project');
 const salaries=await table(owner,w,'Salaries',[text('employee','Employee',{required:true}),{key:'salary',name:'Salary',kind:'money',ai:false},{key:'review_date',name:'Review date',kind:'date',ai:false}]);
 const outsiderTable=await table(outsider,w2,'Vendors',[text('name','Name',{required:true}),{key:'rating',name:'Rating',kind:'number',ai:true}]);
 await save(outsider,w2,{kind:'create_record',typeId:outsiderTable,data:{name:'Synthetic Vendor One',rating:4}});

 // People: the member may not see Salaries; the colleague sees every table.
 await h.as(owner,a=>s.share(a,w,member.actor.userId,'editor',[],[companies,contacts,studies],true));
 await h.as(owner,a=>s.share(a,w,colleague.actor.userId,'editor',[],null,true));
 await h.as(outsider,a=>s.share(a,w2,owner.actor.userId,'viewer',[],null,false));

 // A stored document, so that a document field and the document endpoints have something to read.
 const upload=await h.as(owner,a=>s.previewFile(a,w,{filename:'synthetic-protocol.txt',mime:'text/plain',ai:true,bytes:Buffer.from('Synthetic protocol SYN-001.\nPrimary endpoint: change from baseline at week 12.\nNo real study is described here.\n')} as any));
 await h.as(owner,a=>s.commit(a,upload.id,upload.digest));
 const document=(await h.as(owner,a=>s.documents(a,w)) as any[])[0];if(process.env.FIXTURE_DEBUG)console.log('document',document);

 const stages=['Seed','Series A','Series B','Public'],companyIds:string[]=[];
 for(let i=0;i<14;i++)companyIds.push(await record(companies,{name:`Synthetic Company ${String(i+1).padStart(2,'0')}`,stage:stages[i%4],funding:(i+1)*250000,headcount:10+i*7,founded:`20${10+i}-0${1+i%9}-15`,active:i%3!==0,website:`https://company-${i+1}.example.invalid`}));
 const contactIds:string[]=[];
 for(let i=0;i<10;i++)contactIds.push(await record(contacts,{name:`Contact Person ${i+1}`,email:`contact${i+1}@example.invalid`,company:companyIds[i%6],account_owner:[owner,member,colleague][i%3]!.actor.userId,notes:i%2?'Prefers email':''}));
 const studyIds:string[]=[];
 for(let i=0;i<10;i++)studyIds.push(await record(studies,{title:`SYN-${100+i} synthetic study`,phase:`Phase ${1+i%3}`,status:['Planned','Recruiting','Closed'][i%3],sponsor:companyIds[i%4],sites:[companyIds[4+i%4],companyIds[8+i%4]],lead:(i%2?member:owner).actor.userId,start_date:`2027-0${1+i%9}-01`,budget:500000+i*125000,enrolment:20*(i+1),blinded:i%2===0,...(i===0?{protocol:document.id}:{})}));
 const salaryIds:string[]=[];
 for(let i=0;i<4;i++)salaryIds.push(await record(salaries,{employee:`Employee ${i+1}`,salary:60000+i*5000,review_date:`2027-0${i+1}-10`}));
 // Archived records (the Database page can show them) and one edited record (a revision history).
 for(const [typeId,id] of [[companies,companyIds[13]],[contacts,contactIds[9]],[studies,studyIds[9]]] as const)await save(owner,w,{kind:'database_changes',typeId,updates:[],deletions:[{recordId:id,expectedVersion:0}]});
 await save(owner,w,{kind:'update_record',recordId:companyIds[0],expectedVersion:0,data:{headcount:42,stage:'Series A'},reason:'Synthetic correction'});
 const view=(await save(owner,w,{kind:'create_view',name:'Recruiting studies',typeId:studies,viewKind:'table',config:{columns:['title','phase','status','budget'],sort:{field:'title',direction:'asc'},filters:[{field:'status',operator:'equals',value:'Recruiting'}]}})).objects[0].id as string;

 // Projects and apps.
 const oncology=(await change(owner,w,{kind:'create_node',nodeKind:'project',name:'Oncology programme',description:'Synthetic studies and their sponsors'})).id as string;
 const operations=(await change(owner,w,{kind:'create_node',nodeKind:'project',name:'Operations',description:'Internal trackers'})).id as string;
 const setup={name:'Study tracker',description:'Synthetic studies by phase and status',resourceKind:'tracker',projectId:oncology,tabs:[{name:'Studies',typeId:studies,columns:['title','phase','status','sponsor','sites','lead','start_date','budget','enrolment','blinded'].map(field=>({field}))},{name:'Companies',typeId:companies,columns:['name','stage','funding','headcount'].map(field=>({field}))}],omitSource:true,showExample:false};
 const tracker=(await h.as(owner,async a=>{const op=await trackerOperation(f,a,w,setup),p=await f.preview(a,w,op);return f.confirm(a,w,p.id,p.digest);})).id as string;
 const simple=(content:any,projectId:string|null=null)=>h.as(owner,async a=>{const p=await prepareSimpleApp(f,a,w,{content,projectId});return (await f.confirm(a,w,p.id,p.digest)).id as string;});
 const calculator=await simple({name:'Dose calculator',source:"const kg=Number(input.state?.kg??70);return {html:'<h1>Dose calculator</h1><p>'+(kg*2)+' mg</p>',state:{kg,route:input.route??null}};",bindings:[]},operations);
 const directory=await simple({name:'Company directory',sourceAccess:'bindings',source:"const page=tools.call('records.list',{typeId:input.bindings?.[0]?.typeId,limit:5});return {html:'<h1>Company directory</h1>',state:{route:input.route??null}};",bindings:[{typeId:companies,fields:['name','stage','funding']}]},oncology).catch(async()=>simple({name:'Company directory',sourceAccess:'bindings',source:"return {html:'<h1>Company directory</h1>',state:{route:input.route??null}};",bindings:[{typeId:companies,fields:['name','stage','funding']}]},oncology));
 const retired=await simple({name:'Retired notes',source:"return {html:'<p>Retired</p>'};",bindings:[]});
 await change(owner,w,{kind:'archive_component',componentId:retired,expectedVersion:0,archived:true});

 // Access: the calculator is closed to the team (people ask for access), the member has an explicit role on the
 // tracker, and ChatGPT is limited to viewing.
 const roles=new AppRoles(h.db),levels=new AssistantLevelSettings(h.db);
 await h.as(owner,a=>roles.setTeamDefault(a,w,{appId:calculator,role:'none'}));
 await h.as(owner,a=>roles.setRole(a,w,{appId:tracker,userId:member.actor.userId,role:'editor'}));
 await h.as(owner,a=>levels.setMaximum(a,w,{assistant:'chatgpt',data:'view',apps:'view'}));
 return {owner,member,colleague,outsider,invitee,w,w2,tables:{companies,contacts,studies,salaries,outsiderTable},records:{companies:companyIds,contacts:contactIds,studies:studyIds,salaries:salaryIds},document,view,projects:{oncology,operations},apps:{tracker,calculator,directory,retired},save,change};
}
