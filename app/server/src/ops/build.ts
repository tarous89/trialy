import type {ChildProcess} from 'node:child_process'
import {existsSync,readFileSync} from 'node:fs'
import path from 'node:path'
import {fail,invalid} from '../db/errors.js'
import {sdk} from '../../../frames/sdk.js'

type Files=Record<string,string|{base64:string}>
// The compiler is a separate Node process with its own locked dependencies.
// Resolve it at runtime so Next does not bundle it as a relative app module.
const {fork}=process.getBuiltinModule('child_process')
const directory=()=>path.resolve(/* turbopackIgnore: true */ process.cwd(),existsSync('app/lib/platform/vendor/build.mjs')?'app/lib/platform/vendor':'app/vendor')
let child:ChildProcess|undefined,idle:NodeJS.Timeout|undefined,queued=0
let tail=Promise.resolve()
async function compile(files:Files,entry:string){
  if(queued>=4)return fail(503,'busy','The build queue is full. Try again shortly.')
  queued++
  const previous=tail
  let release!:()=>void
  tail=new Promise<void>(resolve=>{release=resolve})
  await previous
  try{
    clearTimeout(idle)
    const dir=directory()
    const worker=child??=fork(path.join(dir,'build.mjs'),[],{execArgv:['--max-old-space-size=192'],env:{PATH:process.env.PATH,SystemRoot:process.env.SystemRoot,GOMEMLIMIT:'160MiB'},stdio:['ignore','ignore','ignore','ipc']})
    worker.ref();worker.channel?.ref()
    return await new Promise<string>((resolve,reject)=>{
      const cleanup=()=>{
        clearTimeout(timeout)
        worker.off('message',reply);worker.off('error',failed);worker.off('exit',failed)
      }
      const failed=()=>{
        cleanup();child=undefined;worker.kill();reject(new Error('Build worker stopped'))
      }
      const reply=(value:any)=>{
        cleanup()
        if(value.error){try{invalid(value.error)}catch(e){reject(e)}}else resolve(value.html)
      }
      const timeout=setTimeout(failed,10000)
      worker.once('message',reply);worker.once('error',failed);worker.once('exit',failed)
      const css=path.join(dir,'kit.css')
      worker.send({files,entry,kit:existsSync(css)?readFileSync(css,'utf8'):''})
    })
  }finally{
    child?.unref();child?.channel?.unref()
    idle=setTimeout(()=>{child?.disconnect();child=undefined},60000);idle.unref()
    queued--;release()
  }
}

export async function buildApp(files:Files,entry:string){
  if(typeof entry!=='string'||!Object.hasOwn(files,entry)||typeof files[entry]!=='string'||!files[entry].trim()||
    !(entry==='index.html'||/\.(?:tsx?|jsx?)$/.test(entry)))return invalid('Choose index.html or a JavaScript or TypeScript entry.')
  const names=Object.keys(files)
  if(names.length>200)invalid('An app can contain at most 200 files')
  let size=0
  for(const [name,value] of Object.entries(files)){
    if(name.length>220||!name.split('/').every(part=>/^[\w-][\w.-]*$/.test(part))||name.startsWith('__inline_'))invalid('Invalid app file path')
    if(typeof value==='string'&&!value.includes('\0'))size+=Buffer.byteLength(value)
    else if(value&&typeof value==='object'&&Object.keys(value).length===1&&typeof value.base64==='string'&&/^[a-zA-Z0-9+/]*={0,2}$/.test(value.base64)&&/\.(png|jpe?g|gif|webp|svg|woff2)$/i.test(name))size+=Buffer.byteLength(value.base64,'base64')
    else invalid('Use text or a base64 asset')
  }
  const source=JSON.stringify(files)
  if(size>2097152||Buffer.byteLength(source)>3145728)invalid('App source exceeds 2 MiB')
  const html=entry==='index.html' && names.length===1 && !/\bimport\s|<script[^>]+(?:src|module)|<link[^>]+stylesheet/i.test(String(files[entry]))
    ? String(files[entry]).replace(/^\s*<!doctype html>/i,'') : await compile(files,entry)
  const document='<!doctype html><meta charset="utf-8">'+sdk+html
  if(Buffer.byteLength(document)>3145728)invalid('Built document exceeds 3 MiB')
  return {source,document}
}
