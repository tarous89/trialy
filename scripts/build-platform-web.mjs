// Reuse the website entry, chunk boundaries, styles and assets. Only the Platform
// build uses the Intel transport. Never stage the legacy public directory wholesale.
import { build } from 'vite'
import { copyFile, mkdir, rename } from 'node:fs/promises'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const outDir = path.join(root, 'dist/platform-web')
await build({
  root,
  base: '/platform-assets/',
  define: { __PLATFORM_REBUILD__: 'true' },
  build: { outDir, emptyOutDir: true, copyPublicDir: false },
})
const { tsImport } = await import('tsx/esm/api')
const { frontendFrameDocument } = await tsImport('../src/shared/frontend-frame.ts', import.meta.url)
const { writeFile,readFile,readdir } = await import('node:fs/promises')
const cards=path.join(root,'resources/template-gallery/cards')
const names=await readdir(cards)
const {apps}=JSON.parse(await readFile(path.join(root,'templates/catalog-availability.json'),'utf8'))
await mkdir(path.join(outDir,'catalog'),{recursive:true})
// Each template's interactive demo (synthetic data, as the gallery screenshots): shown scaled in
// "View app" and full screen by "Preview", each in a sandboxed frame. The brand mark is inlined and a policy forbids every network request.
const installers=JSON.parse(await readFile(path.join(root,'templates/catalog-installers.json'),'utf8'))
const logo='data:image/png;base64,'+(await readFile(path.join(root,'public/trialagents-mark-white.png'))).toString('base64')
const policy=`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; form-action 'none'; base-uri 'none'">`
for(const [id,channels] of Object.entries(apps))if(channels.platform){
  const card=names.filter(name=>name.startsWith(id+'@')&&name.endsWith('.jpg')).sort().at(-1)
  await copyFile(path.join(cards,card),path.join(outDir,'catalog',id+'.jpg'))
  // The full-size screenshot (1440×960) behind the live app in "View app", shown while the app loads.
  await copyFile(path.join(root,'resources/template-gallery',card),path.join(outDir,'catalog',id+'-large.jpg'))
  const schema=installers[card.slice(0,-4)]
  const dir=path.join(root,path.dirname(schema)),demo=(await readdir(dir)).filter(n=>n.endsWith('.preview.html')||n==='preview.html')
  if(demo.length!==1)throw Error('Expected one preview for '+id)
  const html=(await readFile(path.join(dir,demo[0]),'utf8')).replaceAll('https://platform.trialagents.com/trialagents-mark-white.png',logo)
  // The policy goes first in the document's head, after the charset (the demos leave <head> implied).
  const at=/<meta charset[^>]*>|<head(\s[^>]*)?>|<html[^>]*>|<!doctype[^>]*>/i.exec(html)
  await writeFile(path.join(outDir,'catalog',id+'.html'),at?html.slice(0,at.index+at[0].length)+policy+html.slice(at.index+at[0].length):policy+html)
}
await writeFile(path.join(outDir,'compat.html'), await frontendFrameDocument())
await copyFile(path.join(root, 'app/frames/native.html'), path.join(outDir, 'native.html'))
await rename(path.join(outDir, 'index.html'), path.join(outDir, 'platform.html'))
await mkdir(path.join(outDir, 'fonts'), { recursive: true })
await mkdir(path.join(outDir, 'assistant-icons'), { recursive: true })
for (const name of ['assistant-icons/chatgpt.svg', 'assistant-icons/claude.svg', 'fonts/inter-variable.woff2', 'trialagents-mark-black.png', 'trialagents-mark-black-96.png', 'trialagents-mark-white-96.png']) {
  await copyFile(path.join(root, 'public', name), path.join(outDir, name))
}
await copyFile(path.join(root, 'app/web/start.js'), path.join(outDir, 'start.js'))

import {buildPanel} from './build-panel.mjs'
await buildPanel(root,outDir)
