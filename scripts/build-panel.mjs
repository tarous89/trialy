import { build } from 'esbuild'
import { gzipSync } from 'node:zlib'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'

export async function buildPanel(root, outDir) {
  const css = await readFile(path.join(root, 'app/panel/panel.css'), 'utf8')
  const frame = gzipSync(await readFile(path.join(outDir, 'compat.html')), { level: 9 }).toString('base64')
  const { outputFiles } = await build({
    absWorkingDir: root,
    entryPoints: ['app/panel/main.tsx'],
    bundle: true,
    write: false,
    outfile: 'panel.js',
    format: 'iife',
    jsx: 'automatic',
    minify: true,
    target: 'es2022',
    define: { 'process.env.NODE_ENV': '"production"', COMPRESSED_FRAME: JSON.stringify(frame) },
  })
  const script = outputFiles.find((f) => f.path.endsWith('.js')).text.replace(/<\/script/gi, '<\\/script')
  for (const host of ['claude', 'chatgpt']) {
    const html = `<!doctype html><html lang="en" data-host="${host}"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TrialAgents Platform</title><style>${outputFiles.find((f) => f.path.endsWith('.css'))?.text ?? ''}${css}</style></head><body><div id="root">Opening TrialAgents…</div><script>${script}</script></body></html>`
    await writeFile(path.join(outDir, host + '-workspace.html'), html)
    console.log(host + ' panel: ' + Buffer.byteLength(html) + ' bytes')
  }
}
