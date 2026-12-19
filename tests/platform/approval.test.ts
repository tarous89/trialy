// Confirmations must survive retries, a lost response and a failure after
// application but before the receipt reaches the database.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { closeHost, host, newAccount } from './host.js'
import { caller, call, platformFor } from './router-host.js'
import { Database, type RequestArgs } from '../../app/server/src/db/database.js'

after(closeHost)

async function setup() {
  const { db } = await host()
  const platform = platformFor(db)
  const owner = caller(await newAccount(db, 'owner'))
  const init = await call(platform, owner, 'initialize_account')
  const workspace = (init.body as { workspaces: { id: string }[] }).workspaces[0].id
  const operation = { kind: 'create_node', nodeKind: 'project', name: 'New project' }
  const prepared = await call(platform, owner, 'prepare_workspace_change', { operation }, { workspace })
  const { id, digest } = prepared.body as { id: string; digest: string }
  const input = { previewId: id, digest, confirmed: true }
  const confirm = () => call(platform, owner, 'confirm_workspace_change', input, { workspace })
  const projects = async () => {
    const list = await call(platform, owner, 'list_workspace_projects', {}, { workspace })
    return (list.body as { nodes: { name: string }[] }).nodes.map(p => p.name)
  }
  return { confirm, projects, platform, owner, workspace, input }
}

test('simultaneous confirmations return one receipt and apply exactly once', async () => {
  const { confirm, projects, owner, platform, workspace, input } = await setup()
  const results = await Promise.all([confirm(), confirm(), confirm()])
  for (const result of results) {
    assert.equal(result.status, 200)
    assert.deepEqual(result.body, results[0].body)
  }
  assert.deepEqual(await projects(), ['Project 1', 'New project'])
  // A replay still requires an authorized channel.
  const agent = { ...owner, principal: 'claude' as const, channel: 'conversation-claude' as const }
  assert.equal((await call(platform, agent, 'confirm_workspace_change', input, { workspace })).status, 403)
})

test('a failed receipt rolls back the project and leaves the approval retryable', async t => {
  const { confirm, projects } = await setup()
  const finish = Database.prototype.finishApproval
  const mock = t.mock.method(Database.prototype, 'finishApproval', function (this: Database, args: RequestArgs) {
    // Exercise a PostgreSQL failure in the final flight, including its COMMIT.
    return finish.call(this, args, 'select platform.require_rows(0, 1)')
  })
  const failed = await confirm()
  mock.mock.restore()
  assert.equal(mock.mock.callCount(), 1)
  assert.ok(failed.status >= 400)
  assert.deepEqual(await projects(), ['Project 1'])
  const saved = await confirm()
  assert.equal(saved.status, 200)
  assert.deepEqual(await confirm(), saved)
  assert.deepEqual(await projects(), ['Project 1', 'New project'])
})

test('a confirmation on the wrong route cannot consume a preview', async () => {
  const { confirm, platform, owner, input } = await setup()
  assert.equal((await call(platform, owner, 'commit_change', input)).status, 410)
  assert.equal((await confirm()).status, 200)
})

test('an install retries the entire approval after a concurrent reader releases the workspace', { timeout: 15000 }, async t => {
  const { platform, owner, workspace } = await setup()
  const { db } = platform
  const at = { workspace }
  const catalog = await call(platform, owner, 'list_app_templates', {}, at)
  const templateId = (catalog.body as { templates: { id: string }[] }).templates[0].id
  const prepared = await call(platform, owner, 'prepare_workspace_change', { operation: { kind: 'install_app', templateId } }, at)
  const { id, digest } = prepared.body as { id: string; digest: string }
  const confirm = () => call(platform, owner, 'confirm_workspace_change', { previewId: id, digest, confirmed: true }, at)

  // Keep the real shared lock until the first approval has rolled back and
  // released its connection. No timing assumption about the database or runner.
  let releaseReader!: () => void
  const rolledBack = new Promise<void>(resolve => { releaseReader = resolve })
  const approve = db.approval.bind(db)
  const attempts = t.mock.method(db, 'approval', async (w: string, run: (scoped: Database) => Promise<unknown>) => {
    try { return await approve(w, run) }
    finally { releaseReader() }
  })
  let installing!: ReturnType<typeof confirm>
  await db.transaction(async tx => {
    await tx.unsafe('select pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [workspace])
    installing = confirm()
    await rolledBack
  })
  const result = await installing
  assert.equal(result.status, 200, JSON.stringify(result.body))
  assert.ok(attempts.mock.callCount() >= 2)
  assert.deepEqual(await confirm(), result)
})
