import React,{useState} from 'react';
type Organization={id:string;name:string;role:string};
/** Profile: the person's name and, on the Platform, the organization they work in. Only an owner renames the organization. */
export function AccountProfile({user,api,onSaved,organization,renameOrganization}:{user:any;api:(p:string,m?:string,b?:unknown)=>Promise<any>;onSaved:(user:any)=>void;organization?:Organization|null;renameOrganization?:(organizationId:string,name:string)=>Promise<unknown>}){
 const [first,setFirst]=useState(user.first_name??''),[last,setLast]=useState(user.last_name??''),[org,setOrg]=useState(organization?.name??''),[busy,setBusy]=useState(false),[notice,setNotice]=useState('');
 const owner=organization?.role==='owner'&&!!renameOrganization;
 const orgChanged=owner&&org.trim()!==''&&org.trim()!==organization!.name;
 async function save(e:React.FormEvent){
  e.preventDefault();setBusy(true);setNotice('');
  try{
   const nameChanged=first.trim()!==(user.first_name??'')||last.trim()!==(user.last_name??'');
   if(nameChanged||!orgChanged)onSaved(await api('/api/account/profile','POST',{firstName:first,lastName:last}));
   if(orgChanged)await renameOrganization!(organization!.id,org.trim());
   setNotice(organization?'Profile saved.':'Name saved.');
  }catch(e){setNotice((e as Error).message);}finally{setBusy(false);}
 }
 return <section className="ty-settings-card"><h2>Profile</h2><form className="ty-settings-form" onSubmit={save}>
  <div className="ty-settings-fields">
   <label>First name<input required autoComplete="given-name" maxLength={100} value={first} onChange={e=>setFirst(e.target.value)}/></label>
   <label>Last name<input required autoComplete="family-name" maxLength={100} value={last} onChange={e=>setLast(e.target.value)}/></label>
  </div>
  {organization&&<div className="ty-settings-fields ty-settings-fields--single">
   <label>Organization{owner?<input required autoComplete="organization" maxLength={120} value={org} onChange={e=>setOrg(e.target.value)}/>:<input readOnly aria-readonly="true" value={organization.name}/>}
    {!owner&&<small className="ty-settings-hint">Only an organization owner can change this name.</small>}</label>
  </div>}
  <p>{user.email}</p>
  <div className="ty-actions"><button className="ty-button ty-button--primary" disabled={busy}>{busy?'Saving…':'Save changes'}</button></div>{notice&&<p role="status">{notice}</p>}
 </form></section>;
}
