import {platformBuild} from '../../../app/web/build.js';
import {WorkspaceProgress} from '../WorkspaceActivity.js';
import {PlatformChromeProvider,usePlatformChrome} from '../PlatformChrome.js';
import {AssistantLinks} from '../AssistantLinks.js';
import {BrandMark} from '../BrandMark.js';
import {AppPlatform} from '../AppPlatform.js';
import {PendingChangesFooter} from '../PendingChanges.js';
import {continueCreationInChat} from '../creation.js';
import {EmbeddedNavigation} from './PageNavigation.js';
import React,{useEffect,useRef,useState} from 'react';
import {Icon,type IconName} from './Icon.js';
import './design.css';
import './brand.css';
import './scroll.css';
import './platform-shell.css';
import './archived.css';
export type Destination='home'|'templates'|'database'|'logs'|'access-control'|'settings'|'connectors'|'automations';
const entries:{id:Destination;label:string;icon:IconName}[]=[{id:'home',label:'Apps',icon:'grid'},{id:'database',label:'Database',icon:'database'},{id:'access-control',label:'Access',icon:'lock'},{id:'logs',label:'Logs',icon:'logs'}];
/** The shell owns the platform header, sidebar, shared message and the one approval footer (U1, U2, A6). */
export function WorkspaceShell(props:Parameters<typeof Shell>[0]){return <PlatformChromeProvider><Shell {...props}/></PlatformChromeProvider>;}
function Shell({children,selected,onNavigate,accountName,accountEmail,embedded=false,appView=false,working=false,headerActions,onOpenApp,onNew}:{children:React.ReactNode;selected:Destination;onNavigate:(d:Destination)=>void;accountName:string;accountEmail?:string;embedded?:boolean;appView?:boolean;working?:boolean;headerActions?:React.ReactNode;onOpenApp?:()=>void;onNew?:(kind:string)=>void}){
 const platform=React.useContext(AppPlatform),chrome=usePlatformChrome(),appName=appView?chrome.appName:null,appStatus=appView?chrome.appStatus:null;
 const status=appStatus&&<span className="ty-header-status" role="status"><span>{appStatus.label}</span>{appStatus.action&&<button type="button" disabled={appStatus.action.disabled} onClick={appStatus.action.onSelect}>{appStatus.action.label}</button>}</span>;
 const destinations=platform.enabled?[{id:'home' as const,label:'Apps',icon:'grid' as const},...entries.slice(1,3),...(platformBuild?[]:[{id:'automations' as const,label:'Automations',icon:'automation' as const}]),{id:'connectors' as const,label:'Connectors',icon:'chain' as const},entries[3]]:entries;
 const [newMenu,setNewMenu]=useState(false);
 // The rebuilt website overlays its drawer below the desktop breakpoint.
 // Keep the existing website and embedded panels on their own defaults.
 const responsive=platformBuild&&!embedded;
 const narrow=()=>responsive&&window.matchMedia('(max-width:760px)').matches;
 const [open,setOpen]=useState(()=>!appView&&!narrow()),toggle=useRef<HTMLButtonElement>(null);
 useEffect(()=>{
  if(!responsive){setOpen(!appView);return;}
  const media=window.matchMedia('(max-width:760px)');
  const sync=()=>{setOpen(!appView&&!media.matches);setNewMenu(false);};
  sync();
  media.addEventListener('change',sync);
  return()=>media.removeEventListener('change',sync);
 },[appView,responsive,embedded?selected:undefined]);
 function close(){setOpen(false);toggle.current?.focus({preventScroll:true});}
 useEffect(()=>{if(!open)return;const key=(e:KeyboardEvent)=>{if(e.key==='Escape')close();};document.addEventListener('keydown',key);return()=>document.removeEventListener('keydown',key);},[open]);
 useEffect(()=>{if(!newMenu)return;const closeMenu=(e:MouseEvent)=>{if(!(e.target as Element)?.closest('.ty-new-menu'))setNewMenu(false);};const key=(e:KeyboardEvent)=>{if(e.key==='Escape')setNewMenu(false);};document.addEventListener('click',closeMenu);document.addEventListener('keydown',key);return()=>{document.removeEventListener('click',closeMenu);document.removeEventListener('keydown',key);};},[newMenu]);
 const resetAutomationRoute=(tab?:string)=>{const url=new URL(window.location.href);for(const key of ['automationId','automationKind','automationMode'])url.searchParams.delete(key);if(tab)url.searchParams.set('tab',tab);window.history.replaceState({},'',url);window.dispatchEvent(new Event('trialy:navigation-reset'));};
 const navigate=(d:Destination)=>{setNewMenu(false);if(!window.dispatchEvent(new CustomEvent('trialy:navigate',{detail:d,cancelable:true})))return;if(!appView)resetAutomationRoute(d==='settings'?'access':d);onNavigate(d);if(narrow())close();else if(embedded||!appView)setOpen(true);};
 const navigationToggle=<button ref={toggle} className="ty-icon-button ty-shell-toggle" aria-label={open?'Collapse navigation':'Expand navigation'} aria-expanded={open} aria-controls="ty-navigation-drawer" onClick={()=>setOpen(!open)}><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="3"/><path d="M9 4v16"/></svg></button>;
 const navigation=<><nav aria-label="Main navigation"><div className="ty-new-menu"><button className="ty-nav-new" aria-label="New" aria-haspopup="menu" aria-expanded={newMenu} onClick={()=>setNewMenu(!newMenu)}><Icon name="plus"/>New</button>{newMenu&&<div role="menu" aria-label="Create new">{(platform.enabled?[['app','App'],['project','Project']]:[['project','Project'],['tracker','Tracker'],['form','Form'],['visualization','Dashboard'],['automation','Automation'],['custom','Custom app']]).map(([kind,label])=><button key={kind} role="menuitem" onClick={()=>{if(!window.dispatchEvent(new CustomEvent('trialy:navigate',{detail:'create',cancelable:true})))return;if(!appView)resetAutomationRoute();setNewMenu(false);if((embedded||narrow())&&open)close();if(onNew)onNew(kind);else continueCreationInChat(kind);}}>{label}</button>)}</div>}</div>{destinations.map(e=><button key={e.id} aria-label={e.label} title={e.label} aria-current={selected===e.id?'page':undefined} onClick={()=>navigate(e.id)}><Icon name={e.icon}/>{e.label}{selected===e.id&&<span className="ty-nav-dot"/>}</button>)}</nav><div className="ty-sidebar-bottom"><button className="ty-settings-button" aria-label="Settings" title="Settings" aria-current={selected==='settings'?'page':undefined} onClick={()=>navigate('settings')}><Icon name="settings"/>Settings{embedded&&<Icon name="external" size={14}/>}</button><div className="ty-account"><span className="ty-avatar">{accountName.slice(0,1)}</span><div><strong>{accountName===accountEmail?'Account':accountName}</strong></div>{accountEmail&&<small className="ty-account-email" title={accountEmail}>{accountEmail}</small>}</div></div></>;
 if(!embedded)return <EmbeddedNavigation.Provider value={false}><div className={`ty-workspace ty-platform-shell ${appView?'ty-platform-app':''} ${open?'ty-navigation-open':''}`}><a className="ty-skip" href="#ty-main">Skip to content</a><header className="ty-platform-header">{navigationToggle}<a className="ty-platform-brand" href="/?tab=home" onClick={e=>{e.preventDefault();navigate('home');}}><BrandMark size={28}/><strong>TrialAgents</strong></a>{appName&&<span className="ty-header-app" title={appName}>{appName}</span>}{status}<div className="ty-platform-header-actions">{headerActions??<AssistantLinks iconsOnly prompt="Help me use and customize my TrialAgents apps."/>}</div></header>{open&&<aside id="ty-navigation-drawer" className="ty-sidebar ty-sidebar--desktop">{navigation}</aside>}<div className="ty-main-column"><WorkspaceProgress active={working}/><main id="ty-main" tabIndex={-1}>{children}<PendingChangesFooter/></main></div></div></EmbeddedNavigation.Provider>;
 return <EmbeddedNavigation.Provider value={embedded}><div className={`ty-workspace ${embedded?'ty-workspace--embedded':''} ${open?'ty-navigation-open':''}`}><a className="ty-skip" href="#ty-main">Skip to content</a>{(!embedded||open)&&<aside id="ty-navigation-drawer" className="ty-sidebar ty-sidebar--desktop">{navigation}</aside>}<div className="ty-main-column"><WorkspaceProgress active={working}/>{embedded?<header className="ty-topbar"><div className="ty-topbar-left">{navigationToggle}<span className="ty-mobile-brand"><BrandMark/><span className="ty-brand-wordmark">TrialAgents</span></span><span className="ty-breadcrumb"><strong>{appName??(selected==='home'?'Apps':selected==='access-control'?'Access':selected[0].toUpperCase()+selected.slice(1))}</strong></span></div>{headerActions&&<div className="ty-host-actions">{headerActions}</div>}{embedded&&onOpenApp?<button className="ty-host-open" onClick={()=>{if(open)close();onOpenApp?.();}}><Icon name="external" size={16}/>Open TrialAgents</button>:<span className="ty-topbar-note"><span/>Your connected account</span>}</header>:<button className="ty-icon-button ty-app-mobile-nav" aria-label="Open navigation" onClick={()=>setOpen(!open)}><Icon name="grid"/></button>}<main id="ty-main" tabIndex={-1}>{children}<PendingChangesFooter/></main></div> </div></EmbeddedNavigation.Provider>;
}

