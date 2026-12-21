import {AREAS,LABEL,LEVELS,LevelSelect,useAssistantLevels,type Level} from '../../src/shared/AssistantLevels.js'

type Call=(name:string,args?:any)=>Promise<any>;
/**
 * A4 on the Access page: the organization maximum for the one assistant chosen in the
 * "Users and assistants" list. The grid under it shows what that maximum lets the assistant reach.
 */
export function AssistantMaximum({call,assistant,disabled=false}:{call:Call;assistant:string;disabled?:boolean}){
 const {data,error,busy,change}=useAssistantLevels(call,'set_assistant_maximum',(name,area,level)=>`${name} is now ${LABEL[level]} for ${area.toLowerCase()} for everyone`);
 if(data?.unavailable)return null;
 if(error)return <p role="alert">{error}</p>;
 const x=data?.assistants.find((a:any)=>a.id===assistant);
 if(!x)return <p role="status">Loading assistant…</p>;
 return <section className="ty-assistant-maximum" aria-label={x.name+' limits'} aria-busy={busy}>
  <div><h3>What {x.name} may do at most</h3><p>For anyone in your organization. {x.name} also never does more than the person it acts for, and each person can set a tighter limit under Connectors.</p></div>
  <div className="ty-assistant-maximum-fields">{AREAS.map(a=><label key={a.id}><span>{a.name}<small>{a.what}</small></span>{data.canSetMaximum
   ?<LevelSelect label={`${x.name}: ${a.name}`} value={x.maximum[a.id]} options={LEVELS} disabled={busy||disabled} onChange={level=>void change(x,x.maximum,a.id,level)}/>
   :<span className="ty-role">{LABEL[x.maximum[a.id] as Level]}</span>}</label>)}</div>
 </section>;
}

