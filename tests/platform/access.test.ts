// Access (section 9): the snapshot rules, and the rule that triggers, not application
// code, raise the access version whenever anything the snapshot reads from changes.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { addMember, asWorkspace, closeHost, host, newTable, newUser, newWorkspace, person } from './host.js'
import { countFlights, type Database } from '../../app/server/src/db/database.js'
import { queryRecords } from '../../app/server/src/records/query.js'
import { save } from '../../app/server/src/records/save.js'
import { PlatformError } from '../../app/server/src/db/errors.js'

after(closeHost)
const refused = (code: string) => (error: unknown) => error instanceof PlatformError && error.code === code

async function version(db: Database, workspaceId: string): Promise<number> {
  const [row] = await db.run('select w.access_version + o.access_version as v from platform.workspaces w join platform.organizations o on o.id = w.org_id where w.id = $1', [workspaceId])
  return Number(row.v)
}

// Every table that feeds the snapshot, with a change of each kind. A platform table with a
// workspace_id that is in neither list fails the test: whoever adds a table must decide.
// Native policy and version pointers are checked in the SDK transaction, never cached in the snapshot.
// These services resolve their permissions per operation, outside the cached table/app snapshot.
const NOT_ACCESS = [
  'exchange_groups', 'exchanges', 'exchange_verifications', 'exchange_drafts',
  'exchange_submissions', 'exchange_files', 'exchange_file_acceptances', 'exchange_acceptances',
  'exchange_messages', 'exchange_message_reads', 'exchange_events', 'exchange_email_batches',
  'exchange_emails', 'exchange_email_defaults', 'exchange_sender_preferences', 'exchange_notifications',
  'exchange_visits', 'exchange_views', 'exchange_questions', 'exchange_answers',
  'exchange_tracked_tables', 'exchange_tracked_records', 'exchange_tracking_state', 'exchange_ask_responses',
  'exchange_unsubscribes', 'external_rejections',
  'external_links', 'collection_submissions', 'exchange_abuse', 'exchange_tokens', 'connectors','connector_reviews','connector_calls','email_outbox','blobs','blob_parts',
  'documents','document_versions','document_text','document_places','document_confirmations','service_metrics','native_policy', 'app_blobs', 'app_versions', 'app_state', 'columns', 'request_keys', 'previews', 'approval_tokens', 'app_access_requests', 'views']

