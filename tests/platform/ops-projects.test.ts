// Projects and the workspace family of previews, against the recorded behaviour.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { addMember, closeHost, host, newAccount } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { assertRecorded } from './fixtures.js'

after(closeHost)
const AREA = 'previews-workspace'

test('projects: create, rename, archive through prepare and confirm', async () => {
  const { db } = await host()
  const platform = platformFor(db)
  const owner = caller(await newAccount(db, 'owner'))
  const [workspace] = ((await call(platform, owner, 'initialize_account')).body as { workspaces: { id: string; organizationId: string }[] }).workspaces
  const w = { workspace: workspace.id }
  const memberAccount = await newAccount(db, 'member')
  await addMember(db, { orgId: workspace.organizationId, workspaceId: workspace.id }, memberAccount.userId)
  const member = caller(memberAccount), outsider = caller(await newAccount(db, 'outsider'))
  const prepare = (who: typeof owner, operation: Record<string, unknown>) => call(platform, who, 'prepare_workspace_change', { operation }, w)
  const confirm = (who: typeof owner, preview: { id: string; digest: string }, extra: Record<string, unknown> = {}) =>
    call(platform, who, 'confirm_workspace_change', { previewId: preview.id, digest: preview.digest, confirmed: true, ...extra }, w)
  type Preview = { id: string; digest: string }

  // A legacy caller cannot silently create a visible project while requesting restrictions.
  assert.equal((await prepare(owner, { kind: 'create_node', name: 'Restricted', initialAccess: { rules: [] } })).status, 400)
  const prepared = await prepare(owner, { kind: 'create_node', nodeKind: 'project', name: 'Regulatory', description: 'Synthetic submissions' })
  assertRecorded(AREA, 'create a project: prepare', prepared)
  const created = await confirm(owner, prepared.body as Preview)
  assertRecorded(AREA, 'create a project: confirm', created)
  const { id, version } = created.body as { id: string; version: number }
  // a second click is the same answer and creates nothing more
  assert.deepEqual((await confirm(owner, prepared.body as Preview)).body, created.body)
  assertRecorded(AREA, 'create a project, name missing', await prepare(owner, { kind: 'create_node', nodeKind: 'project', name: ' ' }))
  assertRecorded(AREA, 'create a project (member)', await prepare(member, { kind: 'create_node', nodeKind: 'project', name: 'Member project' }))
  assertRecorded(AREA, 'create a project, no access to the organization', await prepare(outsider, { kind: 'create_node', nodeKind: 'project', name: 'Outsider project' }))

  const rename = await prepare(owner, { kind: 'rename_node', nodeId: id, expectedVersion: version, name: 'Regulatory affairs', description: 'Synthetic submissions and approvals' })
  assertRecorded(AREA, 'rename a project: prepare', rename)
  const renamed = await confirm(owner, rename.body as Preview)
  assertRecorded(AREA, 'rename a project: confirm', renamed)
  assertRecorded(AREA, 'rename a project, stale version', await prepare(owner, { kind: 'rename_node', nodeId: id, expectedVersion: version, name: 'Regulatory again' }))
  assertRecorded(AREA, 'rename a project, unknown project', await prepare(owner, { kind: 'rename_node', nodeId: workspace.id, expectedVersion: 0, name: 'Nothing' }))

  const now = (renamed.body as { version: number }).version
  const archive = await prepare(owner, { kind: 'archive_node', nodeId: id, expectedVersion: now, archived: true, reason: 'Synthetic clean-up' })
  assertRecorded(AREA, 'archive a project: prepare', archive)
  assertRecorded(AREA, 'archive a project, no reason', await prepare(owner, { kind: 'archive_node', nodeId: id, expectedVersion: now, archived: true }))
  // a preview that someone else prepared, a wrong digest, and a discarded one
  assert.equal((await confirm(member, archive.body as Preview)).status, 409)
  assert.equal((await confirm(owner, { id: (archive.body as Preview).id, digest: 'f'.repeat(64) })).status, 409)
  assertRecorded(AREA, 'archive a project: confirm', await confirm(owner, archive.body as Preview))

  const list = await call(platform, member, 'list_workspace_projects', {}, w)
  const nodes = (list.body as { nodes: { id: string; name: string; archived: boolean; description: string }[] }).nodes
  assert.deepEqual(nodes.map(n => [n.name, n.archived]), [['Project 1', false], ['Regulatory affairs', true]])
  const home = (await import('./fixtures.js')).fixture('apps-home', (await import('./fixtures.js')).recorded('apps-home').find(e => e.op === 'list_workspace_projects' && e.status === 200)!.case)
  assert.deepEqual((await import('./fixtures.js')).shapeDifferences(list.body, home.response), [])

  // the log has one row per change, with the approval that authorised it
  const log = await db.transaction(async tx => {
    const [{ schema_name }] = await tx.unsafe('select schema_name from platform.workspaces where id = $1', [workspace.id])
    return tx.unsafe(`select action, "authorization"->>'kind' as how, "authorization"->>'channel' as channel from ${schema_name}._audit where action like 'project.%' order by seq`)
  })
  assert.deepEqual(log.map(r => [r.action, r.how, r.channel]), [['project.create', 'approval', 'website'], ['project.rename', 'approval', 'website'], ['project.archive', 'approval', 'website']])

  const discarded = await prepare(owner, { kind: 'create_node', nodeKind: 'project', name: 'Never' })
  assert.deepEqual((await call(platform, owner, 'discard_workspace_preview', { previewId: (discarded.body as Preview).id }, w)).body, { discarded: true })
  assert.equal((await confirm(owner, discarded.body as Preview)).status, 409)
  // a model-visible tool never confirms a preview (13.2 item 5)
  const again = await prepare(owner, { kind: 'create_node', nodeKind: 'project', name: 'By assistant' })
  const refusal = await confirm({ ...owner, principal: 'claude', channel: 'conversation-claude', csrf: undefined }, again.body as Preview)
  assert.deepEqual([refusal.status, (refusal.body as { error: string }).error], [403, 'human_required'])
  assert.equal((await confirm(owner, again.body as Preview)).status, 200, 'the refusal did not use the preview up')
})
