import React from 'react';
import {defaultMultiple,type Field} from './schema.js';
import type {FieldFormat,NormalizeRule} from './validation.js';
export function FieldEditor({fields,onChange,types,existing=[]}:{fields:Field[];onChange:(fields:Field[])=>void;types:any[];existing?:Field[]}) {
 const change=(index:number,patch:Partial<Field>)=>onChange(fields.map((f,i)=>i===index?{...f,...patch}:f));
 return <fieldset><legend>Fields</legend>{fields.map((f,i)=><div className="field-definition" key={i}>
 <label>Name<input required maxLength={100} value={f.name} onChange={e=>change(i,{name:e.target.value})}/></label>
 <label>Context (optional)<textarea disabled={existing.some(x=>x.key===f.key)} title="Existing column context is edited in Database" maxLength={2000} value={f.description??''} placeholder="Meaning, units and examples" onChange={e=>change(i,{description:e.target.value})}/></label>
 <label>Key<input required pattern="[a-z][a-z0-9_]{0,63}" disabled={existing.some(x=>x.key===f.key)} value={f.key} onChange={e=>change(i,{key:e.target.value})}/></label>
 <label>Type<select value={f.kind} onChange={e=>change(i,{kind:e.target.value as Field['kind'],options:undefined,targetTypeId:undefined,formula:undefined,computed:undefined,lookup:undefined,multiple:defaultMultiple({...f,kind:e.target.value as Field['kind'],formula:undefined,computed:undefined,lookup:undefined})})}>{['text','number','money','date','boolean','select','relationship','person','document','table','field'].map(k=><option key={k}>{k}</option>)}</select></label>
 {f.kind==='select'&&<label>Options (one per line)<textarea required value={(f.options??[]).join('\n')} onChange={e=>change(i,{options:e.target.value.split('\n')})}/></label>}
 {['relationship','field'].includes(f.kind)&&<label>Related table<select required value={f.targetTypeId??''} onChange={e=>change(i,{targetTypeId:e.target.value})}><option value="">Choose…</option>{types.map(t=><option value={t.id} key={t.id}>{t.name}</option>)}</select></label>}
 {['number','money'].includes(f.kind)&&<><label>Calculation<select value={f.formula?.operator??''} onChange={e=>change(i,{formula:e.target.value?{operator:e.target.value as any,fields:[]}:undefined,computed:undefined,lookup:undefined,required:false,unique:false,multiple:false})}><option value="">Entered value</option>{['sum','product','difference','ratio'].map(op=><option key={op}>{op}</option>)}</select></label>{f.formula&&<label>Source field keys, in order<input required value={f.formula.fields.join(',')} onChange={e=>change(i,{formula:{...f.formula!,fields:e.target.value.split(',').map(k=>k.trim())}})}/></label>}</>}
 {!['date','boolean'].includes(f.kind)&&!f.formula&&!f.computed&&!f.lookup&&<label><input type="checkbox" checked={!!f.multiple} onChange={e=>change(i,{multiple:e.target.checked})}/>Allow multiple values</label>}
 {['text','number','money','date','boolean'].includes(f.kind)&&<><label>Value source<select value={f.computed?'computed':f.lookup?'lookup':'stored'} onChange={e=>change(i,{formula:undefined,computed:e.target.value==='computed'?{source:'return null;',fields:[]}:undefined,lookup:e.target.value==='lookup'?{reference:'',field:'',aggregate:'first'}:undefined,required:false,unique:false,multiple:false})}><option value="stored">Entered value / simple formula</option><option value="computed">JavaScript calculation</option><option value="lookup">Linked field lookup</option></select></label>
 {f.computed&&<><label>Input field keys<input value={f.computed.fields.join(',')} onChange={e=>change(i,{computed:{...f.computed!,fields:e.target.value.split(',').map(k=>k.trim()).filter(Boolean)}})}/></label><label>JavaScript body<textarea value={f.computed.source} onChange={e=>change(i,{computed:{...f.computed!,source:e.target.value}})}/></label><small>Use input.key, const, if and return. Return {f.kind}. Missing inputs, invalid conversions and division by zero give an empty result. + joins text. Use Date.parse on ISO dates. No network or current time.</small></>}
 {f.lookup&&<><label>Reference field<select value={f.lookup.reference} onChange={e=>change(i,{lookup:{...f.lookup!,reference:e.target.value}})}><option value="">Choose…</option>{fields.filter(x=>x.kind==='relationship'&&x.targetTypeId).map(x=><option key={x.key} value={x.key}>{x.name}</option>)}</select></label><label>Source field key<input value={f.lookup.field} onChange={e=>change(i,{lookup:{...f.lookup!,field:e.target.value}})}/></label><label>Aggregation<select value={f.lookup.aggregate} onChange={e=>change(i,{lookup:{...f.lookup!,aggregate:e.target.value as any}})}>{['first','sum','count','min','max','join'].map(k=><option key={k}>{k}</option>)}</select></label></>}
 </>}
 <label>Default display<select value={f.renderer?.kind??'text'} onChange={e=>change(i,{renderer:{kind:e.target.value as any,...(e.target.value==='code'?{source:'return String(input.value);'}:{})}})}>{['text','badge',...(['number','money'].includes(f.kind)?['progress','number']:[]),'code'].map(k=><option key={k}>{k}</option>)}</select></label>{f.renderer?.kind==='code'&&<label>Display JavaScript<textarea value={f.renderer.source??''} onChange={e=>change(i,{renderer:{...f.renderer!,source:e.target.value}})}/><small>Return text or a display object (kind, text, value) from input.value. Underlying sorting and filtering are unchanged.</small></label>}
 <label><input disabled={!!(f.formula||f.computed||f.lookup)} type="checkbox" checked={f.required} onChange={e=>change(i,{required:e.target.checked})}/>Required</label>
 <label><input type="checkbox" checked={f.ai} onChange={e=>change(i,{ai:e.target.checked})}/>AI readable</label>
 <label><input disabled={!!(f.formula||f.computed||f.lookup)} type="checkbox" checked={!!f.unique} onChange={e=>change(i,{unique:e.target.checked,...(e.target.checked?{}:{uniqueWith:undefined})})}/>Unique when filled</label>
 {f.unique&&<label>Unique together with (optional field keys, comma separated)<input value={(f.uniqueWith??[]).join(',')} placeholder="e.g. site_id" onChange={e=>{const keys=e.target.value.split(',').map(k=>k.trim()).filter(Boolean);change(i,{uniqueWith:keys.length?keys:undefined});}}/></label>}
 {!(f.formula||f.computed||f.lookup)&&<FieldChecks field={f} onChange={patch=>change(i,patch)}/>}
 {!existing.some(x=>x.key===f.key)&&<button type="button" onClick={()=>onChange(fields.filter((_,n)=>n!==i))}>Remove</button>}
 </div>)}<button type="button" disabled={fields.length>=100} onClick={()=>onChange([...fields,{key:`field_${fields.length+1}`,name:'New field',kind:'text',ai:true,required:false,multiple:true}])}>Add field</button><p>Changes affecting existing values may require an explicit data migration.</p></fieldset>;
}



