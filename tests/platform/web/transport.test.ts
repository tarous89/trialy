import test from 'node:test'
import assert from 'node:assert/strict'
import { operation, translate } from '../../../app/web/transport.js'
import { operationNames } from '../../../app/server/src/router/route.js'
import '../../../app/server/src/ops/index.js'

test('named calls and REST components reach the same operation without leaking local options', () => {
  const operationBody = { kind: 'create_record', data: { name: 'Synthetic' } }
  assert.deepEqual(translate('/api/workspaces/w/previews', 'POST', operationBody),
    operation('prepare_change', { workspaceId: 'w', operation: operationBody }))
  assert.deepEqual(translate('/api/workspaces/w/types/t/references/name?q=two+words&offset=5'),
    operation('reference_options', { workspaceId: 'w', typeId: 't', field: 'name', q: 'two words', offset: 5 }))
  assert.deepEqual(translate('/api/account/subscription?workspaceId=w&session=cs_test').input, { workspaceId: 'w', session: 'cs_test' })
  const names = operationNames()
  for (const [url, method] of [
    ['/api/workspaces/w/members/u/organization-role', 'POST'], ['/api/workspaces/w/members/u', 'DELETE'],
    ['/api/previews/p/commit', 'POST'], ['/api/previews/p', 'DELETE'], ['/api/account/subscription/checkout', 'POST'],
    ['/api/workspaces/w/invitations/i/revoke', 'POST'], ['/api/workspaces/w/invitations/resources', 'GET'],
  ]) assert.ok(names.includes(translate(url, method).op))
  for (const path of ['/api/workspaces/w/members/u', '/api/account/subscription/checkout', 'https://other.invalid/api/me', '/api/workspaces/w/automations'])
    assert.throws(() => translate(path, 'GET'))
})
