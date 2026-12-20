// The archive, the reviewed changes to an app's place (archive, restore, move) and what
// waits for a person's approval, against the recorded behaviour.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { countFlights } from '../../app/server/src/db/database.js'
import { save } from '../../app/server/src/records/save.js'
import { addMember, asWorkspace, closeHost, host, newAccount, newTable, person } from './host.js'
import { call, caller } from './router-host.js'
import { assertRecorded } from './fixtures.js'
import { homeScenario, logOf, newApp, type HomeScenario } from './ops-home-scenario.js'

after(closeHost)
const HOME = 'apps-home', PREVIEWS = 'previews-workspace', PLUMBING = 'assistant-plumbing', RUNTIME = 'app-runtime'
type Preview = { id: string; digest: string; body: Record<string, unknown>; archiveReview?: Record<string, unknown> }
type Listed = { count: number; items: Record<string, unknown>[] }

const scenario = () => host().then(({ db }) => homeScenario(db))
const prepare = (s: HomeScenario, who: HomeScenario['owner'], operation: Record<string, unknown>) => call(s.platform, who, 'prepare_workspace_change', { operation }, s.at)
const confirm = (s: HomeScenario, who: HomeScenario['owner'], preview: { id: string; digest: string }) =>
  call(s.platform, who, 'confirm_workspace_change', { previewId: preview.id, digest: preview.digest, confirmed: true }, s.at)
// Archiving a table or a field is the schema tools' work (phase 7); set-up does it directly.
const archiveDirectly = (s: HomeScenario, statement: string, values: unknown[]) => asWorkspace(s.db, s.w, async tx => {
  await tx.unsafe(statement, values)
  await tx.unsafe('update platform.workspaces set schema_version = schema_version + 1 where id = $1', [s.w])
})

