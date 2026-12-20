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
for(const [id,channels] of Object.entries(apps))if(channels.platform){
  const card=names.filter(name=>name.startsWith(id+'@')&&name.endsWith('.jpg')).sort().at(-1)
  await copyFile(path.join(cards,card),path.join(outDir,'catalog',id+'.jpg'))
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