test('a change to any table the snapshot reads from raises the access version', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const user = newUser()
  const table = await newTable(db, w, { key: 'things', label: 'Things', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  const app = crypto.randomUUID(), app2 = crypto.randomUUID(), project = crypto.randomUUID(), share = crypto.randomUUID()
  const ws = w.workspaceId
  const steps: [string, string, unknown[]][] = [
    ['org_members insert', "insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'member')", [w.orgId, user]],
    ['org_members update', "update platform.org_members set role = 'owner' where org_id = $1 and user_id = $2", [w.orgId, user]],
    ['workspace_members insert', 'insert into platform.workspace_members(workspace_id, user_id) values ($1, $2)', [ws, user]],
    ['assistant_limits insert', "insert into platform.assistant_limits(workspace_id, user_id, assistant, data_level) values ($1, $2, 'claude', 'view')", [ws, user]],
    ['assistant_limits update', "update platform.assistant_limits set apps_level = 'blocked' where workspace_id = $1 and user_id = $2", [ws, user]],
    ['projects insert', "insert into platform.projects(id, workspace_id, name) values ($2, $1, 'P')", [ws, project]],
    ['projects archive', 'update platform.projects set archived_at = now() where workspace_id = $1 and id = $2', [ws, project]],
    ['apps insert', "insert into platform.apps(id, workspace_id, name) values ($2, $1, 'A')", [ws, app]],
    ['apps insert 2', "insert into platform.apps(id, workspace_id, name) values ($2, $1, 'B')", [ws, app2]],
    ['apps team default', "update platform.apps set team_default_role = 'viewer' where workspace_id = $1 and id = $2", [ws, app]],
    ['apps project', 'update platform.apps set project_id = $3 where workspace_id = $1 and id = $2', [ws, app, project]],
    ['apps archive', 'update platform.apps set archived_at = now() where workspace_id = $1 and id = $2', [ws, app2]],
    ['app_members insert', "insert into platform.app_members(workspace_id, app_id, user_id, role) values ($1, $2, $3, 'viewer')", [ws, app, user]],
    ['app_members update', "update platform.app_members set role = 'editor' where workspace_id = $1 and app_id = $2 and user_id = $3", [ws, app, user]],
    ['app_shares insert', "insert into platform.app_shares(id, workspace_id, app_id, kind, email) values ($3, $1, $2, 'guest', 'x@example.invalid')", [ws, app, share]],
    ['app_shares revoke', 'update platform.app_shares set revoked_at = now() where workspace_id = $1 and id = $2', [ws, share]],
    ['table_access insert', "insert into platform.table_access(workspace_id, table_id, subject_kind, level) values ($1, $2, 'team', 'view')", [ws, table.id]],
    ['table_access update', "update platform.table_access set level = 'none' where workspace_id = $1 and table_id = $2", [ws, table.id]],
    ['app_bindings insert', "insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'main', $3)", [ws, app, table.id]],
    ['app_binding_columns insert', "insert into platform.app_binding_columns(workspace_id, app_id, role, field, column_id, mode) values ($1, $2, 'main', 'name', $3, 'read')", [ws, app, table.columnIds.name]],
    ['app_binding_columns update', "update platform.app_binding_columns set mode = 'write' where workspace_id = $1 and app_id = $2", [ws, app]],
    ['tables origin', 'update platform.tables set origin_app_id = $2 where workspace_id = $1 and id = $3', [ws, app, table.id]],
    ['tables archive', 'update platform.tables set archived_at = now() where workspace_id = $1 and id = $2', [ws, table.id]],
    ['workspaces assistant maximum', "update platform.workspaces set claude_data_max = 'view' where id = $1", [ws]],
    ['workspaces archive', 'update platform.workspaces set archived_at = now() where id = $1', [ws]],
    ['app_binding_columns delete', 'delete from platform.app_binding_columns where workspace_id = $1 and app_id = $2', [ws, app]],
    ['app_bindings delete', 'delete from platform.app_bindings where workspace_id = $1 and app_id = $2', [ws, app]],
    ['table_access delete', 'delete from platform.table_access where workspace_id = $1', [ws]],
    ['app_shares delete', 'delete from platform.app_shares where workspace_id = $1', [ws]],
    ['app_members delete', 'delete from platform.app_members where workspace_id = $1', [ws]],
    ['assistant_limits delete', 'delete from platform.assistant_limits where workspace_id = $1', [ws]],
    ['workspace_members delete', 'delete from platform.workspace_members where workspace_id = $1 and user_id = $2', [ws, user]],
    ['org_members delete', 'delete from platform.org_members where org_id = $1 and user_id = $2', [w.orgId, user]],
  ]
  for (const [name, text, values] of steps) {
    const before = await version(db, ws)
    await asWorkspace(db, ws, tx => tx.unsafe(text, values))
    assert.ok(await version(db, ws) > before, `${name} did not raise the access version`)
  }
  // a change that does not feed the snapshot leaves it alone
  const before = await version(db, ws)
  await asWorkspace(db, ws, tx => tx.unsafe("update platform.apps set name = 'Renamed' where workspace_id = $1", [ws]))
  await asWorkspace(db, ws, tx => tx.unsafe('update platform.tables set row_count = row_count + 1 where workspace_id = $1', [ws]))
  assert.equal(await version(db, ws), before)

  const covered = new Set(steps.map(s => s[0].split(' ')[0]))
  const owned = await db.run(`select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'platform' and c.relkind = 'r' and exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and not a.attisdropped)`)
  for (const { relname } of owned) {
    assert.ok(covered.has(String(relname)) || NOT_ACCESS.includes(String(relname)), `platform.${relname} is neither tested as an access table nor listed as not feeding the snapshot`)
  }
})

test('the workspace gate, table rules and app roles decide what a person reaches', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const ws = w.workspaceId
  const owner = person(w.owner)
  const open = await newTable(db, w, { key: 'open', label: 'Open', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  const closed = await newTable(db, w, { key: 'closed', label: 'Closed', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  const readonly = await newTable(db, w, { key: 'readonly', label: 'Read only', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  const appId = crypto.randomUUID()
  await asWorkspace(db, ws, tx => tx.unsafe("insert into platform.apps(id, workspace_id, name, team_default_role) values ($1, $2, 'Tracker', 'none')", [appId, ws]))
  const own = await newTable(db, w, { key: 'own', label: 'App table', originAppId: appId, columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  await asWorkspace(db, ws, async tx => {
    await tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, level) values ($1, $2, 'team', 'none'), ($1, $3, 'team', 'view')", [ws, closed.id, readonly.id])
    await tx.unsafe("insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'items', $3)", [ws, appId, own.id])
  })
  for (const t of [open, closed, readonly, own]) await save(db, owner, ws, [{ kind: 'create_record', table: t.id, values: { name: 'row' } }])

  // someone outside the organization, and a member of the organization who is not in the workspace
  await assert.rejects(queryRecords(db, person(newUser('stranger')), ws, { table: open.id }), refused('not_found'))
  const orgOnly = newUser('orgonly')
  await db.run("insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'member')", [w.orgId, orgOnly])
  await assert.rejects(queryRecords(db, person(orgOnly), ws, { table: open.id }), refused('not_found'))

  const member = person(await addMember(db, w))
  // no rule: a member may edit (D23)
  await save(db, member, ws, [{ kind: 'create_record', table: open.id, values: { name: 'mine' } }])
  // level none: the table does not exist for this person
  await assert.rejects(queryRecords(db, member, ws, { table: closed.id }), refused('not_found'))
  // level view: read, no write
  assert.equal((await queryRecords(db, member, ws, { table: readonly.id })).rows.length, 1)
  await assert.rejects(save(db, member, ws, [{ kind: 'create_record', table: readonly.id, values: { name: 'no' } }]), refused('forbidden'))
  // a rule for the person wins over the rule for the team
  await asWorkspace(db, ws, tx => tx.unsafe("insert into platform.table_access(workspace_id, table_id, subject_kind, user_id, level) values ($1, $2, 'user', $3, 'edit')", [ws, closed.id, member.userId]))
  await save(db, member, ws, [{ kind: 'create_record', table: closed.id, values: { name: 'now allowed' } }])

  // an app's own table follows the role on the app: none, then viewer, then editor
  await assert.rejects(queryRecords(db, member, ws, { table: own.id }), refused('not_found'))
  await assert.rejects(queryRecords(db, member, ws, { table: { app: appId, role: 'items' } }), refused('not_found'))
  await asWorkspace(db, ws, tx => tx.unsafe("insert into platform.app_members(workspace_id, app_id, user_id, role) values ($1, $2, $3, 'viewer')", [ws, appId, member.userId]))
  assert.equal((await queryRecords(db, member, ws, { table: { app: appId, role: 'items' } })).rows.length, 1)
  await assert.rejects(save(db, member, ws, [{ kind: 'create_record', table: { app: appId, role: 'items' }, values: { name: 'no' } }]), refused('forbidden'))
  await asWorkspace(db, ws, tx => tx.unsafe("update platform.app_members set role = 'editor' where app_id = $1", [appId]))
  await save(db, member, ws, [{ kind: 'create_record', table: { app: appId, role: 'items' }, values: { name: 'yes' } }])

  // an assistant acting for the member: capped by the organization's maximum and the personal limit
  const claude = person(member.userId, { principal: 'claude' })
  await save(db, claude, ws, [{ kind: 'create_record', table: open.id, values: { name: 'by claude' } }])
  await asWorkspace(db, ws, tx => tx.unsafe("insert into platform.assistant_limits(workspace_id, user_id, assistant, data_level) values ($1, $2, 'claude', 'view')", [ws, member.userId]))
  assert.ok((await queryRecords(db, claude, ws, { table: open.id })).rows.length > 0)
  await assert.rejects(save(db, claude, ws, [{ kind: 'create_record', table: open.id, values: { name: 'no' } }]), refused('forbidden'))
  await db.run("update platform.workspaces set claude_data_max = 'blocked' where id = $1", [ws])
  await assert.rejects(queryRecords(db, claude, ws, { table: open.id }), refused('not_found'))
  await save(db, person(member.userId, { principal: 'chatgpt' }), ws, [{ kind: 'create_record', table: open.id, values: { name: 'by chatgpt' } }])

  // a removed right is gone on the next request; an unchanged session costs no extra query
  const refreshed = await countFlights(() => queryRecords(db, member, ws, { table: open.id }))
  assert.equal(refreshed.flights, 3, 'refused as stale, snapshot loaded again, sent again')
  const warm = await countFlights(() => queryRecords(db, member, ws, { table: open.id }))
  assert.equal(warm.flights, 1)
  await asWorkspace(db, ws, tx => tx.unsafe('delete from platform.workspace_members where workspace_id = $1 and user_id = $2', [ws, member.userId]))
  await assert.rejects(queryRecords(db, member, ws, { table: open.id }), refused('not_found'))

  // an archived workspace is read only
  await db.run('update platform.workspaces set archived_at = now() where id = $1', [ws])
  assert.ok((await queryRecords(db, owner, ws, { table: open.id })).rows.length > 0)
  await assert.rejects(save(db, owner, ws, [{ kind: 'create_record', table: open.id, values: { name: 'no' } }]), (e: unknown) => refused('forbidden')(e) || refused('workspace_archived')(e))
})
