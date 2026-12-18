// Memory of the two heavy helpers the Platform adds to the shared 512 MiB service:
// the esbuild child process (TECHNICAL_SCOPE.md 12.3) and text extraction with pdfjs in a
// worker thread (6.6, 22). Reports peak resident memory; the Intel memory gate itself runs
// in Intel's CI once the Platform is staged (phase 2).
//
//   INTEL_APP_DIR=/path/to/intel_agent_app node tests/phase0/bench/memory.mjs
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const intel = process.env.INTEL_APP_DIR
const rssOf = pid => { try { return Number(fs.readFileSync(`/proc/${pid}/status`, 'utf8').match(/VmRSS:\s+(\d+)/)[1]) / 1024 } catch { return 0 } }
const children = () => fs.readdirSync('/proc').filter(x => /^\d+$/.test(x)).filter(pid => {
  try { return fs.readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ')[1].split(' ')[1] === String(process.pid) } catch { return false }
})

if (!isMainThread) {
  const pdfjs = await import(pathToFileURL(path.join(workerData.intel, 'node_modules/pdfjs-dist/legacy/build/pdf.mjs')).href)
  const data = new Uint8Array(fs.readFileSync(workerData.file))
  const document = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise
  let characters = 0
  for (let n = 1; n <= Math.min(document.numPages, 200); n++) {
    const page = await document.getPage(n)
    const text = await page.getTextContent()
    characters += text.items.reduce((sum, item) => sum + (item.str?.length || 0), 0)
    page.cleanup()
  }
  parentPort.postMessage({ pages: document.numPages, characters })
} else {
  const out = {}
  // --- esbuild: a React app of 40 components, bundled as the native runtime will
  const require = createRequire(import.meta.url)
  const esbuild = require('esbuild')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p0-build-'))
  for (let n = 0; n < 40; n++) fs.writeFileSync(path.join(dir, `Part${n}.tsx`), `import React, {useState} from 'react'\nexport function Part${n}({rows}: {rows: {id: string, name: string}[]}) { const [open, setOpen] = useState(false); return <section onClick={() => setOpen(!open)}><h2>Part ${n}</h2>{open && <ul>{rows.map(r => <li key={r.id}>{r.name}</li>)}</ul>}</section> }\n`)
  fs.writeFileSync(path.join(dir, 'main.tsx'), `import React from 'react'\nimport {createRoot} from 'react-dom/client'\n${Array.from({ length: 40 }, (_, n) => `import {Part${n}} from './Part${n}'`).join('\n')}\ncreateRoot(document.getElementById('root')!).render(<main>${Array.from({ length: 40 }, (_, n) => `<Part${n} rows={[]} />`).join('')}</main>)\n`)
  let peak = 0
  const before = rssOf(process.pid)
  const watch = setInterval(() => { peak = Math.max(peak, ...children().map(rssOf)) }, 5)
  const times = []
  let bytes = 0
  for (let i = 0; i < 5; i++) {
    const started = performance.now()
    const result = await esbuild.build({ entryPoints: [path.join(dir, 'main.tsx')], bundle: true, format: 'iife', platform: 'browser', minify: true, write: false, jsx: 'automatic', nodePaths: [path.join(process.cwd(), 'node_modules')], logLevel: 'silent' })
    times.push(Math.round(performance.now() - started))
    bytes = result.outputFiles[0].contents.length
  }
  clearInterval(watch)
  out.esbuild = { version: esbuild.version, buildMs: times, bundleKiB: Math.round(bytes / 1024), childPeakRssMiB: Math.round(peak), hostProcessGrowthMiB: Math.round(rssOf(process.pid) - before) }
  await esbuild.stop()
  fs.rmSync(dir, { recursive: true })

  // --- text extraction in a worker thread with its own limits
  if (intel) {
    for (const name of ['standard.pdf', 'stress.pdf']) {
      const file = path.join(intel, 'tests/fixtures/workspace-baseline/rendered-s03', name)
      const base = rssOf(process.pid)
      let top = base
      const sample = setInterval(() => { top = Math.max(top, rssOf(process.pid)) }, 5)
      const started = performance.now()
      const result = await new Promise((resolve, reject) => {
        const worker = new Worker(new URL(import.meta.url), { workerData: { intel, file }, resourceLimits: { maxOldGenerationSizeMb: 96, maxYoungGenerationSizeMb: 8 } })
        worker.once('message', resolve); worker.once('error', reject)
      })
      clearInterval(sample)
      out['extract ' + name] = { fileKiB: Math.round(fs.statSync(file).size / 1024), ...result, ms: Math.round(performance.now() - started), processGrowthPeakMiB: Math.round(top - base) }
    }
  }
  console.log(JSON.stringify(out, null, 1))
}