test('archived apps: list, restore, archive again, delete for good', async () => {
  const s = await scenario(), { platform, owner, member, at, apps } = s
  const archived = (who: typeof owner, input: Record<string, unknown>) => call(platform, who, 'list_archived_items', input, at)

  await archived(owner, { kind: 'apps' }) // the first call loads the access snapshot and the catalog
  const list = await countFlights(() => archived(owner, { kind: 'apps' }))
  assertRecorded(HOME, 'archived apps (owner)', list.value)
  const [item] = (list.value.body as Listed).items
  assert.deepEqual([list.flights, item.id, item.name, item.canRestore, item.canDelete, item.keeps], [1, apps.retired, 'Retired notes', true, true, { tables: [], automations: 0 }])
  assertRecorded(HOME, 'archived tables (owner)', await archived(owner, { kind: 'tables' }))
  assertRecorded(HOME, 'archived fields (owner)', await archived(owner, { kind: 'fields' }))
  assertRecorded(HOME, 'archived automations (owner)', await archived(owner, { kind: 'automations' }))
  const summary = await archived(owner, { kind: 'apps', summaryOnly: 'true' })
  assertRecorded(HOME, 'archived apps, count only', summary)
  assert.deepEqual(summary.body, { kind: 'apps', workspaceId: s.w, count: 1, items: [], summaryOnly: true })
  assertRecorded(HOME, 'archived apps, brief', await archived(owner, { kind: 'apps', brief: true }))
  // only those who can restore an app see it in the archive
  const theirs = await archived(member, { kind: 'apps' })
  assertRecorded(HOME, 'archived apps (member)', theirs)
  assert.equal((theirs.body as Listed).count, 0)
  assertRecorded(HOME, 'archived fields of one table', await archived(owner, { kind: 'fields', typeId: s.tables.companies.id }))
  assertRecorded(HOME, 'archived, unknown kind', await archived(owner, { kind: 'records' }))
  // on the panel the list is the same, and deleting is pointed to the website
  const inPanel = await archived({ ...owner, channel: 'panel-claude', csrf: undefined }, { kind: 'apps' })
  assert.deepEqual([(inPanel.body as Listed).items[0].canDelete, (inPanel.body as Listed).items[0].deleteBlockedReason], [false, 'Delete permanently on the TrialAgents website'])

  const retired = await s.app(apps.retired)
  const restore = await prepare(s, owner, { kind: 'archive_component', componentId: apps.retired, expectedVersion: retired.version, archived: false })
  assertRecorded(HOME, 'restore an archived app: prepare', restore)
  // a preview is not a permission, and only an owner of the app archives or restores it
  assert.deepEqual([(await prepare(s, member, { kind: 'archive_component', componentId: apps.tracker, expectedVersion: 1, archived: true })).status,
    (await prepare(s, member, { kind: 'archive_component', componentId: apps.calculator, expectedVersion: 1, archived: true })).status], [403, 404])
  const restored = await confirm(s, owner, restore.body as Preview)
  assertRecorded(HOME, 'restore an archived app: confirm', restored)
  assert.deepEqual(restored.body, { workspaceId: s.w, workspaceFoundation: true, status: 'saved', id: apps.retired, version: Number(retired.version) + 1 })
  assert.deepEqual([(await s.app(apps.retired)).archived, ((await archived(owner, { kind: 'apps' })).body as Listed).count], [false, 0])
  const stale = await prepare(s, owner, { kind: 'archive_component', componentId: apps.retired, expectedVersion: retired.version, archived: true })
  assert.deepEqual([stale.status, (stale.body as { error: string }).error], [409, 'stale_version'])

  const again = await prepare(s, owner, { kind: 'archive_component', componentId: apps.retired, expectedVersion: Number(retired.version) + 1, archived: true })
  assertRecorded(HOME, 'archive an app: prepare', again)
  assertRecorded(HOME, 'archive an app: confirm', await confirm(s, owner, again.body as Preview))
  const now = await s.app(apps.retired)
  assert.deepEqual([now.archived, now.archived_by, now.version], [true, s.ownerAccount.userId, Number(retired.version) + 2])
  // an app with tables: the review names what stays
  const tracker = await s.app(apps.tracker)
  const withTables = await prepare(s, owner, { kind: 'archive_component', componentId: apps.tracker, expectedVersion: tracker.version, archived: true })
  assertRecorded(PREVIEWS, 'archive an app: prepare', withTables)
  assert.deepEqual(((withTables.body as Preview).archiveReview!.keeps as { tables: { name: string }[] }).tables.map(t => t.name).sort(), ['Companies', 'Studies'])
  assertRecorded(PREVIEWS, 'archive an app: confirm', await confirm(s, owner, withTables.body as Preview))
  assertRecorded(PREVIEWS, 'archive an app, unknown app', await prepare(s, owner, { kind: 'archive_component', componentId: s.w, expectedVersion: 0, archived: true }))
  // archived: off Home and out of the member's reach, with its tables as they were
  const home = (await call(platform, owner, 'read_account_home')).body as { resources: { id: string }[]; archivedApps: Record<string, number> }
  assert.deepEqual([home.resources.some(r => r.id === apps.tracker), home.archivedApps[s.w]], [false, 2])
  assert.deepEqual((await logOf(s.db, s.w, 'app.%')).map(r => [r.action, r.app_id, r.how, r.channel]),
    [['app.restore', apps.retired, 'approval', 'website'], ['app.archive', apps.retired, 'approval', 'website'], ['app.archive', apps.tracker, 'approval', 'website']])

  const remove = (who: typeof owner, input: Record<string, unknown>) => call(platform, who, 'delete_archived_item', input, at)
  assertRecorded(HOME, 'delete archived app (member, not allowed)', await remove(member, { kind: 'app', id: apps.retired, confirmed: true }))
  assertRecorded(HOME, 'delete archived app, without confirmation', await remove(owner, { kind: 'app', id: apps.retired }))
  assertRecorded(HOME, 'delete an app that is not archived', await remove(owner, { kind: 'app', id: apps.calculator, confirmed: true }))
  // permanent deletion is a person's step on the website
  assert.equal((await remove({ ...owner, channel: 'panel-claude', csrf: undefined }, { kind: 'app', id: apps.retired, confirmed: true })).status, 403)
  const deleted = await countFlights(() => remove(owner, { kind: 'app', id: apps.tracker, confirmed: true }))
  assertRecorded(HOME, 'delete archived app', deleted.value, { ignore: ['keeps'] })
  assert.equal(deleted.flights, 1)
  assert.deepEqual((deleted.value.body as { keeps: { name: string }[] }).keeps.map(t => t.name).sort(), ['Companies', 'Studies'])
  assertRecorded(HOME, 'delete archived app', await remove(owner, { kind: 'app', id: apps.retired, confirmed: true }))
  assertRecorded(HOME, 'delete archived app, already deleted', await remove(owner, { kind: 'app', id: apps.retired, confirmed: true }))
  // gone from every list, the tables stay, and the log still names the app
  assert.deepEqual((await s.listApps()).map(r => r.name), ['Company directory', 'Dose calculator'])
  assert.equal(((await archived(owner, { kind: 'apps' })).body as Listed).count, 0)
  const rows = await call(platform, owner, 'read_home_snapshots', { items: [{ workspaceId: s.w, id: apps.directory }] })
  assert.equal((rows.body as { snapshots: unknown[] }).snapshots.length, 1)
  assert.deepEqual((await logOf(s.db, s.w, 'app.delete')).map(r => [r.app_id, (r.detail as { name: string }).name]), [[apps.tracker, 'Study tracker'], [apps.retired, 'Retired notes']])
})

