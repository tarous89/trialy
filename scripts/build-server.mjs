// Builds the server for staging into the Intel service (TECHNICAL_SCOPE.md 3.3): tsc
// compiles app/server/src and app/shared to ESM, and this script gives the files the
// names the worker thread and Intel's bundler expect: .mjs with .d.mts declarations.
//
//   node scripts/build-server.mjs        writes dist/platform/{server,shared}
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(import.meta.dirname, '..')
const out = path.join(root, 'dist/platform')
fs.rmSync(out, { recursive: true, force: true })
execFileSync(process.execPath, [path.join(root, 'node_modules/typescript/bin/tsc'), '-p', path.join(root, 'app/server/tsconfig.build.json')], { stdio: 'inherit' })

// './x.js' → './x.mjs' in imports, exports and dynamic imports of relative paths only.
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(\s*|\bimport\s+)(['"])(\.{1,2}\/[^'"]+?)\.js\2/g
let files = 0
for (const entry of fs.readdirSync(out, { recursive: true, withFileTypes: true })) {
  if (!entry.isFile()) continue
  const from = path.join(entry.parentPath, entry.name)
  const to = entry.name.endsWith('.d.ts') ? from.slice(0, -5) + '.d.mts' : entry.name.endsWith('.js') ? from.slice(0, -3) + '.mjs' : null
  if (!to) continue
  fs.writeFileSync(to, fs.readFileSync(from, 'utf8').replace(SPECIFIER, '$1$2$3.mjs$2'))
  fs.rmSync(from)
  files++
}
fs.cpSync(path.join(root, 'app/server/schema'), path.join(out, 'server/schema'), { recursive: true })
for (const name of ['package.json','package-lock.json']) fs.copyFileSync(path.join(root,'app/server',name),path.join(out,'server',name))
const { tsImport } = await import('tsx/esm/api')
const { kitCss } = await tsImport('../src/shared/app-kit.ts', import.meta.url)
fs.mkdirSync(path.join(out,'vendor'),{recursive:true})
for (const name of ['build.mjs','package.json','package-lock.json']) fs.copyFileSync(path.join(root,'app/vendor',name),path.join(out,'vendor',name))
fs.writeFileSync(path.join(out,'vendor/kit.css'),kitCss())
const { buildTemplates } = await import('../dist/platform/server/src/catalog/templates.mjs')
fs.writeFileSync(path.join(out,'server/schema/catalog.json'), JSON.stringify(buildTemplates(path.join(root,'templates'))))
console.log(`built ${files} files into ${path.relative(root, out)}`)
