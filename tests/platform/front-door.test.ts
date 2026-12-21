import test from 'node:test'
import assert from 'node:assert/strict'
import { platformRoute } from '../../src/server/platform-front-door.js'
import { stripeConfig } from '../../app/server/src/account/stripe-config.js'

test('the Platform host only forwards its own API, the session endpoints and static Next files', () => {
  for (const path of ['/', '/apps/welcome','/join','/exchange']) assert.equal(platformRoute(path,'GET'),'page')
  for (const path of ['/auth','/forgot-password','/reset-password']) assert.equal(platformRoute(path,'GET'),'signin')
  assert.equal(platformRoute('/api/platform','POST'),'api')
  assert.equal(platformRoute('/api/platform/file/frame','GET'),'api')
  assert.equal(platformRoute('/_next/static/chunks/app/auth/page-123.js','GET'),'static')
  for (const op of ['signup','login','logout','request-password-reset','reset-password']) assert.equal(platformRoute('/api/auth/'+op,'POST'),'auth')
  for (const path of ['/health','/api/users','/oauth/token','/mcp','/claude/mcp','/api/platform/../users','/api/platform/external/%2e%2e/account','//other.example','/api/auth/admin','/api/auth/login']) {
    assert.equal(platformRoute(path,'GET'),undefined)
  }
  assert.equal(platformRoute('/api/platform','DELETE'),undefined)
  assert.deepEqual(stripeConfig({PLATFORM_DATABASE_LOG_POLICY:'render-managed',STRIPE_MODE:'test',STRIPE_SECRET_KEY_TEST:'sk_test_fixture',PLATFORM_STRIPE_PRICE_STARTUP_TEST:'price_a',PLATFORM_STRIPE_PRICE_BUSINESS_TEST:'price_b'}),{key:'sk_test_fixture',prices:{startup:'price_a',business:'price_b'}})
})