test('moving an app to another project through a review', async () => {
  const s = await scenario(), { owner, member, apps, projects } = s
  const app = await s.app(apps.directory)
  const move = await prepare(s, owner, { kind: 'move_component', componentId: apps.directory, expectedVersion: app.version, projectId: projects.operations })
  assertRecorded(PREVIEWS, 'move an app to another project: prepare', move)
  const moved = await confirm(s, owner, move.body as Preview)
  assertRecorded(PREVIEWS, 'move an app to another project: confirm', moved)
  const now = await s.app(apps.directory)
  assert.deepEqual([now.project_id, now.version, now.home_placement_version], [projects.operations, Number(app.version) + 1, Number(app.home_placement_version) + 1])
  // without a project the app stays in the one it is in
  const nowhere = await prepare(s, owner, { kind: 'move_component', componentId: apps.directory, expectedVersion: now.version, projectId: null })
  assertRecorded(PREVIEWS, 'move an app out of every project: prepare', nowhere)
  assert.equal((nowhere.body as Preview).body.projectId, projects.operations)
  assertRecorded(PREVIEWS, 'move an app out of every project: confirm', await confirm(s, owner, nowhere.body as Preview))
  assert.equal((await s.app(apps.directory)).project_id, projects.operations)
  // an editor does not move the app; a project that does not exist takes none
  assert.equal((await prepare(s, member, { kind: 'move_component', componentId: apps.directory, expectedVersion: Number(now.version) + 1, projectId: projects.oncology })).status, 403)
  assert.equal((await prepare(s, owner, { kind: 'move_component', componentId: apps.directory, expectedVersion: Number(now.version) + 1, projectId: s.w })).status, 404)
})

