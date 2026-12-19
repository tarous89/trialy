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
await copyFile(path.join(root, 'app/frames/native.html'), path.join(outDir, 'native.html'))
await rename(path.join(outDir, 'index.html'), path.join(outDir, 'platform.html'))
await mkdir(path.join(outDir, 'fonts'), { recursive: true })
await mkdir(path.join(outDir, 'assistant-icons'), { recursive: true })
for (const name of ['assistant-icons/chatgpt.svg', 'assistant-icons/claude.svg', 'fonts/inter-variable.woff2', 'trialagents-mark-black.png', 'trialagents-mark-black-96.png', 'trialagents-mark-white-96.png']) {
  await copyFile(path.join(root, 'public', name), path.join(outDir, name))
}
await copyFile(path.join(root, 'app/web/start.js'), path.join(outDir, 'start.js'))
