import test, { after } from 'node:test'
import assert from 'node:assert/strict'
import { host, closeHost, newWorkspace, newTable, person, addMember, asWorkspace } from './host.js'
import { call, caller, platformFor } from './router-host.js'
import { extractOne } from '../../app/server/src/services/extraction.js'
import { documentPart, upload, PART } from '../../app/server/src/services/documents.js'
import { save } from '../../app/server/src/records/save.js'
import { randomUUID } from 'node:crypto'
after(closeHost)

test('25 MiB upload, extraction, search, place rights and storage preflight', async () => {
  const { db } = await host(),
    w = await newWorkspace(db),
    platform = platformFor(db)
  const account = (userId: string) =>
    caller({ userId, email: userId + '@example.invalid', firstName: 'A', lastName: 'Test' })
  const owner = account(w.owner),
    member = account(await addMember(db, w))
  const context = {
    db,
    platform,
    session: person(w.owner),
    caller: owner,
    requestId: randomUUID(),
    workspaceId: w.workspaceId,
  }
  const run = async (op: string, input: any, who = owner, status = 200) => {
    const r = await call(platform, who, op, input, { workspace: w.workspaceId })
    assert.equal(r.status, status, op + JSON.stringify(r.body).slice(0, 200))
    return r.body as any
  }
  const start = Date.now()
  const file = async (mime: string, parts: number, aiReadable: boolean) => {
    const { uploadId } = await run('begin_document_upload', {
      name: mime==='image/png'?'Study.png':'Study.txt',
      mime,
      size: parts * PART,
      aiReadable,
    })
    const part = Buffer.alloc(PART, 32)
    for (let n = 0; n < parts; n++) {
      if(mime==='image/png')Buffer.from('89504e470d0a1a0a','hex').copy(part)
      else if (n === parts - 1) part.write('Unique evidence bluebird')
      await upload(context, { uploadId, action: 'part', offset: n * PART }, part)
    }
    const result = await run('preview_document_upload', { uploadId })
    for (let n = 0; n < 20 && (await extractOne(db)); n++) {}
    return result.versionId
  }
  const versionId = await file('text/plain', 25, false)
  const search = { action: 'search', query: 'bluebird' }
  assert.equal((await run('documents', search, member)).results[0].versionId, versionId)
  console.log('25 MiB through storage, extraction and search in ms', Date.now() - start)
  assert.equal((await documentPart(context, versionId, 24 * PART)).bytes.subarray(0, 6).toString(), 'Unique')
  const assistant = { ...owner, principal: 'chatgpt' as const, channel: 'conversation-chatgpt' as const }
  assert.equal((await run('documents', search, assistant)).results.length, 0)
  const table = await newTable(db, w, {
    key: 'papers',
    label: 'Papers',
    columns: [{ key: 'file', kind: 'document', label: 'File' }],
  })
  await save(db, person(w.owner), w.workspaceId, [
    { kind: 'create_record', table: table.id, values: { file: versionId } },
  ])
  await assert.rejects(
    save(db, person(w.owner), w.workspaceId, [
      { kind: 'create_record', table: table.id, values: { file: randomUUID() } },
    ]),
  )
  await asWorkspace(db, w.workspaceId, (tx) =>
    tx.unsafe(
      "insert into platform.table_access(workspace_id,table_id,subject_kind,user_id,level) values($1,$2,'user',$3,'none')",
      [w.workspaceId, table.id, member.userId],
    ),
  )
  assert.equal((await run('documents', search, member)).results.length, 0)
  assert.equal((await run('documents', { action: 'list' }, member)).documents.length, 0)
  for (const action of ['quote', 'text', 'get_original', 'controls', 'archive'])
    await run('documents', { action, versionId, quote: 'Unique evidence' }, member, 404)
  await assert.rejects(documentPart({ ...context, caller: member, session: person(member.userId) }, versionId, 0))
  assert.equal((await run('documents', { action: 'quote', versionId, quote: 'Unique evidence' })).verified, true)
  const scan = await file('image/png', 1, true)
  const quote = { action: 'quote', versionId: scan, quote: 'recognised words' }
  assert.equal((await run('documents', quote, assistant, 409)).error, 'text_unavailable')
  await run(
    'documents',
    { action: 'store_text', versionId: scan, pages: [{ page: 1, text: 'recognised words' }] },
    assistant,
  )
  assert.equal((await run('documents', quote, assistant)).source, 'assistant')
  await db.run('update platform.organizations set storage_used=1073741820 where id=$1', [w.orgId])
  assert.equal(
    (await run('begin_document_upload', { name: 'refused', size: 5, mime: 'text/plain' }, owner, 402)).error,
    'plan_limit',
  )
})
