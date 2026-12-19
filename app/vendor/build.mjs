// Trusted compiler process. Version files exist only in the virtual namespace.
// Only pinned package entry points cross from the virtual namespace to Node.
import {build,stop} from 'esbuild'
import {createRequire} from 'node:module'
import path from 'node:path'
const require=createRequire(import.meta.url)
const allowed=['react','react/jsx-runtime','react-dom','react-dom/client','recharts','lucide-react','date-fns','htm']
const mime={png:'image/png',jpg:'image/jpeg',jpeg:'image/jpeg',gif:'image/gif',webp:'image/webp',svg:'image/svg+xml',woff2:'font/woff2'}
const extension=p=>p.split('.').at(-1).toLowerCase()
const safeScript=s=>s.replace(/\0/g,'\\x00').replace(/<\/script/gi,'<\\/script')
const safeStyle=s=>s.replace(/<\/style/gi,'<\\/style')
async function compile({files,entry,kit}){
  if(!kit)kit=(await import('../../src/shared/app-kit.ts')).kitCss()
  const find=(file,from='')=>{
    if(!file||/^(?:\/|[a-z]+:)|[\\?#]/i.test(file))throw Error('Use a relative app file: '+file)
    const p=path.posix.join(path.posix.dirname(from),file)
    for(const k of [p,...['.ts','.tsx','.js','.jsx','.css','/index.ts','/index.tsx','/index.js'].map(x=>p+x)])
      if(Object.hasOwn(files,k))return k
    throw Error('Missing app file: '+p)
  }
  const asset=p=>{
    const type=mime[extension(p)]
    if(!type)throw Error('Unsupported asset: '+p)
    const value=files[p]
    const b64=typeof value==='object'?value.base64:Buffer.from(value).toString('base64')
    return 'data:'+type+';base64,'+b64
  }
  async function bundle(name){
    const result=await build({entryPoints:[name],write:false,bundle:true,outdir:'out',platform:'browser',format:'iife',
      minify:true,jsx:'automatic',logLevel:'silent',define:{'process.env.NODE_ENV':'"production"'},
      plugins:[{name:'version',setup(b){
        b.onResolve({filter:/.*/},args=>{
          if(args.kind==='entry-point')return {namespace:'version',path:name}
          if(args.namespace!=='version')return
          if(args.path==='@trialagents/app'||args.path==='@trialagents/kit.css')return {namespace:'sdk',path:args.path}
          if(allowed.includes(args.path))return {path:require.resolve(args.path)}
          if(!args.path.startsWith('.')&&args.kind!=='url-token'&&args.kind!=='import-rule')
            throw Error('Allowed imports: '+[...allowed,'@trialagents/app','@trialagents/kit.css'].join(', '))
          return {namespace:'version',path:find(args.path,args.importer)}
        })
        b.onLoad({filter:/.*/,namespace:'sdk'},({path})=>path.endsWith('.css')?{loader:'css',contents:kit}:
          {loader:'js',contents:'const api=window.trialagents;export default api;export const {me,schema,query,queryMany,aggregate,save,state,undo,documents,exchange,connectors,email,notice,navigate,openRecord,on}=api'})
        b.onLoad({filter:/.*/,namespace:'version'},({path:p})=>{
          const ext=extension(p)
          if(mime[ext])return {contents:Buffer.from(asset(p).split(',')[1],'base64'),loader:'dataurl'}
          if(!['js','jsx','ts','tsx','css','json','mjs'].includes(ext))throw Error('Unsupported source: '+p)
          return {contents:files[p],loader:ext==='mjs'?'js':ext}
        })
      }}]})
    return result.outputFiles.map(f=>f.path.endsWith('.css')?'<style>'+safeStyle(f.text)+'</style>':'<script>'+safeScript(f.text)+'</script>').join('')
  }
  if(entry!=='index.html')return '<body><div id="root"></div>'+await bundle(entry)
  let html=files[entry].replace(/^\s*<!doctype html>/i,'')
  const tags=/<script\b([^>]*)>([\s\S]*?)<\/script\s*>|<link\b([^>]*)>|<img\b([^>]*)>/gi
  let out='',at=0,index=0
  for(const match of html.matchAll(tags)){
    out+=html.slice(at,match.index);at=match.index+match[0].length
    const attrs=match[1]??match[3]??match[4]
    const url=/\b(?:src|href)\s*=\s*["']([^"']+)["']/i.exec(attrs)?.[1]
    if(match[1]!==undefined){
      if(!url&&!/\bimport\s|type\s*=\s*["']module/.test(match[0])){out+=match[0];continue}
      const file=url?find(url):'__inline_'+(index++)+'.js'
      if(!url)files[file]=match[2]
      out+=await bundle(file)
    }else if(match[3]!==undefined&&/stylesheet/i.test(attrs)&&url)out+=await bundle(find(url))
    else if(match[4]!==undefined&&url&&!url.startsWith('data:'))out+=match[0].replace(url,asset(find(url)))
    else out+=match[0]
  }
  return out+html.slice(at)
}
process.on('message',async request=>{
  try{process.send({html:await compile(request)})}
  catch(e){process.send({error:(e.errors?.[0]?.text??e.message).slice(0,600)})}
})
process.on('disconnect',()=>{stop();process.exit()})
