import test from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { stripeConfig } from '../../app/server/src/account/stripe-config.js'
import request from 'supertest'
import { baseApp } from '../../src/server/app.js'
import { platformInformation } from '../../app/shared/platform-information.js'
import vm from 'node:vm'

test('only explicit enablement adds a worker and never changes the five existing startup groups', async () => {
  const { EDITS } = await import(new URL('../../integration/intel-app/edits.mjs', import.meta.url).href)
  const changes = EDITS.filter((edit: {file:string}) => edit.file === 'scripts/service-workers.mjs')
  assert.equal(changes.length, 1)
  const injection = changes[0].after
  for (const mode of [undefined, 'false', 'preview', '1', 'true']) {
    const loops = ['pipeline-worker.mjs', 'outsource-worker.mjs', 'ctis-worker.mjs']
    const deferred = ['feasibility-worker.mjs', 'fundraise-worker.mjs']
    vm.runInNewContext(injection, {process:{env:{PLATFORM_ENABLED:mode}},loops,deferred})
    assert.deepEqual(loops, ['pipeline-worker.mjs', 'outsource-worker.mjs', 'ctis-worker.mjs'])
    assert.deepEqual(deferred, ['feasibility-worker.mjs', 'fundraise-worker.mjs', ...(mode === 'true' ? ['platform-worker.mjs'] : [])])
  }
})

test('public plugin links reach help or the published policy before the signed-out app fallback', async () => {
  const site = request(baseApp())
  for (const [section, title] of [['about', 'TrialAgents Platform'], ['connectors', 'Connect an assistant'], ['support', 'Platform support']]) {
    const response = await site.get('/' + section + '/').expect(200).expect('Content-Type', /text\/html/)
    assert.ok(response.text.includes('<h1>' + title + '</h1>'))
    assert.doesNotMatch(response.text, /ty-boot|<script/)
    if (section === 'connectors') {
      for (const file of ['plugins/chatgpt/mcp.json', 'plugins/claude/.mcp.json']) {
        const manifest = JSON.parse(await readFile(file, 'utf8'))
        assert.ok(response.text.includes(manifest.mcpServers['trialagents-platform'].url))
      }
    }
  }
  await site.get('/privacy?return=https://example.invalid').expect(302).expect('Location', 'https://trialagents.com/privacy-policy')
  await site.get('/terms').expect(302).expect('Location', 'https://trialagents.com/terms-of-service')
  await site.get('/support/extra').expect(404)
  assert.equal(platformInformation('__proto__'), null)
  assert.equal(platformInformation('constructor'), null)
})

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
