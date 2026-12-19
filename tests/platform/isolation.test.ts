// Isolation between workspaces (9.5). search_path is the first barrier, the workspace's
// database role the second, row security on the platform tables the third. All of it is
// tested as an ordinary login role.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { asWorkspace, closeHost, host, newTable, newUser, newWorkspace, person } from './host.js'
import { Database, type RequestArgs } from '../../app/server/src/db/database.js'
import { aggregateRecords, queryMany, queryRecords } from '../../app/server/src/records/query.js'
import { save } from '../../app/server/src/records/save.js'
import { recordHistory } from '../../app/server/src/records/history.js'
import { PlatformError, stateOf } from '../../app/server/src/db/errors.js'

after(closeHost)

// Tables without a workspace: no row policy, and no privilege for workspace roles.
const GLOBAL_TABLES = ['external_identities', 'external_rates', 'external_reports', 'mail_events', 'mail_blocked', 'templates', 'organizations', 'org_members', 'workspaces', 'org_audit', 'schema_applied', 'plans', 'org_usage', 'stripe_events', 'invitations']

async function workspaceWithData(db: Database) {
  const w = await newWorkspace(db)
  const me = person(w.owner)
  const parents = await newTable(db, w, { key: 'parents', label: 'Parents', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  const items = await newTable(db, w, { key: 'items', label: 'Items', columns: [
    { key: 'name', label: 'Name', kind: 'text' }, { key: 'parent', label: 'Parent', kind: 'relationship', targetTableId: parents.id },
    { key: 'parents', label: 'Parents', kind: 'relationship', multiple: true, targetTableId: parents.id }] })
  const appId = crypto.randomUUID()
  await asWorkspace(db, w.workspaceId, async tx => {
    await tx.unsafe("insert into platform.apps(id, workspace_id, name) values ($1, $2, 'App')", [appId, w.workspaceId])
    await tx.unsafe("insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'items', $3)", [w.workspaceId, appId, items.id])
  })
  const parent = (await save(db, me, w.workspaceId, [{ kind: 'create_record', table: parents.id, values: { name: 'secret parent of ' + w.owner } }])).rows[0].id
  const item = (await save(db, me, w.workspaceId, [{ kind: 'create_record', table: items.id, values: { name: 'secret item of ' + w.owner, parent } }])).rows[0].id
  const [row] = await db.run('select schema_name, db_role from platform.workspaces where id = $1', [w.workspaceId])
  const [physical] = await asWorkspace(db, w.workspaceId, tx => tx.unsafe('select physical_name from platform.tables where id = $1', [items.id]))
  return { ...w, me, parents, items, appId, parent, item, schema: String(row.schema_name), role: String(row.db_role), physical: String(physical.physical_name) }
}

const notFoundOrInvalid = (error: unknown) => error instanceof PlatformError && ['not_found', 'invalid_reference', 'invalid_input'].includes(error.code)

test('a session of one workspace reaches nothing of another, whatever identifiers it sends', async () => {
  const { db } = await host()
  const a = await workspaceWithData(db)
  const b = await workspaceWithData(db)
  const attempts: [string, () => Promise<unknown>][] = []
  // workspace B's id with A's session, then A's workspace with B's identifiers
  for (const [label, ws] of [['in B', b.workspaceId], ['in A', a.workspaceId]] as const) {
    for (const table of [b.items.id, { app: b.appId, role: 'items' }]) {
      const name = `${label}, ${typeof table === 'string' ? 'table' : 'app'}`
      attempts.push([`query ${name}`, () => queryRecords(db, a.me, ws, { table })])
      attempts.push([`query many ${name}`, () => queryMany(db, a.me, ws, [{ query: { table: a.items.id } }, { query: { table } }])])
      attempts.push([`aggregate ${name}`, () => aggregateRecords(db, a.me, ws, { table, metrics: [{ op: 'count' }] })])
      attempts.push([`create ${name}`, () => save(db, a.me, ws, [{ kind: 'create_record', table, values: { name: 'x' } }])])
      attempts.push([`update ${name}`, () => save(db, a.me, ws, [{ kind: 'update_record', table, id: b.item, expectedVersion: 1, values: { name: 'x' } }])])
      attempts.push([`archive ${name}`, () => save(db, a.me, ws, [{ kind: 'archive_record', table, id: b.item, expectedVersion: 1 }])])
      attempts.push([`history ${name}`, () => recordHistory(db, a.me, ws, table, b.item)])
    }
  }
  // A's own table with B's rows
  attempts.push(['update a row of B through A\'s table', () => save(db, a.me, a.workspaceId, [{ kind: 'update_record', table: a.items.id, id: b.item, expectedVersion: 1, values: { name: 'x' } }])])
  attempts.push(['history of a row of B through A\'s table', () => recordHistory(db, a.me, a.workspaceId, a.items.id, b.item)])
  attempts.push(['link to a row of B', () => save(db, a.me, a.workspaceId, [{ kind: 'create_record', table: a.items.id, values: { name: 'x', parent: b.parent } }])])
  attempts.push(['link list to a row of B', () => save(db, a.me, a.workspaceId, [{ kind: 'create_record', table: a.items.id, values: { name: 'x', parents: [b.parent] } }])])
  attempts.push(['link to a table of B', () => save(db, a.me, a.workspaceId, [{ kind: 'create_record', table: a.items.id, values: { name: 'x', parent: b.item } }])])
  for (const [name, attempt] of attempts) await assert.rejects(attempt(), notFoundOrInvalid, name)

  const byId = await queryRecords(db, a.me, a.workspaceId, { table: a.items.id, ids: [b.item, a.item] })
  assert.deepEqual(byId.rows.map(r => r.id), [a.item])
  const filtered = await queryRecords(db, a.me, a.workspaceId, { table: a.items.id, filter: [{ field: 'parent', op: 'equals', value: b.parent }], count: true })
  assert.equal(filtered.total, 0)
  // nothing of B changed
  const rows = await queryRecords(db, b.me, b.workspaceId, { table: b.items.id, count: true })
  assert.equal(rows.total, 1)
  assert.equal(rows.rows[0].version, 1)
})

test('under a workspace role, SQL that names another workspace or a global table is refused', async () => {
  const { db } = await host()
  const a = await workspaceWithData(db)
  const b = await workspaceWithData(db)
  const args: RequestArgs = { workspace: a.workspaceId, user: a.owner, principal: 'person' }
  const denied = async (statement: string) => assert.rejects(db.request(args, [statement]), (e: unknown) => stateOf(e) === '42501', statement)
  await denied(`select to_json(count(*)) as r from ${b.schema}.${b.physical}`)
  await denied(`select to_json(count(*)) as r from ${b.schema}._audit`)
  await denied(`update ${b.schema}.${b.physical} set _version = 9 returning to_json(id) as r`)
  await denied(`insert into ${b.schema}._rev values (gen_random_uuid(), 1) returning to_json(rev) as r`)
  for (const table of GLOBAL_TABLES) await denied(`select to_json(count(*)) as r from platform.${table}`)
  // its own log may be read and added to, never changed
  await denied('update _audit set user_id = null returning to_json(seq) as r')
  await denied('delete from _audit returning to_json(seq) as r')
  await denied(`delete from ${a.physical} returning to_json(id) as r`)
  // the platform tables show the rows of this workspace only
  const { results } = await db.request(args, [
    'select to_json(array(select distinct workspace_id from platform.tables)) as r',
    `select to_json((select count(*) from platform.columns where workspace_id = '${b.workspaceId}')) as r`,
    `update platform.tables set label = 'taken' where workspace_id = '${b.workspaceId}' returning to_json(id) as r`])
  assert.deepEqual(results[0], [a.workspaceId])
  assert.equal(results[1], 0)
  assert.equal(results[2], undefined)
  await assert.rejects(db.request(args, [`insert into platform.table_access(workspace_id, subject_kind, level) values ('${b.workspaceId}', 'team', 'edit') returning to_json(level) as r`]),
    (e: unknown) => stateOf(e) === '42501')
})

test('every platform table is row-secured by workspace or listed as global, and the login role is ordinary', async () => {
  const { db } = await host()
  const tables = await db.run(`select c.relname, c.relrowsecurity, c.relforcerowsecurity,
      exists (select 1 from pg_attribute a where a.attrelid = c.oid and a.attname = 'workspace_id' and a.attnotnull and not a.attisdropped) as scoped,
      exists (select 1 from pg_policies p where p.schemaname = 'platform' and p.tablename = c.relname and p.policyname = 'workspace') as policy,
      has_table_privilege('platform_workspace', c.oid, 'select') as granted
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'platform' and c.relkind = 'r'`)
  assert.ok(tables.length >= 16)
  for (const t of tables) {
    if (GLOBAL_TABLES.includes(String(t.relname))) assert.equal(t.granted, false, `workspace roles can read the global table ${t.relname}`)
    else assert.ok(t.scoped && t.policy && t.relrowsecurity && t.relforcerowsecurity, `platform.${t.relname} has no forced workspace policy and is not listed as global`)
  }
  const [role] = await db.run('select rolsuper, rolbypassrls from pg_roles where rolname = current_user')
  assert.deepEqual(role, { rolsuper: false, rolbypassrls: false })
  // without a request, the login role itself sees no workspace-owned row
  const [seen] = await db.run('select count(*)::int as n from platform.tables')
  assert.equal(seen.n, 0)
})

test('compiled statements name no schema but platform, and fail under another workspace', async () => {
  const { db, sql } = await host()
  const a = await workspaceWithData(db)
  const b = await workspaceWithData(db)
  const sent: { args: RequestArgs; statements: string[] }[] = []
  const spy = new Database(sql as never)
  const request = spy.request.bind(spy)
  spy.request = (args, statements) => { sent.push({ args, statements }); return request(args, statements) }
  await queryRecords(spy, a.me, a.workspaceId, { table: a.items.id, search: 'secret', filter: [{ field: 'parents', op: 'empty' }], sort: [{ field: 'name', direction: 'asc' }], count: true })
  await aggregateRecords(spy, a.me, a.workspaceId, { table: a.items.id, groupBy: 'name', metrics: [{ op: 'count' }] })
  await save(spy, a.me, a.workspaceId, [{ kind: 'create_record', table: a.items.id, values: { name: 'n', parent: a.parent, parents: [a.parent] } },
    { kind: 'update_record', table: a.items.id, id: a.item, expectedVersion: 1, values: { name: 'renamed' } }], { requestKey: 'k' })
  await recordHistory(spy, a.me, a.workspaceId, a.items.id, a.item)
  assert.ok(sent.length >= 4)
  for (const { args, statements } of sent) {
    for (const statement of statements) {
      assert.doesNotMatch(statement, /ws_[0-9a-f]{32}/, 'a compiled statement names a workspace schema')
      const qualified = [...statement.matchAll(/\b([a-z_][a-z0-9_]*)\.([a-z_][a-z0-9_]*)\s*(\(|\b)/g)].map(m => m[1])
        .filter(q => !['platform', 't', 'c', 'e', 'l', 'x', 'o', 's', 'pr', 'a', 'b', 'p', 'g', 'k', 'base', 'excluded', 'pick'].includes(q) && !/^(t_|l_|i\d|u\d|x\d|y\d|k\d)/.test(q))
      assert.deepEqual(qualified, [], `unexpected qualified name in: ${statement.slice(0, 200)}`)
      assert.doesNotMatch(statement, /secret|renamed/, 'a compiled statement contains a value')
      assert.doesNotMatch(statement, /\b(set|reset)\s+role\b|set_config\s*\(\s*'role'/i, 'a compiled statement changes the role')
    }
    // the same statements, sent as a member of workspace B, cannot touch workspace A
    const { accessVersion: _a, schemaVersion: _s, ...rest } = args
    await assert.rejects(db.request({ ...rest, workspace: b.workspaceId, user: b.owner, requestKey: undefined }, statements.filter(s => !s.includes('claim_request_key'))))
  }
})

test('a control-plane request sees the workspaces of the signed-in person and no others', async () => {
  const { db } = await host()
  const a = await workspaceWithData(db)
  const b = await workspaceWithData(db)
  const listed = 'select to_json(array(select distinct workspace_id from platform.tables)) as r'
  assert.deepEqual(await db.control({ user: a.owner, principal: 'person' }, [listed]), [[a.workspaceId]])
  assert.deepEqual(await db.control({ user: newUser('nobody'), principal: 'person' }, [listed]), [[]])
  // a member sees the workspaces they were added to; the list never comes from an argument
  const member = newUser('member')
  await db.run("insert into platform.org_members(org_id, user_id, role) values ($1, $2, 'member')", [b.orgId, member])
  assert.deepEqual(await db.control({ user: member, principal: 'person', workspaces: [b.workspaceId] }, [listed]), [[]])
  await asWorkspace(db, b.workspaceId, tx => tx.unsafe('insert into platform.workspace_members(workspace_id, user_id) values ($1, $2)', [b.workspaceId, member]))
  assert.deepEqual(await db.control({ user: member, principal: 'person' }, [listed]), [[b.workspaceId]])
})
