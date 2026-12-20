// Stage only in an explicit sibling checkout. Deployment stays with the owner.
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'

const root = process.argv[2]
if (!root) throw Error('usage: node scripts/stage-platform-ingress.mjs /path/to/intel_mcp [--check]')
const target = path.resolve(root, 'src/intel_mcp')
const bootstrap = path.join(target, 'bootstrap.py')
let source = await readFile(bootstrap, 'utf8')
// Preserve the entry points of all existing products. Upgrade earlier staging
// copies that installed the Platform on the outside of the chain.
const original = 'CtisIngress(OutsourceIngress(FeasibilityIngress(FundraiseIngress(app))))'
const staged = original.replace('FundraiseIngress(app)', 'FundraiseIngress(PlatformIngress(app))')
const statement = 'from .platform_ingress import PlatformIngress'
const endings = source.includes('\r\n') ? '\r\n' : '\n'
const expected = statement + endings + 'app = ' + staged
// The old script inserted a bare LF even on a CRLF checkout.
for (const newline of ['\n', '\r\n']) {
  const previous = statement + newline + 'app = PlatformIngress(' + original + ')'
  source = source.replace(previous, expected)
}
if (!source.includes(statement)) source = source.replace('app = ' + original, expected)
if (source.split(expected).length !== 2 || source.split('PlatformIngress(').length !== 2 ||
    source.split(statement).length !== 2 || source.includes('app = ' + original))
  throw Error('Check the current ingress chain in bootstrap.py')
if (!process.argv.includes('--check')) {
  await copyFile(
    path.join(import.meta.dirname, '../integration/shared-mcp/platform_ingress.py'),
    path.join(target, 'platform_ingress.py'),
  )
  await writeFile(bootstrap, source)
}
