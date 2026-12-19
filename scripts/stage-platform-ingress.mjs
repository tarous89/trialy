// Stage only in an explicit sibling checkout. Deployment stays with the owner.
import { readFile, writeFile, copyFile } from 'node:fs/promises'
import path from 'node:path'

const root = process.argv[2]
if (!root) throw Error('usage: node scripts/stage-platform-ingress.mjs /path/to/intel_mcp [--check]')
const target = path.resolve(root, 'src/intel_mcp')
const bootstrap = path.join(target, 'bootstrap.py')
let source = await readFile(bootstrap, 'utf8')
if (!source.includes('from .platform_ingress import PlatformIngress')) {
  const anchor = 'app = CtisIngress(OutsourceIngress(FeasibilityIngress(FundraiseIngress(app))))'
  if (source.split(anchor).length !== 2) throw Error('Check the current ingress chain in bootstrap.py')
  source = source.replace(
    anchor,
    'from .platform_ingress import PlatformIngress\napp = PlatformIngress(' + anchor.slice(6) + ')',
  )
}
if (!source.includes('app = PlatformIngress(')) throw Error('Check the Platform ingress in bootstrap.py')
if (!process.argv.includes('--check')) {
  await copyFile(
    path.join(import.meta.dirname, '../integration/shared-mcp/platform_ingress.py'),
    path.join(target, 'platform_ingress.py'),
  )
  await writeFile(bootstrap, source)
}
