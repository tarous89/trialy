// The workspace log (section 10): every row change has a log row with its actor, written
// by triggers that exist on every workspace table; the log cannot be changed; a change
// without an actor is refused.
import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { addMember, asWorkspace, closeHost, host, newTable, newWorkspace, person } from './host.js'
import { queryRecords } from '../../app/server/src/records/query.js'
import { save, type Change } from '../../app/server/src/records/save.js'
import { recordHistory } from '../../app/server/src/records/history.js'
import { stateOf } from '../../app/server/src/db/errors.js'
import { schemaChange } from '../../app/server/src/catalog/change.js'
import { provision as provisionRecovery } from '../../app/server/src/database/recovery.js'

after(closeHost)

test('a bulk update keeps only changed values, including nulls, on the right audit row', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const who = person(w.owner)
  const table = await newTable(db, w, { key:'batch', label:'Batch', columns:[
    {key:'name',label:'Name',kind:'text'}, {key:'score',label:'Score',kind:'number'}
  ] })
  const rows = Array.from({length:50}, (_,i) => ({id:crypto.randomUUID(), i}))
  await save(db, who, w.workspaceId, rows.map(({id,i}) => ({
    kind:'create_record', table:table.id, id, values:{name:'row '+i, score:i}
  })))
  await save(db, who, w.workspaceId, rows.map(({id,i}) => ({
    kind:'update_record', table:table.id, id, expectedVersion:1, values:{score:i%2 ? null : i+10}
  })))
  const [workspace] = await db.run('select schema_name from platform.workspaces where id=$1', [w.workspaceId])
  const score = await physical(db, w.workspaceId, table.id, 'score')
  const log = await db.run(`select row_id,user_id,changes from ${workspace.schema_name}._audit where table_id=$1 and action='row.update'`, [table.id])
  assert.equal(log.length, rows.length)
  for (const {id,i} of rows) {
    const entry = log.find(r => r.row_id === id)
    assert.equal(entry?.user_id,w.owner)
    assert.deepEqual(entry?.changes,{[score]:[i,i%2 ? null : i+10]})
  }
})

test('a failed audit statement does not embed the actor in its SQL error context', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const table = await newTable(db, w, {key:'sample',label:'Sample',columns:[{key:'name',label:'Name',kind:'text'}]})
  const [workspace] = await db.run('select schema_name from platform.workspaces where id=$1', [w.workspaceId])
  const target = await physical(db, w.workspaceId, table.id)
  const marker = 'actor_' + crypto.randomUUID()
  await db.transaction(async tx => {
    await tx.unsafe("select set_config('platform.user',$1,true),set_config('platform.principal','person',true),set_config('platform.app','bad-id',true)", [marker])
    await tx.unsafe(`do $$ declare context text; begin
      insert into ${workspace.schema_name}.${target}(id) values(gen_random_uuid());
      raise exception 'expected invalid application ID';
    exception when invalid_text_representation then
      get stacked diagnostics context = pg_exception_context;
      perform set_config('platform.test_context',context,true);
    end $$`)
    const [row] = await tx.unsafe("select current_setting('platform.test_context') as context")
    assert.match(String(row.context), /audit_rows/)
    assert.equal(String(row.context).includes(marker), false)
  })
})

