// Harness for scripts/record-fixtures.ts: the current server on PGlite, with a stand-in session, and a recorder that
// requests every operation exactly as the website does (through foundationClient) and keeps the request/response pair.
import {readFile,readdir} from 'node:fs/promises';
import {PGlite} from '@electric-sql/pglite';
import request from 'supertest';
import type {Express} from 'express';
import type {Database,Connection} from '../../src/db/database.js';
import {withActor,setDatabaseContext} from '../../src/db/context.js';
import {Service} from '../../src/domain/service.js';
import {WorkspaceFoundation} from '../../src/workspace/service.js';
import {baseApp,addApi,errors} from '../../src/server/app.js';
import {foundationClient} from '../../src/web/foundation-client.js';
import {fail,type Actor} from '../../src/shared/schema.js';

export type Person={label:string;actor:Actor;name:string;email:string};
export type Recorded={case:string;note?:string;op:string;actor:string;method:string;path:string;input:unknown;headers?:Record<string,string>;status:number;response:unknown};
export type Reply={status:number;body:any};
export type Harness=Awaited<ReturnType<typeof createHarness>>;

const UUID=/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const LIMIT=40_000,KEEP=200,CSRF='fixture-csrf';

/** Strings longer than 200 characters become their first 200 characters and "…(<length>)". */
export function truncate(value:unknown):unknown{
 if(typeof value==='string')return value.length>KEEP?`${value.slice(0,KEEP)}…(${value.length})`:value;
 if(Array.isArray(value))return value.map(truncate);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,truncate(v)]));
 return value;
}

export async function createHarness(){
 const pg=new PGlite();
 for(const file of (await readdir('migrations')).filter(f=>f.endsWith('.sql')).sort())await pg.exec(await readFile('migrations/'+file,'utf8'));
 await pg.exec(await readFile('ops/runtime-role.sql','utf8'));
 // Seeding writes that have no service call (users, back-dated rows) use the unrestricted connection.
 const setup:Database={query:(q,v)=>pg.query(q,v) as any,transaction:fn=>pg.transaction(tx=>fn(tx as Connection)),close:async()=>{}};
 // The deployed service: restricted role, row security on, the acting person in the database context.
 const db:Database={query:(q,v)=>db.transaction(tx=>tx.query(q,v)),transaction:fn=>pg.transaction(async tx=>{await tx.exec('SET LOCAL ROLE trialy_runtime');await setDatabaseContext(tx as Connection);return fn(tx as Connection);}),close:async()=>{}};
 const service=new Service(db),foundation=new WorkspaceFoundation(db);
 let current:Actor|null=null;
 // Stand-in session, as in tests/app-access-requests.test.ts, with the two refusals of the real one (`human`,
 // src/server/auth.ts:105): 401 without a session, 403 when a write lacks the session's CSRF token.
 const http:Express=baseApp(100_000);
 addApi(http,service,(req:any,res:any,next:any)=>{
  if(!current)fail(401,'unauthenticated','Sign in to TrialAgents');
  if(!['GET','HEAD','OPTIONS'].includes(req.method)&&req.get('x-csrf-token')!==CSRF)fail(403,'csrf','Refresh and retry');
  req.actor=current;req.session={csrf:CSRF};withActor(current,next);
 });
 http.use(errors);

 const records=new Map<string,Recorded[]>(),names=new Map<string,Set<string>>(),truncated=new Set<string>();
 let area='';
 const store=(entry:Recorded)=>{
  const seen=names.get(area)??names.set(area,new Set()).get(area)!;
  if(seen.has(entry.case))throw new Error(`Duplicate case name in ${area}: ${entry.case}`);seen.add(entry.case);
  if(JSON.stringify(entry.response??null).length>LIMIT){entry.response=truncate(entry.response);entry.note=`Response over ${LIMIT} characters: every string longer than ${KEEP} characters is cut to its first ${KEEP}, followed by …(<original length>).`;truncated.add(`${area}: ${entry.case}`);}
  (records.get(area)??records.set(area,[]).get(area)!).push(entry);
 };
 /** One HTTP request as `who` (null = signed out). The body is parsed JSON, or {contentType, length} for other content. */
 const send=async(who:Person|null,method:string,path:string,body?:unknown,headers:Record<string,string>={}):Promise<Reply>=>{
  current=who?.actor??null;
  let call=(request(http) as any)[method.toLowerCase()](path);
  for(const [k,v] of Object.entries({'X-CSRF-Token':CSRF,...headers}))if(v!=='')call=call.set(k,v);
  const r=await (body===undefined?call:call.send(body));
  const json=/json/.test(r.headers['content-type']??'');
  return {status:r.status,body:json?r.body:{contentType:String(r.headers['content-type']??''),length:r.text?.length??r.body?.length??0,...(r.headers['cache-control']?{cacheControl:r.headers['cache-control']}:{})}};
 };
 /** Records an operation of foundation-client.ts: the client builds method, path and body, exactly as on the website. */
 const op=async(name:string,who:Person|null,op:string,input:Record<string,any>={}):Promise<Reply>=>{
  let made:{method:string;path:string;reply:Reply}|undefined;
  const client=foundationClient(async(path,method='GET',body)=>{const reply=await send(who,method,path,body);made={method,path,reply};return reply.body;});
  await client(op,input);if(!made)throw new Error('No request for '+op);
  store({case:name,op,actor:who?.label??'signed-out',method:made.method,path:made.path,input,status:made.reply.status,response:made.reply.body});
  return made.reply;
 };
 /** Records an endpoint the interface fetches directly through api(path, method, body). The op name is "METHOD pattern". */
 const rest=async(name:string,who:Person|null,pattern:string,path:string,body?:unknown,headers?:Record<string,string>):Promise<Reply>=>{
  const method=pattern.split(' ')[0]!,reply=await send(who,method,path,body,headers);
  store({case:name,op:pattern,actor:who?.label??'signed-out',method,path,input:body??null,...(headers?{headers}:{}),status:reply.status,response:reply.body});
  return reply;
 };
 /** A person-in-context direct service call, for seeding. */
 const as=<T>(who:Person,fn:(a:Actor)=>Promise<T>)=>withActor(who.actor,()=>fn(who.actor));
 return {pg,setup,db,service,foundation,http,send,op,rest,as,records,truncated,area:(name:string)=>{area=name;},close:()=>pg.close()};
}
export const uuidPattern=UUID;
