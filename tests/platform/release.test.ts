import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { stripeConfig } from '../../app/server/src/account/stripe-config.js'

test('checkout and reconciliation select one complete Stripe environment', () => {
  const live = {
    STRIPE_SECRET_KEY: 'sk_live_fixture', PLATFORM_STRIPE_PRICE_STARTUP: 'price_a',
    PLATFORM_STRIPE_PRICE_BUSINESS: 'price_b',
  }
  const both = {
    ...live, STRIPE_SECRET_KEY_TEST: 'sk_test_fixture', PLATFORM_STRIPE_PRICE_STARTUP_TEST: 'price_c',
    PLATFORM_STRIPE_PRICE_BUSINESS_TEST: 'price_d',
  }
  assert.deepEqual(stripeConfig({ ...both, STRIPE_MODE: ' TEST ' }),
    { key: 'sk_test_fixture', prices: { startup: 'price_c', business: 'price_d' } })
  assert.deepEqual(stripeConfig({ ...both, STRIPE_MODE: 'live' }),
    { key: 'sk_live_fixture', prices: { startup: 'price_a', business: 'price_b' } })
  assert.equal(stripeConfig(both), undefined)
  assert.equal(stripeConfig({ ...live, STRIPE_MODE: 'test' }), undefined)
  assert.equal(stripeConfig({ ...both, STRIPE_MODE: 'test', STRIPE_SECRET_KEY_TEST: live.STRIPE_SECRET_KEY }), undefined)
  assert.equal(stripeConfig({ ...both, STRIPE_MODE: 'test', PLATFORM_STRIPE_PRICE_BUSINESS_TEST: '' }), undefined)
  assert.equal(stripeConfig({ ...both, STRIPE_MODE: 'live', PLATFORM_STRIPE_PRICE_BUSINESS: 'price_a' }), undefined)
})

test('MCP staging preserves sibling handlers, upgrades old staging and refuses a changed chain', async t => {
  const root = await mkdtemp(path.join(tmpdir(), 'platform-ingress-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  const dir = path.join(root, 'src/intel_mcp')
  await mkdir(dir, { recursive: true })
  const file = path.join(dir, 'bootstrap.py')
  const stage = (...args: string[]) => execFileSync(process.execPath, ['scripts/stage-platform-ingress.mjs', root, ...args], { stdio: 'pipe' })
  const chain = 'CtisIngress(OutsourceIngress(FeasibilityIngress(FundraiseIngress(app))))'
  const statement = 'from .platform_ingress import PlatformIngress'
  for (const eol of ['\n', '\r\n']) {
    const expected = [statement, 'app = ' + chain.replace('(app)', '(PlatformIngress(app))'), ''].join(eol)
    for (const source of ['app = ' + chain, statement + '\napp = PlatformIngress(' + chain + ')', expected.trimEnd()]) {
      await writeFile(file, source + eol)
      stage('--check')
      assert.equal(await readFile(file, 'utf8'), source + eol)
      stage()
      assert.equal(await readFile(file, 'utf8'), expected)
    }
  }
  await writeFile(file, 'app = NewIngress(app)')
  assert.throws(() => stage(), /current ingress chain/)
  assert.equal(await readFile(file, 'utf8'), 'app = NewIngress(app)')
})
