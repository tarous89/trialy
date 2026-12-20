// Stages the Platform into a checkout of the Intel app (Appendix D1):
//
//   node scripts/stage-app.mjs /path/to/intel_agent_app
//
// - builds the server (scripts/build-server.mjs) and copies it to app/lib/platform/{server,shared}
// - copies the adapter to app/lib/platform/adapter.ts and integration/intel-app/app/** to app/**
// - builds and copies the website (dist/platform-web) to public/platform-assets/
// - applies the checked edits to Intel's own files (integration/intel-app/edits.mjs)
// - writes app/lib/platform/SOURCE.md naming the staged commit
// Stage only a pushed, merged commit: SOURCE.md is how Intel names what it runs.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { applyEdits } from '../integration/intel-app/edits.mjs'

const root = path.resolve(import.meta.dirname, '..')
const target = process.argv[2] && path.resolve(process.argv[2])
if (!target || !fs.existsSync(path.join(target, 'proxy.ts'))) { console.error('usage: node scripts/stage-app.mjs /path/to/intel_agent_app'); process.exit(2) }

execFileSync(process.execPath, [path.join(root, 'scripts/build-server.mjs')], { stdio: 'inherit' })
execFileSync(process.execPath, [path.join(root, 'scripts/build-platform-web.mjs')], { stdio: 'inherit' })
// Validate every Intel anchor before replacing any assets in the target checkout.
await applyEdits(target, { check: true })
const lib = path.join(target, 'app/lib/platform')
fs.rmSync(lib, { recursive: true, force: true })
fs.cpSync(path.join(root, 'dist/platform'), lib, { recursive: true })
// Intel's root-only /node_modules rule does not cover these two installs.
fs.writeFileSync(path.join(lib, '.gitignore'), 'node_modules/\n')
fs.cpSync(path.join(root,'mcp'),path.join(lib,'mcp'),{recursive:true})
// Install the locked compiler dependencies on the target architecture at staging time.
execFileSync(process.platform==='win32'?'npm.cmd':'npm',['ci','--no-audit','--no-fund'],{cwd:path.join(lib,'vendor'),stdio:'inherit',shell:process.platform==='win32'})
execFileSync(process.platform==='win32'?'npm.cmd':'npm',['ci','--omit=dev','--no-audit','--no-fund'],{cwd:path.join(lib,'server'),stdio:'inherit',shell:process.platform==='win32'})
fs.copyFileSync(path.join(root,'scripts/platform-worker.mjs'),path.join(target,'scripts/platform-worker.mjs'))
fs.copyFileSync(path.join(root, 'integration/intel-app/adapter.ts'), path.join(lib, 'adapter.ts'))
fs.cpSync(path.join(root, 'integration/intel-app/app'), path.join(target, 'app'), { recursive: true })

const web = path.join(root, 'dist/platform-web')
const assets = path.join(target, 'public/platform-assets')
fs.rmSync(assets, { recursive: true, force: true })
fs.cpSync(web, assets, { recursive: true })

const edits = await applyEdits(target)
for (const edit of edits) console.log(`${edit.state.padEnd(8)} ${edit.file}: ${edit.why}`)

const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8' }).trim()
const dirty = git('status', '--porcelain', '--untracked-files=no') ? ' (with uncommitted changes: do not release this staging)' : ''
fs.writeFileSync(path.join(lib, 'SOURCE.md'), `Vendored from https://github.com/tarous89/trialy at ${git('rev-parse', 'HEAD')}${dirty} by scripts/stage-app.mjs. Edit it there, not here.\n`)
console.log('staged into ' + target)