/** X3, X4 (4.1): the checks and formatting rules a field declares. Empty settings are removed, not stored. */
function FieldChecks({field:f,onChange}:{field:Field;onChange:(patch:Partial<Field>)=>void}){
 const numeric=['number','money'].includes(f.kind),date=f.kind==='date',text=f.kind==='text';
 if(!numeric&&!date&&!text)return null;
 const bound=(which:'min'|'max',raw:string)=>{const value=raw===''?undefined:numeric||text?Number(raw):raw;const range={...f.range,[which]:value};if(range.min===undefined)delete range.min;if(range.max===undefined)delete range.max;onChange({range:Object.keys(range).length?range:undefined});};
 const rules=f.normalize??[],toggle=(rule:NormalizeRule,on:boolean)=>{const next=on?[...rules.filter(r=>!(rule==='lowercase'&&r==='uppercase')&&!(rule==='uppercase'&&r==='lowercase')),rule]:rules.filter(r=>r!==rule);onChange({normalize:next.length?next:undefined});};
 const label=numeric?'value':date?'date':'length (characters)';
 return <div className="field-checks">
  <label>Lowest {label}<input type={date?'date':'number'} value={f.range?.min??''} onChange={e=>bound('min',e.target.value)}/></label>
  <label>Highest {label}<input type={date?'date':'number'} value={f.range?.max??''} onChange={e=>bound('max',e.target.value)}/></label>
  {text&&<><label>Format<select value={f.format??''} onChange={e=>onChange({format:(e.target.value||undefined) as FieldFormat|undefined})}><option value="">Any text</option><option value="email">Email address</option><option value="url">Web address</option><option value="phone">Phone number</option><option value="code">Code or identifier</option></select></label>
  <fieldset className="field-normalize"><legend>Formatting applied when saving</legend>{([['trim','Remove spaces at the start and end'],['collapse_spaces','Single spaces only'],['lowercase','Lowercase'],['uppercase','Uppercase']] as [NormalizeRule,string][]).map(([rule,name])=><label key={rule}><input type="checkbox" checked={rules.includes(rule)} onChange={e=>toggle(rule,e.target.checked)}/>{name}</label>)}</fieldset></>}
 </div>;
}
