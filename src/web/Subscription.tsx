import {platformBuild} from '../../app/web/build.js';
import {PlatformSubscription} from '../../app/web/Subscription.js';
import React,{useEffect,useState} from 'react';
export function Subscription({api,workspaceId}:{workspaceId?:string;api:(p:string,m?:string,b?:unknown)=>Promise<any>}){
 if(platformBuild&&workspaceId)return <PlatformSubscription api={api} workspaceId={workspaceId}/>;
 return <LegacySubscription api={api}/>;
}
function LegacySubscription({api}:{api:(p:string,m?:string,b?:unknown)=>Promise<any>}){
 const [data,setData]=useState<any>(null),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 useEffect(()=>{void api('/api/account/subscription').then(setData).catch(e=>setError(e.message));},[]);
 const go=async(path:string)=>{setBusy(true);setError('');try{const r=await api('/api/account/subscription/'+path,'POST',{});location.assign(r.url);}catch(e){setError((e as Error).message);setBusy(false);}};
 const money=(amount:number,currency:string)=>new Intl.NumberFormat(undefined,{style:'currency',currency}).format(amount/100);
 const price=data?.price,upcoming=data?.upcomingPayment;
 return <><section className="ty-settings-card" aria-label="Current subscription"><h2>Current subscription</h2>{data?<><h3>{data.plan==='team'?'Team':'Personal'}</h3><dl className="ty-subscription-details"><div><dt>Price</dt><dd>{price?`${money(price.amount,price.currency)}${price.interval?' / '+(price.intervalCount>1?price.intervalCount+' ':'')+price.interval+(price.intervalCount>1?'s':''):''}`:'Unavailable'}</dd></div><div><dt>Upcoming payment</dt><dd>{data.paymentUnavailable?'Payment details are temporarily unavailable.':upcoming?`${money(upcoming.amount,upcoming.currency)}${upcoming.date?' on '+new Date(upcoming.date*1000).toLocaleDateString():''}`:'No upcoming payment'}</dd></div></dl>{data.status&&<button className="ty-button" disabled={busy} onClick={()=>void go('portal')}>Manage subscription</button>}</>:<p>Loading subscription…</p>}{error&&<p role="alert">{error}</p>}</section><section className="ty-settings-card" aria-label="Team subscription"><h2>Team subscription</h2><div className="ty-subscription-offer"><div><h3>Team</h3><p>For teams building together.</p><p className="ty-subscription-price">€490 <span>/ month</span></p></div><ul><li>Unlimited apps</li><li>10 team members</li><li>100 GB storage</li><li>All supported advanced connectors</li><li>Granular permissions, approvals and audit trails</li><li>Guided onboarding and specialized chat & phone support</li></ul></div>{data?.plan!=='team'&&<div className="ty-actions"><button className="ty-button ty-button--primary" disabled={busy||!data} onClick={()=>void go(data?.status?'portal':'checkout')}>{busy?'Opening…':'Upgrade to Team'}</button></div>}</section></>;
}
