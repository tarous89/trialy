import './frontend-runtime.css';
import {useApproveChange} from './PendingChanges.js';
import {withWorkspaceActivity} from './WorkspaceActivity.js';
import {UxTimer} from './ux-timing.js';
import {usePlatformChrome} from './PlatformChrome.js';
import {SavedRefreshNotice,savedViewUnavailable,type SavedRefreshPhase} from './SavedRefreshNotice.js';
import type {WorkspaceRequestOptions} from './workspace-request.js';
import {useWorkspaceView} from './WorkspaceView.js';
import {SystemNotice} from './SystemNotice.js';
import {parseAppUrl} from './app-route.js';
import {AppPlatform,AppNavigation} from './AppPlatform.js';
import {appScreen} from './app-screens.js';
// L4.5: shown only on the website (the plugins link to the review); supplied by the host.
const ConnectorReview=appScreen('ConnectorReview');
import {mergeTrackerSnapshot,SNAPSHOT_TTL} from './tracker-cache.js';
import {FrontendReads} from './frontend-reads.js';
import {retryFrontendBusy} from './frontend-retry.js';
import {ChangeSummary} from './ChangeSummary.js';
import {EmbeddedNavigation} from './ui/PageNavigation.js';
import {TrackerRecordForm} from './TrackerRecordForm.js';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {useAccessRecheck} from './useAccessRecheck.js';
import {AppUnavailable} from './AppUnavailable.js';
import {IntegrationDialog} from './IntegrationDialog.js';
import {DocumentUploadDialog} from './DocumentUploadDialog.js';
import {holdCode,heldCode,heldDigests} from './app-code.js';
type Call=(name:string,args:Record<string,unknown>,options?:WorkspaceRequestOptions)=>Promise<any>;
/**
 * P2, D20 (4.7): show first, fill in after. The frame address and each app's last screen are kept in memory only
 * (never on the device), for two minutes, so reopening an app shows its last screen at once and refreshes it right away.
 */
let knownFrameUrl='';
/** 5.1: whether this browser's app frame can run apps itself (null until a frame has said). Memory only. */
let engineAvailable:boolean|null=null;
/** The code itself when its fingerprint (sourceDigest: SHA-256, first 32 hex digits) is the one given. */
async function sameCode(code:unknown,digest:string):Promise<string|null>{
 if(typeof code!=='string'||!globalThis.crypto?.subtle)return null;
 const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(code)));
 return [...hash].map(b=>b.toString(16).padStart(2,'0')).join('').slice(0,32)===digest?code:null;
}
/** L2.4: background preparation yields. It waits while the page is hidden and while `ready` says no (a save is running),
 * checking again every quarter second, and gives up after a minute (the screen then loads when it is opened). */
export async function preparationTurn(ready:()=>boolean){
 const start=Date.now();
 while(Date.now()-start<60000){if(typeof document==='undefined'||document.visibilityState!=='hidden'){if(ready())return;}await new Promise(r=>setTimeout(r,250));}
 throw Error('preparation_skipped');
}
/** L2.2: what an app open asks for with its first screen, so the frame can run the app itself: the reads that screen made
 * and never the code inline (the frame fetches the code by its fingerprint afterwards, once). Nothing while this
 * browser's frame is known to refuse the engine. */
export function openBrowserRequest(){return engineAvailable===false?undefined:{source:false,have:heldDigests()};}
const remembered=new Map<string,{output:any;at:number}>(),REMEMBER_MS=120000;
/** P5 (4.4): one save key per explicit action. Retrying the same action reuses it, so a save whose response was lost is never made twice. */
const actionKeys=new WeakMap<object,string>();
const actionKey=(event:any)=>{let key=actionKeys.get(event);if(!key){key=crypto.randomUUID();actionKeys.set(event,key);}return key;};
const rememberKey=(c:any)=>c?.id&&c.workspace_id?c.workspace_id+':'+c.id+':'+c.version:null;
function rememberOutput(c:any,output:any){const key=rememberKey(c);if(!key||!output||output.proposal||output.temporary)return;remembered.delete(key);
 // The frame's seeded reads are not remembered: a reopened app gets fresh ones with its first screen.
 const {browser,verify,...screen}=output;remembered.set(key,{output:screen,at:Date.now()});while(remembered.size>8)remembered.delete(remembered.keys().next().value!);}