test('archived tables and fields: list and delete for good', async () => {
  const s = await scenario(), { platform, owner, member, at, db } = s
  const admin = { workspaceId: s.w, owner: s.ownerAccount.userId }
  const notes = await newTable(db, admin, { key: 'board_notes', label: 'Board notes', columns: [
    { key: 'title', label: 'Title', kind: 'text' }, { key: 'tag', label: 'Tag', kind: 'text' }, { key: 'extra', label: 'Extra', kind: 'number' }, { key: 'score', label: 'Score', kind: 'number' }] })
  const scratch = await newTable(db, admin, { key: 'scratch_list', label: 'Scratch list', columns: [{ key: 'label', label: 'Label', kind: 'text' }] })
  const filled = await newTable(db, admin, { key: 'filled_list', label: 'Filled list', columns: [{ key: 'label', label: 'Label', kind: 'text' }] })
  await save(db, person(s.ownerAccount.userId), s.w, [{ kind: 'create_record', table: notes.id, values: { title: 'Synthetic note', score: 4 } }, { kind: 'create_record', table: filled.id, values: { label: 'Kept' } }])
  await archiveDirectly(s, 'update platform.columns set archived_at = now() where id = any($1::uuid[])', [`{${notes.columnIds.tag},${notes.columnIds.extra},${notes.columnIds.score}}`])
  await archiveDirectly(s, 'update platform.tables set archived_at = now() where id = any($1::uuid[])', [`{${scratch.id},${filled.id}}`])
  const archived = (who: typeof owner, input: Record<string, unknown>) => call(platform, who, 'list_archived_items', input, at)
  const remove = (input: Record<string, unknown>) => call(platform, owner, 'delete_archived_item', { ...input, confirmed: true }, at)
  const refusal = (answer: { status: number; body: unknown }) => [answer.status, (answer.body as { error: string }).error, (answer.body as { message: string }).message]

  await archived(owner, { kind: 'tables', summaryOnly: true }) // reloads the catalog after the set-up
  const fields = await countFlights(() => archived(owner, { kind: 'fields', typeId: notes.id }))
  assertRecorded(PREVIEWS, 'archived fields after the revision', fields.value)
  assert.equal(fields.flights, 1)
  const byKey = new Map((fields.value.body as Listed).items.map(item => [item.key, item]))
  assert.deepEqual([...byKey.keys()].sort(), ['extra', 'score', 'tag'])
  assert.deepEqual([byKey.get('extra')!.canDelete, byKey.get('extra')!.values, byKey.get('score')!.canDelete, byKey.get('score')!.deleteBlockedReason], [true, 0, false, 'Contains 1 value'])
  // members do not see the archive of tables and fields
  assert.equal(((await archived(member, { kind: 'fields', typeId: notes.id })).body as Listed).count, 0)

  const removed = await countFlights(() => remove({ kind: 'field', id: notes.id, key: 'extra' }))
  assertRecorded(PREVIEWS, 'delete an archived field permanently', removed.value)
  assert.equal(removed.flights, 1)
  assertRecorded(PREVIEWS, 'delete a field that is not archived', await remove({ kind: 'field', id: notes.id, key: 'title' }))
  assert.deepEqual(refusal(await remove({ kind: 'field', id: notes.id, key: 'score' })), [409, 'in_use', 'Contains 1 value'])
  assert.equal((await remove({ kind: 'field', id: notes.id, key: 'extra' })).status, 404, 'a deleted field is gone')
  const left = await archived(owner, { kind: 'fields', typeId: notes.id })
  assertRecorded(PREVIEWS, 'archived fields of a table that keeps a restored field', left)
  assert.deepEqual((left.body as Listed).items.map(item => item.key).sort(), ['score', 'tag'])

  const tables = await archived(owner, { kind: 'tables' })
  assertRecorded(PREVIEWS, 'archived tables after the revision', tables)
  assert.deepEqual((tables.body as Listed).items.map(t => [t.name, t.records, t.canDelete, t.deleteBlockedReason]).sort(), [['Filled list', 1, false, 'Contains 1 record'], ['Scratch list', 0, true, null]])
  assertRecorded(PREVIEWS, 'delete a table that is not archived', await remove({ kind: 'table', id: notes.id }))
  assert.deepEqual(refusal(await remove({ kind: 'table', id: filled.id })), [409, 'in_use', 'Contains 1 record'])
  assertRecorded(PREVIEWS, 'delete an archived table permanently', await remove({ kind: 'table', id: scratch.id }))
  assert.equal((await remove({ kind: 'table', id: scratch.id })).status, 404)
  assert.deepEqual(((await archived(owner, { kind: 'tables' })).body as Listed).items.map(t => t.name), ['Filled list'])
  // a table an app is bound to is in use
  await archiveDirectly(s, 'update platform.tables set archived_at = now() where id = $1', [s.tables.studies.id])
  assert.deepEqual(refusal(await remove({ kind: 'table', id: s.tables.studies.id })).slice(0, 2), [409, 'in_use'])
  // the tombstones gave their keys back and the log names what was deleted
  await newTable(db, admin, { key: 'scratch_list', label: 'Scratch list again', columns: [{ key: 'label', label: 'Label', kind: 'text' }] })
  assert.deepEqual((await logOf(db, s.w, 'schema.%.delete')).map(r => [r.action, r.table_id, r.how]), [['schema.column.delete', notes.id, 'direct'], ['schema.table.delete', scratch.id, 'direct']])
})