test('every row change is in the log, with its actor', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const ws = w.workspaceId
  const owner = person(w.owner)
  const member = person(await addMember(db, w))
  const tags = await newTable(db, w, { key: 'tags', label: 'Tags', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  const notes = await newTable(db, w, { key: 'notes', label: 'Notes', columns: [
    { key: 'title', label: 'Title', kind: 'text' }, { key: 'score', label: 'Score', kind: 'number' }, { key: 'done', label: 'Done', kind: 'boolean' },
    { key: 'tag', label: 'Tag', kind: 'relationship', targetTableId: tags.id },
    { key: 'tags', label: 'Tags', kind: 'relationship', multiple: true, targetTableId: tags.id }] })
  const projectId = crypto.randomUUID(), appId = crypto.randomUUID()
  await asWorkspace(db, ws, async tx => {
    await tx.unsafe("insert into platform.projects(id, workspace_id, name) values ($1, $2, 'Project')", [projectId, ws])
    await tx.unsafe("insert into platform.apps(id, workspace_id, name, scope, project_id) values ($1, $2, 'Project app', 'project', $3)", [appId, ws, projectId])
    await tx.unsafe("insert into platform.app_bindings(workspace_id, app_id, role, table_id) values ($1, $2, 'notes', $3)", [ws, appId, notes.id])
  })
  const tagIds = (await save(db, owner, ws, Array.from({ length: 4 }, (_, n) => ({ kind: 'create_record' as const, table: tags.id, values: { name: 'tag ' + n } })))).rows.map(r => r.id)

  // a random mix of changes by two people, directly and through a project app
  const live = new Map<string, number>()
  const archived = new Map<string, number>()
  let random = 12345
  const next = (n: number) => { random = (random * 1103515245 + 12345) % 2147483648; return random % n }
  for (let round = 0; round < 40; round++) {
    const actor = round % 3 ? owner : member
    const table = round % 4 === 0 ? { app: appId, role: 'notes' } : notes.id
    const changes: Change[] = []
    const used = new Set<string>()
    for (let n = 0; n < 1 + next(4); n++) {
      const pick = next(10)
      const some = [...live.keys()].filter(id => !used.has(id))
      const gone = [...archived.keys()].filter(id => !used.has(id))
      if (pick < 4 || !some.length) changes.push({ kind: 'create_record', table: notes.id, id: crypto.randomUUID(), values: { title: 'note ' + round, score: next(100), tags: tagIds.slice(0, next(3)) } })
      else if (pick < 8) { const id = some[next(some.length)]; used.add(id); changes.push({ kind: 'update_record', table: notes.id, id, expectedVersion: live.get(id)!, values: next(2) ? { score: next(100), tag: tagIds[next(4)] } : { tags: tagIds.slice(next(2), 1 + next(4)) } }) }
      else if (pick < 9 || !gone.length) { const id = some[next(some.length)]; used.add(id); changes.push({ kind: 'archive_record', table: notes.id, id, expectedVersion: live.get(id)! }) }
      else { const id = gone[next(gone.length)]; used.add(id); changes.push({ kind: 'restore_record', table: notes.id, id, expectedVersion: archived.get(id)! }) }
    }
    // creations of this round go through the project app when it is the app's turn
    const sent = changes.map(c => (c.kind === 'create_record' ? { ...c, table } : c))
    const result = await save(db, { ...actor, requestId: crypto.randomUUID() }, ws, sent)
    for (const row of result.rows) {
      if (row.kind === 'archive') { live.delete(row.id); archived.set(row.id, row.version) }
      else { archived.delete(row.id); live.set(row.id, row.version) }
    }
  }
  assert.ok(live.size > 2 && archived.size > 0, `live ${live.size}, archived ${archived.size}`)

  const { results } = await db.request({ workspace: ws, user: w.owner, principal: 'person' }, [
    `select json_build_object(
       'rows', (select count(*) from ${await physical(db, ws, notes.id)}),
       'versions', (select coalesce(sum(_version - 1), 0) from ${await physical(db, ws, notes.id)}),
       'inserts', (select count(*) from _audit where table_id = '${notes.id}' and action = 'row.insert'),
       'changes', (select count(*) from _audit where table_id = '${notes.id}' and action in ('row.update', 'row.archive', 'row.restore') and detail ? 'v'),
       'actorless', (select count(*) from _audit where user_id is null or principal is null or request_id is null and principal <> 'system'),
       'links', (select count(*) from l_${(await physical(db, ws, notes.id, 'tags')).slice(2)}),
       'linkBalance', (select coalesce(sum(case when changes -> k ? 'added' then jsonb_array_length(changes -> k -> 'added') else -jsonb_array_length(changes -> k -> 'removed') end), 0)
          from _audit, lateral jsonb_object_keys(changes) k where table_id = '${notes.id}' and jsonb_typeof(changes -> k) = 'object'),
       'projectRows', (select count(*) from _project_rows),
       'projectLog', (select count(*) from _audit where action = 'row.project')) as r`])
  const totals = results[0] as Record<string, number>
  assert.equal(totals.inserts, totals.rows, 'every row has its insert in the log')
  assert.equal(totals.changes, totals.versions, 'every version step has its change in the log')
  assert.equal(totals.linkBalance, totals.links, 'links added minus links removed in the log equals the links that exist')
  assert.equal(totals.projectLog, totals.projectRows)
  assert.ok(totals.projectRows > 0)

  // history names the person who made each change
  const someone = [...live.keys()][0]
  const history = await recordHistory(db, owner, ws, notes.id, someone)
  assert.ok(history.every(h => [w.owner, member.userId].includes(h.userId!) && h.principal === 'person' && h.requestId))
  // the project app sees only the rows created through it
  const scoped = await queryRecords(db, owner, ws, { table: { app: appId, role: 'notes' }, archived: 'all', count: true, limit: 0 })
  assert.equal(scoped.total, totals.projectRows)
})

async function physical(db: Awaited<ReturnType<typeof host>>['db'], workspaceId: string, tableId: string, columnKey?: string): Promise<string> {
  const rows = await asWorkspace(db, workspaceId, tx => columnKey
    ? tx.unsafe('select physical_name from platform.columns where table_id = $1 and key = $2', [tableId, columnKey])
    : tx.unsafe('select physical_name from platform.tables where id = $1', [tableId]))
  return String(rows[0].physical_name)
}

test('every workspace data table has log triggers and merge recovery stays private', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const target = await newTable(db, w, { key: 'a', label: 'A', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  await newTable(db, w, { key: 'b', label: 'B', columns: [{ key: 'many', label: 'Many', kind: 'relationship', multiple: true, targetTableId: target.id }] })
  // Recovery stores untruncated snapshots separately from the audit log. Exercise
  // it even on a fresh database where no merge has run yet.
  await schemaChange(db, w.workspaceId, { userId: w.owner, principal: 'person' }, async change => {
    await provisionRecovery(change)
    const privateTables = await change.tx.unsafe(`
      select c.relname, has_table_privilege($1::name, c.oid, 'select, insert, update, delete, truncate, references, trigger') as exposed
      from pg_class c join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = $2 and c.relname in ('_merge_map', '_merges', '_recovery') and c.relkind = 'r'`, [change.role, change.schema])
    assert.equal(privateTables.length, 3)
    for (const row of privateTables) assert.equal(row.exposed, false, String(row.relname))
  })
  const missing = await db.run(`
    select n.nspname, c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname ~ '^ws_[0-9a-f]{32}$' and c.relkind = 'r'
      and c.relname not in ('_audit', '_rev', '_merge_map', '_merges', '_recovery')
      and (select count(*) from pg_trigger t where t.tgrelid = c.oid and not t.tgisinternal and t.tgname like 'audit_%')
          < case when c.relname ~ '^t_' then 3 else 2 end`)
  assert.deepEqual([...missing], [])
  const unfrozen = await db.run(`select n.nspname from pg_class c join pg_namespace n on n.oid = c.relnamespace
    where n.nspname ~ '^ws_[0-9a-f]{32}$' and c.relname = '_audit' and not exists (select 1 from pg_trigger t where t.tgrelid = c.oid and t.tgname = 'frozen')`)
  assert.deepEqual([...unfrozen], [])
})

test('a change without an actor is refused, and the log cannot be changed even by the login role', async () => {
  const { db } = await host()
  const w = await newWorkspace(db)
  const table = await newTable(db, w, { key: 'a', label: 'A', columns: [{ key: 'name', label: 'Name', kind: 'text' }] })
  await save(db, person(w.owner), w.workspaceId, [{ kind: 'create_record', table: table.id, values: { name: 'x' } }])
  const [row] = await db.run('select schema_name from platform.workspaces where id = $1', [w.workspaceId])
  const t = `${row.schema_name}.${await physical(db, w.workspaceId, table.id)}`
  await assert.rejects(db.run(`insert into ${t}(id) values (gen_random_uuid())`), (e: unknown) => stateOf(e) === 'PV010')
  await assert.rejects(db.run(`update ${t} set _version = 5`), (e: unknown) => stateOf(e) === 'PV010')
  await assert.rejects(db.run(`update ${row.schema_name}._audit set user_id = 'someone else'`), (e: unknown) => stateOf(e) === 'PV011')
  await assert.rejects(db.run(`delete from ${row.schema_name}._audit`), (e: unknown) => stateOf(e) === 'PV011')
  await assert.rejects(db.run('delete from platform.org_audit'), (e: unknown) => stateOf(e) === 'PV011')
})