function recall(c:any){const key=rememberKey(c),hit=key?remembered.get(key):undefined;if(!hit)return null;if(Date.now()-hit.at>REMEMBER_MS){remembered.delete(key!);return null;}return hit.output;}
export function forgetRememberedApps(){remembered.clear();}
const navigationRead=(event:any)=>event.kind==='open'||/^(tab:|next$|prev$|previous$|filter:|sort:|sort-field:|sort$|search$|query$|overview-next$|overview-previous$|overview-panel$)/.test(event.action??'');
export function FrontendCodeRuntime({active=true,component,previewId,initialOutput,call,onProposal,onUnavailable,onHome,onAccess,onLayout,onBusyChange,onRendered,onUpdated}:{active?:boolean;component?:any;previewId?:string;initialOutput?:any;call:Call;onProposal:(p:any)=>void;onUnavailable?:(message:string)=>void;onHome?:()=>void;onAccess?:()=>void;onLayout?:()=>void;onBusyChange?:(busy:boolean)=>void;onRendered?:()=>void;onUpdated?:(component:any)=>void}){
 const approve=useApproveChange();
 const platform=React.useContext(AppPlatform),navigation=React.useContext(AppNavigation),navigationRef=useRef(navigation);navigationRef.current=navigation;
 const platformRef=useRef(platform);platformRef.current=platform;
 const [connectorReviews,setConnectorReviews]=useState<any[]>([]),[customDirty,setCustomDirty]=useState(false);
 const embedded=React.useContext(EmbeddedNavigation);
 const chrome=usePlatformChrome();
 // P10: time opening, each interaction and each save as the person experiences them.
 const ux=useRef<UxTimer|null>(null),opened=useRef<number|null>(performance.now()),interaction=useRef<number|null>(null);
 if(!ux.current)ux.current=new UxTimer(platform.reportUx,platform.uxHost??'web');
 useEffect(()=>()=>ux.current?.flush(),[]);
 const frame=useRef<HTMLIFrameElement>(null),output=useRef<any>(null),state=useRef<any>(null),busyRef=useRef(false),channel=useRef(crypto.randomUUID()),live=useRef(true),current=useRef(component);
 const [recordReview,setRecordReview]=useState<any>(null),[undo,setUndo]=useState<{undoId:string;label:string}|null>(null);
 const [detailsOpen,setDetailsOpen]=useState(false),[standard,setStandard]=useState(false),[fill,setFill]=useState(false),[ready,setReady]=useState(false),[height,setHeight]=useState(620),[adding,setAdding]=useState(component?.resource_kind==='form'),[footer,setFooter]=useState<any>(null);
 const [frameUrl,setFrameUrlState]=useState(knownFrameUrl),setFrameUrl=(url:string)=>{if(url)knownFrameUrl=url;setFrameUrlState(url);},[error,setError]=useState(''),[busy,setBusy]=useState(false),[proposal,setProposal]=useState<any>(null);
 const [reviewProposal,setReviewProposal]=useState(false);
 const [loadFailed,setLoadFailed]=useState(false);
 const [retryEvent,setRetryEvent]=useState<any>(null);
 const [schemaChanged,setSchemaChanged]=useState(false);
 const [savedPhase,setSavedPhase]=useState<SavedRefreshPhase>(null);
 const saveTask=useRef<Promise<boolean>|null>(null);
 const updateBanner=useRef<HTMLDivElement>(null);
 const [publishedUpdate,setPublishedUpdate]=useState(false),[confirmUpdate,setConfirmUpdate]=useState(false);
 const [,setViewRevision]=useState(0);
 const tab=output.current?.tracker?.config?.tabs?.[state.current?.tab];
 useWorkspaceView({view:'app',appId:component?.id??previewId,appName:component?.name,appVersion:component?.version,route:navigation?.route.path,section:state.current?.settings?'Settings':tab?.name,tableId:tab?.typeId,fields:tab?.columns?.map((c:any)=>({key:c.field,name:c.label??c.field}))},!loadFailed);
 const localEdits=!!footer||!!recordReview||!!proposal||customDirty;
 const localEditsRef=useRef(localEdits);localEditsRef.current=localEdits;
 const checking=useRef(false),eventQueue=useRef<any[]>([]),blocked=useRef(false),saveReceipt=useRef<any>(null),approvedAction=useRef<string|null>(null);
 const navigationReads=useRef(new FrontendReads());
 // 5.1: the app code the frame has loaded (app id and version), the browser payload last sent, and the frame's width class.
 const engineLoaded=useRef<string|null>(null),browserSent=useRef<any>(null),viewport=useRef<{width:string;coarse:boolean}|null>(null);
 // L2.2: the code comes by its fingerprint (codeFor below); it is asked for inline only when that failed for this app.
 const codeFailed=useRef(false);
 const browserRequest=(c:any)=>!previewId&&c&&engineAvailable!==false&&!output.current?.tracker?{browser:{source:codeFailed.current&&engineLoaded.current!==c.id+':'+c.version,have:heldDigests()},...(viewport.current?{viewport:viewport.current}:{})}:{};
 /** L2.2: the browser payload with the app's code: held already, or fetched once by fingerprint in the background (the
  * screen is shown meanwhile; the frame starts running the app itself when the code arrives). */
 function codeFor(b:any){
  if(!b||b.mode==='server')return b;if(typeof b.source==='string'){holdCode(b.digest,b.source);return b;}
  const code=heldCode(b.digest);if(code!==undefined)return {...b,source:code};
  const c=current.current,target=output.current;if(!c||!target)return b;
  const load=platformRef.current.loadAppCode??((w:string,appId:string,digest:string)=>call('read_app_code',{workspaceId:w,appId,digest},{background:true}).then((r:any)=>typeof r?.code==='string'?r.code:null));
  // The app's own saved code (already in its metadata) is used when it is exactly the code that ran; otherwise it is fetched.
  void sameCode(c.source,b.digest).then(own=>own??load(c.workspace_id,c.id,b.digest)).catch(()=>null).then(code=>{
   if(typeof code!=='string'){codeFailed.current=true;return;}holdCode(b.digest,code);
   if(!live.current||output.current!==target||target.browser!==b)return;
   output.current={...target,browser:{...b,source:code}};send();
  });
  return b;
 }
 const requests=useRef(new AbortController());
 // Track each foreground waiter, including a click joining an optional prefetch.
 const readFrontend=(request:any,options:WorkspaceRequestOptions={})=>{
  const signal=options.signal??requests.current.signal;
  return withWorkspaceActivity(()=>navigationReads.current.run(request,request=>retryFrontendBusy(request,()=>call('run_component_frontend',{request},{background:true,signal}),()=>live.current&&!signal.aborted),!!output.current?.tracker),options);
 };
 function clearOutput(){cancelPrefetch();setSavedPhase(saveReceipt.current?.saved?'unavailable':null);setRecordReview(null);saveReceipt.current=null;approvedAction.current=null;setDetailsOpen(false);eventQueue.current=[];output.current=null;state.current=null;setFrameUrl('');setReady(false);setProposal(null);setFooter(null);setCustomDirty(false);blocked.current=false;navigationRef.current?.setDirty(false);}
 function revoke(){const saved=!!saveReceipt.current?.saved;clearOutput();setLoadFailed(true);if(!saved)onUnavailable?.('No app is available');}
 function viewRequest(c=current.current){return {componentId:c.id,expectedVersion:c.version,...(output.current?.viewId?{viewId:output.current.viewId}:{})};}
 function actionError(e:unknown){const status=(e as any)?.status;if(saveReceipt.current&&!saveReceipt.current.saved&&status>=400&&status<500)saveReceipt.current=null;setError(saveReceipt.current?.saved?'Your changes were saved, but the app could not reload them. You can retry loading the saved data.':(e as Error).message||'This action could not complete. Your work is still here.');}
 const unavailable=savedViewUnavailable;
 async function loadPublished(afterSave=false){
  if(!current.current)return false;
  const receipt=afterSave?saveReceipt.current:null;
  cancelPrefetch();busyRef.current=true;setBusy(true);
  try{
   const read=await call('read_project_component',{componentId:current.current.id}),next=read.component;
   const result=await readFrontend({componentId:next.id,expectedVersion:next.version,event:{kind:'open'},...(navigationRef.current?{route:navigationRef.current.route}:{}),...browserRequest(next)});
   if(!live.current||afterSave&&saveReceipt.current!==receipt)return false;
   current.current=next;output.current=mergeTrackerSnapshot(null,result);state.current=result.state;setStandard(!!result.tracker);setFill(!!result.tracker||result.runtime==='trialy-frontend-js-v2');setFrameUrl(result.frameUrl);setProposal(result.proposal);setConnectorReviews(result.connectorReviews??[]);setFooter(null);setRecordReview(null);setCustomDirty(false);saveReceipt.current=null;setSavedPhase(null);blocked.current=!!result.proposal;eventQueue.current=[];setPublishedUpdate(false);setConfirmUpdate(false);setReviewProposal(false);setError('');setRetryEvent(null);setLoadFailed(false);setSchemaChanged(false);freshScreen.current=true;send();prefetch(result);onUpdated?.(next);return true;
  }catch(e){if(afterSave)throw e;if(live.current){setConfirmUpdate(false);setSchemaChanged((e as any)?.code==='manifest_stale');if(unavailable(e)){revoke();}else {setLoadFailed(!output.current);setError((e as Error).message||'The latest version could not load. Your work is still here.');}}}
  finally{busyRef.current=false;if(live.current){setBusy(false);if(eventQueue.current.length&&!blocked.current)void run(eventQueue.current.shift());}}
 }
 useAccessRecheck((_reason,signal)=>{if(!current.current||checking.current||busyRef.current)return;checking.current=true;const c=current.current;return call('check_component_access',{componentId:c.id,...(output.current?.viewId?{viewId:output.current.viewId}:{})}).then(r=>{
  if(signal.aborted||!live.current||c!==current.current)return;
  if(r.version!==c.version)setPublishedUpdate(true);
 }).catch(e=>{if(!signal.aborted&&live.current&&c===current.current){if(unavailable(e)){revoke();}else if(e?.code==='app_view_expired')setPublishedUpdate(true);/* A temporary network failure must never remove the app. */}}).finally(()=>{checking.current=false;});},active&&!!component&&savedPhase!=='unavailable',component?.id);
 const prefetchTimer=useRef<ReturnType<typeof setTimeout>|undefined>(undefined),generation=useRef(0);
 function cancelPrefetch(){generation.current++;clearTimeout(prefetchTimer.current);}
 function prefetch(result:any){
  if((!current.current&&!previewId)||!result.tracker||result.proposal)return;
  clearTimeout(prefetchTimer.current);
  const captured=generation.current,c=current.current,model=result.tracker,st=structuredClone(result.state);
  const visible=model.config.tabs.map((t:any,i:number)=>t.visible!==false?i:-1).filter((i:number)=>i>=0);
  const candidates=visible.filter((i:number)=>i!==st.tab).sort((a:number,b:number)=>Math.abs(a-st.tab)-Math.abs(b-st.tab)).slice(0,8).map((i:number)=>({action:'tab:'+i,tab:i,offset:st.offsets?.[i]||0}));
  if(st.tab>=0){const page=model.pages.find((p:any)=>p.request.typeId===model.config.tabs[st.tab].typeId&&p.request.limit>0&&p.request.offset===(st.offsets?.[st.tab]||0));if(page&&page.request.offset+page.request.limit<page.result.total)candidates.unshift({action:'next',tab:st.tab,offset:page.request.offset+page.request.limit});}
  const needed=candidates.filter(({tab,offset}:{tab:number;offset:number})=>{const t=model.config.tabs[tab],limit=Math.min(model.config.pageSize||25,Math.max(1,Math.floor(480/t.columns.length))),filters=JSON.stringify(Object.entries(st.filters?.[tab]||{}).filter(([,v])=>v!=='').sort());const page=model.pages.find((p:any)=>p.request.typeId===t.typeId&&(p.request.q||'')===(st.queries?.[tab]||'')&&JSON.stringify(p.request.sort||null)===JSON.stringify(st.sorts?.[tab]?{field:st.sorts[tab],direction:st.sortDescending?'desc':'asc'}:null)&&p.request.limit===limit&&p.request.offset===offset&&JSON.stringify(Object.entries(p.request.filters||{}).sort())===filters&&Date.now()-p.receivedAt<SNAPSHOT_TTL);return !page||page.result.rows.some((r:any)=>t.columns.some((f:any)=>!model.cachedControls?.[f.fieldId+':'+r.id]));});
  if(!needed.length)return;
  // L2.4 (architecture G): right after the first screen, every other tab is prepared quietly, nearest first; it waits while
  // the page is hidden and stops when the person acts (generation changes) or a save runs.
  prefetchTimer.current=setTimeout(async()=>{for(const {action} of needed){try{await preparationTurn(()=>true);}catch{return;}try{
   if(!live.current||busyRef.current||generation.current!==captured)return;
   const next=await readFrontend({...(c?viewRequest(c):{previewId}),...(navigationRef.current?{route:navigationRef.current.route}:{}),state:st,event:{kind:'click',action}},{background:true});
   if(!live.current||generation.current!==captured||busyRef.current||!output.current||next.accessVersion!==output.current.accessVersion)return;
   const merged=mergeTrackerSnapshot(output.current,next);output.current={...output.current,tracker:merged.tracker};
   frame.current?.contentWindow?.postMessage({kind:'trialy.cache',channel:channel.current,tracker:merged.tracker},'*');
  }catch{/* Optional prefetch does not replace the view. */}}},150);
 }
 const paintPending=useRef(false),freshScreen=useRef(false);
 const send=()=>{paintPending.current=false;const browser=codeFor(output.current&&browserSent.current!==output.current?output.current.browser:undefined);if(output.current)browserSent.current=output.current;queueMicrotask(()=>{freshScreen.current=false;});if(output.current&&current.current&&!previewId)rememberOutput(current.current,output.current);if(output.current)frame.current?.contentWindow?.postMessage({kind:'trialy.render',channel:channel.current,fresh:freshScreen.current,html:output.current.html,css:output.current.css,controls:output.current.controls,connected:output.current.connected,state:output.current.state,tracker:output.current.tracker,navigationOnly:embedded,fill:output.current.runtime==='trialy-frontend-js-v2',...(browser?{browser,verify:output.current.verify}:{}),appLinks:platformRef.current.enabled,appOrigin:platformRef.current.origin,linkContext:navigationRef.current?.location??parseAppUrl(location.pathname+location.search)??(component?{appId:component.id,workspaceId:component.workspace_id,source:'component'}:null)},'*');};
 useEffect(()=>{if(ready)send();},[platform.enabled,platform.origin]);
 async function run(event:any={kind:'open'}){
  if(event.action==='tracker:layout'){onLayout?.();return;}if(event.action==='tracker:access'){onAccess?.();return;}
  if(blocked.current)return;if(busyRef.current){if(/^tab:/.test(event.action||''))eventQueue.current=eventQueue.current.filter(e=>!/^tab:/.test(e.action||''));if(eventQueue.current.length<50)eventQueue.current.push(event);return;}cancelPrefetch();busyRef.current=true;setBusy(true);onBusyChange?.(true);setError('');if(event.action==='bound-batch')frame.current?.contentWindow?.postMessage({kind:'trialy.save-start',channel:channel.current,cells:true},'*');
  const runStarted=performance.now();let serverFailed=false;
  try{
   const c=current.current,explicitApproval=approvedAction.current===event.action;approvedAction.current=null;
   if(['tracker:create'].includes(event.action)||/^tracker:(duplicate|delete):/.test(event.action)){
    if(!c||!output.current?.tracker?.writable)throw Error('This tracker is read-only.');
    const model=output.current.tracker,tab=model.config.tabs[state.current?.newRow?.tab??state.current?.tab];
    if(!tab)throw Error('Select a table first.');
    // P5, D16, D19 (4.4, 4.6): adding, duplicating and deleting a row save directly, without a review dialog. A delete is an archive; Undo brings it back.
    let changes:any[];const deletion=event.action.startsWith('tracker:delete:');
    if(event.action==='tracker:create'){
     const raw=JSON.parse(event.form.data),data:Record<string,unknown>={};
     for(const f of tab.columns.filter((f:any)=>f.editable)){
      let v=raw[f.field];if(v===undefined||v==='')continue;
      if(f.multiple){v=String(v).split('\n').filter(Boolean);if(['number','money'].includes(f.kind))v=v.map(Number);}
      else if(['number','money'].includes(f.kind))v=Number(v);
      data[f.field]=v;
     }
     changes=[{kind:'create_record',typeId:tab.typeId,data}];
    }else{
     const recordId=event.action.split(':')[2],row=model.pages.filter((p:any)=>p.request.typeId===tab.typeId).flatMap((p:any)=>p.result.rows).find((r:any)=>r.id===recordId);
     if(!row)throw Error('Record unavailable; reopen the table.');
     changes=deletion?[{kind:'archive_record',recordId,expectedVersion:row.version}]:[{kind:'create_record',typeId:tab.typeId,data:Object.fromEntries(tab.columns.filter((f:any)=>f.editable&&Object.hasOwn(row.data,f.field)).map((f:any)=>[f.field,row.data[f.field]]))}];
    }
    const started=performance.now(),saved=await call('save_app_records',{request:{...viewRequest(c),requestKey:crypto.randomUUID(),changes}},{background:true});
    ux.current?.record('save',performance.now()-started);
    if(!live.current)return;
    setAdding(false);setUndo(saved.undoId?{undoId:saved.undoId,label:deletion?'Record deleted':event.action==='tracker:create'?'Record added':'Record duplicated'}:null);
    const next=await readFrontend({...viewRequest(c),...(navigationRef.current?{route:navigationRef.current.route}:{}),state:{...state.current,newRow:null,...(deletion?{detail:null}:{})},event:{kind:'open'}});
    if(!live.current)return;
    const merged=mergeTrackerSnapshot(output.current,next);output.current=merged;state.current=merged.state;send();prefetch(merged);
    return;
   }
   const request:any={...(previewId?{previewId}:viewRequest(c)),...browserRequest(c),...(!previewId&&['click','change','submit'].includes(event.kind)&&!navigationRead(event)?{requestKey:actionKey(event)}:{}),state:state.current,event,...(navigationRef.current?{route:navigationRef.current.route}:{})};
   let result;
   try{result=await readFrontend(request);}catch(e){
    // Renew only navigation reads. Never replay a write or discard a local draft.
    if(!['app_view_expired','app_view_incompatible'].includes((e as any)?.code)||localEditsRef.current||!c||!(navigationRead(event)))throw e;
    const {viewId,...renewed}=request;result=await readFrontend(renewed);
   }
   setRetryEvent(null);
   // P10: a direct save is timed from the edit to the saved screen.
   if(result.saved)ux.current?.record('save',performance.now()-runStarted);
   if(!live.current)return;
   // A completed tracker cell edit or explicit app action approves the visible edits. The server still validates a precise proposal and its digest before committing.
   if(result.proposal&&explicitApproval&&(event.action==='bound-batch'||event.action==='save-layout'&&output.current?.tracker)){
    const p=result.proposal;saveReceipt.current={proposal:p};
    await finishSave();return;
   }
   // A proposal has not changed persisted data yet. Keep the user's submitted
   // fields visible instead of rendering the pre-save database values over them.
   if(result.proposal){setProposal(result.proposal);setReviewProposal(true);blocked.current=true;eventQueue.current=[];return;}
   if(result.browser&&request.event?.kind==='open')result={...result,verify:{state:request.state,event:request.event}};
   if(result.notice)chrome.notify(result.notice);
   result=mergeTrackerSnapshot(output.current,result);output.current=result;state.current=result.state;setStandard(!!result.tracker);setFill(!!result.tracker||result.runtime==='trialy-frontend-js-v2');setFrameUrl(result.frameUrl);setProposal(result.proposal);setConnectorReviews(result.connectorReviews??[]);setCustomDirty(false);setLoadFailed(false);setSchemaChanged(false);
   if(result.proposal){blocked.current=true;eventQueue.current=[];}
   // P5 (4.4): while more of the person's actions are waiting, an earlier screen is not painted: it would replace what they typed since, and the next action would read and save the old value. The latest action's screen is shown.
   if(!eventQueue.current.length||result.tracker||result.proposal)send();else paintPending.current=true;prefetch(result);
  }catch(e){serverFailed=true;if(live.current){setSchemaChanged((e as any)?.code==='manifest_stale');if(navigationRead(event)){
   if(unavailable(e)){clearOutput();setLoadFailed(true);onUnavailable?.('No app is available');}
   else if(!output.current&&current.current&&(e as any)?.code!=='runtime_busy')await loadPublished();
   else {setLoadFailed(!output.current);if(['app_view_expired','component_changed','app_view_incompatible'].includes((e as any)?.code))setPublishedUpdate(true);else {actionError(e);setRetryEvent(event);}}
  }else if(event.action==='bound-batch'){
   frame.current?.contentWindow?.postMessage({kind:'trialy.save-failed',channel:channel.current,message:(e as Error).message||'Not saved'},'*');
   setError((e as any)?.code==='stale_value'?'Someone changed this value first. The newer value is shown; your edit was not saved.':((e as Error).message||'Your edit could not be saved. The earlier value is back.'));
   if((e as any)?.code==='stale_value'||(e as any)?.code==='stale_version')void run({kind:'open'});
  }else{actionError(e);const code=(e as any)?.code,status=(e as any)?.status;if(current.current&&['click','change','submit'].includes(event.kind)&&(!status||status>=500||code==='temporary'))setRetryEvent(event);}}}finally{busyRef.current=false;onBusyChange?.(false);if(live.current){setBusy(false);frame.current?.contentWindow?.postMessage({kind:'trialy.save-idle',channel:channel.current,blocked:!!saveReceipt.current||!!proposal},'*');if(!output.current?.tracker)frame.current?.contentWindow?.postMessage({kind:'trialy.server-idle',channel:channel.current,failed:serverFailed},'*');if(eventQueue.current.length&&!blocked.current)void run(eventQueue.current.shift());else if(paintPending.current)send();}}
 }
 /** G8 (4.6): the standard tracker offers Undo for the last add, duplicate or delete, while the app stays open. */
 async function undoLast(){
  const c=current.current,u=undo;if(!c||!u||busyRef.current||!output.current?.viewId)return;busyRef.current=true;setBusy(true);
  try{
   await call('undo_app_change',{request:{componentId:c.id,viewId:output.current.viewId,undoId:u.undoId}},{background:true});setUndo(null);
   const next=await readFrontend({...viewRequest(c),...(navigationRef.current?{route:navigationRef.current.route}:{}),state:state.current,event:{kind:'open'}});
   if(!live.current)return;const merged=mergeTrackerSnapshot(output.current,next);output.current=merged;state.current=merged.state;send();prefetch(merged);
  }catch(e){setUndo(null);setError((e as Error).message||'This action can no longer be undone.');}
  finally{busyRef.current=false;if(live.current)setBusy(false);}
 }
 function finishSave(){
  if(saveTask.current)return saveTask.current;
  const task=completeSave().finally(()=>{if(saveTask.current===task)saveTask.current=null;});saveTask.current=task;return task;
 }
 async function completeSave(){
  cancelPrefetch();
  const receipt=saveReceipt.current,p=receipt.proposal;
  if(!receipt.saved){const started=performance.now();
   // 3.4: an app change proposed from inside the app opens the installation popup when it affects access, connections or automations.
   if(!receipt.deletion&&['save_component','create_tracker'].includes(p.body?.kind)){if(!await approve(call,p,'Publish'))return false;}
   else await call(receipt.deletion?'commit_change':'confirm_workspace_change',{previewId:p.id,digest:p.digest,confirmed:true});receipt.saved=true;ux.current?.record('save',performance.now()-started);}
  if(!live.current)return false;
  if(saveReceipt.current!==receipt){setSavedPhase('unavailable');return false;}
  // Acknowledged writes are complete. Freeze the retained view until an
  // authorized reload succeeds; neither retries nor old frame events may resave.
  setSavedPhase('refreshing');setFooter(null);setRecordReview(null);setProposal(null);setReviewProposal(false);setCustomDirty(false);setRetryEvent(null);setError('');blocked.current=true;eventQueue.current=[];approvedAction.current=null;navigationRef.current?.setDirty(false);
  frame.current?.contentWindow?.postMessage({kind:'trialy.save-start',channel:channel.current},'*');
  try{
   if(p.body?.kind==='save_component'||receipt.reloadLatest){if(!await loadPublished(true))return false;}
   else{
    receipt.reloadRequest??={...viewRequest(),...browserRequest(current.current),...(navigationRef.current?{route:navigationRef.current.route}:{}),state:{...state.current,settings:false,layoutDraft:null,detail:null,newRow:null},event:{kind:'open'}};
    let result;
    try{result=await readFrontend(receipt.reloadRequest);}catch(e){
     // Renew an expired read lease without replaying the acknowledged action or
     // changing the loaded app version. Other failures retain the retry notice.
     if(!receipt.reloadRequest.viewId||!['app_view_expired','app_view_incompatible'].includes((e as any)?.code))throw e;
     const {viewId,...renewed}=receipt.reloadRequest;receipt.reloadRequest=renewed;
     result=await readFrontend(renewed);
    }
    if(!live.current||saveReceipt.current!==receipt)return false;
    result=mergeTrackerSnapshot(null,result);output.current=result;state.current=result.state;setFrameUrl(result.frameUrl);setSchemaChanged(false);send();prefetch(result);
   }
  }catch(e){
   if(!live.current||saveReceipt.current!==receipt)return false;
   if(unavailable(e))revoke();else {setSavedPhase('failed');setSchemaChanged((e as any)?.code==='manifest_stale');}
   return false;
  }
  setSavedPhase(null);setAdding(false);blocked.current=false;saveReceipt.current=null;frame.current?.contentWindow?.postMessage({kind:'trialy.save-idle',channel:channel.current,blocked:false},'*');return true;
 }
 async function retrySaved(latest=false){if(busyRef.current)return;if(latest&&saveReceipt.current?.saved)saveReceipt.current.reloadLatest=true;busyRef.current=true;setBusy(true);try{await finishSave();}catch(e){actionError(e);}finally{busyRef.current=false;if(live.current)setBusy(false);}}
 // Install the initial output and message listener before a cached frame can signal readiness.
 useLayoutEffect(()=>{live.current=true;if(requests.current.signal.aborted)requests.current=new AbortController();if(initialOutput){output.current=mergeTrackerSnapshot(null,initialOutput);if(output.current.browser&&!output.current.verify)output.current={...output.current,verify:{state:null,event:{kind:'open'}}};state.current=initialOutput.state;setStandard(!!initialOutput.tracker);setFill(!!initialOutput.tracker||initialOutput.runtime==='trialy-frontend-js-v2');setFrameUrl(initialOutput.frameUrl);setProposal(initialOutput.proposal);onBusyChange?.(false);prefetch(output.current);}else{const last=!previewId?recall(component):null;if(last){output.current=last;state.current=last.state;setStandard(!!last.tracker);setFill(!!last.tracker||last.runtime==='trialy-frontend-js-v2');setFrameUrl(last.frameUrl);}void run();}return()=>{live.current=false;cancelPrefetch();requests.current.abort();};},[]);
 const [integration,setIntegration]=useState<{role:string}|null>(null);
 const [upload,setUpload]=useState<{context:string}|null>(null);
 const routeKey=JSON.stringify([navigation?.route,navigation?.reset]),lastRoute=useRef(routeKey),lastReset=useRef(navigation?.reset);
 useEffect(()=>{if(lastRoute.current!==routeKey){lastRoute.current=routeKey;if(lastReset.current!==navigation?.reset){lastReset.current=navigation?.reset;state.current=null;blocked.current=false;setProposal(null);setFooter(null);setRecordReview(null);}setCustomDirty(false);void run();}},[routeKey]);
 useEffect(()=>{navigation?.setDirty(localEdits);return()=>navigation?.setDirty(false);},[localEdits,navigation?.setDirty]);
 useEffect(()=>{if(component&&component!==current.current){current.current=component;void run();}},[component]);
 // Only trialy.ready starts a document. A later iframe load must not repaint over edits.
 useLayoutEffect(()=>{const receive=(e:MessageEvent)=>{if(e.source!==frame.current?.contentWindow)return;if(e.data?.kind==='trialy.ready'){browserSent.current=null;engineLoaded.current=null;setReady(true);send();}
  // 5.1: the frame says whether it can run the app itself; a host that refuses WebAssembly stays on server mode (D21).
  else if(e.data?.kind==='trialy.engine'){const c=current.current;if(e.data.status==='unavailable')engineAvailable=false;else if(e.data.status==='loaded'){engineAvailable=true;if(c)engineLoaded.current=c.id+':'+c.version;}else if(e.data.status==='mismatch')engineLoaded.current=null;}
  else if(e.data?.kind==='trialy.viewport'&&['phone','panel','wide'].includes(e.data.width))viewport.current={width:e.data.width,coarse:!!e.data.coarse};
  else if(e.data.channel===channel.current){
   if(saveReceipt.current?.saved&&!['trialy.rendered','trialy.resize'].includes(e.data.kind))return;
   // U4: platform:access opens the app's own Access panel, the same as the Access item in the app's settings.
   if(e.data.kind==='trialy.link'&&e.data.href==='platform:access'&&onAccess)onAccess();
   else if(e.data.kind==='trialy.link'&&typeof e.data.href==='string')navigationRef.current?.navigate(e.data.href);
   else if(e.data.kind==='trialy.integration'&&typeof e.data.role==='string'&&current.current?.id)setIntegration({role:e.data.role});
   else if(e.data.kind==='trialy.open'&&typeof e.data.role==='string'&&current.current?.id){const recordId=typeof e.data.recordId==='string'?e.data.recordId:undefined;void call('resolve_app_open',{appId:current.current.id,role:e.data.role.slice(0,81),...(recordId?{recordId}:{})}).then((r:any)=>{if(r?.kind==='app'&&navigationRef.current)navigationRef.current.navigate(r.href);else if(r?.href)window.location.assign(r.href);}).catch((err:any)=>setError((err as Error).message));}
   else if(e.data.kind==='trialy.document'&&e.data.action==='upload'&&current.current?.id&&!busyRef.current)setUpload({context:String(e.data.context??'').slice(0,200)});
   else if(e.data.kind==='trialy.dirty'){if(e.data.dirty)navigationRef.current?.setDirty(true);setCustomDirty(!!e.data.dirty);}
   else if(e.data.kind==='trialy.approve'&&output.current?.tracker&&['bound-batch','tracker:create','save-layout'].includes(e.data.action))approvedAction.current=e.data.action;
   else if(e.data.kind==='trialy.notice')setError(e.data.message);
   // 5.1: a screen the frame made itself. The host keeps it as the current screen; no request was made.
   else if(e.data.kind==='trialy.local'&&output.current&&!output.current.tracker){const next={...output.current,html:String(e.data.html??''),css:String(e.data.css??''),state:e.data.state};output.current=next;browserSent.current=next;state.current=e.data.state;if(current.current)rememberOutput(current.current,next);if(typeof e.data.ms==='number')ux.current?.record('interaction',e.data.ms,'browser');
    if(e.data.notice&&['info','success','error'].includes(e.data.notice.kind))chrome.notify({kind:e.data.notice.kind,message:String(e.data.notice.message).slice(0,300)});
    if('context' in e.data&&current.current&&JSON.stringify(e.data.context)!==JSON.stringify(output.current.browser?.input?.context??null)){const c=current.current;void call('set_app_context',{request:{componentId:c.id,context:e.data.context}},{background:true}).catch(()=>{});if(output.current.browser?.input)output.current.browser.input.context=e.data.context;}}
   // 5.1: reads a screen made in the frame still needs, filled in one request without running the app.
   else if(e.data.kind==='trialy.reads'&&Array.isArray(e.data.reads)&&current.current&&output.current&&!output.current.tracker){const c=current.current,id=e.data.id,reads=e.data.reads.slice(0,12).map((r:any)=>({name:String(r.name),input:r.input}));
    // L2.4: reads for screens prepared in the background wait while the page is hidden or a save is running.
    const viewId=output.current.viewId;
    void (e.data.prefetch?preparationTurn(()=>live.current&&!busyRef.current):Promise.resolve()).then(()=>call('read_app_data',{request:{componentId:c.id,expectedVersion:c.version,...(viewId?{viewId}:{}),reads}},{background:true})).then((r:any)=>{if(!live.current)return;if(r?.version!==c.version){setPublishedUpdate(true);throw Error('version');}
     frame.current?.contentWindow?.postMessage({kind:'trialy.reads-result',channel:channel.current,id,results:reads.map((x:any,i:number)=>r.results[i]?.ok?{...x,result:r.results[i].value}:{...x,error:r.results[i]?.error?.message??'Capability unavailable'})},'*');})
     .catch(()=>{if(live.current)frame.current?.contentWindow?.postMessage({kind:'trialy.reads-result',channel:channel.current,id,failed:true},'*');});}
   else if(e.data.kind==='trialy.rendered'){const now=performance.now();if(opened.current!==null){ux.current?.record('open',now-opened.current);opened.current=null;}else if(interaction.current!==null)ux.current?.record('interaction',now-interaction.current);interaction.current=null;onRendered?.();}
   else if(e.data.kind==='trialy.footer')setFooter(e.data.footer);
   else if(e.data.kind==='trialy.state'){const old=state.current,next=e.data.state;state.current=next;if(old?.tab!==next?.tab||old?.settings!==next?.settings)setViewRevision(n=>n+1);setDetailsOpen(!!next?.detail);if(output.current&&(old?.tab!==next?.tab||JSON.stringify(old?.offsets)!==JSON.stringify(next?.offsets)||JSON.stringify(old?.filters)!==JSON.stringify(next?.filters))){cancelPrefetch();prefetch({...output.current,state:next});}}
   else if(e.data.kind==='trialy.resize'&&!output.current?.tracker&&output.current?.runtime!=='trialy-frontend-js-v2'&&Number.isFinite(e.data.height))setHeight(Math.max(200,Math.min(20000,e.data.height)));
   else if(e.data.kind==='trialy.event'&&!proposal){state.current=e.data.state??state.current;interaction.current=performance.now();void run(e.data.event);}
  }
 };window.addEventListener('message',receive);return()=>window.removeEventListener('message',receive);},[proposal]);
 useEffect(()=>{if(!detailsOpen)return;const previous=document.body.style.overflow;document.body.style.overflow='hidden';return()=>{document.body.style.overflow=previous;};},[detailsOpen]);
 useEffect(()=>{const banner=updateBanner.current,workspace=banner?.closest<HTMLElement>('.ty-workspace');if(!banner||!workspace)return;const resize=()=>{workspace.style.setProperty('--ty-update-space',Math.ceil(banner.getBoundingClientRect().height+16)+'px');if(standard&&frame.current)setHeight(Math.max(200,window.innerHeight-frame.current.getBoundingClientRect().top));};resize();const observer=new ResizeObserver(resize);observer.observe(banner);return()=>{observer.disconnect();workspace.style.removeProperty('--ty-update-space');};},[publishedUpdate,standard]);
 // P9 (5.4): standard trackers and v2 apps fill the space below the header and scroll inside the frame.
 useEffect(()=>{if(!fill||!frame.current)return;const size=()=>{const top=frame.current?.getBoundingClientRect().top??72,workspace=frame.current?.closest<HTMLElement>('.ty-workspace'),review=workspace?.querySelector<HTMLElement>('.ty-preview-approval:not([hidden] *)'),bottom=review?review.getBoundingClientRect().top:window.innerHeight;setHeight(Math.max(200,bottom-top));};size();window.addEventListener('resize',size);const observer=new ResizeObserver(size);observer.observe(document.documentElement);return()=>{window.removeEventListener('resize',size);observer.disconnect();};},[fill,frameUrl,ready,adding,publishedUpdate,savedPhase]);
 // B1: only time the user can see counts towards a slow load, so a background tab no longer ends in "Retry loading".
 useEffect(()=>{if(!frameUrl||ready)return;let timer:ReturnType<typeof setTimeout>|undefined;const arm=()=>{clearTimeout(timer);if(document.visibilityState!=='hidden')timer=setTimeout(()=>setLoadFailed(true),8000);};arm();document.addEventListener('visibilitychange',arm);return()=>{clearTimeout(timer);document.removeEventListener('visibilitychange',arm);};},[frameUrl,ready]);
 // G2: the app's name lives in the platform header.
 useEffect(()=>{const name=component?.name??null;chrome.setAppName(name);return()=>chrome.setAppName(null);},[component?.name,chrome.setAppName]);
 const retryLoad=()=>{if(saveReceipt.current?.saved){void retrySaved();return;}setLoadFailed(false);if(frameUrl&&!ready&&frame.current){frame.current.src=frameUrl;}else void (current.current?loadPublished():run());};
 if(loadFailed&&!ready&&!frameUrl)return <><SavedRefreshNotice phase={savedPhase}/><AppUnavailable onHome={onHome} onRetry={savedPhase==='unavailable'?undefined:retryLoad} reason={savedPhase==='unavailable'?'missing':schemaChanged?'schema':'load'}/></>;
 return <section className={`ty-tracker-surface ${standard?'ty-tracker--standard':''} ${detailsOpen?'ty-tracker--details':''}`} aria-label={platform.enabled?"App":"Tracker"}>{integration&&current.current&&<IntegrationDialog call={call} appId={current.current.id} role={integration.role} onClose={()=>setIntegration(null)} onChanged={()=>void loadPublished()}/>}
 {upload&&current.current&&<DocumentUploadDialog call={call} onClose={()=>setUpload(null)} onSaved={(versionId)=>{const context=upload.context;setUpload(null);void run({kind:'change',action:'document:uploaded'+(context?':'+context:''),value:versionId,form:{}});}}/>}
 {schemaChanged&&ready&&<div role="status">The saved app is still here. Its connected fields changed and need review.</div>}
 {error&&<SystemNotice error message={error} onDismiss={()=>setError('')}/>}{undo&&standard&&<div className="ty-undo" role="status"><span>{undo.label}</span><button type="button" className="ty-button" disabled={busy} onClick={()=>void undoLast()}>Undo</button><button type="button" className="ty-undo-dismiss" aria-label="Dismiss" onClick={()=>setUndo(null)}>×</button></div>}{retryEvent&&<div className="ty-actions"><button className="ty-button" disabled={busy} onClick={()=>{if(retryEvent.action==='bound-batch')approvedAction.current='bound-batch';void run(retryEvent);}}>{retryEvent.action==='bound-batch'||!navigationRead(retryEvent)?'Retry':'Retry loading'}</button></div>}{saveReceipt.current&&!saveReceipt.current.saved&&!busy&&<div className="ty-runtime-recovery"><button onClick={()=>void retrySaved()}>Retry save</button></div>}
 {!adding&&<SavedRefreshNotice phase={savedPhase} onRetry={()=>void retrySaved()}/>}
 {publishedUpdate&&<div ref={updateBanner} className="ty-app-update" role="status"><span>This app has been updated. Refresh when you’re ready.</span><button disabled={busy} onClick={()=>saveReceipt.current?.saved?void retrySaved(true):localEditsRef.current?setConfirmUpdate(true):void loadPublished()}>Refresh to latest version</button></div>}
 {confirmUpdate&&<div className="ty-content-overlay"><section className="ty-confirm-dialog" role="alertdialog" aria-modal="true" aria-label="Load published update"><h2>Discard your unsaved edits?</h2><p>Your local edits will be discarded when the published update loads.</p><button onClick={()=>setConfirmUpdate(false)}>Keep editing</button><button disabled={busy} onClick={()=>void loadPublished()}>Discard edits and load update</button></section></div>}
 {!standard&&ready&&<div className="ty-actions"><button disabled={busy||!!proposal} onClick={()=>saveReceipt.current?.saved?void retrySaved(true):current.current?(localEditsRef.current?setConfirmUpdate(true):void loadPublished()):void run()}>Refresh</button></div>}
 {adding&&<div className="ty-record-entry"><SavedRefreshNotice phase={savedPhase} onRetry={()=>void retrySaved()}/><div inert={!!savedPhase}><TrackerRecordForm initialTypeId={output.current?.tracker?.config.tabs[state.current?.tab]?.typeId} component={{...current.current,viewId:output.current?.viewId}} call={call} onPreview={async p=>{try{if(saveReceipt.current)await call('discard_workspace_preview',{previewId:p.id});else saveReceipt.current={proposal:p};if(await finishSave())setAdding(false);setError('');}catch(e){actionError(e);throw e;}}} onClose={()=>setAdding(false)}/></div></div>}
 {recordReview&&<div className="ty-content-overlay"><section className="ty-confirm-dialog" role="dialog" aria-modal="true" aria-label="Review record change"><h2>{recordReview.deletion?'Delete record?':'Duplicate record?'}</h2><p>{recordReview.deletion?'Remove this record from active tables. Its history is retained.':'Create a new record with these values.'}</p><ChangeSummary value={recordReview.proposal.summary??recordReview.proposal.body}/><button className="ty-button" disabled={busy||!!saveReceipt.current?.saved} onClick={async()=>{setBusy(true);try{await call(recordReview.deletion?'discard_preview':'discard_workspace_preview',{previewId:recordReview.proposal.id});saveReceipt.current=null;setRecordReview(null);setError('');}catch(e){actionError(e);}finally{setBusy(false);}}}>Cancel</button><button className="ty-button ty-button--primary" disabled={busy} onClick={async()=>{setBusy(true);try{saveReceipt.current??={proposal:recordReview.proposal,deletion:recordReview.deletion};await finishSave();}catch(e){actionError(e);}finally{setBusy(false);}}}>{recordReview.deletion?'Delete record':'Duplicate record'}</button></section></div>}
 {connectorReviews[0]&&embedded?<div className="ty-actions"><a className="ty-button ty-button--primary" href={connectorReviews[0].reviewUrl} target="_blank" rel="noopener noreferrer">Review request in TrialAgents</a></div>:connectorReviews[0]&&<ConnectorReview reviewId={connectorReviews[0].reviewId} call={call} onClose={()=>setConnectorReviews(r=>r.slice(1))} onConfirmed={result=>{setConnectorReviews(r=>r.slice(1));void run({kind:'click',action:'connector:completed',form:{result:JSON.stringify(result)}});}}/>}
 {reviewProposal&&proposal&&<div className="ty-content-overlay"><section className="ty-confirm-dialog" role="dialog" aria-modal="true" aria-label="Review app changes"><h2>Review changes</h2><ChangeSummary value={proposal.summary??proposal.body}/><button disabled={busy} onClick={async()=>{try{await call('discard_workspace_preview',{previewId:proposal.id});setProposal(null);setReviewProposal(false);blocked.current=false;}catch(e){actionError(e);}}}>Keep editing</button><button disabled={busy} onClick={async()=>{setBusy(true);try{saveReceipt.current??={proposal};await finishSave();setError('');}catch(e){setReviewProposal(false);actionError(e);}finally{setBusy(false);}}}>Save changes</button></section></div>}
 {!ready&&(loadFailed?<div role="status">The app is taking longer to load. <button onClick={retryLoad}>Retry loading</button></div>:<div className="ty-runtime-loading" aria-busy="true" aria-label="Loading app"/>)}
 {(frameUrl||platform.frameDocument)&&<iframe inert={adding||!!recordReview||!!savedPhase} ref={frame} title="Saved frontend code" sandbox={platform.enabled?"allow-scripts allow-popups allow-popups-to-escape-sandbox":"allow-scripts"} referrerPolicy="no-referrer" src={platform.frameDocument?undefined:frameUrl} srcDoc={platform.frameDocument} style={{width:'100%',height:detailsOpen?'100%':height+'px',border:0,display:'block'}}/>}
 </section>;
}