test('waiting reviews: what an assistant prepared, approved or declined by the person', async () => {
  const s = await scenario(), { platform, owner, member, outsider, at, db } = s
  const assistant = { ...owner, principal: 'claude' as const, channel: 'conversation-claude' as const, csrf: undefined }
  const list = (who: typeof owner | null) => call(platform, who, 'list_waiting_reviews', {}, at)
  const read = (who: typeof owner, source: string, reviewId: string) => call(platform, who, 'read_waiting_review', { source, reviewId }, at)
  const approve = (who: typeof owner, reviewId: string, digest: string, source = 'workspace') => call(platform, who, 'approve_waiting_review', { source, reviewId, digest, confirmed: true }, at)
  const decline = (who: typeof owner, reviewId: string) => call(platform, who, 'decline_waiting_review', { source: 'workspace', reviewId }, at)
  type Review = { reviewId: string; digest: string; kind: string; title: string; assistant: string; approveWhere: string }

  assertRecorded(PLUMBING, 'waiting reviews, none (owner)', await list(owner))
  const project = (await call(platform, owner, 'list_workspace_projects', {}, at)).body as { nodes: { id: string; name: string; version: number }[] }
  const oncology = project.nodes.find(n => n.id === s.projects.oncology)!
  const create = (await prepare(s, assistant, { kind: 'create_node', nodeKind: 'project', name: 'Assistant project', description: 'Prepared by an assistant' })).body as Preview
  const rename = (await prepare(s, assistant, { kind: 'rename_node', nodeId: oncology.id, expectedVersion: oncology.version, name: 'Oncology programme 2027' })).body as Preview
  await prepare(s, assistant, { kind: 'create_node', nodeKind: 'project', name: 'Another assistant project' })
  // what the person prepared themselves is not a waiting review
  await prepare(s, owner, { kind: 'create_node', nodeKind: 'project', name: 'My own' })

  const waiting = await countFlights(() => list(owner))
  assertRecorded(PLUMBING, 'waiting reviews (owner)', waiting.value)
  assert.equal(waiting.flights, 1)
  assert.deepEqual((waiting.value.body as Review[]).map(r => [r.kind, r.title, r.assistant, r.approveWhere]), [
    ['create_node', 'Create a project: Assistant project', 'claude', 'here'], ['rename_node', 'Rename a project: Oncology programme 2027', 'claude', 'here'],
    ['create_node', 'Create a project: Another assistant project', 'claude', 'here']])
  assert.equal((waiting.value.body as Review[])[0].digest, create.digest)
  assertRecorded(PLUMBING, 'waiting reviews (member, none of theirs)', await list(member))
  assertRecorded(PLUMBING, 'waiting reviews, no access to the organization', await list(outsider))
  assertRecorded(PLUMBING, 'waiting reviews, signed out', await list(null))

  const one = await read(owner, 'workspace', create.id)
  assertRecorded(PLUMBING, 'one waiting review: create a project', one)
  assert.deepEqual((one.body as { details: unknown }).details, { reviewState: 'ready', body: create.body, fieldChanges: [] })
  assertRecorded(PLUMBING, 'one waiting review: rename a project', await read(owner, 'workspace', rename.id), { ignore: ['details.body.description'] })
  assertRecorded(PLUMBING, 'one waiting review, read by someone else', await read(member, 'workspace', create.id))
  assertRecorded(PLUMBING, 'one waiting review, unknown', await read(owner, 'workspace', s.w))
  assertRecorded(PLUMBING, 'one waiting review, unknown source', await read(owner, 'email', create.id))
  for (const source of ['automation', 'code', 'run']) assertRecorded(PLUMBING, `one waiting review, source ${source} (removed with automations)`, await read(owner, source, create.id))

  assertRecorded(PLUMBING, 'approve, wrong digest', await approve(owner, create.id, '0'.repeat(64)))
  assertRecorded(PLUMBING, 'approve, by someone else', await approve(member, create.id, create.digest))
  // the assistant that prepared a review never approves it
  const itself = await approve(assistant, create.id, create.digest)
  assert.deepEqual([itself.status, (itself.body as { error: string }).error], [403, 'human_required'])
  const approved = await approve(owner, create.id, create.digest)
  assertRecorded(PLUMBING, 'approve: create a project', approved)
  assert.ok((((await call(platform, owner, 'list_workspace_projects', {}, at)).body as typeof project).nodes).some(n => n.name === 'Assistant project'))
  assertRecorded(PLUMBING, 'approve a second time', await approve(owner, create.id, create.digest))
  // the log names the person, their channel and the review that was approved
  assert.deepEqual((await logOf(db, s.w, 'project.create')).map(r => [r.how, r.channel]), [['approval', 'website']])

  // access changed since the review was prepared: it leaves the list and cannot be approved
  await addMember(db, { orgId: s.orgId, workspaceId: s.w }, (await newAccount(db, 'colleague')).userId)
  assertRecorded(PLUMBING, 'approve a review that the first approval made stale', await approve(owner, rename.id, rename.digest))
  assert.deepEqual((await list(owner)).body, [])
  const renameAgain = (await prepare(s, assistant, { kind: 'rename_node', nodeId: oncology.id, expectedVersion: oncology.version, name: 'Oncology programme 2027' })).body as Preview
  assertRecorded(PLUMBING, 'approve: rename a project', await approve(owner, renameAgain.id, renameAgain.digest))

  const toDecline = (await prepare(s, assistant, { kind: 'create_node', nodeKind: 'project', name: 'Project to decline' })).body as Preview
  assertRecorded(PLUMBING, 'decline a stale review', await decline(owner, rename.id))
  assertRecorded(PLUMBING, 'waiting reviews, one left', await list(owner))
  // someone else's decline answers the same and removes nothing
  assertRecorded(PLUMBING, 'decline, by someone else', await decline(member, toDecline.id))
  assert.equal(((await list(owner)).body as Review[]).length, 1)
  assertRecorded(PLUMBING, 'decline', await decline(owner, toDecline.id))
  assertRecorded(PLUMBING, 'decline a second time', await decline(owner, toDecline.id))
  assertRecorded(PLUMBING, 'decline, unknown', await decline(owner, s.w))
  assertRecorded(PLUMBING, 'waiting reviews, after the answers', await list(owner))
  assert.equal((await approve(owner, toDecline.id, toDecline.digest)).status, 404, 'a declined review cannot be approved')
})

test('pending app changes: the footer of the person who prepared them', async () => {
  const s = await scenario(), { platform, owner, member, at, db, apps } = s
  const pending = (who: typeof owner, input: Record<string, unknown> = {}) => call(platform, who, 'list_pending_app_changes', input, at)
  assertRecorded(RUNTIME, 'pending app changes, none', await pending(owner))
  assertRecorded(RUNTIME, 'pending app changes of one app', await pending(owner, { appId: apps.tracker }))
  assertRecorded(RUNTIME, 'pending app changes (member)', await pending(member))
  // a reviewed change that is not an app change never shows in the app footer
  await prepare(s, owner, { kind: 'create_node', nodeKind: 'project', name: 'Not an app change' })
  assertRecorded(PREVIEWS, 'pending previews hold the prepared change', await pending(owner))

  // Saving an app is phase 3: the waiting revision is stored as its preparation would store it.
  const tracker = await s.app(apps.tracker)
  const wait = (appId: string | null, operation: Record<string, unknown>, principal = 'person', shown: unknown = null) => asWorkspace(db, s.w, async tx => {
    const [{ id }] = await tx.unsafe(`insert into platform.previews(workspace_id, user_id, principal, app_id, kind, operation, digest, access_version, schema_version, impact, expires_at)
      select w.id, $2, $3, $4, 'save_component', $5::jsonb, $6, w.access_version + o.access_version, w.schema_version, $7::jsonb, now() + interval '7 days'
      from platform.workspaces w join platform.organizations o on o.id = w.org_id where w.id = $1 returning id`,
      [s.w, s.ownerAccount.userId, principal, appId, JSON.stringify(operation), crypto.randomBytes(32).toString('hex'), JSON.stringify(shown)])
    return String(id)
  })
  const revision = await wait(apps.tracker, { kind: 'save_component', componentId: apps.tracker, expectedVersion: tracker.version, content: { name: 'Study tracker' } }, 'person',
    { appReview: { title: 'Update Study tracker', changes: ['Update the app layout and field configuration.'], note: 'Saving applies these changes to the existing app.' } })
  const one = await countFlights(() => pending(owner, { appId: apps.tracker }))
  assertRecorded(RUNTIME, 'pending app changes: a revision waits', one.value)
  assert.equal(one.flights, 1)
  type Change = { previewId: string; componentId: string | null; name: string; changeClass: string; status: string; reason?: string; assistant: string | null; review?: unknown }
  assert.deepEqual((one.value.body as { changes: Change[] }).changes.map(c => [c.previewId, c.componentId, c.name, c.changeClass, c.status, c.review]),
    [[revision, apps.tracker, 'Study tracker', 'revision', 'ready', { title: 'Update Study tracker', changes: ['Update the app layout and field configuration.'] }]])
  // a new app and an assistant's change to an existing one, each under its own label
  await wait(null, { kind: 'save_component', content: { name: 'Brand new' } })
  await wait(apps.directory, { kind: 'save_component', componentId: apps.directory, expectedVersion: 99, content: { name: 'Company directory' } }, 'claude')
  const all = ((await pending(owner)).body as { changes: Change[] }).changes
  assert.deepEqual(all.map(c => [c.name, c.changeClass, c.status, c.reason, c.assistant]), [
    ['Study tracker', 'revision', 'ready', undefined, null], ['Brand new', 'new', 'ready', undefined, null], ['Company directory', 'assistant', 'needs_preparing', 'app_changed', 'claude']])
  // nobody sees another person's pending change
  assert.deepEqual(((await pending(member)).body as { changes: Change[] }).changes, [])
  // once access changed, a change has to be prepared again
  const colleague = await newAccount(db, 'colleague')
  await addMember(db, { orgId: s.orgId, workspaceId: s.w }, colleague.userId)
  assert.deepEqual(((await pending(owner, { appId: apps.tracker })).body as { changes: Change[] }).changes.map(c => [c.status, c.reason]), [['needs_preparing', 'access_changed']])
  void newApp; void caller
})
